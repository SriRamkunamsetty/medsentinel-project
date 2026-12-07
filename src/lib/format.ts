import type { Dataset, RiskLevel } from '@/domain/types';

export interface Names {
  readonly facility: Readonly<Record<string, string>>;
  readonly medicine: Readonly<Record<string, string>>;
}

export function namesOf(dataset: Dataset): Names {
  return {
    facility: Object.fromEntries(dataset.facilities.map((f) => [f.id, f.name])),
    medicine: Object.fromEntries(dataset.medicines.map((m) => [m.id, m.name])),
  };
}

export const formatInr = (value: number): string =>
  new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(value);

export const formatUnits = (value: number): string => Math.round(value).toLocaleString('en-IN');

export const plural = (n: number, one: string, many = `${one}s`): string =>
  `${n} ${n === 1 ? one : many}`;

export const LEVEL_LABEL: Record<RiskLevel, string> = {
  critical: 'Critical',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
};

/** Decorative shape so risk is never conveyed by colour alone (text label is always present). */
export const LEVEL_SHAPE: Record<RiskLevel, string> = {
  critical: '▲',
  high: '◆',
  medium: '■',
  low: '●',
};

export function coverText(days: number | null, cap = 120): string {
  if (days === null) return 'No recent demand';
  return days >= cap ? `${cap}+ days` : plural(days, 'day');
}
