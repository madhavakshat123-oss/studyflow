import type { ISODate } from './types';

// Dates are plain 'YYYY-MM-DD' strings in the user's local zone. Arithmetic
// goes through UTC so daylight-saving changes can't shift a day.

export function toISO(d: Date): ISODate {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function today(): ISODate {
  return toISO(new Date());
}

function parse(date: ISODate): number {
  const [y, m, d] = date.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function fromUTC(ms: number): ISODate {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

export function addDays(date: ISODate, n: number): ISODate {
  return fromUTC(parse(date) + n * 86400000);
}

export function diffDays(a: ISODate, b: ISODate): number {
  // a - b in whole days
  return Math.round((parse(a) - parse(b)) / 86400000);
}

export function weekday(date: ISODate): number {
  return new Date(parse(date)).getUTCDay();
}

export function startOfWeek(date: ISODate, weekStartsOn: 0 | 1): ISODate {
  const wd = weekday(date);
  const back = (wd - weekStartsOn + 7) % 7;
  return addDays(date, -back);
}

export function startOfMonth(date: ISODate): ISODate {
  return date.slice(0, 8) + '01';
}

export function range(from: ISODate, days: number): ISODate[] {
  return Array.from({ length: days }, (_, i) => addDays(from, i));
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function fmtShort(date: ISODate): string {
  const [, m, d] = date.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]}`;
}

export function fmtLong(date: ISODate, ref?: ISODate): string {
  const [y, m, d] = date.split('-').map(Number);
  const base = `${DAYS[weekday(date)]}, ${d} ${MONTHS[m - 1]}`;
  if (ref && date.slice(0, 4) !== ref.slice(0, 4)) return `${base} ${y}`;
  return base;
}

export function fmtDay(date: ISODate): string {
  return DAYS[weekday(date)];
}

export function relativeDay(date: ISODate, ref: ISODate): string {
  const d = diffDays(date, ref);
  if (d === 0) return 'Today';
  if (d === 1) return 'Tomorrow';
  if (d === -1) return 'Yesterday';
  if (d > 1 && d < 7) return fmtDay(date);
  return fmtShort(date);
}

export function fmtMinutes(min: number): string {
  const m = Math.round(min);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? `${h}h ${r}m` : `${h}h`;
}
