import { z } from 'zod';
import { SCENARIO_IDS } from '@/data/simulated';
import { isValidIsoDate } from '@/engine/dates';

export const HORIZON_OPTIONS = [7, 14, 21, 30] as const;
export const DEMAND_MIN_PERCENT = 50;
export const DEMAND_MAX_PERCENT = 300;

const firstValue = (v: unknown) => (Array.isArray(v) ? v[0] : v);

/** Query string accepted by the dashboard and `GET /api/analysis`. Unknown keys are ignored. */
export const analysisQuerySchema = z.object({
  scenario: z.preprocess(
    firstValue,
    z.enum(SCENARIO_IDS as [string, ...string[]]).default('example'),
  ),
  horizon: z.preprocess(
    firstValue,
    z.coerce
      .number()
      .int()
      .refine((n) => (HORIZON_OPTIONS as readonly number[]).includes(n), 'Unsupported horizon')
      .default(14),
  ),
  demand: z.preprocess(
    firstValue,
    z.coerce.number().int().min(DEMAND_MIN_PERCENT).max(DEMAND_MAX_PERCENT).default(100),
  ),
});

export type AnalysisQuery = z.infer<typeof analysisQuerySchema>;

export const DEFAULT_QUERY: AnalysisQuery = { scenario: 'example', horizon: 14, demand: 100 };

/** Validates untrusted query input; invalid values fall back to defaults in the UI. */
export function parseQuery(raw: Record<string, string | string[] | undefined>) {
  return analysisQuerySchema.safeParse(raw);
}

/* -------------------------- Custom dataset upload (POST /api/analysis) ------------------------- */

const id = z.string().regex(/^[A-Za-z0-9_-]{1,32}$/, 'ids use letters, digits, - and _ (max 32)');
const label = z.string().trim().min(1).max(80);
const isoDate = z.string().refine(isValidIsoDate, 'Expected a valid YYYY-MM-DD date');
const count = z.number().finite().min(0).max(10_000_000);

const facilitySchema = z.object({
  id,
  name: label,
  tier: z.enum(['district_hospital', 'community_health_centre', 'primary_health_centre']),
  location: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }),
  hasColdChain: z.boolean(),
});

const medicineSchema = z.object({
  id,
  name: label,
  unit: label,
  criticality: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  requiresColdChain: z.boolean(),
  unitCost: z.number().finite().min(0).max(10_000_000),
  packSize: z.number().int().min(1).max(100_000),
  leadTimeDays: z.number().int().min(0).max(180),
});

export const LIMITS = {
  facilities: 100,
  medicines: 100,
  pairs: 2000,
  batches: 5000,
  inbound: 1000,
  historyDays: 365,
  bodyBytes: 1_000_000,
} as const;

export const datasetSchema = z
  .object({
    asOf: isoDate,
    facilities: z.array(facilitySchema).min(1).max(LIMITS.facilities),
    medicines: z.array(medicineSchema).min(1).max(LIMITS.medicines),
    batches: z
      .array(
        z.object({
          id,
          facilityId: id,
          medicineId: id,
          quantity: count,
          expiryDate: isoDate,
        }),
      )
      .max(LIMITS.batches),
    consumption: z
      .array(
        z.object({
          facilityId: id,
          medicineId: id,
          daily: z.array(count).max(LIMITS.historyDays),
        }),
      )
      .max(LIMITS.pairs),
    inbound: z
      .array(
        z.object({
          facilityId: id,
          medicineId: id,
          quantity: count,
          arrivalDate: isoDate,
          expiryDate: isoDate,
        }),
      )
      .max(LIMITS.inbound),
  })
  .superRefine((ds, ctx) => {
    const facilities = new Set(ds.facilities.map((f) => f.id));
    const medicines = new Set(ds.medicines.map((m) => m.id));
    const batchIds = new Set(ds.batches.map((b) => b.id));
    const consumptionPairs = new Set(ds.consumption.map((c) => `${c.facilityId}|${c.medicineId}`));
    if (facilities.size !== ds.facilities.length)
      ctx.addIssue({ code: 'custom', message: 'Duplicate facility ids' });
    if (medicines.size !== ds.medicines.length)
      ctx.addIssue({ code: 'custom', message: 'Duplicate medicine ids' });
    if (batchIds.size !== ds.batches.length)
      ctx.addIssue({ code: 'custom', message: 'Duplicate batch ids' });
    if (consumptionPairs.size !== ds.consumption.length)
      ctx.addIssue({ code: 'custom', message: 'Duplicate consumption series' });
    const refs = [...ds.batches, ...ds.consumption, ...ds.inbound];
    for (const r of refs) {
      if (!facilities.has(r.facilityId) || !medicines.has(r.medicineId)) {
        ctx.addIssue({
          code: 'custom',
          message: `Unknown facility or medicine reference: ${r.facilityId}|${r.medicineId}`,
        });
        return;
      }
    }
    const pairs = new Set(refs.map((r) => `${r.facilityId}|${r.medicineId}`));
    if (pairs.size > LIMITS.pairs)
      ctx.addIssue({
        code: 'custom',
        message: `Too many facility-medicine pairs (max ${LIMITS.pairs})`,
      });
  });

export const analysisRequestSchema = z.object({
  dataset: datasetSchema,
  config: z
    .object({
      horizonDays: z.number().int().min(1).max(60),
      demandMultiplier: z.number().min(0.1).max(5),
    })
    .partial()
    .optional(),
});

export const explainRequestSchema = z
  .object({
    facilityId: id,
    medicineId: id,
    scenario: z.enum(SCENARIO_IDS as [string, ...string[]]).default('example'),
    horizon: z
      .number()
      .int()
      .refine((n) => (HORIZON_OPTIONS as readonly number[]).includes(n))
      .default(14),
    demand: z.number().int().min(DEMAND_MIN_PERCENT).max(DEMAND_MAX_PERCENT).default(100),
  })
  .strict();

export const orgScopedQuerySchema = z.object({
  orgId: z.preprocess(firstValue, z.uuid().optional()),
});

export const proposalDecisionSchema = z
  .object({
    orgId: z.uuid().optional(),
    decision: z.enum(['approved', 'rejected']),
    reason: z.string().trim().max(500).optional(),
    idempotencyKey: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9_-]{8,128}$/, 'idempotencyKey must be 8-128 safe characters'),
    expectedVersion: z.number().int().min(1).max(1_000_000),
  })
  .strict();
