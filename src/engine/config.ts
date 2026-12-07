import type { PlanningConfig } from '@/domain/types';

export const DEFAULT_CONFIG: PlanningConfig = {
  horizonDays: 14,
  demandMultiplier: 1,
  serviceLevelZ: 1.65,
  reviewPeriodDays: 7,
  minShelfLifeOnArrivalDays: 21,
  maxTransferKm: 150,
  roadFactor: 1.3,
  kmPerDay: 280,
  vehicleCapacityUnits: 2000,
};

/** Minimum simulation horizon; the analysis extends it to cover procurement planning windows. */
export const SIMULATION_DAYS = 120;

/** z-score for the 90th percentile, used for the pessimistic "earliest stockout" scenario. */
export const PESSIMISTIC_Z = 1.2816;

/** Demand below this many units/day is treated as "no demand" (avoids divide-by-zero). */
export const MIN_MEANINGFUL_DEMAND = 0.05;
