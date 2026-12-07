import type { Explanation } from '@/domain/analysis';
import type { AnalysisQuery } from '@/lib/schemas';
import { LEVEL_LABEL, type Names } from '@/lib/format';
import { ExplainButton } from './ExplainButton';

export function Explanations({
  explanations,
  names,
  query,
}: {
  explanations: readonly Explanation[];
  names: Names;
  query: AnalysisQuery;
}) {
  return (
    <section className="panel" aria-labelledby="why-h">
      <h2 id="why-h">Why this is happening and what to do</h2>
      <p className="hint">
        Every statement comes from a number the forecast produced, so it can be checked.
      </p>
      {explanations.length === 0 ? (
        <p role="status">Nothing needs explaining: no shortages are forecast.</p>
      ) : (
        explanations.map((e) => (
          <details key={`${e.facilityId}|${e.medicineId}`}>
            <summary>
              {LEVEL_LABEL[e.level]}: {names.medicine[e.medicineId] ?? e.medicineId} at{' '}
              {names.facility[e.facilityId] ?? e.facilityId}
            </summary>
            <div className="explain-body">
              <p>
                <strong>{e.headline}</strong>
              </p>
              <div>
                <h3>Why</h3>
                <ul>
                  {e.reasons.map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
              </div>
              <div>
                <h3>Facilities involved</h3>
                <p>{e.affectedFacilityIds.map((id) => names.facility[id] ?? id).join(', ')}</p>
              </div>
              <div>
                <h3>Recommended actions</h3>
                <ol>
                  {e.actions.map((a) => (
                    <li key={a}>{a}</li>
                  ))}
                </ol>
              </div>
              <p className="hint">
                Confidence: {e.confidence}. {e.confidenceBasis}
              </p>
              <ExplainButton facilityId={e.facilityId} medicineId={e.medicineId} query={query} />
            </div>
          </details>
        ))
      )}
    </section>
  );
}
