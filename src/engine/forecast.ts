import type { Confidence, DemandForecast, ISODate } from '@/domain/types';
import { addDays, weekday } from './dates';
import { clamp, mean, stdDev, sum } from './stats';

/**
 * Damped Holt smoothing constants (level, trend, damping).
 * With damping φ, a steady slope is recovered at β / (1 − (1 − β)φ) of its true value
 * (≈ 0.73 here). The residual under-estimate is deliberate: demand surges rarely persist, so
 * the forecast leans towards mean reversion rather than runaway extrapolation.
 */
const ALPHA = 0.3;
const BETA = 0.12;
const PHI = 0.95;

const MIN_DAYS_FOR_SEASONALITY = 28;
const MIN_DAYS_FOR_TREND = 14;

/**
 * Day-of-week multipliers (index 0 = Sunday) with shrinkage towards 1 when history is short.
 * The result always averages to exactly 1 so seasonality never inflates total demand.
 */
export function weekdayIndices(history: readonly number[], asOf: ISODate): number[] {
  const flat = new Array<number>(7).fill(1);
  if (history.length < MIN_DAYS_FOR_SEASONALITY) return flat;

  const overall = mean(history);
  if (overall <= 0) return flat;

  const sums = new Array<number>(7).fill(0);
  const counts = new Array<number>(7).fill(0);
  history.forEach((value, i) => {
    const w = weekday(addDays(asOf, i - history.length));
    sums[w] = (sums[w] ?? 0) + value;
    counts[w] = (counts[w] ?? 0) + 1;
  });

  const weeks = Math.floor(history.length / 7);
  const shrink = weeks / (weeks + 2);
  const raw = sums.map((s, w) => {
    const c = counts[w] ?? 0;
    const ratio = c === 0 ? 1 : s / c / overall;
    return clamp(1 + (ratio - 1) * shrink, 0.4, 2);
  });
  const avg = mean(raw);
  return raw.map((r) => r / avg);
}

function confidenceFor(historyDays: number, sigma: number, meanDaily: number): Confidence {
  if (meanDaily <= 0) return 'low';
  const cv = sigma / meanDaily;
  if (historyDays >= 56 && cv <= 0.6) return 'high';
  if (historyDays >= 28 && cv <= 1) return 'medium';
  return 'low';
}

/**
 * Forecasts daily demand for `horizonDays` starting at `asOf`.
 *
 * Method: de-seasonalise by weekday, fit damped-trend Holt smoothing, re-apply seasonality.
 * Uncertainty (`sigma`) is the standard deviation of the model's own one-step-ahead errors,
 * so noisy series automatically receive larger safety stock.
 *
 * `history` ends the day before `asOf`. Complexity: O(history + horizon).
 */
export function forecastDemand(
  facilityId: string,
  medicineId: string,
  history: readonly number[],
  asOf: ISODate,
  horizonDays: number,
): DemandForecast {
  const clean = history.map((v) => (Number.isFinite(v) && v > 0 ? v : 0));
  const n = clean.length;

  if (n === 0) {
    return {
      facilityId,
      medicineId,
      daily: new Array<number>(horizonDays).fill(0),
      sigma: 0,
      meanDaily: 0,
      trendPerWeek: 0,
      historyDays: 0,
      confidence: 'low',
    };
  }

  const idx = weekdayIndices(clean, asOf);
  const seasonAt = (i: number) => idx[weekday(addDays(asOf, i - n))] ?? 1;
  const deseasonalised = clean.map((v, i) => v / seasonAt(i));

  // Short history: flat forecast with deliberately wide uncertainty.
  if (n < MIN_DAYS_FOR_TREND) {
    const level = mean(clean);
    const sigma = Math.max(stdDev(clean), level * 0.5);
    return {
      facilityId,
      medicineId,
      daily: new Array<number>(horizonDays).fill(level),
      sigma,
      meanDaily: level,
      trendPerWeek: 0,
      historyDays: n,
      confidence: 'low',
    };
  }

  const firstWeek = mean(deseasonalised.slice(0, 7));
  const secondWeek = mean(deseasonalised.slice(7, 14));
  let level = firstWeek;
  let trend = (secondWeek - firstWeek) / 7;

  const errors: number[] = [];
  for (let t = 0; t < n; t++) {
    const y = deseasonalised[t] ?? 0;
    const predicted = level + PHI * trend;
    if (t >= 7) errors.push((y - predicted) * seasonAt(t));
    const newLevel = ALPHA * y + (1 - ALPHA) * predicted;
    trend = BETA * (newLevel - level) + (1 - BETA) * PHI * trend;
    level = newLevel;
  }

  const daily: number[] = [];
  let dampedSum = 0;
  let phiPow = 1;
  for (let h = 1; h <= horizonDays; h++) {
    phiPow *= PHI;
    dampedSum += phiPow;
    const base = Math.max(0, level + trend * dampedSum);
    daily.push(base * (idx[weekday(addDays(asOf, h - 1))] ?? 1));
  }

  let weeklyDamped = 0;
  let p = 1;
  for (let i = 1; i <= 7; i++) {
    p *= PHI;
    weeklyDamped += p;
  }
  const trendPerWeek = level > 0.05 ? clamp((trend * weeklyDamped) / level, -0.9, 3) : 0;

  const sigma = stdDev(errors);
  const meanDaily = mean(daily.slice(0, Math.min(14, daily.length)));

  return {
    facilityId,
    medicineId,
    daily,
    sigma,
    meanDaily,
    trendPerWeek,
    historyDays: n,
    confidence: confidenceFor(n, sigma, meanDaily),
  };
}

/** Applies a what-if demand multiplier to a forecast without mutating it. */
export function scaleForecast(forecast: DemandForecast, multiplier: number): DemandForecast {
  if (multiplier === 1) return forecast;
  return {
    ...forecast,
    daily: forecast.daily.map((d) => d * multiplier),
    sigma: forecast.sigma * multiplier,
    meanDaily: forecast.meanDaily * multiplier,
  };
}

/** Total expected demand over day offsets [from, to). */
export function cumulativeDemand(daily: readonly number[], from: number, to: number): number {
  return sum(daily.slice(Math.max(0, from), Math.max(0, to)));
}

/**
 * Converts per-day expected demand into a pessimistic series whose cumulative total tracks the
 * `z`-quantile of cumulative demand (uncertainty grows with √days, not linearly).
 */
export function pessimisticDemand(daily: readonly number[], sigma: number, z: number): number[] {
  const out: number[] = [];
  let cumulative = 0;
  let previousP = 0;
  daily.forEach((d, i) => {
    cumulative += d;
    const quantile = cumulative + z * sigma * Math.sqrt(i + 1);
    out.push(Math.max(0, quantile - previousP));
    previousP = quantile;
  });
  return out;
}

/** Safety stock for a window of `days` at the configured service level. */
export function safetyStock(sigma: number, days: number, z: number): number {
  return z * sigma * Math.sqrt(Math.max(0, days));
}
