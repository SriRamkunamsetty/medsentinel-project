import { describe, expect, it } from 'vitest';
import {
  cumulativeDemand,
  forecastDemand,
  pessimisticDemand,
  safetyStock,
  scaleForecast,
  weekdayIndices,
} from '@/engine/forecast';
import { mean } from '@/engine/stats';

const ASOF = '2026-12-06';
const flat = (n: number, v: number) => new Array<number>(n).fill(v);

describe('forecastDemand', () => {
  it('returns zeros and low confidence with no history', () => {
    const f = forecastDemand('A', 'X', [], ASOF, 10);
    expect(f.daily).toEqual(flat(10, 0));
    expect(f.confidence).toBe('low');
  });

  it('uses a flat, low-confidence forecast for short history', () => {
    const f = forecastDemand('A', 'X', [2, 3, 2, 3, 2], ASOF, 5);
    expect(f.daily.every((d) => d === f.daily[0])).toBe(true);
    expect(f.confidence).toBe('low');
    expect(f.sigma).toBeGreaterThan(0);
  });

  it('forecasts a constant series as that constant with high confidence', () => {
    const f = forecastDemand('A', 'X', flat(90, 4), ASOF, 14);
    expect(mean(f.daily)).toBeCloseTo(4, 1);
    expect(f.sigma).toBeLessThan(0.5);
    expect(f.confidence).toBe('high');
    expect(Math.abs(f.trendPerWeek)).toBeLessThan(0.05);
  });

  it('detects a rising trend', () => {
    const rising = Array.from({ length: 60 }, (_, i) => 2 + i * 0.1);
    const f = forecastDemand('A', 'X', rising, ASOF, 14);
    // True slope is 0.7 units/week on a level near 8 (≈ 9%/week). Damping deliberately recovers
    // somewhat less than the full slope, but it must clearly see the rise and not overshoot.
    expect(f.trendPerWeek).toBeGreaterThan(0.04);
    expect(f.trendPerWeek).toBeLessThan(0.12);
    expect(f.daily[13] ?? 0).toBeGreaterThan(f.daily[0] ?? 0);
  });

  it('never produces negative demand and ignores bad values', () => {
    const f = forecastDemand(
      'A',
      'X',
      [...flat(30, 1), -5, Number.NaN, Infinity, ...flat(30, 1)],
      ASOF,
      14,
    );
    expect(f.daily.every((d) => d >= 0 && Number.isFinite(d))).toBe(true);
  });

  it('reproduces weekday seasonality', () => {
    // Mondays (weekday 1) are 3× busier. History is 70 days (10 whole weeks) ending the day before
    // asOf, so index i has weekday i % 7 when asOf is a Sunday (2026-12-06).
    const history = Array.from({ length: 70 }, (_, i) => (i % 7 === 1 ? 6 : 2));
    const f = forecastDemand('A', 'X', history, '2026-12-06', 14);
    // Day 0 = Sunday (quiet), day 1 = Monday (busy), day 8 = next Monday.
    expect(f.daily[1] ?? 0).toBeGreaterThan((f.daily[0] ?? 0) * 1.5);
    expect(f.daily[8] ?? 0).toBeGreaterThan((f.daily[7] ?? 0) * 1.5);
  });

  it('is deterministic', () => {
    const h = Array.from({ length: 60 }, (_, i) => 3 + (i % 5));
    expect(forecastDemand('A', 'X', h, ASOF, 20)).toEqual(forecastDemand('A', 'X', h, ASOF, 20));
  });
});

describe('weekdayIndices', () => {
  it('is flat for short history and averages to exactly 1', () => {
    expect(weekdayIndices(flat(10, 3), ASOF)).toEqual(flat(7, 1));
    const idx = weekdayIndices(
      Array.from({ length: 84 }, (_, i) => 1 + (i % 7)),
      ASOF,
    );
    expect(mean(idx)).toBeCloseTo(1, 9);
  });

  it('is flat when there is no demand', () => {
    expect(weekdayIndices(flat(60, 0), ASOF)).toEqual(flat(7, 1));
  });
});

describe('forecast helpers', () => {
  const base = forecastDemand('A', 'X', flat(60, 5), ASOF, 10);

  it('scales a forecast without mutating it', () => {
    const scaled = scaleForecast(base, 2);
    expect(scaled.meanDaily).toBeCloseTo(base.meanDaily * 2, 9);
    expect(scaleForecast(base, 1)).toBe(base);
    expect(base.daily[0]).toBeCloseTo(5, 0);
  });

  it('sums a window and clamps out-of-range indices', () => {
    expect(cumulativeDemand([1, 2, 3, 4], 1, 3)).toBe(5);
    expect(cumulativeDemand([1, 2, 3], -5, 99)).toBe(6);
  });

  it('pessimistic demand exceeds expected and its cumulative sum follows √t growth', () => {
    const daily = flat(10, 5);
    const p = pessimisticDemand(daily, 1, 1.28);
    expect(p.reduce((a, b) => a + b, 0)).toBeCloseTo(50 + 1.28 * Math.sqrt(10), 6);
    expect(p[0] ?? 0).toBeGreaterThan(5);
  });

  it('safety stock grows with variability and window and is never negative', () => {
    expect(safetyStock(2, 16, 1.65)).toBeCloseTo(13.2, 6);
    expect(safetyStock(0, 16, 1.65)).toBe(0);
    expect(safetyStock(2, -3, 1.65)).toBe(0);
  });
});
