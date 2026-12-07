import type { StockRisk } from '@/domain/analysis';
import type { PlanningConfig, RiskLevel, StockProjection } from '@/domain/types';
import { MIN_MEANINGFUL_DEMAND, PESSIMISTIC_Z } from './config';
import type { PairState } from './context';
import { addDays } from './dates';
import { pessimisticDemand, safetyStock } from './forecast';
import { simulateStock, type SimBatch } from './projection';
import { sum } from './stats';

/** Days of cover a facility should hold: the planning horizon or the supplier lead time, plus a review period. */
export function coverWindow(leadTimeDays: number, config: PlanningConfig): number {
  return Math.max(config.horizonDays, leadTimeDays) + config.reviewPeriodDays;
}

export interface NeedResult {
  /** Units required, within the cover window, to avoid any stockout and still hold safety stock. */
  readonly need: number;
  readonly safety: number;
  readonly window: number;
  readonly projection: StockProjection;
}

/**
 * How many more units a pair needs so that expected demand is met for the whole cover window
 * and safety stock remains at the end. `extraLots` lets callers include proposed transfers.
 */
export function computeNeed(
  state: PairState,
  config: PlanningConfig,
  extraLots: readonly SimBatch[] = [],
): NeedResult {
  const window = coverWindow(state.medicine.leadTimeDays, config);
  const demand = state.forecast.daily.slice(0, window);
  const projection = simulateStock([...state.lots, ...extraLots], demand);
  const safety = safetyStock(state.forecast.sigma, window, config.serviceLevelZ);
  const endStock = projection.endOfDayStock[window - 1] ?? 0;
  const need = projection.unmetDemand + Math.max(0, safety - endStock);
  return { need, safety, window, projection };
}

export function classify(
  stockoutDay: number | null,
  earliestStockoutDay: number | null,
  leadTimeDays: number,
  horizonDays: number,
): RiskLevel {
  if (stockoutDay !== null && stockoutDay <= leadTimeDays) return 'critical';
  if (stockoutDay !== null && stockoutDay <= horizonDays) return 'high';
  const watch = Math.max(horizonDays, leadTimeDays);
  if (earliestStockoutDay !== null && earliestStockoutDay <= watch) return 'medium';
  return 'low';
}

const LEVEL_WEIGHT: Record<RiskLevel, number> = { critical: 8, high: 4, medium: 2, low: 0.5 };

/** Assesses stockout risk for one pair from its forecast and in-date stock. */
export function assessStockRisk(state: PairState, asOf: string, config: PlanningConfig): StockRisk {
  const { forecast, medicine, lots } = state;
  const expected = simulateStock(lots, forecast.daily);
  const pessimistic = simulateStock(
    lots,
    pessimisticDemand(forecast.daily, forecast.sigma, PESSIMISTIC_Z),
  );

  const window = coverWindow(medicine.leadTimeDays, config);
  const simulationDays = forecast.daily.length;
  const level = classify(
    expected.stockoutDay,
    pessimistic.stockoutDay,
    medicine.leadTimeDays,
    config.horizonDays,
  );
  const usable = sum(lots.filter((l) => l.availableDay === 0).map((l) => l.quantity));
  const noDemand = forecast.meanDaily < MIN_MEANINGFUL_DEMAND;
  const urgencyDay = expected.stockoutDay ?? pessimistic.stockoutDay ?? simulationDays;

  return {
    facilityId: state.facility.id,
    medicineId: medicine.id,
    level,
    usableStock: usable,
    expiredStock: state.expiredStock,
    dailyDemand: forecast.meanDaily,
    daysOfCover: noDemand ? null : (expected.stockoutDay ?? simulationDays),
    stockoutDay: expected.stockoutDay,
    stockoutDate: expected.stockoutDay === null ? null : addDays(asOf, expected.stockoutDay),
    earliestStockoutDay: pessimistic.stockoutDay,
    safetyStock: safetyStock(forecast.sigma, window, config.serviceLevelZ),
    trendPerWeek: forecast.trendPerWeek,
    confidence: forecast.confidence,
    projection: expected.endOfDayStock.slice(0, Math.max(config.horizonDays, 7)),
    priority: (LEVEL_WEIGHT[level] * medicine.criticality) / (1 + urgencyDay),
  };
}
