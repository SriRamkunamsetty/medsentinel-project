import type { ExpiryAction, ExpiryRisk } from '@/domain/analysis';
import { formatInr, formatUnits, type Names } from '@/lib/format';

const ACTION_LABEL: Record<ExpiryAction, string> = {
  redistribute: 'Move to another facility',
  prioritise_dispensing: 'Use this batch first',
  return_or_donate: 'Return, donate or dispose',
  remove_expired: 'Remove expired stock',
  monitor: 'Monitor',
};

export function ExpiryTable({ expiry, names }: { expiry: readonly ExpiryRisk[]; names: Names }) {
  return (
    <section className="panel" aria-labelledby="expiry-h">
      <h2 id="expiry-h">Expiry wastage</h2>
      <p className="hint">
        Batches that will still hold stock on their expiry date, based on forecast use (oldest stock
        is used first).
      </p>
      {expiry.length === 0 ? (
        <p role="status">No batches are forecast to expire unused.</p>
      ) : (
        <div className="table-wrap" role="region" aria-label="Expiry wastage table" tabIndex={0}>
          <table>
            <caption>{expiry.length} batches need an expiry action</caption>
            <thead>
              <tr>
                <th scope="col">Medicine and facility</th>
                <th scope="col">Batch</th>
                <th scope="col">Expires</th>
                <th scope="col" className="num">
                  Units left unused
                </th>
                <th scope="col" className="num">
                  Value
                </th>
                <th scope="col">Recommended action</th>
              </tr>
            </thead>
            <tbody>
              {expiry.map((e) => (
                <tr key={e.batchId}>
                  <th scope="row">
                    {names.medicine[e.medicineId] ?? e.medicineId}
                    <br />
                    <span className="hint">{names.facility[e.facilityId] ?? e.facilityId}</span>
                  </th>
                  <td>{e.batchId}</td>
                  <td>
                    {e.expiryDate}
                    <br />
                    <span className="hint">
                      {e.daysToExpiry < 0 ? 'Already expired' : `in ${e.daysToExpiry} days`}
                    </span>
                  </td>
                  <td className="num">{formatUnits(e.projectedUnused)}</td>
                  <td className="num">{formatInr(e.valueAtRisk)}</td>
                  <td>
                    <strong>{ACTION_LABEL[e.action]}</strong>
                    <br />
                    <span className="hint">{e.recommendation}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
