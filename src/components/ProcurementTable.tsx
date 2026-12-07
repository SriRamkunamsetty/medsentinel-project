import type { ProcurementLine } from '@/domain/analysis';
import { formatInr, formatUnits, type Names } from '@/lib/format';

const URGENCY_LABEL = {
  expedite: 'Expedite now',
  order_now: 'Order now',
  plan: 'Plan',
} as const;

export function ProcurementTable({
  lines,
  names,
}: {
  lines: readonly ProcurementLine[];
  names: Names;
}) {
  return (
    <section className="panel" aria-labelledby="proc-h">
      <h2 id="proc-h">Purchase recommendations</h2>
      <p className="hint">
        What to buy after transfers, so stock covers the supplier lead time, the planning window and
        a safety buffer.
      </p>
      {lines.length === 0 ? (
        <p role="status">No purchases are needed right now.</p>
      ) : (
        <div
          className="table-wrap"
          role="region"
          aria-label="Purchase recommendations table"
          tabIndex={0}
        >
          <table>
            <caption>{lines.length} suggested purchase orders</caption>
            <thead>
              <tr>
                <th scope="col">Medicine and facility</th>
                <th scope="col">Priority</th>
                <th scope="col" className="num">
                  Quantity
                </th>
                <th scope="col" className="num">
                  Estimated cost
                </th>
                <th scope="col">Order by</th>
                <th scope="col">Why</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l) => (
                <tr key={`${l.facilityId}|${l.medicineId}`}>
                  <th scope="row">
                    {names.medicine[l.medicineId] ?? l.medicineId}
                    <br />
                    <span className="hint">{names.facility[l.facilityId] ?? l.facilityId}</span>
                  </th>
                  <td>
                    <strong>{URGENCY_LABEL[l.urgency]}</strong>
                  </td>
                  <td className="num">{formatUnits(l.quantity)}</td>
                  <td className="num">{formatInr(l.estimatedCost)}</td>
                  <td>{l.orderByDate}</td>
                  <td>{l.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
