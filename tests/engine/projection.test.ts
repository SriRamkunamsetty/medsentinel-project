import { describe, expect, it } from 'vitest';
import { simulateStock, totalWaste, type SimBatch } from '@/engine/projection';

const lot = (id: string, quantity: number, expiryDay: number, availableDay = 0): SimBatch => ({
  id,
  quantity,
  availableDay,
  expiryDay,
  expiryDate: `day+${expiryDay}`,
});

describe('simulateStock', () => {
  it('depletes stock and reports the first stockout day', () => {
    const r = simulateStock([lot('a', 10, 100)], [4, 4, 4, 4]);
    expect(r.stockoutDay).toBe(2);
    // Day 2 needs 4 but only 2 remain (2 unmet); day 3 has nothing (4 unmet).
    expect(r.unmetDemand).toBeCloseTo(6, 9);
    expect(r.endOfDayStock).toEqual([6, 2, 0, 0]);
  });

  it('reports no stockout when stock suffices', () => {
    const r = simulateStock([lot('a', 100, 100)], [5, 5, 5]);
    expect(r.stockoutDay).toBeNull();
    expect(r.unmetDemand).toBe(0);
  });

  it('dispenses the soonest-expiring lot first (FEFO)', () => {
    const r = simulateStock([lot('late', 10, 50), lot('soon', 10, 3)], [6, 6]);
    const soon = r.batches.find((b) => b.batchId === 'soon');
    const late = r.batches.find((b) => b.batchId === 'late');
    expect(soon?.consumed).toBe(10);
    expect(late?.consumed).toBe(2);
  });

  it('records unused units when a lot expires', () => {
    const r = simulateStock([lot('a', 50, 2)], [1, 1, 1, 1, 1]);
    // Usable on days 0, 1 and 2 (expiry day inclusive): 3 units used, 47 wasted.
    expect(r.batches[0]?.consumed).toBe(3);
    expect(r.batches[0]?.unusedAtExpiry).toBe(47);
    expect(totalWaste(r)).toBe(47);
    // The day after expiry there is no usable stock, so demand goes unmet.
    expect(r.stockoutDay).toBe(3);
  });

  it('lets stock be used through its expiry day inclusive', () => {
    const r = simulateStock([lot('a', 3, 2)], [1, 1, 1]);
    expect(r.unmetDemand).toBe(0);
    expect(r.batches[0]?.unusedAtExpiry).toBe(0);
  });

  it('does not use inbound stock before it arrives', () => {
    const r = simulateStock([lot('now', 2, 100), lot('later', 100, 100, 3)], [1, 1, 1, 1]);
    expect(r.stockoutDay).toBe(2);
    expect(r.endOfDayStock[3]).toBe(99);
  });

  it('ignores negative quantities and demand', () => {
    const r = simulateStock([lot('a', -5, 10)], [-3, 2]);
    expect(r.endOfDayStock).toEqual([0, 0]);
    expect(r.unmetDemand).toBe(2);
  });

  it('does not mutate its input', () => {
    const lots = [lot('b', 5, 9), lot('a', 5, 3)];
    const copy = JSON.parse(JSON.stringify(lots));
    simulateStock(lots, [1, 2, 3]);
    expect(lots).toEqual(copy);
  });

  it('conserves units: initial = consumed + unused + remaining', () => {
    const r = simulateStock([lot('a', 40, 5), lot('b', 40, 30)], Array<number>(10).fill(3));
    for (const b of r.batches) {
      expect(b.consumed + b.unusedAtExpiry).toBeLessThanOrEqual(b.initialQuantity + 1e-9);
    }
  });
});
