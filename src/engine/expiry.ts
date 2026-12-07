import type { ExpiryAction, ExpiryRisk, TransferProposal } from '@/domain/analysis';
import type { Dataset, Medicine, PlanningConfig } from '@/domain/types';
import type { PairState } from './context';
import { daysBetween } from './dates';
import { simulateStock } from './projection';
import { roundTo } from './stats';

function recommendationFor(action: ExpiryAction, unused: number, days: number): string {
  switch (action) {
    case 'redistribute':
      return `Move up to ${unused} units to a facility that will use them before expiry (see transfer proposals).`;
    case 'return_or_donate':
      return `Only ${days} day(s) left and ~${unused} units will not be used. Arrange a supplier return, approved donation or compliant disposal.`;
    case 'prioritise_dispensing':
      return `Dispense this batch first (FEFO) and review ordering; ~${unused} units are still forecast to be left at expiry.`;
    case 'remove_expired':
      return `Quarantine and dispose of ${unused} expired units per the facility's waste-management policy.`;
    case 'monitor':
      return 'No action needed.';
  }
}

/**
 * Finds in-date batches that will still hold stock when they expire, using the FEFO simulation.
 * The initial action is conservative; `applyTransfersToExpiry` upgrades it when a transfer
 * proposal covers the batch.
 */
export function findExpiryRisks(state: PairState, config: PlanningConfig): ExpiryRisk[] {
  const projection = simulateStock(state.lots, state.forecast.daily);
  const risks: ExpiryRisk[] = [];
  for (const outcome of projection.batches) {
    if (outcome.batchId.startsWith('INB-')) continue; // in-transit lots are not yet on a shelf
    const unused = Math.round(outcome.unusedAtExpiry);
    if (unused < 1) continue;
    const action: ExpiryAction =
      outcome.daysToExpiry <= config.minShelfLifeOnArrivalDays
        ? 'return_or_donate'
        : 'prioritise_dispensing';
    risks.push({
      facilityId: state.facility.id,
      medicineId: state.medicine.id,
      batchId: outcome.batchId,
      expiryDate: outcome.expiryDate,
      daysToExpiry: outcome.daysToExpiry,
      quantity: outcome.initialQuantity,
      projectedUnused: unused,
      valueAtRisk: roundTo(unused * state.medicine.unitCost, 2),
      action,
      recommendation: recommendationFor(action, unused, outcome.daysToExpiry),
    });
  }
  return risks;
}

/** Lists batches that are already past expiry so they can be quarantined. */
export function findExpiredBatches(dataset: Dataset): ExpiryRisk[] {
  const medicines = new Map<string, Medicine>(dataset.medicines.map((m) => [m.id, m]));
  const out: ExpiryRisk[] = [];
  for (const b of dataset.batches) {
    const days = daysBetween(dataset.asOf, b.expiryDate);
    if (days >= 0 || b.quantity <= 0) continue;
    const unitCost = medicines.get(b.medicineId)?.unitCost ?? 0;
    out.push({
      facilityId: b.facilityId,
      medicineId: b.medicineId,
      batchId: b.id,
      expiryDate: b.expiryDate,
      daysToExpiry: days,
      quantity: b.quantity,
      projectedUnused: b.quantity,
      valueAtRisk: roundTo(b.quantity * unitCost, 2),
      action: 'remove_expired',
      recommendation: recommendationFor('remove_expired', b.quantity, days),
    });
  }
  return out;
}

/** Marks batches covered by a transfer proposal as `redistribute`. */
export function applyTransfersToExpiry(
  risks: readonly ExpiryRisk[],
  proposals: readonly TransferProposal[],
): ExpiryRisk[] {
  const moved = new Map<string, number>();
  for (const p of proposals) {
    for (const a of p.allocations) moved.set(a.batchId, (moved.get(a.batchId) ?? 0) + a.quantity);
  }
  return risks.map((r) => {
    const qty = moved.get(r.batchId);
    if (!qty || r.action === 'remove_expired') return r;
    const covered = Math.min(qty, r.projectedUnused);
    return {
      ...r,
      action: 'redistribute',
      recommendation: recommendationFor('redistribute', covered, r.daysToExpiry),
    };
  });
}
