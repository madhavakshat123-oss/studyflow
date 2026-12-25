// The acceptance checks from the rebuild brief, on made-up data shaped like a real SigmaX learner's.
import { describe, expect, it } from 'vitest';
import { addDays } from '../dates';
import { exportBackupText, parseBackup, rowsToWrite } from '../backup';
import { derive } from '../derive';
import { GSOC_MILESTONES } from '../gsoc';
import { schedule } from '../scheduler';
import type { Dataset } from '../types';
import { addGsoc, allCourses, doDay, emptyDataset, importText, log, plan, snapshotText } from './fixtures';

const JAVA = { topics: 40, per: 4, minutes: 30 };
const TODAY = '2026-12-25';

/** A StudyFlow history like the one in a real backup: first import on 17 Dec, lectures ticked in StudyFlow since. */
function history(): Dataset {
  let ds = emptyDataset();
  addGsoc(ds, '2026-12-17', true);
  ds = importText(ds, snapshotText('2026-12-17', allCourses({ ...JAVA, doneThrough: 20 }, 3, 12)), '2026-12-17').ds;
  // Ticked in StudyFlow on 23-24 Dec: Topic 6 (all), Topic 7 L1-L4, Topic 8 L1-L4, Topic 9 L1-L3
  const ticks = ['6 · Lecture 1', '6 · Lecture 2', '6 · Lecture 3', '6 · Lecture 4', '7 · Lecture 1', '7 · Lecture 2', '7 · Lecture 3', '7 · Lecture 4', '8 · Lecture 1', '8 · Lecture 2', '8 · Lecture 3', '8 · Lecture 4', '9 · Lecture 1', '9 · Lecture 2', '9 · Lecture 3'];
  for (const [k, t] of ticks.entries()) {
    const it = ds.items.find((i) => i.title === `Topic ${t}`)!;
    ds = log(ds, { date: k < 8 ? '2026-12-23' : '2026-12-24', kind: 'item', trackId: 'java-dsa', itemId: it.id, topicId: it.topicId, progressMin: 30, complete: true, minutesSpent: 30 });
  }
  return ds;
}

/** Today's fresh Apna copy: done through Topic 8 · Lecture 4, but Topic 7 · Lecture 2 skipped; Topic 9 not started. */
const recent = Object.fromEntries(Array.from({ length: 12 }, (_, k) => [`Topic ${6 + Math.floor(k / 4)} · Lecture ${(k % 4) + 1}`, '2026-12-23']));
const freshCopy = (extra: Parameters<typeof allCourses>[0] = {}) =>
  snapshotText(TODAY, allCourses({ ...JAVA, doneThrough: 32, done: recent, skip: ['Topic 7 · Lecture 2'], ...extra }, 3, 12));

describe('acceptance', () => {
  it('1. Today’s first Java DSA lecture is exactly the first unfinished Java lecture on Apna; none earlier, none skipped', () => {
    const { ds } = importText(history(), freshCopy(), TODAY);
    const p = plan(ds, TODAY);
    const java = p.days.flatMap((d) => d.tasks.filter((t) => t.trackId === 'java-dsa' && t.type === 'item'));
    expect(java[0].title).toBe('Topic 9 · Lecture 1');
    // lectures follow Apna order with nothing skipped
    const order = derive(ds).itemsByTrack.get('java-dsa')!.filter((i) => derive(ds).items.get(i.id)!.syllabus);
    const firstIdx = order.findIndex((i) => i.title === 'Topic 9 · Lecture 1');
    const titles = [...new Set(java.map((t) => t.title))];
    expect(titles).toEqual(order.slice(firstIdx, firstIdx + titles.length).map((i) => i.title));
    expect(derive(ds).items.get(ds.items.find((i) => i.title === 'Topic 7 · Lecture 2')!.id)!.done).toBe(true);
  });

  it('2. a lecture ticked in StudyFlow but not done on Apna is un-ticked by the next import (and the undo list brings it back)', () => {
    const r = importText(history(), freshCopy(), TODAY);
    const t91 = r.ds.items.find((i) => i.title === 'Topic 9 · Lecture 1')!;
    expect(derive(r.ds).items.get(t91.id)!.done).toBe(false);
    expect(r.plan.perTrack['java-dsa'].undone).toBe(3);
    const restored = { ...r.ds, logs: r.ds.logs.map((l) => (r.plan.undo.includes(l.id) ? { ...l, deleted: false } : l)) };
    expect(derive(restored).items.get(t91.id)!.done).toBe(true);
  });

  it('3. a finished topic re-watched on Apna yesterday does not appear as a revision today', () => {
    const base = importText(history(), freshCopy(), TODAY).ds;
    const tasks = plan(base, TODAY).days[0].tasks;
    const javaRev = tasks.find((t) => t.trackId === 'java-dsa' && t.type === 'revision')!;
    const webRev = tasks.find((t) => t.trackId === 'web-dev' && t.type === 'revision')!;
    expect(javaRev && webRev).toBeTruthy();
    const javaTopic = base.topics.find((t) => t.id === javaRev.topicId)!.title;
    const webTopic = base.topics.find((t) => t.id === webRev.topicId)!.title;
    // Re-watch one lecture of each yesterday, then import a fresh copy
    const rewatched = { [`${javaTopic} · Lecture 1`]: '2026-12-24' };
    let text = freshCopy({ rewatched });
    text = text.replace(/\["w0","Web Dev 1","ivideo",1500,1,1500,(\d+)\]/, (_m) => `["w0","Web Dev 1","ivideo",1500,1,1500,${Math.floor(Date.parse('2026-12-24T18:00:00+05:30') / 1000)}]`);
    const after = importText(base, text, TODAY);
    expect(after.plan.perTrack['java-dsa']?.revised).toBe(1);
    expect(after.plan.perTrack['web-dev']?.revised).toBe(1);
    const today = plan(after.ds, TODAY).days[0].tasks.filter((t) => t.type === 'revision');
    expect(today.some((t) => t.topicId === javaRev.topicId)).toBe(false);
    expect(today.some((t) => t.topicId === webRev.topicId)).toBe(false);
    expect(webTopic).toBe('Web Dev part 1');
  });

  it('4. every study day has Java DSA lectures plus one short Java revision; Java keeps ~40% of non-GSoC time after a Java-heavy week', () => {
    let ds = importText(history(), freshCopy(), TODAY).ds;
    // 21-24 Dec: 4 hours of Java a day logged
    const t = ds.items.find((i) => i.title === 'Topic 9 · Lecture 1')!;
    for (const date of ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24']) ds = log(ds, { date, kind: 'practice', trackId: 'java-dsa', topicId: t.topicId, attempted: 0, solvedUnaided: 0, minutesSpent: 240 });
    const p = plan(ds, TODAY);
    for (const day of p.days) {
      if (!day.capacity || day.date > (p.syllabusDone.get('java-dsa') ?? '9999')) continue;
      const java = day.tasks.filter((x) => x.trackId === 'java-dsa');
      expect(java.some((x) => x.type === 'item')).toBe(true);
      const revs = java.filter((x) => x.type === 'revision');
      expect(revs.length).toBeGreaterThanOrEqual(1);
      expect(revs.reduce((s, x) => s + x.minutes, 0)).toBeLessThanOrEqual(Math.floor(day.capacity * 0.1));
      const goal = day.tasks.filter((x) => x.trackId === 'gsoc').reduce((s, x) => s + x.minutes, 0);
      const share = java.reduce((s, x) => s + x.minutes, 0) / (day.capacity - goal);
      expect(share).toBeGreaterThan(0.33);
    }
  });

  it('5. over two months of partly-done days: no day exceeds capacity + 10%, no revision is dropped, GSoC milestones finish on time', () => {
    let ds = importText(history(), freshCopy(), TODAY).ds;
    let rnd = 11;
    const rand = () => ((rnd = (rnd * 48271) % 2147483647) / 2147483647);
    for (let i = 0; i < 60; i++) {
      const date = addDays(TODAY, i);
      const d = derive(ds);
      const p = schedule(ds, d, date);
      for (const day of p.days) expect(day.planned).toBeLessThanOrEqual(Math.floor(day.capacity * 1.1));
      // every due, non-held revision is in the plan (overflow goes to later days, never dropped)
      const planned = new Set(p.days.flatMap((x) => x.tasks.filter((t) => t.type === 'revision').map((t) => t.topicId)));
      for (const ts of d.topics.values()) {
        const held = d.syllabusOpen.has(ts.topic.trackId) && (ts.next?.stage === 'D30' || ts.backfilled);
        if (ts.next && !held && ts.next.due <= date) expect(planned.has(ts.topic.id), `${ts.topic.title} on ${date}`).toBe(true);
      }
      const r = rand();
      if (r > 0.15) ds = doDay(ds, date, p.days[0].tasks, r > 0.5 ? 1 : 0.6);
    }
    const fresh = plan(importText(history(), freshCopy(), TODAY).ds, TODAY, 130);
    for (const m of GSOC_MILESTONES) expect((fresh.milestones.get(m.id) ?? '9999') <= m.due, m.id).toBe(true);
  });

  it('7. an old backup file imports with no errors and nothing duplicated', () => {
    const ds = importText(history(), freshCopy(), TODAY).ds;
    // shape of a backup written by the old app: extra old settings, plan history without ids
    const old = JSON.parse(exportBackupText(ds));
    old.data.settings = { ...old.data.settings, replanV1: true, syllabusFirstSet: true, syllabusFirstAuto: true, gsocNoticeSeen: true };
    old.data.planHistory = [{ date: '2026-12-24', taskKeys: ['item:x'] }];
    const b = parseBackup(JSON.stringify(old));
    const local = new Map<string, any>();
    const first = rowsToWrite(local, b.rows.logs, true);
    for (const r of first) local.set(r.id, r);
    expect(first).toHaveLength(ds.logs.length);
    expect(rowsToWrite(local, b.rows.logs, false)).toHaveLength(0);
    const restored: Dataset = { ...ds, planHistory: b.rows.planHistory, settings: b.rows.settings[0] };
    expect(() => schedule(restored, derive(restored), TODAY)).not.toThrow();
  });
});
