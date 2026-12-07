import type { Dataset, DemandForecast, Facility, Medicine, PlanningConfig } from '@/domain/types';
import { SIMULATION_DAYS } from './config';
import { daysBetween } from './dates';
import { forecastDemand, scaleForecast } from './forecast';
import type { SimBatch } from './projection';

export const pairKey = (facilityId: string, medicineId: string): string =>
  `${facilityId}|${medicineId}`;

/** Everything the engine needs to know about one medicine at one facility. */
export interface PairState {
  readonly facility: Facility;
  readonly medicine: Medicine;
  readonly forecast: DemandForecast;
  /** In-date stock and scheduled arrivals. Expired lots are excluded. */
  readonly lots: readonly SimBatch[];
  readonly expiredStock: number;
}

export class DatasetIndexError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DatasetIndexError';
  }
}

/**
 * Joins the raw dataset into one `PairState` per (facility, medicine) and forecasts demand.
 * Runs in O(F·M·(history + simulation horizon)); each series is read exactly once.
 */
export function buildPairStates(
  dataset: Dataset,
  config: PlanningConfig,
): ReadonlyMap<string, PairState> {
  const facilities = new Map(dataset.facilities.map((f) => [f.id, f] as const));
  const medicines = new Map(dataset.medicines.map((m) => [m.id, m] as const));
  const simulationDays = Math.max(
    SIMULATION_DAYS,
    ...dataset.medicines.map((m) => m.leadTimeDays + config.horizonDays + config.reviewPeriodDays),
  );

  const lotsByPair = new Map<string, SimBatch[]>();
  const expiredByPair = new Map<string, number>();
  const batchIds = new Set<string>();
  const push = (key: string, lot: SimBatch) => {
    const list = lotsByPair.get(key);
    if (list) list.push(lot);
    else lotsByPair.set(key, [lot]);
  };

  for (const b of dataset.batches) {
    if (batchIds.has(b.id)) throw new DatasetIndexError(`Duplicate batch id: ${b.id}`);
    batchIds.add(b.id);

    const key = pairKey(b.facilityId, b.medicineId);
    const expiryDay = daysBetween(dataset.asOf, b.expiryDate);
    if (expiryDay < 0) {
      expiredByPair.set(key, (expiredByPair.get(key) ?? 0) + b.quantity);
      continue;
    }
    push(key, {
      id: b.id,
      quantity: b.quantity,
      availableDay: 0,
      expiryDay,
      expiryDate: b.expiryDate,
    });
  }

  let inboundSequence = 0;
  const usedLotIds = new Set(batchIds);
  inboundLoop: for (const s of dataset.inbound) {
    const expiryDay = daysBetween(dataset.asOf, s.expiryDate);
    const arrival = Math.max(0, daysBetween(dataset.asOf, s.arrivalDate));
    if (expiryDay < arrival) continue inboundLoop;
    let id: string;
    do {
      id = `INB-${s.facilityId}-${s.medicineId}-${s.arrivalDate}-${inboundSequence++}`;
    } while (usedLotIds.has(id));
    usedLotIds.add(id);
    push(pairKey(s.facilityId, s.medicineId), {
      id,
      quantity: s.quantity,
      availableDay: arrival,
      expiryDay,
      expiryDate: s.expiryDate,
    });
  }

  const series = new Map(
    dataset.consumption.map((c) => [pairKey(c.facilityId, c.medicineId), c] as const),
  );
  if (series.size !== dataset.consumption.length) {
    throw new DatasetIndexError('Duplicate consumption series for facility-medicine pair');
  }
  const keys = new Set<string>([...series.keys(), ...lotsByPair.keys(), ...expiredByPair.keys()]);

  const result = new Map<string, PairState>();
  for (const key of [...keys].sort()) {
    const [facilityId = '', medicineId = ''] = key.split('|');
    const facility = facilities.get(facilityId);
    const medicine = medicines.get(medicineId);
    if (!facility || !medicine) {
      throw new DatasetIndexError(`Unknown facility or medicine reference: ${key}`);
    }
    const history = series.get(key)?.daily ?? [];
    const forecast = scaleForecast(
      forecastDemand(facilityId, medicineId, history, dataset.asOf, simulationDays),
      config.demandMultiplier,
    );
    result.set(key, {
      facility,
      medicine,
      forecast,
      lots: lotsByPair.get(key) ?? [],
      expiredStock: expiredByPair.get(key) ?? 0,
    });
  }
  return result;
}
