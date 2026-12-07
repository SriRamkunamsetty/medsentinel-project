import { describe, expect, it } from 'vitest';
import type { Dataset, Facility, Medicine } from '@/domain/types';
import { analyze } from '@/engine/analyze';
import { addDays } from '@/engine/dates';

const ASOF = '2026-12-06';

const facility = (id: string, lat: number, lng: number, cold = true): Facility => ({
  id,
  name: `Facility ${id}`,
  tier: 'community_health_centre',
  location: { lat, lng },
  hasColdChain: cold,
});

const medicine = (over: Partial<Medicine> = {}): Medicine => ({
  id: 'M',
  name: 'Test medicine',
  unit: 'unit',
  criticality: 3,
  requiresColdChain: false,
  unitCost: 10,
  packSize: 1,
  leadTimeDays: 7,
  ...over,
});

const steady = (n: number, perDay: number) => new Array<number>(n).fill(perDay);

function dataset(parts: Partial<Dataset> & Pick<Dataset, 'batches'>): Dataset {
  return {
    asOf: ASOF,
    facilities: [facility('R', 15.5, 80), facility('D', 15.51, 80.01)],
    medicines: [medicine()],
    consumption: [
      { facilityId: 'R', medicineId: 'M', daily: steady(60, 5) },
      { facilityId: 'D', medicineId: 'M', daily: steady(60, 1) },
    ],
    inbound: [],
    ...parts,
  };
}

describe('redistribution guards', () => {
  it('moves stock when the donor has plenty and the recipient is short', () => {
    const r = analyze(
      dataset({
        batches: [
          {
            id: 'R1',
            facilityId: 'R',
            medicineId: 'M',
            quantity: 10,
            expiryDate: addDays(ASOF, 300),
          },
          {
            id: 'D1',
            facilityId: 'D',
            medicineId: 'M',
            quantity: 400,
            expiryDate: addDays(ASOF, 300),
          },
        ],
      }),
    );
    expect(r.proposals).toHaveLength(1);
    expect(r.proposals[0]?.fromFacilityId).toBe('D');
  });

  it('never sends more than the recipient can use before the batch expires', () => {
    // The donor's only batch expires in 24 days (23 on arrival, above the 21-day minimum). With a
    // 30-day planning window the recipient's cover window is 37 days, so it "needs" ~35 units,
    // yet only ~24 can be used before this batch expires. Sending the full need would waste the rest.
    const r = analyze(
      dataset({
        consumption: [
          { facilityId: 'R', medicineId: 'M', daily: steady(60, 1) },
          { facilityId: 'D', medicineId: 'M', daily: steady(60, 0.2) },
        ],
        batches: [
          {
            id: 'R1',
            facilityId: 'R',
            medicineId: 'M',
            quantity: 2,
            expiryDate: addDays(ASOF, 300),
          },
          {
            id: 'D1',
            facilityId: 'D',
            medicineId: 'M',
            quantity: 500,
            expiryDate: addDays(ASOF, 24),
          },
          // A long-dated batch keeps the donor itself well stocked, so it is eligible to donate.
          {
            id: 'D2',
            facilityId: 'D',
            medicineId: 'M',
            quantity: 200,
            expiryDate: addDays(ASOF, 300),
          },
        ],
      }),
      { horizonDays: 30 },
    );
    const sent = r.proposals.reduce((t, p) => t + p.quantity, 0);
    expect(sent).toBeLessThanOrEqual(24);
    expect(sent).toBeGreaterThan(0);
  });

  it('does not strip a donor that would then run short itself', () => {
    const r = analyze(
      dataset({
        consumption: [
          { facilityId: 'R', medicineId: 'M', daily: steady(60, 5) },
          { facilityId: 'D', medicineId: 'M', daily: steady(60, 3) },
        ],
        batches: [
          {
            id: 'R1',
            facilityId: 'R',
            medicineId: 'M',
            quantity: 5,
            expiryDate: addDays(ASOF, 300),
          },
          // Enough for ~35 days of the donor's own demand plus a small spare amount.
          {
            id: 'D1',
            facilityId: 'D',
            medicineId: 'M',
            quantity: 110,
            expiryDate: addDays(ASOF, 300),
          },
        ],
      }),
    );
    const donor = r.risks.find((x) => x.facilityId === 'D');
    expect(donor?.level).toBe('low');
    for (const p of r.proposals)
      expect(p.donorCoverAfterDays ?? 0).toBeGreaterThanOrEqual(r.config.horizonDays);
  });

  it('skips donors that are too far away', () => {
    const r = analyze(
      dataset({
        facilities: [facility('R', 15.5, 80), facility('D', 20.5, 85)],
        batches: [
          {
            id: 'R1',
            facilityId: 'R',
            medicineId: 'M',
            quantity: 10,
            expiryDate: addDays(ASOF, 300),
          },
          {
            id: 'D1',
            facilityId: 'D',
            medicineId: 'M',
            quantity: 900,
            expiryDate: addDays(ASOF, 300),
          },
        ],
      }),
    );
    expect(r.proposals).toEqual([]);
    expect(r.procurement.some((o) => o.facilityId === 'R')).toBe(true);
  });

  it('skips cold-chain medicines when the recipient has no cold storage', () => {
    const r = analyze(
      dataset({
        facilities: [facility('R', 15.5, 80, false), facility('D', 15.51, 80.01, true)],
        medicines: [medicine({ requiresColdChain: true })],
        batches: [
          {
            id: 'R1',
            facilityId: 'R',
            medicineId: 'M',
            quantity: 10,
            expiryDate: addDays(ASOF, 300),
          },
          {
            id: 'D1',
            facilityId: 'D',
            medicineId: 'M',
            quantity: 900,
            expiryDate: addDays(ASOF, 300),
          },
        ],
      }),
    );
    expect(r.proposals).toEqual([]);
  });

  it('will not use batches with too little shelf life left on arrival', () => {
    const r = analyze(
      dataset({
        batches: [
          {
            id: 'R1',
            facilityId: 'R',
            medicineId: 'M',
            quantity: 10,
            expiryDate: addDays(ASOF, 300),
          },
          {
            id: 'D1',
            facilityId: 'D',
            medicineId: 'M',
            quantity: 900,
            expiryDate: addDays(ASOF, 10),
          },
        ],
      }),
    );
    expect(r.proposals).toEqual([]);
  });

  it('uses the nearest eligible donor first', () => {
    const r = analyze(
      dataset({
        facilities: [
          facility('R', 15.5, 80),
          facility('D', 15.51, 80.01),
          facility('E', 15.9, 80.4),
        ],
        consumption: [
          { facilityId: 'R', medicineId: 'M', daily: steady(60, 5) },
          { facilityId: 'D', medicineId: 'M', daily: steady(60, 1) },
          { facilityId: 'E', medicineId: 'M', daily: steady(60, 1) },
        ],
        batches: [
          {
            id: 'R1',
            facilityId: 'R',
            medicineId: 'M',
            quantity: 10,
            expiryDate: addDays(ASOF, 300),
          },
          {
            id: 'D1',
            facilityId: 'D',
            medicineId: 'M',
            quantity: 900,
            expiryDate: addDays(ASOF, 300),
          },
          {
            id: 'E1',
            facilityId: 'E',
            medicineId: 'M',
            quantity: 900,
            expiryDate: addDays(ASOF, 300),
          },
        ],
      }),
    );
    expect(r.proposals[0]?.fromFacilityId).toBe('D');
  });

  it('prefers a donor whose stock would otherwise expire', () => {
    const r = analyze(
      dataset({
        facilities: [
          facility('R', 15.5, 80),
          facility('D', 15.51, 80.01),
          facility('E', 15.7, 80.2),
        ],
        consumption: [
          { facilityId: 'R', medicineId: 'M', daily: steady(60, 5) },
          { facilityId: 'D', medicineId: 'M', daily: steady(60, 1) },
          { facilityId: 'E', medicineId: 'M', daily: steady(60, 1) },
        ],
        batches: [
          {
            id: 'R1',
            facilityId: 'R',
            medicineId: 'M',
            quantity: 10,
            expiryDate: addDays(ASOF, 300),
          },
          {
            id: 'D1',
            facilityId: 'D',
            medicineId: 'M',
            quantity: 900,
            expiryDate: addDays(ASOF, 300),
          },
          // Farther away but 150 units will expire unused.
          {
            id: 'E1',
            facilityId: 'E',
            medicineId: 'M',
            quantity: 150,
            expiryDate: addDays(ASOF, 60),
          },
        ],
      }),
    );
    expect(r.proposals[0]?.fromFacilityId).toBe('E');
    expect(r.proposals[0]?.wastageAvoidedUnits ?? 0).toBeGreaterThan(0);
  });
});

describe('procurement', () => {
  it('flags an expedite order when stock cannot last until the order could arrive', () => {
    const r = analyze(
      dataset({
        facilities: [facility('R', 15.5, 80)],
        batches: [
          {
            id: 'R1',
            facilityId: 'R',
            medicineId: 'M',
            quantity: 10,
            expiryDate: addDays(ASOF, 300),
          },
        ],
        consumption: [{ facilityId: 'R', medicineId: 'M', daily: steady(60, 5) }],
      }),
    );
    const o = r.procurement[0];
    expect(o?.urgency).toBe('expedite');
    expect(o?.gapUnitsBeforeArrival ?? 0).toBeGreaterThan(0);
    expect(o?.orderByDate).toBe(ASOF);
    expect(r.explanations[0]?.actions.join(' ')).toMatch(/expedited/i);
  });

  it('does not order for a well-stocked facility', () => {
    const r = analyze(
      dataset({
        facilities: [facility('R', 15.5, 80)],
        batches: [
          {
            id: 'R1',
            facilityId: 'R',
            medicineId: 'M',
            quantity: 5000,
            expiryDate: addDays(ASOF, 300),
          },
        ],
        consumption: [{ facilityId: 'R', medicineId: 'M', daily: steady(60, 5) }],
      }),
    );
    expect(r.procurement).toEqual([]);
  });

  it('rounds up to pack size', () => {
    const r = analyze(
      dataset({
        facilities: [facility('R', 15.5, 80)],
        medicines: [medicine({ packSize: 25 })],
        batches: [
          {
            id: 'R1',
            facilityId: 'R',
            medicineId: 'M',
            quantity: 100,
            expiryDate: addDays(ASOF, 300),
          },
        ],
        consumption: [{ facilityId: 'R', medicineId: 'M', daily: steady(60, 5) }],
      }),
    );
    expect(r.procurement).toHaveLength(1);
    expect((r.procurement[0]?.quantity ?? 1) % 25).toBe(0);
    expect(r.procurement[0]?.quantity).toBeGreaterThanOrEqual(25);
  });
});
