import type { ISODate } from '@/domain/types';

const MS_PER_DAY = 86_400_000;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Parses `YYYY-MM-DD` to a UTC day number. Throws on malformed or impossible dates. */
export function toDayNumber(date: ISODate): number {
  const match = ISO_DATE.exec(date);
  if (!match) throw new RangeError(`Invalid ISO date: ${date}`);
  const [, y, m, d] = match;
  const ms = Date.UTC(Number(y), Number(m) - 1, Number(d));
  const check = new Date(ms);
  if (
    check.getUTCFullYear() !== Number(y) ||
    check.getUTCMonth() !== Number(m) - 1 ||
    check.getUTCDate() !== Number(d)
  ) {
    throw new RangeError(`Invalid calendar date: ${date}`);
  }
  return Math.round(ms / MS_PER_DAY);
}

export function isValidIsoDate(date: string): boolean {
  try {
    toDayNumber(date);
    return true;
  } catch {
    return false;
  }
}

/** Whole days from `from` to `to` (negative if `to` is earlier). */
export function daysBetween(from: ISODate, to: ISODate): number {
  return toDayNumber(to) - toDayNumber(from);
}

export function addDays(date: ISODate, days: number): ISODate {
  const ms = (toDayNumber(date) + days) * MS_PER_DAY;
  return new Date(ms).toISOString().slice(0, 10);
}

/** 0 = Sunday … 6 = Saturday. */
export function weekday(date: ISODate): number {
  return new Date(toDayNumber(date) * MS_PER_DAY).getUTCDay();
}

export function todayUtc(now: Date = new Date()): ISODate {
  return now.toISOString().slice(0, 10);
}
