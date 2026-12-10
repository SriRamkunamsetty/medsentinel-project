import type { Dataset, ISODate } from '@/domain/types';
import { PESSIMISTIC_Z } from './config';
import { addDays } from './dates';
import { forecastDemand, pessimisticDemand } from './forecast';
import { mean, roundTo, sum } from './stats';

export interface BacktestMetrics {
  readonly windowsEvaluated: number;
  readonly mae: number;
  readonly rmse: number;
  readonly smapePercent: number;
  readonly bias: number;
  /** Share of evaluation windows where actual cumulative demand stayed below the 90th percentile forecast. */
  readonly p90Coverage: number;
}

export interface DatasetBacktestReport {
  readonly horizonDays: number;
  readonly pairsEvaluated: number;
  readonly aggregate: BacktestMetrics;
  readonly perPair: readonly (BacktestMetrics & {
    readonly facilityId: string;
    readonly medicineId: string;
  })[];
}

const MIN_HISTORY_FOR_BACKTEST = 28;

/**
 * Rolling-origin backtest over one historical daily consumption series.
 * At each cutoff `t`, forecasts `horizonDays` ahead using only `[0, t)` and scores against `[t, t + horizonDays)`.
 */
export function backtestSeries(
  facilityId: string,
  medicineId: string,
  history: readonly number[],
  asOf: ISODate,
  horizonDays = 14,
  stepDays = 7,
): BacktestMetrics {
  if (history.length < MIN_HISTORY_FOR_BACKTEST + horizonDays || horizonDays < 1) {
    return {
      windowsEvaluated: 0,
      mae: 0,
      rmse: 0,
      smapePercent: 0,
      bias: 0,
      p90Coverage: 0,
    };
  }

  const absErrors: number[] = [];
  const sqErrors: number[] = [];
  const signedErrors: number[] = [];
  const smapes: number[] = [];
  let p90Hits = 0;
  let windowsEvaluated = 0;

  for (
    let cutoff = MIN_HISTORY_FOR_BACKTEST;
    cutoff + horizonDays <= history.length;
    cutoff += Math.max(1, stepDays)
  ) {
    const train = history.slice(0, cutoff);
    const actual = history.slice(cutoff, cutoff + horizonDays);
    const cutoffDate = addDays(asOf, cutoff - history.length);
    const fc = forecastDemand(facilityId, medicineId, train, cutoffDate, horizonDays);
    const p90 = pessimisticDemand(fc.daily, fc.sigma, PESSIMISTIC_Z);

    for (let i = 0; i < horizonDays; i++) {
      const pred = fc.daily[i] ?? 0;
      const act = actual[i] ?? 0;
      const err = pred - act;
      absErrors.push(Math.abs(err));
      sqErrors.push(err * err);
      signedErrors.push(err);
      const denom = Math.abs(pred) + Math.abs(act);
      smapes.push(denom > 0 ? (200 * Math.abs(err)) / denom : 0);
    }

    if (sum(actual) <= sum(p90) + 1e-6) {
      p90Hits += 1;
    }
    windowsEvaluated += 1;
  }

  return {
    windowsEvaluated,
    mae: roundTo(mean(absErrors), 3),
    rmse: roundTo(Math.sqrt(mean(sqErrors)), 3),
    smapePercent: roundTo(mean(smapes), 2),
    bias: roundTo(mean(signedErrors), 3),
    p90Coverage: windowsEvaluated > 0 ? roundTo(p90Hits / windowsEvaluated, 3) : 0,
  };
}

/** Runs rolling-origin backtesting across every series in a dataset. */
export function backtestDataset(dataset: Dataset, horizonDays = 14): DatasetBacktestReport {
  const perPair = dataset.consumption
    .map((c) => ({
      facilityId: c.facilityId,
      medicineId: c.medicineId,
      ...backtestSeries(c.facilityId, c.medicineId, c.daily, dataset.asOf, horizonDays),
    }))
    .filter((r) => r.windowsEvaluated > 0);

  if (perPair.length === 0) {
    return {
      horizonDays,
      pairsEvaluated: 0,
      aggregate: {
        windowsEvaluated: 0,
        mae: 0,
        rmse: 0,
        smapePercent: 0,
        bias: 0,
        p90Coverage: 0,
      },
      perPair: [],
    };
  }

  return {
    horizonDays,
    pairsEvaluated: perPair.length,
    aggregate: {
      windowsEvaluated: sum(perPair.map((p) => p.windowsEvaluated)),
      mae: roundTo(mean(perPair.map((p) => p.mae)), 3),
      rmse: roundTo(mean(perPair.map((p) => p.rmse)), 3),
      smapePercent: roundTo(mean(perPair.map((p) => p.smapePercent)), 2),
      bias: roundTo(mean(perPair.map((p) => p.bias)), 3),
      p90Coverage: roundTo(mean(perPair.map((p) => p.p90Coverage)), 3),
    },
    perPair,
  };
}
