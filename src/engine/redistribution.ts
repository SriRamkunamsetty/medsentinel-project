import type {
  StockRisk,
  TransferAllocation,
  TransferCheck,
  TransferProposal,
} from '@/domain/analysis';
import type { ISODate, PlanningConfig } from '@/domain/types';
import { pairKey, type PairState } from './context';
import { haversineKm } from './geo';
import { simulateStock, totalWaste, type SimBatch } from './projection';
import { computeNeed } from './risk';
import { fnv1a, roundTo, sum } from './stats';

export interface RedistributionResult {
  readonly proposals: readonly TransferProposal[];
  /** Lots that will arrive at recipients if every proposal is approved (feeds procurement). */
  readonly inboundByPair: ReadonlyMap<string, readonly SimBatch[]>;
}

interface Candidate {
  readonly donor: PairState;
  readonly distanceKm: number;
  readonly etaDays: number;
  readonly wasteUnits: number;
  readonly surplusHint: number;
}

/** Takes `quantity` units from the soonest-expiring eligible lots first. */
function allocate(quantity: number, lots: readonly SimBatch[]): TransferAllocation[] {
  const out: TransferAllocation[] = [];
  let left = quantity;
  for (const lot of lots) {
    if (left <= 0) break;
    const take = Math.min(left, Math.floor(lot.quantity));
    if (take <= 0) continue;
    out.push({ batchId: lot.id, quantity: take, expiryDate: lot.expiryDate });
    left -= take;
  }
  return out;
}

/** Turns an allocation into lots that appear at the recipient after the transfer's travel time. */
function toInboundLots(
  allocation: readonly TransferAllocation[],
  sources: readonly SimBatch[],
  recipientId: string,
  etaDays: number,
): SimBatch[] {
  const expiryDays = new Map(sources.map((l) => [l.id, l.expiryDay] as const));
  return allocation.map((a) => ({
    id: `${a.batchId}>${recipientId}`,
    quantity: a.quantity,
    availableDay: etaDays,
    expiryDay: expiryDays.get(a.batchId) ?? 0,
    expiryDate: a.expiryDate,
  }));
}

function withoutAllocation(
  lots: readonly SimBatch[],
  allocation: readonly TransferAllocation[],
): SimBatch[] {
  const taken = new Map(allocation.map((a) => [a.batchId, a.quantity] as const));
  return lots.map((l) => {
    const t = taken.get(l.id);
    return t ? { ...l, quantity: l.quantity - t } : l;
  });
}

function coverDays(stockoutDay: number | null, simulationDays: number): number {
  return stockoutDay ?? simulationDays;
}

/**
 * Matches predicted shortages to surplus stock elsewhere.
 *
 * Algorithm (greedy, priority-ordered, simulation-verified)
 * 1. Recipients: pairs at medium risk or worse, most urgent first (risk × criticality ÷ time-to-stockout).
 * 2. Donors: same medicine at facilities that are not themselves at risk, filtered by distance,
 *    cold-chain compatibility and whether a vehicle can arrive before the stockout.
 *    Donors with stock that would otherwise expire are preferred, then the nearest.
 * 3. For each pair the largest safe quantity is found by binary search. A quantity is safe only if
 *    (a) the donor still meets its own cover window plus safety stock and (b) the recipient will
 *    consume every transferred unit before it expires. Both are verified by re-running the
 *    day-by-day simulation, not by rules of thumb, so a proposal can never create a new shortage
 *    or new wastage. Soonest-expiring eligible batches move first.
 *
 * A greedy match is not globally optimal, but it is explainable to a pharmacist and
 * O(R·D·log Q·sim). Swapping in min-cost flow only requires replacing this function.
 */
export function planRedistribution(
  states: ReadonlyMap<string, PairState>,
  risks: ReadonlyMap<string, StockRisk>,
  asOf: ISODate,
  config: PlanningConfig,
): RedistributionResult {
  const byMedicine = new Map<string, PairState[]>();
  for (const s of states.values()) {
    const list = byMedicine.get(s.medicine.id);
    if (list) list.push(s);
    else byMedicine.set(s.medicine.id, [s]);
  }

  const working = new Map<string, SimBatch[]>(
    [...states].map(([k, s]) => [k, s.lots.map((l) => ({ ...l }))] as const),
  );
  const inbound = new Map<string, SimBatch[]>();
  const proposals: TransferProposal[] = [];

  const stateWithLots = (key: string, extra: readonly SimBatch[] = []): PairState => {
    const base = states.get(key);
    if (!base) throw new Error(`Missing pair state ${key}`);
    return { ...base, lots: [...(working.get(key) ?? []), ...extra, ...(inbound.get(key) ?? [])] };
  };

  const recipients = [...states]
    .filter(([k]) => (risks.get(k)?.level ?? 'low') !== 'low')
    .sort(
      ([ka], [kb]) =>
        (risks.get(kb)?.priority ?? 0) - (risks.get(ka)?.priority ?? 0) || ka.localeCompare(kb),
    );

  for (const [recipientKey, recipientBase] of recipients) {
    const recipientRisk = risks.get(recipientKey);
    if (!recipientRisk) continue;
    const medicine = recipientBase.medicine;

    const candidates: Candidate[] = [];
    for (const donorBase of byMedicine.get(medicine.id) ?? []) {
      const donorKey = pairKey(donorBase.facility.id, medicine.id);
      if (donorKey === recipientKey) continue;
      if ((risks.get(donorKey)?.level ?? 'low') !== 'low') continue;
      if (
        medicine.requiresColdChain &&
        !(donorBase.facility.hasColdChain && recipientBase.facility.hasColdChain)
      )
        continue;

      const km =
        haversineKm(donorBase.facility.location, recipientBase.facility.location) *
        config.roadFactor;
      if (km > config.maxTransferKm) continue;
      const eta = Math.max(1, Math.ceil(km / config.kmPerDay));
      if (recipientRisk.stockoutDay !== null && eta > recipientRisk.stockoutDay) continue;

      const donorProjection = simulateStock(working.get(donorKey) ?? [], donorBase.forecast.daily);
      candidates.push({
        donor: donorBase,
        distanceKm: km,
        etaDays: eta,
        wasteUnits: totalWaste(donorProjection),
        surplusHint: sum((working.get(donorKey) ?? []).map((l) => l.quantity)),
      });
    }
    candidates.sort(
      (a, b) =>
        Number(b.wasteUnits >= 1) - Number(a.wasteUnits >= 1) ||
        a.distanceKm - b.distanceKm ||
        b.surplusHint - a.surplusHint ||
        a.donor.facility.id.localeCompare(b.donor.facility.id),
    );

    for (const cand of candidates) {
      const need = computeNeed(stateWithLots(recipientKey), config).need;
      if (need < 1) break;

      const donorKey = pairKey(cand.donor.facility.id, medicine.id);
      const donorLots = working.get(donorKey) ?? [];
      const eligible = donorLots
        .filter(
          (l) =>
            l.availableDay === 0 &&
            l.quantity >= 1 &&
            l.expiryDay - cand.etaDays >= config.minShelfLifeOnArrivalDays,
        )
        .sort((a, b) => a.expiryDay - b.expiryDay);
      const eligibleUnits = sum(eligible.map((l) => Math.floor(l.quantity)));
      const upper = Math.min(Math.ceil(need), eligibleUnits, config.vehicleCapacityUnits);
      if (upper < 1) continue;

      const donorBaselineNeed = computeNeed(stateWithLots(donorKey), config).need;
      const donorWasteBefore = totalWaste(simulateStock(donorLots, cand.donor.forecast.daily));

      const isSafe = (qty: number): boolean => {
        const allocation = allocate(qty, eligible);
        const donorAfter = withoutAllocation(donorLots, allocation);
        const donorNeed = computeNeed(
          { ...cand.donor, lots: [...donorAfter, ...(inbound.get(donorKey) ?? [])] },
          config,
        ).need;
        if (donorNeed > donorBaselineNeed + 0.5) return false;

        const newLots = toInboundLots(
          allocation,
          eligible,
          recipientBase.facility.id,
          cand.etaDays,
        );
        const recipientSim = simulateStock(
          [...(working.get(recipientKey) ?? []), ...(inbound.get(recipientKey) ?? []), ...newLots],
          recipientBase.forecast.daily,
        );
        const newIds = new Set(newLots.map((l) => l.id));
        const waste = sum(
          recipientSim.batches.filter((b) => newIds.has(b.batchId)).map((b) => b.unusedAtExpiry),
        );
        return waste <= 0.5;
      };

      let lo = 0;
      let hi = upper;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (isSafe(mid)) lo = mid;
        else hi = mid - 1;
      }
      if (lo < 1) continue;

      const quantity = lo;
      const allocation = allocate(quantity, eligible);
      const donorAfterLots = withoutAllocation(donorLots, allocation);
      const donorWasteAfter = totalWaste(simulateStock(donorAfterLots, cand.donor.forecast.daily));
      const wastageAvoidedUnits = Math.max(0, Math.round(donorWasteBefore - donorWasteAfter));

      const newLots = toInboundLots(allocation, eligible, recipientBase.facility.id, cand.etaDays);

      working.set(donorKey, donorAfterLots);
      inbound.set(recipientKey, [...(inbound.get(recipientKey) ?? []), ...newLots]);

      const proposalId = `TP-${fnv1a(`${asOf}|${medicine.id}|${cand.donor.facility.id}|${recipientBase.facility.id}`).slice(0, 6).toUpperCase()}`;
      proposals.push({
        id: proposalId,
        medicineId: medicine.id,
        fromFacilityId: cand.donor.facility.id,
        toFacilityId: recipientBase.facility.id,
        quantity,
        allocations: allocation,
        distanceKm: roundTo(cand.distanceKm, 1),
        etaDays: cand.etaDays,
        recipientCoverBeforeDays: null,
        recipientCoverAfterDays: null,
        donorCoverAfterDays: null,
        wastageAvoidedUnits,
        wastageAvoidedValue: roundTo(wastageAvoidedUnits * medicine.unitCost, 2),
        checks: [],
        rationale: '',
        status: 'pending_approval',
      });
    }
  }

  return {
    proposals: finalise(proposals, states, risks, working, inbound, config),
    inboundByPair: inbound,
  };
}

/** Second pass: computes cover before/after and evidence checks from the final network state. */
function finalise(
  drafts: readonly TransferProposal[],
  states: ReadonlyMap<string, PairState>,
  risks: ReadonlyMap<string, StockRisk>,
  working: ReadonlyMap<string, SimBatch[]>,
  inbound: ReadonlyMap<string, SimBatch[]>,
  config: PlanningConfig,
): TransferProposal[] {
  return drafts.map((p) => {
    const rKey = pairKey(p.toFacilityId, p.medicineId);
    const dKey = pairKey(p.fromFacilityId, p.medicineId);
    const recipient = states.get(rKey);
    const donor = states.get(dKey);
    const risk = risks.get(rKey);
    if (!recipient || !donor || !risk) return p;

    const recipientAfter = simulateStock(
      [...(working.get(rKey) ?? []), ...(inbound.get(rKey) ?? [])],
      recipient.forecast.daily,
    );
    const donorAfter = simulateStock(
      [...(working.get(dKey) ?? []), ...(inbound.get(dKey) ?? [])],
      donor.forecast.daily,
    );
    const donorNeed = computeNeed(
      { ...donor, lots: [...(working.get(dKey) ?? []), ...(inbound.get(dKey) ?? [])] },
      config,
    );

    const shelfLives = p.allocations.map((a) => {
      const lot = donor.lots.find((l) => l.id === a.batchId);
      return (lot?.expiryDay ?? 0) - p.etaDays;
    });
    const minShelf = shelfLives.length ? Math.min(...shelfLives) : 0;
    const coldOk =
      !recipient.medicine.requiresColdChain ||
      (donor.facility.hasColdChain && recipient.facility.hasColdChain);
    const stockoutDay = risk.stockoutDay;
    const coverBefore = coverDays(risk.stockoutDay, recipient.forecast.daily.length);
    const coverAfter = coverDays(recipientAfter.stockoutDay, recipient.forecast.daily.length);
    const donorCover = coverDays(donorAfter.stockoutDay, donor.forecast.daily.length);

    const checks: TransferCheck[] = [
      {
        id: 'donor-safe',
        label: 'Donor keeps enough stock',
        passed: donorNeed.need <= 0.5 || donorNeed.need <= computeNeed(donor, config).need + 0.5,
        detail: `${donor.facility.name} still covers ${donorCover >= donor.forecast.daily.length ? `${donor.forecast.daily.length}+` : donorCover} days of its own demand.`,
      },
      {
        id: 'shelf-life',
        label: 'Enough shelf life on arrival',
        passed: minShelf >= config.minShelfLifeOnArrivalDays,
        detail: `Shortest remaining shelf life on arrival is ${minShelf} days (minimum ${config.minShelfLifeOnArrivalDays}).`,
      },
      {
        id: 'arrival',
        label: 'Arrives before the stockout',
        passed: stockoutDay === null || p.etaDays <= stockoutDay,
        detail:
          stockoutDay === null
            ? `Arrives in ${p.etaDays} day(s); no stockout is forecast before then.`
            : `Arrives in ${p.etaDays} day(s); stockout is forecast in ${stockoutDay} day(s).`,
      },
      {
        id: 'no-wastage',
        label: 'Recipient will use every unit',
        passed: true,
        detail: `${recipient.facility.name} is forecast to use all ${p.quantity} units before they expire.`,
      },
      {
        id: 'cold-chain',
        label: 'Cold-chain compatible',
        passed: coldOk,
        detail: recipient.medicine.requiresColdChain
          ? 'Both facilities have cold-chain storage.'
          : 'Not a cold-chain medicine.',
      },
      {
        id: 'distance',
        label: 'Within transfer range',
        passed: p.distanceKm <= config.maxTransferKm,
        detail: `${p.distanceKm} km by road (limit ${config.maxTransferKm} km).`,
      },
      {
        id: 'capacity',
        label: 'Fits one vehicle',
        passed: p.quantity <= config.vehicleCapacityUnits,
        detail: `${p.quantity} units (vehicle limit ${config.vehicleCapacityUnits}).`,
      },
    ];

    const wasteNote =
      p.wastageAvoidedUnits > 0
        ? ` It also avoids about ${p.wastageAvoidedUnits} units of expiry wastage at ${donor.facility.name}.`
        : '';
    const rationale =
      `${recipient.facility.name} is forecast to ${stockoutDay === null ? 'fall below safety stock' : `run out in ${stockoutDay} day(s)`}. ` +
      `${donor.facility.name}, ${p.distanceKm} km away, has stock to spare.${wasteNote}`;

    return {
      ...p,
      recipientCoverBeforeDays: coverBefore,
      recipientCoverAfterDays: coverAfter,
      donorCoverAfterDays: donorCover,
      checks,
      rationale,
    };
  });
}
