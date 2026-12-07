import type {
  Batch,
  ConsumptionSeries,
  Dataset,
  Facility,
  ISODate,
  InboundShipment,
  Medicine,
} from '@/domain/types';
import { addDays, weekday } from '@/engine/dates';
import { mulberry32, normal, poisson, seedFrom } from './rng';

export type ScenarioId = 'example' | 'network';
export const SCENARIO_IDS: readonly ScenarioId[] = ['example', 'network'];

export const SCENARIO_LABELS: Record<ScenarioId, string> = {
  example: 'Challenge example (3 facilities × 3 medicines)',
  network: 'District network (6 facilities × 8 medicines)',
};

const HISTORY_DAYS = 90;
/** Clinics are busiest early in the week; factors average to exactly 1. */
const WEEKDAY_FACTOR = [0.65, 1.3, 1.15, 1.05, 1.0, 1.0, 0.85] as const;

interface BatchSpec {
  readonly units: number;
  /** Days from `asOf` until expiry (negative = already expired). */
  readonly expiresInDays: number;
}

interface PairSpec {
  readonly facilityId: string;
  readonly medicineId: string;
  readonly meanDaily: number;
  readonly batches: readonly BatchSpec[];
  readonly trendPerWeek?: number;
  readonly noiseCv?: number;
  /** `smooth` = lightly rounded normal noise (clean demos); `poisson` = realistic count data. */
  readonly counts?: 'smooth' | 'poisson';
}

/** Reproducible daily consumption with weekday seasonality, optional trend and noise. */
function makeSeries(spec: PairSpec, asOf: ISODate): ConsumptionSeries {
  const rand = mulberry32(seedFrom(`${spec.facilityId}|${spec.medicineId}`));
  const trend = spec.trendPerWeek ?? 0;
  const cv = spec.noiseCv ?? 0.18;
  const daily: number[] = [];
  for (let i = 0; i < HISTORY_DAYS; i++) {
    const date = addDays(asOf, i - HISTORY_DAYS);
    const weeksBeforeEnd = (HISTORY_DAYS - 1 - i) / 7;
    // A positive trend means demand was lower earlier in the history and ends at `meanDaily`.
    const trended = spec.meanDaily * Math.max(0.2, 1 - trend * weeksBeforeEnd);
    const expected = trended * (WEEKDAY_FACTOR[weekday(date)] ?? 1);
    if (spec.counts === 'smooth') {
      daily.push(Math.max(0, Math.round(expected * (1 + cv * normal(rand)))));
    } else {
      // Day-to-day demand varies a little beyond pure Poisson noise (clinic footfall, outbreaks).
      daily.push(poisson(rand, expected * Math.max(0.3, 1 + 0.15 * normal(rand))));
    }
  }
  return { facilityId: spec.facilityId, medicineId: spec.medicineId, daily };
}

function makeBatches(spec: PairSpec, asOf: ISODate): Batch[] {
  return spec.batches.map((b, i) => ({
    id: `${spec.facilityId}-${spec.medicineId}-B${i + 1}`,
    facilityId: spec.facilityId,
    medicineId: spec.medicineId,
    quantity: b.units,
    expiryDate: addDays(asOf, b.expiresInDays),
  }));
}

function assemble(
  asOf: ISODate,
  facilities: Facility[],
  medicines: Medicine[],
  specs: PairSpec[],
  inbound: InboundShipment[] = [],
): Dataset {
  return {
    asOf,
    facilities,
    medicines,
    batches: specs.flatMap((s) => makeBatches(s, asOf)),
    consumption: specs.map((s) => makeSeries(s, asOf)),
    inbound,
  };
}

/* ------------------------------------------------------------------------------------------ */
/* Scenario 1: the exact three-facility example from the challenge brief.                      */
/* ------------------------------------------------------------------------------------------ */

function exampleScenario(asOf: ISODate): Dataset {
  const facilities: Facility[] = [
    {
      id: 'A',
      name: 'Facility A',
      tier: 'district_hospital',
      location: { lat: 15.505, lng: 80.05 },
      hasColdChain: true,
    },
    {
      id: 'B',
      name: 'Facility B',
      tier: 'community_health_centre',
      location: { lat: 15.62, lng: 80.12 },
      hasColdChain: true,
    },
    {
      id: 'C',
      name: 'Facility C',
      tier: 'primary_health_centre',
      location: { lat: 15.4, lng: 79.95 },
      hasColdChain: false,
    },
  ];
  const medicines: Medicine[] = [
    {
      id: 'X',
      name: 'Medicine X (Amoxicillin 500 mg)',
      unit: 'strip',
      criticality: 3,
      requiresColdChain: false,
      unitCost: 45,
      packSize: 10,
      leadTimeDays: 7,
    },
    {
      id: 'Y',
      name: 'Medicine Y (Metformin 500 mg)',
      unit: 'strip',
      criticality: 2,
      requiresColdChain: false,
      unitCost: 28,
      packSize: 10,
      leadTimeDays: 5,
    },
    {
      id: 'Z',
      name: 'Medicine Z (Oral rehydration salts)',
      unit: 'sachet',
      criticality: 3,
      requiresColdChain: false,
      unitCost: 12,
      packSize: 50,
      leadTimeDays: 10,
    },
  ];
  const specs: PairSpec[] = [
    {
      facilityId: 'A',
      medicineId: 'X',
      meanDaily: 1.3,
      noiseCv: 0.1,
      counts: 'smooth',
      batches: [{ units: 5, expiresInDays: 60 }],
    },
    {
      facilityId: 'B',
      medicineId: 'X',
      meanDaily: 1.0,
      noiseCv: 0.1,
      counts: 'smooth',
      batches: [
        { units: 60, expiresInDays: 40 },
        { units: 40, expiresInDays: 150 },
      ],
    },
    {
      facilityId: 'C',
      medicineId: 'X',
      meanDaily: 2.0,
      noiseCv: 0.1,
      counts: 'smooth',
      batches: [{ units: 20, expiresInDays: 100 }],
    },
    {
      facilityId: 'A',
      medicineId: 'Y',
      meanDaily: 2.0,
      noiseCv: 0.1,
      counts: 'smooth',
      batches: [
        { units: 50, expiresInDays: 150 },
        { units: 30, expiresInDays: 90 },
      ],
    },
    {
      facilityId: 'B',
      medicineId: 'Y',
      meanDaily: 2.5,
      noiseCv: 0.1,
      counts: 'smooth',
      batches: [{ units: 10, expiresInDays: 120 }],
    },
    {
      facilityId: 'C',
      medicineId: 'Y',
      meanDaily: 1.5,
      noiseCv: 0.1,
      counts: 'smooth',
      batches: [{ units: 15, expiresInDays: 110 }],
    },
    {
      facilityId: 'A',
      medicineId: 'Z',
      meanDaily: 3.0,
      noiseCv: 0.1,
      counts: 'smooth',
      batches: [{ units: 20, expiresInDays: 200 }],
    },
    {
      facilityId: 'B',
      medicineId: 'Z',
      meanDaily: 1.0,
      noiseCv: 0.1,
      counts: 'smooth',
      batches: [{ units: 15, expiresInDays: 180 }],
    },
    {
      facilityId: 'C',
      medicineId: 'Z',
      meanDaily: 1.0,
      noiseCv: 0.1,
      counts: 'smooth',
      batches: [
        { units: 70, expiresInDays: 45 },
        { units: 50, expiresInDays: 160 },
      ],
    },
  ];
  return assemble(asOf, facilities, medicines, specs);
}

/* ------------------------------------------------------------------------------------------ */
/* Scenario 2: a larger district network with deliberate stress points.                        */
/* ------------------------------------------------------------------------------------------ */

const NETWORK_FACILITIES: Facility[] = [
  {
    id: 'DH1',
    name: 'District Hospital Ongole',
    tier: 'district_hospital',
    location: { lat: 15.5057, lng: 80.0499 },
    hasColdChain: true,
  },
  {
    id: 'CHC1',
    name: 'CHC Chirala',
    tier: 'community_health_centre',
    location: { lat: 15.82, lng: 80.35 },
    hasColdChain: true,
  },
  {
    id: 'CHC2',
    name: 'CHC Kandukur',
    tier: 'community_health_centre',
    location: { lat: 15.22, lng: 79.9 },
    hasColdChain: true,
  },
  {
    id: 'PHC1',
    name: 'PHC Singarayakonda',
    tier: 'primary_health_centre',
    location: { lat: 15.25, lng: 80.03 },
    hasColdChain: false,
  },
  {
    id: 'PHC2',
    name: 'PHC Tangutur',
    tier: 'primary_health_centre',
    location: { lat: 15.34, lng: 80.04 },
    hasColdChain: false,
  },
  {
    id: 'PHC3',
    name: 'PHC Maddipadu',
    tier: 'primary_health_centre',
    location: { lat: 15.62, lng: 79.91 },
    hasColdChain: false,
  },
];

const NETWORK_MEDICINES: Medicine[] = [
  {
    id: 'AMX',
    name: 'Amoxicillin 500 mg capsules',
    unit: 'strip',
    criticality: 3,
    requiresColdChain: false,
    unitCost: 45,
    packSize: 10,
    leadTimeDays: 7,
  },
  {
    id: 'MET',
    name: 'Metformin 500 mg tablets',
    unit: 'strip',
    criticality: 2,
    requiresColdChain: false,
    unitCost: 28,
    packSize: 10,
    leadTimeDays: 5,
  },
  {
    id: 'ORS',
    name: 'Oral rehydration salts',
    unit: 'sachet',
    criticality: 3,
    requiresColdChain: false,
    unitCost: 12,
    packSize: 50,
    leadTimeDays: 10,
  },
  {
    id: 'INS',
    name: 'Insulin glargine 100 IU/mL',
    unit: 'vial',
    criticality: 3,
    requiresColdChain: true,
    unitCost: 650,
    packSize: 5,
    leadTimeDays: 14,
  },
  {
    id: 'SAL',
    name: 'Salbutamol inhaler',
    unit: 'inhaler',
    criticality: 3,
    requiresColdChain: false,
    unitCost: 120,
    packSize: 10,
    leadTimeDays: 9,
  },
  {
    id: 'PCM',
    name: 'Paracetamol 500 mg tablets',
    unit: 'strip',
    criticality: 1,
    requiresColdChain: false,
    unitCost: 15,
    packSize: 20,
    leadTimeDays: 4,
  },
  {
    id: 'AML',
    name: 'Amlodipine 5 mg tablets',
    unit: 'strip',
    criticality: 2,
    requiresColdChain: false,
    unitCost: 22,
    packSize: 10,
    leadTimeDays: 6,
  },
  {
    id: 'OXY',
    name: 'Oxytocin 10 IU ampoule',
    unit: 'ampoule',
    criticality: 3,
    requiresColdChain: true,
    unitCost: 35,
    packSize: 10,
    leadTimeDays: 12,
  },
];

/** Relative daily demand of a facility tier. */
const TIER_SCALE = {
  district_hospital: 3,
  community_health_centre: 1.6,
  primary_health_centre: 0.8,
} as const;
/** Typical district-wide daily demand per medicine (strips/sachets/vials) at scale 1. */
const BASE_RATE: Record<string, number> = {
  AMX: 6,
  MET: 8,
  ORS: 14,
  INS: 3,
  SAL: 4,
  PCM: 18,
  AML: 7,
  OXY: 3.5,
};

interface Override {
  readonly coverDays: number;
  readonly trendPerWeek?: number;
  readonly nearExpiryShare?: number;
}

/** Hand-placed stress points; every other pair gets comfortable, slightly varied stock. */
const OVERRIDES: Record<string, Override> = {
  'PHC1|AMX': { coverDays: 3 },
  'PHC2|MET': { coverDays: 4, trendPerWeek: 0.2 },
  'PHC3|ORS': { coverDays: 6, trendPerWeek: 0.15 },
  'PHC2|SAL': { coverDays: 5 },
  'CHC2|INS': { coverDays: 7 },
  'CHC2|OXY': { coverDays: 9 },
  'PHC3|AMX': { coverDays: 10 },
  'PHC1|PCM': { coverDays: 7 },
  'CHC2|AML': { coverDays: 11, trendPerWeek: 0.12 },
  'DH1|AMX': { coverDays: 70, nearExpiryShare: 0.6 },
  'CHC1|MET': { coverDays: 80, nearExpiryShare: 0.5 },
  'DH1|ORS': { coverDays: 60, nearExpiryShare: 0.55 },
  'CHC1|INS': { coverDays: 60, nearExpiryShare: 0.5 },
  'DH1|SAL': { coverDays: 55, nearExpiryShare: 0.5 },
  'CHC1|PCM': { coverDays: 90, nearExpiryShare: 0.7 },
  'DH1|OXY': { coverDays: 70, nearExpiryShare: 0.45 },
  'DH1|AML': { coverDays: 75, nearExpiryShare: 0.4 },
};

function networkScenario(asOf: ISODate): Dataset {
  const specs: PairSpec[] = [];
  for (const f of NETWORK_FACILITIES) {
    for (const m of NETWORK_MEDICINES) {
      // Cold-chain medicines are only stocked where they can be stored safely.
      if (m.requiresColdChain && !f.hasColdChain) continue;
      const rand = mulberry32(seedFrom(`${f.id}|${m.id}|net`));
      const mean = Math.max(
        0.3,
        (BASE_RATE[m.id] ?? 1) * TIER_SCALE[f.tier] * (0.18 + 0.1 * rand()) * 1,
      );
      const override = OVERRIDES[`${f.id}|${m.id}`];
      const coverDays = override?.coverDays ?? 24 + Math.round(rand() * 26);
      const total = Math.max(1, Math.round(mean * coverDays));
      const nearShare = override?.nearExpiryShare ?? 0;
      const batches: BatchSpec[] =
        nearShare > 0
          ? [
              { units: Math.round(total * nearShare), expiresInDays: 30 + Math.round(rand() * 20) },
              {
                units: total - Math.round(total * nearShare),
                expiresInDays: 140 + Math.round(rand() * 120),
              },
            ]
          : [{ units: total, expiresInDays: 120 + Math.round(rand() * 200) }];
      specs.push({
        facilityId: f.id,
        medicineId: m.id,
        meanDaily: mean,
        batches,
        trendPerWeek: override?.trendPerWeek ?? 0,
      });
    }
  }

  // One expired lot to demonstrate quarantine handling, and one shipment already on the road.
  const expiredSpec = specs.find((s) => s.facilityId === 'PHC3' && s.medicineId === 'PCM');
  const withExpired = specs.map((s) =>
    s === expiredSpec ? { ...s, batches: [{ units: 40, expiresInDays: -6 }, ...s.batches] } : s,
  );
  const inbound: InboundShipment[] = [
    {
      facilityId: 'PHC1',
      medicineId: 'AMX',
      quantity: 60,
      arrivalDate: addDays(asOf, 9),
      expiryDate: addDays(asOf, 400),
    },
  ];
  return assemble(asOf, NETWORK_FACILITIES, NETWORK_MEDICINES, withExpired, inbound);
}

export function buildScenario(id: ScenarioId, asOf: ISODate): Dataset {
  return id === 'example' ? exampleScenario(asOf) : networkScenario(asOf);
}
