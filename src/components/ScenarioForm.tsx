import { SCENARIO_IDS, SCENARIO_LABELS } from '@/data/simulated';
import {
  DEMAND_MAX_PERCENT,
  DEMAND_MIN_PERCENT,
  HORIZON_OPTIONS,
  type AnalysisQuery,
} from '@/lib/schemas';

/** A plain GET form: works without JavaScript, is fully keyboard accessible, and is shareable by URL. */
export function ScenarioForm({ query }: { query: AnalysisQuery }) {
  return (
    <section className="panel controls-panel" aria-labelledby="scenario-h">
      <h2 id="scenario-h">Choose a scenario</h2>
      <p className="hint">
        All data is simulated. Change the options and press &ldquo;Update forecast&rdquo; to see how
        the plan changes.
      </p>
      <form method="get" action="/">
        <div className="controls">
          <div className="field">
            <label htmlFor="scenario">Dataset</label>
            <select id="scenario" name="scenario" defaultValue={query.scenario}>
              {SCENARIO_IDS.map((id) => (
                <option key={id} value={id}>
                  {SCENARIO_LABELS[id]}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="horizon">Planning window</label>
            <select id="horizon" name="horizon" defaultValue={String(query.horizon)}>
              {HORIZON_OPTIONS.map((d) => (
                <option key={d} value={d}>
                  {d} days
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="demand">
              Demand compared with normal: <output htmlFor="demand">{query.demand}%</output>
            </label>
            <input
              id="demand"
              name="demand"
              type="range"
              min={DEMAND_MIN_PERCENT}
              max={DEMAND_MAX_PERCENT}
              step={10}
              defaultValue={query.demand}
              aria-describedby="demand-help"
            />
            <span id="demand-help" className="hint">
              Try 150% to simulate an outbreak.
            </span>
          </div>
          <div>
            <button className="btn" type="submit">
              Update forecast
            </button>
          </div>
        </div>
      </form>
    </section>
  );
}
