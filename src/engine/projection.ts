import type { BatchOutcome, ISODate, StockProjection } from '@/domain/types';

/** A lot of stock as seen by the simulator, with dates expressed as day offsets from `asOf`. */
export interface SimBatch {
  readonly id: string;
  readonly quantity: number;
  /** Day the stock becomes available (0 = already on hand). */
  readonly availableDay: number;
  /** Last usable day (inclusive). */
  readonly expiryDay: number;
  readonly expiryDate: ISODate;
}

const EPS = 1e-9;

/**
 * Day-by-day stock simulation using FEFO (first-expired, first-out) dispensing.
 *
 * Order of events each day: expired lots drop out, scheduled arrivals land, then demand is
 * served from the soonest-expiring usable lot. Demand that cannot be served is `unmetDemand`.
 *
 * Complexity: O(days × lots). Lots are pre-sorted once, and typical lots-per-pair is < 10.
 */
export function simulateStock(
  lots: readonly SimBatch[],
  demand: readonly number[],
): StockProjection {
  const ordered = [...lots].sort(
    (a, b) => a.expiryDay - b.expiryDay || a.availableDay - b.availableDay,
  );
  const remaining = ordered.map((l) => Math.max(0, l.quantity));
  const consumed = ordered.map(() => 0);
  const unusedAtExpiry = ordered.map(() => 0);
  const expirySettled = ordered.map(() => false);

  const endOfDayStock: number[] = [];
  let stockoutDay: number | null = null;
  let unmetDemand = 0;

  for (let day = 0; day < demand.length; day++) {
    let need = Math.max(0, demand[day] ?? 0);

    for (let i = 0; i < ordered.length && need > EPS; i++) {
      const lot = ordered[i];
      const left = remaining[i] ?? 0;
      if (!lot || left <= EPS || lot.availableDay > day || lot.expiryDay < day) continue;
      const take = Math.min(left, need);
      remaining[i] = left - take;
      consumed[i] = (consumed[i] ?? 0) + take;
      need -= take;
    }

    if (need > EPS) {
      unmetDemand += need;
      if (stockoutDay === null) stockoutDay = day;
    }

    let stock = 0;
    for (let i = 0; i < ordered.length; i++) {
      const lot = ordered[i];
      if (!lot) continue;
      if (lot.expiryDay === day && !expirySettled[i]) {
        unusedAtExpiry[i] = remaining[i] ?? 0;
        expirySettled[i] = true;
      }
      if (lot.availableDay <= day && lot.expiryDay > day) stock += remaining[i] ?? 0;
    }
    endOfDayStock.push(stock);
  }

  const batches: BatchOutcome[] = ordered.map((lot, i) => ({
    batchId: lot.id,
    expiryDate: lot.expiryDate,
    daysToExpiry: lot.expiryDay,
    initialQuantity: lot.quantity,
    consumed: consumed[i] ?? 0,
    unusedAtExpiry: unusedAtExpiry[i] ?? 0,
  }));

  return { endOfDayStock, stockoutDay, unmetDemand, batches };
}

/** Total units that will be wasted through expiry according to a projection. */
export function totalWaste(projection: StockProjection): number {
  let total = 0;
  for (const b of projection.batches) total += b.unusedAtExpiry;
  return total;
}
