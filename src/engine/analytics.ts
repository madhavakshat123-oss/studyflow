import { addDays, diffDays, range, startOfMonth, startOfWeek } from './dates';
import { type Derived, live, sortLogs } from './derive';
import { nextRevision } from './revisions';
import { capacityFor } from './scheduler';
import type { Dataset, ISODate, RevisionStage } from './types';

export function minutesByDate(ds: Dataset): Map<ISODate, number> {
  const m = new Map<ISODate, number>();
  for (const l of live(ds.logs)) {
    if (l.backfill) continue;
    m.set(l.date, (m.get(l.date) ?? 0) + (l.minutesSpent || 0));
  }
  return m;
}

export function minutesByTrackInRange(ds: Dataset, from: ISODate, to: ISODate): Map<string, number> {
  const m = new Map<string, number>();
  for (const l of live(ds.logs)) {
    if (l.backfill || l.date < from || l.date > to) continue;
    m.set(l.trackId, (m.get(l.trackId) ?? 0) + (l.minutesSpent || 0));
  }
  return m;
}

export interface DailyPoint {
  date: ISODate;
  target: number;
  actual: number;
}

export function dailySeries(ds: Dataset, end: ISODate, days: number): DailyPoint[] {
  const byDate = minutesByDate(ds);
  return range(addDays(end, -(days - 1)), days).map((date) => ({
    date,
    target: capacityFor(ds, date),
    actual: byDate.get(date) ?? 0,
  }));
}

export interface PeriodPoint {
  start: ISODate;
  target: number;
  actual: number;
}

export function weeklySeries(ds: Dataset, end: ISODate, weeks: number): PeriodPoint[] {
  const byDate = minutesByDate(ds);
  const lastStart = startOfWeek(end, ds.settings.weekStartsOn);
  const out: PeriodPoint[] = [];
  for (let w = weeks - 1; w >= 0; w--) {
    const start = addDays(lastStart, -7 * w);
    let target = 0;
    let actual = 0;
    for (const date of range(start, 7)) {
      if (date > end) break;
      target += capacityFor(ds, date);
      actual += byDate.get(date) ?? 0;
    }
    out.push({ start, target, actual });
  }
  return out;
}

export function monthlySeries(ds: Dataset, end: ISODate, months: number): PeriodPoint[] {
  const byDate = minutesByDate(ds);
  const out: PeriodPoint[] = [];
  let [y, m] = end.split('-').map(Number);
  const starts: ISODate[] = [];
  for (let i = 0; i < months; i++) {
    starts.unshift(`${y}-${String(m).padStart(2, '0')}-01`);
    m--;
    if (m === 0) {
      m = 12;
      y--;
    }
  }
  for (const start of starts) {
    let target = 0;
    let actual = 0;
    let date = start;
    while (startOfMonth(date) === start && date <= end) {
      target += capacityFor(ds, date);
      actual += byDate.get(date) ?? 0;
      date = addDays(date, 1);
    }
    out.push({ start, target, actual });
  }
  return out;
}

/** Remaining course minutes at the end of each day, from today's course list. */
export function backlogSeries(ds: Dataset, d: Derived, end: ISODate, days: number): { date: ISODate; remaining: number }[] {
  const total = [...d.tracks.values()].filter((t) => t.track.active).reduce((s, t) => s + t.minutesTotal, 0);
  const progress = new Map<string, number>();
  const logs = sortLogs(live(ds.logs)).filter((l) => l.kind === 'item' && l.itemId && d.items.has(l.itemId));
  const dates = range(addDays(end, -(days - 1)), days);
  let li = 0;
  let done = 0;
  const out: { date: ISODate; remaining: number }[] = [];
  const apply = (upTo: ISODate) => {
    while (li < logs.length && logs[li].date <= upTo) {
      const l = logs[li++];
      const it = d.items.get(l.itemId!)!;
      if (!d.tracks.get(it.item.trackId)?.track.active) continue;
      const prev = progress.get(l.itemId!) ?? 0;
      const next = Math.min(it.item.durationMin, l.complete ? it.item.durationMin : prev + (l.progressMin ?? 0));
      progress.set(l.itemId!, next);
      done += next - prev;
    }
  };
  // Work done before StudyFlow (backfill) counts as already done at the start.
  const backfill = logs.filter((l) => l.backfill);
  const regular = logs.filter((l) => !l.backfill);
  logs.length = 0;
  logs.push(...backfill.map((l) => ({ ...l, date: '0000-01-01' })), ...regular);
  for (const date of dates) {
    apply(date);
    out.push({ date, remaining: Math.max(0, total - done) });
  }
  return out;
}

export interface RevisionStats {
  due: number;
  done: number;
  onTime: number;
  rate: number; // done / due
  onTimeRate: number;
}

/** Revisions that have fallen due so far, and how many were done (on time = within a day). */
export function revisionStats(d: Derived, todayDate: ISODate): RevisionStats {
  let due = 0;
  let done = 0;
  let onTime = 0;
  for (const ts of d.topics.values()) {
    if (!ts.watchedOn) continue;
    const light = !!d.tracks.get(ts.topic.trackId)?.track.syllabusFirst;
    const open = d.syllabusOpen.has(ts.topic.trackId);
    const sofar: Partial<Record<RevisionStage, ISODate>> = {};
    for (let guard = 0; guard < 4; guard++) {
      const nx = nextRevision({ finishedOn: ts.watchedOn, backfilled: ts.backfilled, done: sofar, weak: ts.weak, light });
      if (!nx || nx.due > todayDate) break;
      if (open && (nx.stage === 'D30' || ts.backfilled)) break; // held for the final revision
      due++;
      const doneOn = ts.revisionsDone[nx.stage];
      if (!doneOn) break; // later stages are not due until this one is done
      done++;
      if (diffDays(doneOn, nx.due) <= 1) onTime++;
      sofar[nx.stage] = doneOn;
    }
  }
  return { due, done, onTime, rate: due ? done / due : 1, onTimeRate: due ? onTime / due : 1 };
}

export interface Consistency {
  streak: number;
  activeDays30: number;
  avgPerDay7: number;
  heat: { date: ISODate; minutes: number }[];
}

export function consistency(ds: Dataset, todayDate: ISODate): Consistency {
  const byDate = minutesByDate(ds);
  let streak = 0;
  // A streak survives until the end of today even if today is not logged yet;
  // rest days neither count nor break it.
  let cursor = (byDate.get(todayDate) ?? 0) > 0 ? todayDate : addDays(todayDate, -1);
  for (let i = 0; i < 1000; i++) {
    const m = byDate.get(cursor) ?? 0;
    if (m > 0) streak++;
    else if (capacityFor(ds, cursor) !== 0) break;
    cursor = addDays(cursor, -1);
  }
  const last30 = range(addDays(todayDate, -29), 30);
  const heat = last30.map((date) => ({ date, minutes: byDate.get(date) ?? 0 }));
  const activeDays30 = heat.filter((h) => h.minutes > 0).length;
  const avgPerDay7 = range(addDays(todayDate, -6), 7).reduce((s, dt) => s + (byDate.get(dt) ?? 0), 0) / 7;
  return { streak, activeDays30, avgPerDay7, heat };
}

export function totalMinutes(ds: Dataset): number {
  return live(ds.logs).reduce((s, l) => s + (l.backfill ? 0 : l.minutesSpent || 0), 0);
}
