import { describe, expect, it } from 'vitest';
import { derive } from '../derive';
import { GSOC_DONE_IDS, GSOC_MILESTONES, minutesPerDayNeeded, planGsocGoal } from '../gsoc';
import { schedule } from '../scheduler';
import { addGsoc, allCourses, emptyDataset, importText, snapshotText } from './fixtures';

const byId = new Map(GSOC_MILESTONES.flatMap((m) => m.tasks.map(([id, , min]) => [id, { m: m.id, min }])));

describe('GSoC 2027 goal', () => {
  it('has the agreed milestones, dates and task minutes', () => {
    expect(GSOC_MILESTONES.map((m) => [m.id, m.start ?? null, m.due])).toEqual([
      ['gsoc-m1', null, '2026-12-31'],
      ['gsoc-m2', null, '2026-12-31'],
      ['gsoc-m3', null, '2027-01-10'],
      ['gsoc-m4', null, '2027-01-24'],
      ['gsoc-m5', null, '2027-02-17'],
      ['gsoc-m6', '2027-02-18', '2027-02-24'],
      ['gsoc-m7', null, '2027-03-14'],
      ['gsoc-m8', '2027-03-15', '2027-03-20'],
      ['gsoc-m9', '2027-03-21', '2027-04-28'],
    ]);
    expect(GSOC_MILESTONES.map((m) => m.tasks.map((t) => t[2]))).toEqual([
      [60, 45, 60, 30, 35, 60],
      [75, 30, 90, 20],
      [20, 45, 45, 90, 60, 60],
      [30, 45, 60, 60, 90, 45],
      [150, 60, 120, 180, 30, 120, 30, 45, 30, 60, 240, 20],
      [45, 60],
      [300, 45, 120, 180, 90, 45, 90, 105, 45],
      [30],
      [120],
    ]);
    expect(byId.get('gsoc-watch')).toEqual({ m: 'gsoc-m1', min: 35 });
  });

  it('ticks the tasks done on 24 Dec 2026 without counting time', () => {
    const g = planGsocGoal(emptyDataset(), '2026-12-25')!;
    expect(g.logs.map((l) => l.itemId).sort()).toEqual([...GSOC_DONE_IDS].sort());
    for (const l of g.logs) expect(l).toMatchObject({ date: '2026-12-24', minutesSpent: 0, backfill: true, complete: true });
  });

  it('adds the daily time its busiest stretch needs (Keep my old hours puts it back)', () => {
    const ds = emptyDataset();
    const g = addGsoc(ds, '2026-12-25', true);
    expect(g.addedPerDay).toBeGreaterThan(0);
    expect(ds.settings.gsocPrevWeekdayMinutes).toEqual([405, 345, 345, 345, 345, 345, 405]);
    expect(ds.settings.weekdayMinutes[1]).toBe(345 + g.addedPerDay);
    expect(minutesPerDayNeeded(ds.settings, '2026-12-25', new Map([['gsoc-m1', 0]]))).toBe(0);
  });

  it('finishes every milestone by its due date, never before its start, within half a day, beside the courses', () => {
    let ds = emptyDataset();
    addGsoc(ds, '2026-12-25', true);
    ds = importText(ds, snapshotText('2026-12-25', allCourses({ topics: 40, per: 4, minutes: 30, doneThrough: 30 }, 2, 2)), '2026-12-25').ds;
    const d = derive(ds);
    const p = schedule(ds, d, '2026-12-25', { horizonDays: 130 });
    for (const m of GSOC_MILESTONES) {
      const when = p.milestones.get(m.id);
      expect(when, m.id).toBeTruthy();
      expect(when! <= m.due, `${m.id} planned ${when}, due ${m.due}`).toBe(true);
    }
    const start = new Map(GSOC_MILESTONES.map((m) => [m.id, m.start]));
    for (const [k, day] of p.days.entries()) {
      const g = day.tasks.filter((t) => t.trackId === 'gsoc');
      // (once every course is finished, GSoC may use the whole day)
      if (k < 14) expect(g.reduce((s, t) => s + t.minutes, 0)).toBeLessThanOrEqual(Math.floor(day.capacity * 0.5) + 20);
      for (const t of g) {
        const s = start.get(t.topicId!);
        if (s) expect(day.date >= s).toBe(true);
      }
      if (day.capacity && k < 14) expect(day.tasks.some((t) => t.trackId === 'java-dsa')).toBe(true);
    }
  });
});
