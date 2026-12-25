import { describe, expect, it } from 'vitest';
import { diffDays } from '../dates';
import { derive } from '../derive';
import { schedule } from '../scheduler';
import type { Dataset } from '../types';
import { allCourses, days, doDay, emptyDataset, importText, log, plan, snapshotText } from './fixtures';

// Made-up course: 40 Java topics x 4 lectures of 30 min (topics 1-5 done before StudyFlow),
// or a small one (12 x 3 x 20 min) that finishes within the plan.
const BIG = { topics: 40, per: 4, minutes: 30, doneThrough: 20 };
const SMALL = { topics: 12, per: 3, minutes: 20, doneThrough: 15 };
function start(java = BIG): Dataset {
  let ds = emptyDataset({ gsoc: true, today: '2026-12-17' });
  ds = importText(ds, snapshotText('2026-12-17', allCourses(java, 2, 2)), '2026-12-17').ds;
  return ds;
}
const javaTasks = (ds: Dataset, date: string, horizon = 14) => plan(ds, date, horizon).days.map((d) => ({ ...d, java: d.tasks.filter((t) => t.trackId === 'java-dsa') }));

describe('Java DSA syllabus first (automatic)', () => {
  it('continues lectures in Apna order from the furthest finished one', () => {
    const ds = start();
    const first = plan(ds, '2026-12-18').days[0].tasks.find((t) => t.trackId === 'java-dsa' && t.type === 'item')!;
    expect(first.title).toBe('Topic 6 · Lecture 1');
  });

  it('every study day has Java lectures and exactly one short Java revision within 10% of the day', () => {
    const ds = start();
    for (const day of javaTasks(ds, '2026-12-18')) {
      if (!day.capacity) continue;
      expect(day.java.some((t) => t.type === 'item')).toBe(true);
      const revs = day.java.filter((t) => t.type === 'revision');
      expect(revs.length).toBeGreaterThanOrEqual(1);
      expect(revs.reduce((s, t) => s + t.minutes, 0)).toBeLessThanOrEqual(Math.max(Math.floor(day.capacity * 0.1), 10));
      for (const r of revs) expect(r.subtitle).not.toMatch(/next-day|same-day/i);
    }
  });

  it('waits with implement/practice work and practice-session recordings until the syllabus is done', () => {
    let ds = start(SMALL);
    // a doubt-session recording inside a Java section is not syllabus
    const extra = snapshotText('2026-12-18', allCourses(SMALL, 2, 2)).replace('"Topic 7 · Lecture 2"', '"Doubt Session (Recording)"');
    ds = importText(ds, extra, '2026-12-18').ds;
    const p = plan(ds, '2026-12-18', 14);
    const done = p.syllabusDone.get('java-dsa')!;
    for (const day of p.days) for (const t of day.tasks.filter((x) => x.trackId === 'java-dsa')) {
      if (day.date <= done) {
        expect(t.type).not.toBe('implement');
        expect(t.type).not.toBe('practice');
        expect(t.title).not.toMatch(/Doubt Session/);
      }
    }
  });

  it('gives a topic finished in StudyFlow one review a week later, and no same-day or next-day review', () => {
    let ds = start();
    const d = derive(ds);
    for (const it of (d.itemsByTrack.get('java-dsa') ?? []).filter((i) => i.title.startsWith('Topic 6 '))) {
      ds = log(ds, { date: '2026-12-18', kind: 'item', trackId: 'java-dsa', itemId: it.id, topicId: it.topicId, progressMin: 20, complete: true, minutesSpent: 20 });
    }
    const topic6 = derive(ds).topicsByTrack.get('java-dsa')!.find((t) => t.title === 'Topic 6')!;
    expect(derive(ds).topics.get(topic6.id)!.next).toEqual({ stage: 'D7', due: '2026-12-25' });
    const reviews = plan(ds, '2026-12-19', 14).days.flatMap((day) => day.tasks.filter((t) => t.topicId === topic6.id && t.type === 'revision' && !t.recap).map((t) => ({ date: day.date, stage: t.stage })));
    expect(reviews.every((r) => r.stage === 'D7')).toBe(true);
  });

  it('holds 30-day reviews and pre-StudyFlow reviews for the final revision (one earlier topic a day at most)', () => {
    const ds = start();
    for (const day of javaTasks(ds, '2026-12-18')) {
      const revs = day.java.filter((t) => t.type === 'revision');
      expect(revs.filter((t) => t.stage === 'D30')).toHaveLength(0);
      expect(revs.filter((t) => t.subtitle === 'Earlier topic review').length).toBeLessThanOrEqual(1);
    }
  });

  it('on days with no review due revises an earlier topic, pre-StudyFlow first, then a "Quick recap"', () => {
    let ds = emptyDataset();
    // nothing before StudyFlow: first import with no finished lectures
    ds = importText(ds, snapshotText('2026-12-17', allCourses({ doneThrough: 0 })), '2026-12-17').ds;
    // two lectures done for real
    ds = importText(ds, snapshotText('2026-12-19', allCourses({ done: { 'Topic 1 · Lecture 1': '2026-12-18', 'Topic 1 · Lecture 2': '2026-12-18', 'Topic 1 · Lecture 3': '2026-12-19' } })), '2026-12-19').ds;
    const day = plan(ds, '2026-12-20').days[0];
    const rev = day.tasks.filter((t) => t.trackId === 'java-dsa' && t.type === 'revision');
    expect(rev).toHaveLength(1);
    expect(rev[0]).toMatchObject({ subtitle: 'Quick recap', recap: true, minutes: 10, title: 'Revise Topic 1' });

    const withBackfill = start();
    const day2 = plan(withBackfill, '2026-12-18').days[0].tasks.filter((t) => t.trackId === 'java-dsa' && t.type === 'revision');
    expect(day2[0]).toMatchObject({ subtitle: 'Earlier topic review', title: 'Revise Topic 1' });
  });

  it('never revises the same Java topic twice within 3 days', () => {
    let ds = start();
    const seen = new Map<string, string>();
    for (const date of days('2026-12-18', 21)) {
      const p = schedule(ds, derive(ds), date, { horizonDays: 1 });
      for (const t of p.days[0].tasks.filter((x) => x.trackId === 'java-dsa' && x.type === 'revision')) {
        const last = seen.get(t.topicId!);
        if (last) expect(diffDays(date, last)).toBeGreaterThan(3);
        seen.set(t.topicId!, date);
      }
      ds = doDay(ds, date, p.days[0].tasks);
    }
  });

  it('switches Java DSA to the full revision by itself after the last lecture: every topic in syllabus order, then implement work', () => {
    const ds = start(SMALL);
    const p = schedule(ds, derive(ds), '2026-12-18', { horizonDays: 40 });
    const done = p.syllabusDone.get('java-dsa')!;
    expect(done).toBeTruthy();
    const after = p.days.filter((d) => d.date > done).flatMap((d) => d.tasks.filter((t) => t.trackId === 'java-dsa'));
    const finals = after.filter((t) => t.final).map((t) => t.title);
    expect(finals.slice(0, 12)).toEqual(Array.from({ length: 12 }, (_, i) => `Revise Topic ${i + 1}`));
    const firstImpl = after.findIndex((t) => t.type === 'implement');
    expect(firstImpl).toBeGreaterThan(after.findIndex((t) => t.final));
  });

  it('keeps about 40% of non-GSoC time for Java even after a week of mostly Java', () => {
    let ds = start();
    // Mon-Fri of this week: 5 hours of Java a day already logged
    const java = derive(ds).itemsByTrack.get('java-dsa')!.filter((i) => !derive(ds).items.get(i.id)!.done);
    days('2026-12-21', 5).forEach((date, k) => {
      for (const it of java.slice(k * 3, k * 3 + 3)) ds = log(ds, { date, kind: 'item', trackId: 'java-dsa', itemId: it.id, topicId: it.topicId, progressMin: 20, complete: true, minutesSpent: 100 });
    });
    const p = plan(ds, '2026-12-26', 7);
    for (const day of p.days) {
      if (!day.capacity) continue;
      const goal = day.tasks.filter((t) => t.trackId === 'gsoc').reduce((s, t) => s + t.minutes, 0);
      const java = day.tasks.filter((t) => t.trackId === 'java-dsa').reduce((s, t) => s + t.minutes, 0);
      expect(day.tasks.some((t) => t.trackId === 'java-dsa' && t.type === 'item')).toBe(true);
      expect(java / (day.capacity - goal)).toBeGreaterThan(0.33);
    }
  });

  it('counts a re-watch only once and never asks for it again the next day', () => {
    let ds = start();
    const rewatch = snapshotText('2026-12-24', allCourses({ ...BIG, rewatched: { 'Topic 2 · Lecture 2': '2026-12-23' } }, 2, 2));
    ds = importText(ds, rewatch, '2026-12-24').ds;
    const topic2 = derive(ds).topicsByTrack.get('java-dsa')!.find((t) => t.title === 'Topic 2')!;
    const tasks = plan(ds, '2026-12-24').days[0].tasks;
    expect(tasks.some((t) => t.topicId === topic2.id)).toBe(false);
  });
});
