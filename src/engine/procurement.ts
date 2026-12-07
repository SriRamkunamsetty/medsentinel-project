import type { ProcurementLine, StockRisk } from '@/domain/analysis';
import type { ISODate, PlanningConfig } from '@/domain/types';
import { MIN_MEANINGFUL_DEMAND } from './config';
import { pairKey, type PairState } from './context';
import { addDays } from './dates';
import { safetyStock } from './forecast';
import { simulateStock, type SimBatch } from './projection';
import { ceilToMultiple, clamp, roundTo, sum } from './stats';

const FAR_FUTURE = 10_000;

/**
 * Purchase recommendations for whatever transfers cannot cover.
 *
 * For each pair, find the smallest order that arrives on day `leadTime` and leaves no unmet
 * demand after it lands, plus safety stock at the end of the cover window. "Unmet demand before
 * the order can arrive" (`gapUnitsBeforeArrival`) is reported separately because no purchase
 * can fix it; those cases are flagged `expedite` so a human can arrange emergency supply.
 */
export function planProcurement(
  states: ReadonlyMap<string, PairState>,
  risks: ReadonlyMap<string, StockRisk>,
  inboundByPair: ReadonlyMap<string, readonly SimBatch[]>,
  asOf: ISODate,
  config: PlanningConfig,
): ProcurementLine[] {
  const lines: ProcurementLine[] = [];

  for (const [key, state] of states) {
    const { medicine, forecast } = state;
    if (forecast.meanDaily < MIN_MEANINGFUL_DEMAND) continue;

    const lead = medicine.leadTimeDays;
    // Order enough to cover the lead time, the planning horizon and a review period.
    const window = lead + config.horizonDays + config.reviewPeriodDays;
    const demand = forecast.daily.slice(0, window);
    const lots = [...state.lots, ...(inboundByPair.get(key) ?? [])];
    const safety = safetyStock(forecast.sigma, window, config.serviceLevelZ);

    const gap = simulateStock(lots, demand.slice(0, lead)).unmetDemand;
    const satisfies = (qty: number): boolean => {
      const order: SimBatch = {
        id: 'PO',
        quantity: qty,
        availableDay: lead,
        expiryDay: FAR_FUTURE,
        expiryDate: '9999-12-31',
      };
      const sim = simulateStock([...lots, order], demand);
      const end = sim.endOfDayStock[window - 1] ?? 0;
      return sim.unmetDemand <= gap + 1e-6 && end >= safety - 1e-6;
    };

    if (satisfies(0)) continue;
    let lo = 0;
    let hi = Math.ceil(sum(demand) + safety) + 1;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (satisfies(mid)) hi = mid;
      else lo = mid + 1;
    }
    const quantity = ceilToMultiple(lo, medicine.packSize);
    if (quantity < 1) continue;

    const withTransfers = simulateStock(lots, demand);
    const firstShort = withTransfers.stockoutDay ?? window;
    const orderByDay = clamp(firstShort - lead, 0, window);
    const urgency: ProcurementLine['urgency'] =
      gap > 0.5 ? 'expedite' : orderByDay <= 2 ? 'order_now' : 'plan';

    const risk = risks.get(pairKey(state.facility.id, medicine.id));
    const reason =
      urgency === 'expedite'
        ? `Stock is forecast to run short ${gap.toFixed(0)} units before a ${lead}-day order could arrive. Order now and arrange emergency supply or a transfer to bridge the gap.`
        : `Covers forecast demand and safety stock through day ${window}. Lead time is ${lead} days${risk && risk.level !== 'low' ? ' and stock is at risk' : ''}.`;

    lines.push({
      facilityId: state.facility.id,
      medicineId: medicine.id,
      quantity,
      estimatedCost: roundTo(quantity * medicine.unitCost, 2),
      orderByDate: addDays(asOf, orderByDay),
      urgency,
      gapUnitsBeforeArrival: Math.round(gap),
      reason,
    });
  }

  const rank = { expedite: 0, order_now: 1, plan: 2 } as const;
  return lines.sort(
    (a, b) =>
      rank[a.urgency] - rank[b.urgency] ||
      a.orderByDate.localeCompare(b.orderByDate) ||
      a.facilityId.localeCompare(b.facilityId) ||
      a.medicineId.localeCompare(b.medicineId),
  );
}
