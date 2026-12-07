import type { RiskLevel } from '@/domain/types';
import { LEVEL_LABEL, LEVEL_SHAPE } from '@/lib/format';

export function RiskBadge({ level }: { level: RiskLevel }) {
  return (
    <span className={`badge badge--${level}`}>
      <span aria-hidden="true">{LEVEL_SHAPE[level]}</span>
      {LEVEL_LABEL[level]}
    </span>
  );
}
