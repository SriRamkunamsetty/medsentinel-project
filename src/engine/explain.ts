import type { Explanation, ProcurementLine, StockRisk, TransferProposal } from '@/domain/analysis';
import type { Dataset, PlanningConfig } from '@/domain/types';
import type { PairState } from './context';
import { weekdayIndices } from './forecast';
import { roundTo } from './stats';

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * Plain-language explanation of why a shortage is forecast, who is affected and what to do.
 *
 * Deterministic and evidence-based on purpose: every statement is derived from a number the
 * engine computed, so a pharmacist can audit it. An optional LLM layer (`/api/explain`) only
 * rephrases these facts; it never decides anything.
 */
export function explainRisk(
  risk: StockRisk,
  state: PairState,
  dataset: Dataset,
  proposals: readonly TransferProposal[],
  procurement: readonly ProcurementLine[],
  config: PlanningConfig,
): Explanation {
  const facilityName = state.facility.name;
  const medicineName = state.medicine.name;
  const lead = state.medicine.leadTimeDays;
  const names = new Map(dataset.facilities.map((f) => [f.id, f.name]));

  const when =
    risk.stockoutDay === null
      ? `could fall short if demand runs high (earliest in ${risk.earliestStockoutDay ?? '?'} days)`
      : `is forecast to run out in ${plural(risk.stockoutDay, 'day')}${risk.stockoutDate ? ` (${risk.stockoutDate})` : ''}`;
  const headline = `${facilityName} ${when}: ${medicineName}.`;

  const reasons: string[] = [];
  const demandText = risk.dailyDemand.toFixed(1);
  reasons.push(
    `Only ${Math.round(risk.usableStock)} in-date units on hand against expected demand of ${demandText} units/day.`,
  );
  if (risk.stockoutDay !== null && risk.stockoutDay <= lead) {
    reasons.push(
      `A routine order takes ${plural(lead, 'day')} to arrive, which is longer than the ${plural(risk.stockoutDay, 'day')} of stock left, so normal purchasing cannot prevent this.`,
    );
  } else if (risk.stockoutDay !== null) {
    reasons.push(
      `Stock runs out before the ${plural(lead, 'day')} replenishment lead time plus review period is covered.`,
    );
  }
  if (risk.trendPerWeek >= 0.1) {
    reasons.push(`Demand is rising about ${Math.round(risk.trendPerWeek * 100)}% week over week.`);
  } else if (risk.trendPerWeek <= -0.1) {
    reasons.push(
      `Demand is falling about ${Math.round(-risk.trendPerWeek * 100)}% week over week, so the risk is easing.`,
    );
  }
  if (config.demandMultiplier !== 1) {
    reasons.push(
      `This view assumes demand is ${Math.round(config.demandMultiplier * 100)}% of normal (what-if scenario).`,
    );
  }
  if (risk.expiredStock > 0) {
    reasons.push(`${risk.expiredStock} expired units are excluded from available stock.`);
  }

  const series = dataset.consumption.find(
    (c) => c.facilityId === risk.facilityId && c.medicineId === risk.medicineId,
  );
  if (series && series.daily.length >= 28) {
    const idx = weekdayIndices(series.daily, dataset.asOf);
    const peak = idx.reduce((best, v, i) => (v > (idx[best] ?? 0) ? i : best), 0);
    if ((idx[peak] ?? 1) >= 1.25) {
      reasons.push(
        `Demand peaks on ${DAY_NAMES[peak]}s (about ${roundTo(idx[peak] ?? 1, 1)}× the daily average).`,
      );
    }
  }

  const related = proposals.filter(
    (p) => p.toFacilityId === risk.facilityId && p.medicineId === risk.medicineId,
  );
  const order = procurement.find(
    (o) => o.facilityId === risk.facilityId && o.medicineId === risk.medicineId,
  );
  const affected = new Set<string>([risk.facilityId]);
  const actions: string[] = [];

  for (const p of related) {
    affected.add(p.fromFacilityId);
    actions.push(
      `Approve transfer ${p.id}: ${p.quantity} units from ${names.get(p.fromFacilityId) ?? p.fromFacilityId}, arriving in ${plural(p.etaDays, 'day')}.`,
    );
  }
  if (order) {
    actions.push(
      order.urgency === 'expedite'
        ? `Place an expedited order for ${order.quantity} units today and arrange emergency supply to bridge about ${order.gapUnitsBeforeArrival} units.`
        : `Order ${order.quantity} units by ${order.orderByDate}.`,
    );
  }
  if (actions.length === 0) {
    actions.push('Review stock manually; no safe transfer or order could be generated.');
  }

  const basisCv =
    risk.dailyDemand > 0 ? Math.round((state.forecast.sigma / risk.dailyDemand) * 100) : 0;
  return {
    facilityId: risk.facilityId,
    medicineId: risk.medicineId,
    level: risk.level,
    headline,
    reasons,
    affectedFacilityIds: [...affected],
    actions,
    confidence: risk.confidence,
    confidenceBasis: `${state.forecast.historyDays} days of history; typical daily forecast error is about ${basisCv}% of demand.`,
  };
}
