import type { Explanation } from '@/domain/analysis';

/** A short paragraph built only from engine facts. Used directly, and as Gemini's input. */
export function ruleBasedNarrative(e: Explanation): string {
  const reasons = e.reasons.slice(0, 3).join(' ');
  const action = e.actions[0] ?? 'Review stock manually.';
  return `${e.headline} ${reasons} Recommended next step: ${action} Confidence is ${e.confidence}.`;
}
