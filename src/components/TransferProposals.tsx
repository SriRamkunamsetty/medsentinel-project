'use client';

import { useMemo, useState } from 'react';
import type { TransferProposal } from '@/domain/analysis';
import { toCsv } from '@/lib/csv';
import { coverText, plural, type Names } from '@/lib/format';

type Decision = 'pending' | 'approved' | 'rejected';

const STATUS_TEXT: Record<Decision, string> = {
  pending: 'Waiting for approval',
  approved: 'Approved',
  rejected: 'Rejected',
};

/**
 * Transfer proposals with an approve / reject workflow for authorised staff.
 * Decisions live in memory only (demo): nothing is sent to a server or any supplier.
 */
export function TransferProposals({
  proposals,
  names,
}: {
  proposals: readonly TransferProposal[];
  names: Names;
}) {
  const [decisions, setDecisions] = useState<Readonly<Record<string, Decision>>>({});
  const [announcement, setAnnouncement] = useState('');

  const label = (p: TransferProposal) =>
    `${p.quantity} units of ${names.medicine[p.medicineId] ?? p.medicineId} from ${names.facility[p.fromFacilityId] ?? p.fromFacilityId} to ${names.facility[p.toFacilityId] ?? p.toFacilityId}`;

  const decide = (p: TransferProposal, decision: Decision) => {
    setDecisions((prev) => ({ ...prev, [p.id]: decision }));
    setAnnouncement(`Transfer ${p.id} ${STATUS_TEXT[decision].toLowerCase()}: ${label(p)}.`);
  };

  const approved = useMemo(
    () => proposals.filter((p) => decisions[p.id] === 'approved'),
    [proposals, decisions],
  );

  const exportApproved = () => {
    const rows: (string | number)[][] = [
      ['Proposal', 'Medicine', 'From', 'To', 'Units', 'Distance km', 'ETA days', 'Batches'],
      ...approved.map((p) => [
        p.id,
        names.medicine[p.medicineId] ?? p.medicineId,
        names.facility[p.fromFacilityId] ?? p.fromFacilityId,
        names.facility[p.toFacilityId] ?? p.toFacilityId,
        p.quantity,
        p.distanceKm,
        p.etaDays,
        p.allocations.map((a) => `${a.batchId}:${a.quantity}`).join(' | '),
      ]),
    ];
    const blob = new Blob([toCsv(rows)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'approved-transfers.csv';
    link.click();
    URL.revokeObjectURL(url);
    setAnnouncement(`Exported ${plural(approved.length, 'approved transfer')}.`);
  };

  return (
    <section className="panel" aria-labelledby="transfers-h">
      <h2 id="transfers-h">Proposed stock transfers</h2>
      <p className="hint">
        Each proposal passed every safety check below. Approval is for authorised staff only; in
        this demo decisions are not saved or sent anywhere.
      </p>

      {proposals.length === 0 ? (
        <p role="status">No safe transfers are available. See purchase recommendations.</p>
      ) : (
        <>
          <div className="btn-row">
            <button
              className="btn btn--secondary"
              type="button"
              onClick={exportApproved}
              disabled={approved.length === 0}
            >
              Download approved transfers (CSV)
            </button>
          </div>
          <p role="status" aria-live="polite" className="visually-hidden">
            {announcement}
          </p>
          <ul className="cards">
            {proposals.map((p) => {
              const decision = decisions[p.id] ?? 'pending';
              const from = names.facility[p.fromFacilityId] ?? p.fromFacilityId;
              const to = names.facility[p.toFacilityId] ?? p.toFacilityId;
              const medicine = names.medicine[p.medicineId] ?? p.medicineId;
              return (
                <li className="card" key={p.id} aria-label={`Transfer ${p.id}`}>
                  <h3>
                    {p.quantity} × {medicine}
                  </h3>
                  <p>
                    <strong>{from}</strong> → <strong>{to}</strong>
                    <br />
                    <span className="hint">
                      {p.distanceKm} km, arrives in {plural(p.etaDays, 'day')}. Reference {p.id}.
                    </span>
                  </p>
                  <p>{p.rationale}</p>
                  <p>
                    Cover at {to}: {coverText(p.recipientCoverBeforeDays)} →{' '}
                    {coverText(p.recipientCoverAfterDays)}.
                  </p>
                  <ul className="checks" aria-label="Safety checks">
                    {p.checks.map((c) => (
                      <li key={c.id} className={c.passed ? undefined : 'fail'}>
                        <span className="visually-hidden">
                          {c.passed ? 'Passed: ' : 'Failed: '}
                        </span>
                        {c.label}. <span className="hint">{c.detail}</span>
                      </li>
                    ))}
                  </ul>
                  <p>
                    Status:{' '}
                    <span className={`status status--${decision}`}>{STATUS_TEXT[decision]}</span>
                  </p>
                  <div className="btn-row">
                    <button
                      className="btn"
                      type="button"
                      onClick={() => decide(p, 'approved')}
                      disabled={decision === 'approved'}
                      aria-label={`Approve transfer ${p.id}`}
                    >
                      Approve
                    </button>
                    <button
                      className="btn btn--secondary"
                      type="button"
                      onClick={() => decide(p, 'rejected')}
                      disabled={decision === 'rejected'}
                      aria-label={`Reject transfer ${p.id}`}
                    >
                      Reject
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}
