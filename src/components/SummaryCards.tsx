import type { AnalysisSummary } from '@/domain/analysis';
import { formatInr, formatUnits } from '@/lib/format';

export function SummaryCards({ summary, asOf }: { summary: AnalysisSummary; asOf: string }) {
  const cards: readonly (readonly [string, string])[] = [
    ['Critical shortages', String(summary.criticalCount)],
    ['High-risk shortages', String(summary.highCount)],
    ['Transfers proposed', String(summary.proposalCount)],
    ['Units redistributed', formatUnits(summary.unitsRedistributed)],
    ['Expiry waste at risk', formatInr(summary.wastageValueAtRisk)],
    ['Waste avoided by transfers', formatInr(summary.wastageValueAvoided)],
    ['Suggested purchases', formatInr(summary.procurementCost)],
  ];
  return (
    <section className="panel" aria-labelledby="summary-h">
      <h2 id="summary-h">Summary</h2>
      <p>
        <strong>{summary.headline}</strong> <span className="hint">Forecast as of {asOf}.</span>
      </p>
      <dl className="kpis">
        {cards.map(([label, value]) => (
          <div className="kpi" key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
