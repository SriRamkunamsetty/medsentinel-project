import type { Confidence, ISODate, PlanningConfig, RiskLevel } from './types';

/** Stockout outlook for one medicine at one facility. */
export interface StockRisk {
  readonly facilityId: string;
  readonly medicineId: string;
  readonly level: RiskLevel;
  /** Units that are in date today (expired batches are excluded). */
  readonly usableStock: number;
  readonly expiredStock: number;
  readonly dailyDemand: number;
  /** `null` when demand is effectively zero. */
  readonly daysOfCover: number | null;
  /** Expected stockout, as days from `asOf`; `null` if none inside the simulated window. */
  readonly stockoutDay: number | null;
  readonly stockoutDate: ISODate | null;
  /** Earliest plausible stockout (90th percentile demand). */
  readonly earliestStockoutDay: number | null;
  readonly safetyStock: number;
  readonly trendPerWeek: number;
  readonly confidence: Confidence;
  /** End-of-day stock for the planning window, for sparklines. */
  readonly projection: readonly number[];
  /** Sort key: higher = act sooner. */
  readonly priority: number;
}

export type ExpiryAction =
  'redistribute' | 'prioritise_dispensing' | 'return_or_donate' | 'remove_expired' | 'monitor';

export interface ExpiryRisk {
  readonly facilityId: string;
  readonly medicineId: string;
  readonly batchId: string;
  readonly expiryDate: ISODate;
  readonly daysToExpiry: number;
  readonly quantity: number;
  /** Units forecast to still be on the shelf when the batch expires. */
  readonly projectedUnused: number;
  readonly valueAtRisk: number;
  readonly action: ExpiryAction;
  readonly recommendation: string;
}

export interface TransferCheck {
  readonly id: string;
  readonly label: string;
  readonly passed: boolean;
  readonly detail: string;
}

export interface TransferAllocation {
  readonly batchId: string;
  readonly quantity: number;
  readonly expiryDate: ISODate;
}

export type ProposalStatus = 'pending_approval';

export interface TransferProposal {
  readonly id: string;
  readonly medicineId: string;
  readonly fromFacilityId: string;
  readonly toFacilityId: string;
  readonly quantity: number;
  readonly allocations: readonly TransferAllocation[];
  readonly distanceKm: number;
  readonly etaDays: number;
  readonly recipientCoverBeforeDays: number | null;
  readonly recipientCoverAfterDays: number | null;
  readonly donorCoverAfterDays: number | null;
  readonly wastageAvoidedUnits: number;
  readonly wastageAvoidedValue: number;
  readonly checks: readonly TransferCheck[];
  readonly rationale: string;
  readonly status: ProposalStatus;
}

export interface ProcurementLine {
  readonly facilityId: string;
  readonly medicineId: string;
  readonly quantity: number;
  readonly estimatedCost: number;
  /** Latest date the order can be placed for stock to arrive when needed. */
  readonly orderByDate: ISODate;
  readonly urgency: 'expedite' | 'order_now' | 'plan';
  /** Units expected to be short before the order can possibly arrive. */
  readonly gapUnitsBeforeArrival: number;
  readonly reason: string;
}

export interface Explanation {
  readonly facilityId: string;
  readonly medicineId: string;
  readonly level: RiskLevel;
  readonly headline: string;
  readonly reasons: readonly string[];
  readonly affectedFacilityIds: readonly string[];
  readonly actions: readonly string[];
  readonly confidence: Confidence;
  readonly confidenceBasis: string;
}

export interface AnalysisSummary {
  readonly criticalCount: number;
  readonly highCount: number;
  readonly atRiskPairs: number;
  readonly totalPairs: number;
  readonly proposalCount: number;
  readonly unitsRedistributed: number;
  readonly wastageValueAtRisk: number;
  readonly wastageValueAvoided: number;
  readonly procurementCost: number;
  readonly headline: string;
}

export interface AnalysisResult {
  readonly asOf: ISODate;
  readonly config: PlanningConfig;
  readonly summary: AnalysisSummary;
  readonly risks: readonly StockRisk[];
  readonly expiry: readonly ExpiryRisk[];
  readonly proposals: readonly TransferProposal[];
  readonly procurement: readonly ProcurementLine[];
  readonly explanations: readonly Explanation[];
}
