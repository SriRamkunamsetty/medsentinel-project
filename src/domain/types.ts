/**
 * Core domain model for the medicine supply intelligence platform.
 *
 * Conventions
 * - Dates are ISO calendar dates (`YYYY-MM-DD`) interpreted in UTC. Internally the engine works
 *   with integer "day offsets" from the dataset's `asOf` date, which removes time-zone and
 *   daylight-saving bugs entirely.
 * - A batch is usable through its expiry date and unusable on the following day.
 * - Quantities are whole dispensing units (packs/strips/vials).
 */

export type ISODate = string;

export type FacilityTier =
  'district_hospital' | 'community_health_centre' | 'primary_health_centre';

export interface Facility {
  readonly id: string;
  readonly name: string;
  readonly tier: FacilityTier;
  readonly location: { readonly lat: number; readonly lng: number };
  /** Can the facility store and receive cold-chain medicines safely? */
  readonly hasColdChain: boolean;
}

export type Criticality = 1 | 2 | 3;

export interface Medicine {
  readonly id: string;
  readonly name: string;
  readonly unit: string;
  /** 3 = life-saving / essential, 1 = routine. Drives prioritisation. */
  readonly criticality: Criticality;
  readonly requiresColdChain: boolean;
  /** Unit cost in INR. */
  readonly unitCost: number;
  /** Orders are rounded up to a multiple of this size. */
  readonly packSize: number;
  /** Days between placing a regular purchase order and receiving stock. */
  readonly leadTimeDays: number;
}

export interface Batch {
  readonly id: string;
  readonly facilityId: string;
  readonly medicineId: string;
  readonly quantity: number;
  readonly expiryDate: ISODate;
}

/** Daily dispensed quantity, oldest first, ending the day before `asOf`. */
export interface ConsumptionSeries {
  readonly facilityId: string;
  readonly medicineId: string;
  readonly daily: readonly number[];
}

/** Stock already ordered and in transit to a facility. */
export interface InboundShipment {
  readonly facilityId: string;
  readonly medicineId: string;
  readonly quantity: number;
  readonly arrivalDate: ISODate;
  readonly expiryDate: ISODate;
}

export interface Dataset {
  readonly asOf: ISODate;
  readonly facilities: readonly Facility[];
  readonly medicines: readonly Medicine[];
  readonly batches: readonly Batch[];
  readonly consumption: readonly ConsumptionSeries[];
  readonly inbound: readonly InboundShipment[];
}

export type RiskLevel = 'critical' | 'high' | 'medium' | 'low';
export type Confidence = 'high' | 'medium' | 'low';

/** Tunable planning parameters. All have safe defaults in `DEFAULT_CONFIG`. */
export interface PlanningConfig {
  /** Window, in days, used to flag shortages and size transfers. */
  readonly horizonDays: number;
  /** Multiplier applied to forecast demand to run what-if scenarios (1 = baseline). */
  readonly demandMultiplier: number;
  /** Service level z-score used for safety stock (1.65 ≈ 95%). */
  readonly serviceLevelZ: number;
  /** Extra days of cover a recipient should end up with after a transfer or order. */
  readonly reviewPeriodDays: number;
  /** A transferred batch must still have at least this many days of life on arrival. */
  readonly minShelfLifeOnArrivalDays: number;
  /** Maximum road distance for an inter-facility transfer. */
  readonly maxTransferKm: number;
  /** Road distance = straight line × this factor. */
  readonly roadFactor: number;
  /** Average road distance a transfer vehicle covers per day. */
  readonly kmPerDay: number;
  /** Max units a single transfer vehicle can carry per medicine line. */
  readonly vehicleCapacityUnits: number;
}

export interface DemandForecast {
  readonly facilityId: string;
  readonly medicineId: string;
  /** Expected demand for day 0..N-1 (day 0 = `asOf`). */
  readonly daily: readonly number[];
  /** Standard deviation of one-day demand forecast error. */
  readonly sigma: number;
  readonly meanDaily: number;
  /** Week-over-week change in the underlying level, as a fraction (0.2 = +20%). */
  readonly trendPerWeek: number;
  readonly historyDays: number;
  readonly confidence: Confidence;
}

export interface BatchOutcome {
  readonly batchId: string;
  readonly expiryDate: ISODate;
  readonly daysToExpiry: number;
  readonly initialQuantity: number;
  readonly consumed: number;
  readonly unusedAtExpiry: number;
}

export interface StockProjection {
  /** Usable stock at the end of each day, length = simulated horizon. */
  readonly endOfDayStock: readonly number[];
  /** First day (offset from asOf) on which demand cannot be fully met, or null. */
  readonly stockoutDay: number | null;
  readonly unmetDemand: number;
  readonly batches: readonly BatchOutcome[];
}
