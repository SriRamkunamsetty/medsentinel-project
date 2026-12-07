import { describe, expect, it } from 'vitest';
import { buildScenario, SCENARIO_IDS, type ScenarioId } from '@/data/simulated';
import type { AnalysisResult } from '@/domain/analysis';
import type { Dataset } from '@/domain/types';
import { analyze, ConfigError, resolveConfig } from '@/engine/analyze';
import { buildPairStates, DatasetIndexError } from '@/engine/context';
import { classify } from '@/engine/risk';
import { simulateStock } from '@/engine/projection';
import { addDays, daysBetween } from '@/engine/dates';

const ASOF = '2026-12-06';
const run = (id: ScenarioId, overrides = {}) => {
  const dataset = buildScenario(id, ASOF);
  return { dataset, result: analyze(dataset, overrides) };
};

const risk = (r: AnalysisResult, f: string, m: string) =>
  r.risks.find((x) => x.facilityId === f && x.medicineId === m);

describe('challenge example (3 facilities × 3 medicines)', () => {
  const { result } = run('example');

  it('predicts Facility A running out of Medicine X within about four days', () => {
    const a = risk(result, 'A', 'X');
    expect(a?.level).toBe('critical');
    expect(a?.stockoutDay).toBeGreaterThanOrEqual(3);
    expect(a?.stockoutDay).toBeLessThanOrEqual(5);
  });

  it('treats Facility B as having plenty of Medicine X', () => {
    expect(risk(result, 'B', 'X')?.level).toBe('low');
  });

  it('flags part of B’s Medicine X stock as expiring unused', () => {
    const e = result.expiry.find((x) => x.facilityId === 'B' && x.medicineId === 'X');
    expect(e).toBeDefined();
    expect(e?.projectedUnused).toBeGreaterThan(0);
  });

  it('proposes a transfer of Medicine X from B to A that uses the near-expiry batch', () => {
    const p = result.proposals.find(
      (x) => x.medicineId === 'X' && x.fromFacilityId === 'B' && x.toFacilityId === 'A',
    );
    expect(p).toBeDefined();
    expect(p?.allocations[0]?.batchId).toBe('B-X-B1'); // the batch that expires first
    expect(p?.status).toBe('pending_approval');
    expect(p?.recipientCoverAfterDays ?? 0).toBeGreaterThan(p?.recipientCoverBeforeDays ?? 99);
    expect(p?.wastageAvoidedUnits ?? 0).toBeGreaterThan(0);
  });

  it('every proposal passes all of its own safety checks', () => {
    for (const p of result.proposals) {
      expect(p.checks.length).toBeGreaterThanOrEqual(6);
      expect(p.checks.filter((c) => !c.passed)).toEqual([]);
    }
  });

  it('explains each at-risk pair with reasons, affected facilities and actions', () => {
    const e = result.explanations.find((x) => x.facilityId === 'A' && x.medicineId === 'X');
    expect(e?.headline).toContain('Facility A');
    expect(e?.reasons.length).toBeGreaterThan(0);
    expect(e?.affectedFacilityIds).toContain('B');
    expect(e?.actions[0]).toMatch(/Approve transfer/);
    expect(result.explanations).toHaveLength(result.risks.filter((r) => r.level !== 'low').length);
  });
});

describe.each(SCENARIO_IDS)('safety invariants: %s scenario', (id) => {
  const { dataset, result } = run(id);
  const states = buildPairStates(dataset, result.config);

  it('is deterministic', () => {
    expect(analyze(buildScenario(id, ASOF))).toEqual(result);
  });

  it('never proposes taking more than a donor batch holds, or the same unit twice', () => {
    const taken = new Map<string, number>();
    for (const p of result.proposals) {
      let sum = 0;
      for (const a of p.allocations) {
        taken.set(a.batchId, (taken.get(a.batchId) ?? 0) + a.quantity);
        sum += a.quantity;
        expect(Number.isInteger(a.quantity)).toBe(true);
        expect(a.quantity).toBeGreaterThan(0);
      }
      expect(sum).toBe(p.quantity);
    }
    for (const [batchId, qty] of taken) {
      if (batchId.includes('>')) continue;
      const batch = dataset.batches.find((b) => b.id === batchId);
      expect(batch, `unknown batch ${batchId}`).toBeDefined();
      expect(qty).toBeLessThanOrEqual(batch?.quantity ?? 0);
    }
  });

  it('never moves stock that would expire before it can be used, or arrive too close to expiry', () => {
    for (const p of result.proposals) {
      for (const a of p.allocations) {
        const left = daysBetween(dataset.asOf, a.expiryDate) - p.etaDays;
        expect(left).toBeGreaterThanOrEqual(result.config.minShelfLifeOnArrivalDays);
      }
    }
  });

  it('respects range, vehicle capacity, cold chain and self-transfer rules', () => {
    for (const p of result.proposals) {
      expect(p.fromFacilityId).not.toBe(p.toFacilityId);
      expect(p.distanceKm).toBeLessThanOrEqual(result.config.maxTransferKm);
      expect(p.quantity).toBeLessThanOrEqual(result.config.vehicleCapacityUnits);
      const med = dataset.medicines.find((m) => m.id === p.medicineId);
      if (med?.requiresColdChain) {
        const from = dataset.facilities.find((f) => f.id === p.fromFacilityId);
        const to = dataset.facilities.find((f) => f.id === p.toFacilityId);
        expect(from?.hasColdChain && to?.hasColdChain).toBe(true);
      }
    }
  });

  it('never makes a donor worse off: donor days of cover do not shrink below its own need', () => {
    for (const p of result.proposals) {
      const donor = risk(result, p.fromFacilityId, p.medicineId);
      expect(donor?.level).toBe('low');
      expect(p.donorCoverAfterDays ?? 0).toBeGreaterThanOrEqual(result.config.horizonDays);
    }
  });

  it('only sends stock to a pair that is actually at risk', () => {
    for (const p of result.proposals) {
      expect(risk(result, p.toFacilityId, p.medicineId)?.level).not.toBe('low');
    }
  });

  it('transfers never increase wastage at the recipient (simulated end-to-end)', () => {
    for (const p of result.proposals) {
      const key = `${p.toFacilityId}|${p.medicineId}`;
      const base = states.get(key);
      expect(base).toBeDefined();
      if (!base) continue;
      const incoming = result.proposals
        .filter((x) => `${x.toFacilityId}|${x.medicineId}` === key)
        .flatMap((x) =>
          x.allocations.map((a) => ({
            id: `${a.batchId}>${x.toFacilityId}`,
            quantity: a.quantity,
            availableDay: x.etaDays,
            expiryDay: daysBetween(dataset.asOf, a.expiryDate),
            expiryDate: a.expiryDate,
          })),
        );
      const before = simulateStock(base.lots, base.forecast.daily);
      const after = simulateStock([...base.lots, ...incoming], base.forecast.daily);
      const waste = (s: typeof before) => s.batches.reduce((t, b) => t + b.unusedAtExpiry, 0);
      expect(waste(after)).toBeLessThanOrEqual(waste(before) + 0.5);
      expect(after.unmetDemand).toBeLessThanOrEqual(before.unmetDemand + 1e-6);
    }
  });

  it('has consistent summary totals and ordered, unique output', () => {
    const s = result.summary;
    expect(s.proposalCount).toBe(result.proposals.length);
    expect(s.unitsRedistributed).toBe(result.proposals.reduce((t, p) => t + p.quantity, 0));
    expect(s.atRiskPairs).toBe(result.risks.filter((r) => r.level !== 'low').length);
    expect(new Set(result.proposals.map((p) => p.id)).size).toBe(result.proposals.length);
    const priorities = result.risks.map((r) => r.priority);
    expect([...priorities].sort((a, b) => b - a)).toEqual(priorities);
  });

  it('produces only finite, non-negative numbers', () => {
    const walk = (v: unknown, path: string): void => {
      if (typeof v === 'number') {
        expect(Number.isFinite(v), path).toBe(true);
      } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`));
      else if (v && typeof v === 'object')
        for (const [k, x] of Object.entries(v)) walk(x, `${path}.${k}`);
    };
    walk(result.risks, 'risks');
    walk(result.procurement, 'procurement');
    for (const o of result.procurement) {
      expect(o.quantity).toBeGreaterThan(0);
      expect(o.estimatedCost).toBeGreaterThanOrEqual(0);
    }
  });

  it('rounds purchases up to the medicine pack size', () => {
    for (const o of result.procurement) {
      const med = dataset.medicines.find((m) => m.id === o.medicineId);
      expect(o.quantity % (med?.packSize ?? 1)).toBe(0);
    }
  });
});

describe('district network scenario', () => {
  const { dataset, result } = run('network');

  it('quarantines expired stock instead of counting it as available', () => {
    const expired = result.expiry.find((e) => e.action === 'remove_expired');
    expect(expired?.facilityId).toBe('PHC3');
    expect(expired?.daysToExpiry).toBeLessThan(0);
    expect(risk(result, 'PHC3', 'PCM')?.expiredStock).toBe(40);
  });

  it('routes cold-chain medicines only between cold-chain facilities', () => {
    for (const p of result.proposals.filter((x) => x.medicineId === 'INS')) {
      expect(dataset.facilities.find((f) => f.id === p.fromFacilityId)?.hasColdChain).toBe(true);
      expect(dataset.facilities.find((f) => f.id === p.toFacilityId)?.hasColdChain).toBe(true);
    }
  });

  it('counts stock already on the road when sizing the purchase', () => {
    const withoutInbound: Dataset = { ...dataset, inbound: [] };
    const a = analyze(dataset).procurement.find(
      (o) => o.facilityId === 'PHC1' && o.medicineId === 'AMX',
    );
    const b = analyze(withoutInbound).procurement.find(
      (o) => o.facilityId === 'PHC1' && o.medicineId === 'AMX',
    );
    expect(a?.quantity ?? 0).toBeLessThanOrEqual(b?.quantity ?? Infinity);
  });
});

describe('what-if scenarios', () => {
  it('a demand surge never reduces the number of at-risk pairs', () => {
    const normal = run('network').result.summary.atRiskPairs;
    const surge = run('network', { demandMultiplier: 2 }).result.summary.atRiskPairs;
    expect(surge).toBeGreaterThanOrEqual(normal);
  });

  it('lower demand shrinks the amount that needs to be bought', () => {
    const cost = (m: number) =>
      run('network', { demandMultiplier: m }).result.summary.procurementCost;
    expect(cost(0.5)).toBeLessThanOrEqual(cost(1));
    expect(cost(1)).toBeLessThanOrEqual(cost(2));
  });

  it('mentions the scenario in explanations', () => {
    const r = run('example', { demandMultiplier: 1.5 }).result;
    expect(r.explanations.some((e) => e.reasons.some((x) => x.includes('150%')))).toBe(true);
  });
});

describe('risk classification', () => {
  it('uses the supplier lead time to separate critical from high', () => {
    expect(classify(3, 3, 7, 14)).toBe('critical');
    expect(classify(7, 7, 7, 14)).toBe('critical');
    expect(classify(8, 8, 7, 14)).toBe('high');
    expect(classify(14, 14, 7, 14)).toBe('high');
    expect(classify(null, 10, 7, 14)).toBe('medium');
    expect(classify(null, null, 7, 14)).toBe('low');
    expect(classify(null, 30, 7, 14)).toBe('low');
  });
});

describe('degenerate and hostile datasets', () => {
  const base = buildScenario('example', ASOF);

  it('handles stock with no consumption history', () => {
    const ds: Dataset = { ...base, consumption: [] };
    const r = analyze(ds);
    expect(r.risks.every((x) => x.level === 'low')).toBe(true);
    expect(r.proposals).toEqual([]);
    expect(r.procurement).toEqual([]);
  });

  it('handles an empty inventory with history', () => {
    const r = analyze({ ...base, batches: [], inbound: [] });
    expect(r.risks.some((x) => x.level === 'critical' || x.level === 'high')).toBe(true);
    expect(r.proposals).toEqual([]);
    expect(r.procurement.length).toBeGreaterThan(0);
  });

  it('handles zero batches, zero history and zero facilities pairs gracefully', () => {
    const r = analyze({ ...base, batches: [], inbound: [], consumption: [] });
    expect(r.risks).toEqual([]);
    expect(r.summary.headline).toMatch(/No shortages/);
  });

  it('rejects references to unknown facilities or medicines', () => {
    const bad: Dataset = {
      ...base,
      batches: [
        ...base.batches,
        { id: 'Z1', facilityId: 'NOPE', medicineId: 'X', quantity: 1, expiryDate: '2027-01-01' },
      ],
    };
    expect(() => analyze(bad)).toThrow(DatasetIndexError);
  });

  it('rejects duplicate batch identifiers before they can be allocated', () => {
    const first = base.batches[0];
    expect(first).toBeDefined();
    if (!first) return;
    const bad: Dataset = { ...base, batches: [...base.batches, { ...first }] };
    expect(() => analyze(bad)).toThrow(DatasetIndexError);
  });

  it('rejects duplicate consumption series instead of silently replacing one', () => {
    const first = base.consumption[0];
    expect(first).toBeDefined();
    if (!first) return;
    const bad: Dataset = { ...base, consumption: [...base.consumption, { ...first }] };
    expect(() => analyze(bad)).toThrow(DatasetIndexError);
  });

  it('assigns distinct internal IDs to repeated inbound shipments', () => {
    const shipment = {
      facilityId: 'A',
      medicineId: 'X',
      quantity: 3,
      arrivalDate: addDays(ASOF, 2),
      expiryDate: addDays(ASOF, 30),
    };
    const state = buildPairStates({ ...base, inbound: [shipment, shipment] }, resolveConfig()).get(
      'A|X',
    );
    const inboundIds = state?.lots.filter((lot) => lot.id.startsWith('INB-')).map((lot) => lot.id);
    expect(new Set(inboundIds).size).toBe(inboundIds?.length);
  });

  it('extends forecasts to cover the longest supported procurement window', () => {
    const longLead: Dataset = {
      ...base,
      medicines: base.medicines.map((m) => (m.id === 'X' ? { ...m, leadTimeDays: 180 } : m)),
    };
    const config = resolveConfig({ horizonDays: 60 });
    const state = buildPairStates(longLead, config).get('A|X');
    expect(state?.forecast.daily).toHaveLength(180 + 60 + config.reviewPeriodDays);
    const result = analyze(longLead, { horizonDays: 60 });
    expect(
      result.procurement.some((line) => line.facilityId === 'A' && line.medicineId === 'X'),
    ).toBe(true);
  });

  it('ignores inbound shipments that would expire before they arrive', () => {
    const ds: Dataset = {
      ...base,
      inbound: [
        {
          facilityId: 'A',
          medicineId: 'X',
          quantity: 999,
          arrivalDate: '2026-12-20',
          expiryDate: '2026-12-10',
        },
      ],
    };
    expect(analyze(ds).risks.find((r) => r.facilityId === 'A' && r.medicineId === 'X')?.level).toBe(
      'critical',
    );
  });

  it('does not mutate the dataset it analyses', () => {
    const copy = JSON.parse(JSON.stringify(base));
    analyze(base);
    expect(base).toEqual(copy);
  });
});

describe('configuration', () => {
  it('fills defaults and validates ranges', () => {
    expect(resolveConfig().horizonDays).toBe(14);
    expect(() => resolveConfig({ horizonDays: 0 })).toThrow(ConfigError);
    expect(() => resolveConfig({ demandMultiplier: 99 })).toThrow(ConfigError);
    expect(() => resolveConfig({ maxTransferKm: Number.NaN })).toThrow(ConfigError);
  });
});

describe('scale', () => {
  it('analyses a 100 × 50 network (5,000 pairs) quickly', () => {
    const base = buildScenario('network', ASOF);
    const facilities = Array.from({ length: 100 }, (_, i) => ({
      ...(base.facilities[i % base.facilities.length] as Dataset['facilities'][number]),
      id: `F${i}`,
      name: `Facility ${i}`,
      location: { lat: 15 + (i % 10) * 0.05, lng: 80 + Math.floor(i / 10) * 0.05 },
    }));
    const medicines = Array.from({ length: 50 }, (_, i) => ({
      ...(base.medicines[i % base.medicines.length] as Dataset['medicines'][number]),
      id: `M${i}`,
    }));
    const batches: Dataset['batches'][number][] = [];
    const consumption: Dataset['consumption'][number][] = [];
    for (const f of facilities) {
      for (const m of medicines) {
        batches.push({
          id: `${f.id}-${m.id}`,
          facilityId: f.id,
          medicineId: m.id,
          quantity: 40,
          expiryDate: '2027-06-01',
        });
        consumption.push({
          facilityId: f.id,
          medicineId: m.id,
          daily: Array.from({ length: 60 }, (_, d) => 1 + (d % 3)),
        });
      }
    }
    const started = performance.now();
    const r = analyze({ asOf: ASOF, facilities, medicines, batches, consumption, inbound: [] });
    const elapsed = performance.now() - started;
    expect(r.risks).toHaveLength(5000);
    expect(elapsed).toBeLessThan(20_000);
  }, 60_000);
});
