import { describe, expect, it } from 'vitest';
import { buildScenario } from '@/data/simulated';
import { backtestDataset, backtestSeries } from '@/engine/backtest';

const ASOF = '2026-12-06';

describe('backtest engine', () => {
  it('returns zero windows when history is shorter than train + horizon', () => {
    const m = backtestSeries('A', 'X', [1, 2, 3], ASOF, 14);
    expect(m.windowsEvaluated).toBe(0);
    expect(m.mae).toBe(0);
  });

  it('scores a constant demand series with near-zero error and high p90 coverage', () => {
    const history = new Array<number>(70).fill(5);
    const m = backtestSeries('A', 'X', history, ASOF, 14, 7);
    expect(m.windowsEvaluated).toBeGreaterThanOrEqual(4);
    expect(m.mae).toBeLessThan(0.2);
    expect(m.rmse).toBeLessThan(0.2);
    expect(m.p90Coverage).toBe(1);
  });

  it('evaluates the simulated district network dataset across pairs', () => {
    const ds = buildScenario('network', ASOF);
    const report = backtestDataset(ds, 14);
    expect(report.pairsEvaluated).toBe(ds.consumption.length);
    expect(report.aggregate.windowsEvaluated).toBeGreaterThan(0);
    expect(report.aggregate.mae).toBeGreaterThan(0);
    expect(report.aggregate.smapePercent).toBeGreaterThan(0);
    expect(report.aggregate.p90Coverage).toBeGreaterThan(0.5);
    expect(report.aggregate.p90Coverage).toBeLessThanOrEqual(1);
  });

  it('handles datasets with no evaluable history cleanly', () => {
    const ds = { ...buildScenario('example', ASOF), consumption: [] };
    const report = backtestDataset(ds, 14);
    expect(report.pairsEvaluated).toBe(0);
    expect(report.perPair).toEqual([]);
  });
});
