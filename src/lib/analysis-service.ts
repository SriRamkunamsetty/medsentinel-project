import { buildScenario, type ScenarioId } from '@/data/simulated';
import type { AnalysisResult } from '@/domain/analysis';
import type { Dataset } from '@/domain/types';
import { analyze } from '@/engine/analyze';
import { todayUtc } from '@/engine/dates';
import type { AnalysisQuery } from './schemas';

export interface ScenarioAnalysis {
  readonly dataset: Dataset;
  readonly analysis: AnalysisResult;
}

const MAX_CACHE_ENTRIES = 32;
const cache = new Map<string, ScenarioAnalysis>();

/**
 * Runs (and memoises) the analysis for a built-in scenario. The result is a pure function of
 * (scenario, horizon, demand %, date), so identical requests reuse the work. The cache is
 * bounded and evicts the oldest entry first.
 */
export function analyseScenario(query: AnalysisQuery, asOf: string = todayUtc()): ScenarioAnalysis {
  const key = `${query.scenario}|${query.horizon}|${query.demand}|${asOf}`;
  const hit = cache.get(key);
  if (hit) return hit;

  const dataset = buildScenario(query.scenario as ScenarioId, asOf);
  const analysis = analyze(dataset, {
    horizonDays: query.horizon,
    demandMultiplier: query.demand / 100,
  });
  const entry = { dataset, analysis };

  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, entry);
  return entry;
}

export function clearAnalysisCache(): void {
  cache.clear();
}
