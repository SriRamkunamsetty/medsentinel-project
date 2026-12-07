'use client';

import { useId, useState } from 'react';
import type { AnalysisQuery } from '@/lib/schemas';

interface Props {
  readonly facilityId: string;
  readonly medicineId: string;
  readonly query: AnalysisQuery;
}

type State =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading' }
  | { readonly kind: 'done'; readonly text: string; readonly source: string }
  | { readonly kind: 'error' };

/** Asks the server for a plain-language summary. Uses Gemini when configured, rules otherwise. */
export function ExplainButton({ facilityId, medicineId, query }: Props) {
  const [state, setState] = useState<State>({ kind: 'idle' });
  const regionId = useId();

  const run = async () => {
    setState({ kind: 'loading' });
    try {
      const response = await fetch('/api/explain', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          facilityId,
          medicineId,
          scenario: query.scenario,
          horizon: query.horizon,
          demand: query.demand,
        }),
      });
      if (!response.ok) throw new Error(String(response.status));
      const data: unknown = await response.json();
      const text =
        typeof data === 'object' && data !== null
          ? (data as { narrative?: unknown }).narrative
          : undefined;
      const source =
        typeof data === 'object' && data !== null
          ? (data as { source?: unknown }).source
          : undefined;
      if (typeof text !== 'string') throw new Error('bad response');
      setState({
        kind: 'done',
        text,
        source:
          source === 'gemini'
            ? 'Written by Gemini from the facts above'
            : 'Built from the facts above',
      });
    } catch {
      setState({ kind: 'error' });
    }
  };

  return (
    <div>
      <button
        className="btn btn--secondary"
        type="button"
        onClick={run}
        disabled={state.kind === 'loading'}
        aria-describedby={regionId}
      >
        {state.kind === 'loading' ? 'Writing summary…' : 'Write a plain-language summary'}
      </button>
      <div id={regionId} role="status" aria-live="polite">
        {state.kind === 'done' && (
          <p className="narrative">
            {state.text} <span className="hint">({state.source}.)</span>
          </p>
        )}
        {state.kind === 'error' && (
          <p className="hint">
            The summary could not be created. The details above are still correct.
          </p>
        )}
      </div>
    </div>
  );
}
