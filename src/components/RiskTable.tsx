import type { StockRisk } from '@/domain/analysis';
import { coverText, formatUnits, type Names } from '@/lib/format';
import { RiskBadge } from './Badge';
import { Sparkline } from './Sparkline';

function Rows({ risks, names }: { risks: readonly StockRisk[]; names: Names }) {
  return (
    <>
      {risks.map((r) => {
        const facility = names.facility[r.facilityId] ?? r.facilityId;
        const medicine = names.medicine[r.medicineId] ?? r.medicineId;
        const last = r.projection[r.projection.length - 1] ?? 0;
        return (
          <tr key={`${r.facilityId}|${r.medicineId}`}>
            <th scope="row">
              {medicine}
              <br />
              <span className="hint">{facility}</span>
            </th>
            <td>
              <RiskBadge level={r.level} />
            </td>
            <td className="num">{formatUnits(r.usableStock)}</td>
            <td className="num">{r.dailyDemand.toFixed(1)}</td>
            <td>
              {r.stockoutDay === null
                ? coverText(r.daysOfCover)
                : `${coverText(r.stockoutDay)} (${r.stockoutDate})`}
            </td>
            <td>
              <Sparkline
                values={r.projection}
                label={`Projected stock at ${facility}: ${formatUnits(r.usableStock)} units now, ${formatUnits(last)} units in ${r.projection.length} days.`}
              />
            </td>
          </tr>
        );
      })}
    </>
  );
}

function Head() {
  return (
    <thead>
      <tr>
        <th scope="col">Medicine and facility</th>
        <th scope="col">Risk</th>
        <th scope="col" className="num">
          Units in date
        </th>
        <th scope="col" className="num">
          Demand per day
        </th>
        <th scope="col">Runs out</th>
        <th scope="col">Stock outlook</th>
      </tr>
    </thead>
  );
}

export function RiskTable({ risks, names }: { risks: readonly StockRisk[]; names: Names }) {
  const atRisk = risks.filter((r) => r.level !== 'low');
  const fine = risks.filter((r) => r.level === 'low');
  return (
    <section className="panel" aria-labelledby="risk-h">
      <h2 id="risk-h">Predicted shortages</h2>
      <p className="hint">
        Most urgent first. Risk looks at when stock runs out compared with the supplier lead time.
      </p>
      {atRisk.length === 0 ? (
        <p role="status">No shortages are forecast in this window.</p>
      ) : (
        <div
          className="table-wrap"
          role="region"
          aria-label="Predicted shortages table"
          tabIndex={0}
        >
          <table>
            <caption>{atRisk.length} medicine and facility combinations need attention</caption>
            <Head />
            <tbody>
              <Rows risks={atRisk} names={names} />
            </tbody>
          </table>
        </div>
      )}
      {fine.length > 0 && (
        <details>
          <summary>Show the {fine.length} combinations with no shortage risk</summary>
          <div className="table-wrap" role="region" aria-label="Low-risk table" tabIndex={0}>
            <table>
              <caption className="visually-hidden">Combinations with low shortage risk</caption>
              <Head />
              <tbody>
                <Rows risks={fine} names={names} />
              </tbody>
            </table>
          </div>
        </details>
      )}
    </section>
  );
}
