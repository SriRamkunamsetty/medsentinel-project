import { describe, expect, it } from 'vitest';
import {
  addDays,
  daysBetween,
  isValidIsoDate,
  todayUtc,
  toDayNumber,
  weekday,
} from '@/engine/dates';
import { ceilToMultiple, clamp, fnv1a, mean, roundTo, stdDev, sum } from '@/engine/stats';
import { haversineKm } from '@/engine/geo';

describe('dates', () => {
  it('computes day differences across month, leap-year and year boundaries', () => {
    expect(daysBetween('2026-12-06', '2026-12-10')).toBe(4);
    expect(daysBetween('2028-02-28', '2028-03-01')).toBe(2);
    expect(daysBetween('2026-12-31', '2027-01-01')).toBe(1);
    expect(daysBetween('2026-12-10', '2026-12-06')).toBe(-4);
  });

  it('adds days and round-trips', () => {
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
    expect(addDays(addDays('2026-03-01', -90), 90)).toBe('2026-03-01');
  });

  it('rejects malformed and impossible dates', () => {
    for (const bad of ['2026-13-01', '2026-02-30', '26-01-01', 'tomorrow', '', '2026-1-1']) {
      expect(isValidIsoDate(bad)).toBe(false);
    }
    expect(() => toDayNumber('nope')).toThrow(RangeError);
    expect(isValidIsoDate('2028-02-29')).toBe(true);
  });

  it('knows the weekday', () => {
    expect(weekday('2026-12-06')).toBe(0); // Sunday
    expect(weekday('2026-12-07')).toBe(1);
  });

  it('formats today in UTC', () => {
    expect(todayUtc(new Date('2026-12-06T23:59:59Z'))).toBe('2026-12-06');
  });
});

describe('stats', () => {
  it('handles empty and tiny inputs', () => {
    expect(mean([])).toBe(0);
    expect(stdDev([5])).toBe(0);
    expect(sum([])).toBe(0);
  });

  it('computes sample standard deviation', () => {
    expect(stdDev([2, 4, 4, 4, 5, 5, 7, 9])).toBeCloseTo(2.138, 3);
  });

  it('clamps, rounds and rounds up to pack sizes', () => {
    expect(clamp(5, 0, 3)).toBe(3);
    expect(clamp(-1, 0, 3)).toBe(0);
    expect(roundTo(1.2345, 2)).toBe(1.23);
    expect(ceilToMultiple(11, 10)).toBe(20);
    expect(ceilToMultiple(10, 10)).toBe(10);
    expect(ceilToMultiple(0, 10)).toBe(0);
    expect(ceilToMultiple(-5, 10)).toBe(0);
  });

  it('hashes deterministically', () => {
    expect(fnv1a('abc')).toBe(fnv1a('abc'));
    expect(fnv1a('abc')).not.toBe(fnv1a('abd'));
    expect(fnv1a('abc')).toHaveLength(8);
  });
});

describe('geo', () => {
  it('is zero for identical points and symmetric', () => {
    const a = { lat: 15.5, lng: 80 };
    const b = { lat: 16.5, lng: 81 };
    expect(haversineKm(a, a)).toBe(0);
    expect(haversineKm(a, b)).toBeCloseTo(haversineKm(b, a), 9);
  });

  it('matches a known distance (one degree of latitude ≈ 111 km)', () => {
    expect(haversineKm({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })).toBeCloseTo(111.19, 1);
  });
});
