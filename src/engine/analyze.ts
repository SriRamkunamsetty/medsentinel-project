import type { AnalysisResult, AnalysisSummary, ExpiryRisk } from '@/domain/analysis';
import type { Dataset, PlanningConfig } from '@/domain/types';
import { DEFAULT_CONFIG } from './config';
import { buildPairStates } from './context';
import { applyTransfersToExpiry, findExpiredBatches, findExpiryRisks } from './expiry';
import { explainRisk } from './explain';
import { planProcurement } from './procurement';
import { planRedistribution } from './redistribution';
import { assessStockRisk } from './risk';
import { roundTo, sum } from './stats';

export class ConfigError extends RangeError {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

function assertRange(name: string, value: number, min: number, max: number): void {
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new ConfigError(`${name} must be between ${min} and ${max} (got ${value})`);
  }
}

export function resolveConfig(overrides: Partial<PlanningConfig> = {}): PlanningConfig {
  const config = { ...DEFAULT_CONFIG, ...overrides };
  assertRange('horizonDays', config.horizonDays, 1, 60);
  assertRange('demandMultiplier', config.demandMultiplier, 0.1, 5);
  assertRange('serviceLevelZ', config.serviceLevelZ, 0, 4);
  assertRange('reviewPeriodDays', config.reviewPeriodDays, 0, 60);
  assertRange('minShelfLifeOnArrivalDays', config.minShelfLifeOnArrivalDays, 0, 365);
  assertRange('maxTransferKm', config.maxTransferKm, 1, 1000);
  assertRange('roadFactor', config.roadFactor, 1, 3);
  assertRange('kmPerDay', config.kmPerDay, 10, 2000);
  assertRange('vehicleCapacityUnits', config.vehicleCapacityUnits, 1, 1_000_000);
  return config;
}

const rupees = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;

function summarise(
  risks: AnalysisResult['risks'],
  expiry: readonly ExpiryRisk[],
  proposals: AnalysisResult['proposals'],
  procurement: AnalysisResult['procurement'],
): AnalysisSummary {
  const criticalCount = risks.filter((r) => r.level === 'critical').length;
  const highCount = risks.filter((r) => r.level === 'high').length;
  const atRiskPairs = risks.filter((r) => r.level !== 'low').length;
  const unitsRedistributed = sum(proposals.map((p) => p.quantity));
  const wastageValueAtRisk = roundTo(
    sum(expiry.filter((e) => e.action !== 'remove_expired').map((e) => e.valueAtRisk)),
    2,
  );
  const wastageValueAvoided = roundTo(sum(proposals.map((p) => p.wastageAvoidedValue)), 2);
  const procurementCost = roundTo(sum(procurement.map((p) => p.estimatedCost)), 2);

  const headline =
    atRiskPairs === 0
      ? 'No shortages are forecast in the planning window.'
      : `${atRiskPairs} shortage risk(s) found (${criticalCount} critical). ` +
        (proposals.length > 0
          ? `${proposals.length} transfer(s) move ${unitsRedistributed} units and avoid about ${rupees(wastageValueAvoided)} of expiry wastage.`
          : 'No safe transfer is available; see procurement.');

  return {
    criticalCount,
    highCount,
    atRiskPairs,
    totalPairs: risks.length,
    proposalCount: proposals.length,
    unitsRedistributed,
    wastageValueAtRisk,
    wastageValueAvoided,
    procurementCost,
    headline,
  };
}

/**
 * Runs the full intelligence pipeline for a dataset.
 * Pure and deterministic: the same input always yields the same output.
 */
export function analyze(dataset: Dataset, overrides: Partial<PlanningConfig> = {}): AnalysisResult {
  const config = resolveConfig(overrides);
  const states = buildPairStates(dataset, config);

  const risks = new Map(
    [...states].map(([key, s]) => [key, assessStockRisk(s, dataset.asOf, config)] as const),
  );
  const { proposals, inboundByPair } = planRedistribution(states, risks, dataset.asOf, config);
  const procurement = planProcurement(states, risks, inboundByPair, dataset.asOf, config);

  const expiryBefore = [...states.values()].flatMap((s) => findExpiryRisks(s, config));
  const expiry = [
    ...applyTransfersToExpiry(expiryBefore, proposals),
    ...findExpiredBatches(dataset),
  ].sort((a, b) => b.valueAtRisk - a.valueAtRisk || a.batchId.localeCompare(b.batchId));

  const sortedRisks = [...risks.values()].sort(
    (a, b) =>
      b.priority - a.priority ||
      a.facilityId.localeCompare(b.facilityId) ||
      a.medicineId.localeCompare(b.medicineId),
  );

  const explanations = sortedRisks
    .filter((r) => r.level !== 'low')
    .flatMap((r) => {
      const state = states.get(`${r.facilityId}|${r.medicineId}`);
      return state ? [explainRisk(r, state, dataset, proposals, procurement, config)] : [];
    });

  return {
    asOf: dataset.asOf,
    config,
    summary: summarise(sortedRisks, expiry, proposals, procurement),
    risks: sortedRisks,
    expiry,
    proposals,
    procurement,
    explanations,
  };
}
