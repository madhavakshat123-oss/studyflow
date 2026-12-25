import { describe, expect, it } from 'vitest';
import { addDays } from '../dates';
import { derive } from '../derive';
import { capacityFor, schedule } from '../scheduler';
import type { Dataset, Item, Topic } from '../types';
import { doDay, emptyDataset, log, newId, plan } from './fixtures';

const T = '2027-01-04'; // a Monday

/** Add a topic with `n` lectures of `min` minutes to a course. */
function addTopic(ds: Dataset, trackId: string, title: string, n: number, min = 30, kind: Item['kind'] = 'lecture'): { topic: Topic; items: Item[] } {
  const order = ds.items.filter((i) => i.trackId === trackId).length;
  const topic: Topic = { id: newId(), trackId, module: 'M', title, order: ds.topics.length + 1, problemsTarget: 0, updatedAt: 1 };
  const items: Item[] = Array.from({ length: n }, (_, k) => ({ id: newId(), trackId, topicId: topic.id, kind, title: `${title} ${k + 1}`, order: order + k + 1, durationMin: min, updatedAt: 1 }));
  ds.topics.push(topic);
  ds.items.push(...items);
  return { topic, items };
}

function fourCourses(): Dataset {
  const ds = emptyDataset();
  ds.tracks = ds.tracks.map((t) => ({ ...t, syllabusFirst: false }));
  for (const t of ['java-dsa', 'dsa-practice', 'aptitude', 'web-dev']) for (let k = 1; k <= 6; k++) addTopic(ds, t, `${t} T${k}`, 4, 30);
  return ds;
}

describe('capacity', () => {
  it('is weekday minutes minus commitments; rest days are 0', () => {
    const ds = fourCourses();
    expect(capacityFor(ds, T)).toBe(345);
    ds.commitments.push({ id: 'c', date: T, minutes: 120, label: 'Busy', updatedAt: 1 });
    expect(capacityFor(ds, T)).toBe(225);
    ds.settings.restDates = [T];
    expect(capacityFor(ds, T)).toBe(0);
    expect(plan(ds, T).days[0]).toMatchObject({ rest: true, planned: 0, tasks: [] });
  });

  it('today also subtracts minutes already logged', () => {
    let ds = fourCourses();
    const it0 = ds.items[0];
    ds = log(ds, { date: T, kind: 'item', trackId: it0.trackId, itemId: it0.id, topicId: it0.topicId, progressMin: 30, complete: true, minutesSpent: 100 });
    const p = plan(ds, T);
    expect(p.loggedToday).toBe(100);
    expect(p.days[0].capacity).toBe(245);
  });
});

describe('daily plan', () => {
  it('never goes over capacity + 10%, and fills the day', () => {
    const ds = fourCourses();
    const days = plan(ds, T).days;
    for (const day of days) expect(day.planned).toBeLessThanOrEqual(Math.floor(day.capacity * 1.1));
    for (const day of days.slice(0, 5)) expect(day.planned).toBeGreaterThan(day.capacity - 30); // while work remains
  });

  it('gives every task a plain-language reason', () => {
    for (const day of plan(fourCourses(), T).days) for (const t of day.tasks) expect(t.reason.length).toBeGreaterThan(20);
  });

  it('splits a lecture only if both pieces are at least 20 minutes', () => {
    const ds = fourCourses();
    ds.items.forEach((i) => (i.durationMin = 50));
    for (const day of plan(ds, T).days) for (const t of day.tasks) if (t.type === 'item') {
      expect(t.minutes).toBeGreaterThanOrEqual(20);
      if (t.isPartial) expect(t.partOfRemaining - t.minutes).toBeGreaterThanOrEqual(20);
    }
  });

  it('keeps a moved task on its chosen day', () => {
    const ds = fourCourses();
    const target = ds.items.find((i) => i.trackId === 'web-dev' && i.title.endsWith('T6 4'))!;
    ds.pins.push({ id: 'p', taskKey: `item:${target.id}`, date: addDays(T, 2), updatedAt: 1 });
    const p = plan(ds, T);
    const where = p.days.filter((d) => d.tasks.some((t) => t.itemId === target.id)).map((d) => d.date);
    expect(where).toEqual([addDays(T, 2)]);
    expect(p.days[2].tasks.find((t) => t.itemId === target.id)!.pinned).toBe(true);
  });

  it('shares course time by weights over a week, with every course moving', () => {
    const ds = fourCourses();
    for (const t of [...ds.topics]) addTopic(ds, t.trackId, `${t.title} more`, 4, 30);
    const p = plan(ds, T, 7);
    const by = new Map<string, number>();
    for (const day of p.days) for (const t of day.tasks) by.set(t.trackId, (by.get(t.trackId) ?? 0) + t.minutes);
    const total = [...by.values()].reduce((a, b) => a + b, 0);
    expect(by.get('java-dsa')! / total).toBeCloseTo(0.4, 1);
    expect(by.get('dsa-practice')! / total).toBeCloseTo(0.3, 1);
    expect(by.get('aptitude')!).toBeGreaterThanOrEqual(60);
    expect(by.get('web-dev')!).toBeGreaterThanOrEqual(60);
  });

  it('a missed task stays first in its course queue; tomorrow does not get the whole missed day', () => {
    const ds = fourCourses();
    const before = plan(ds, T);
    const missed = before.days[0].tasks;
    const next = plan(ds, addDays(T, 1)); // nothing was logged on T
    expect(next.days[0].planned).toBeLessThanOrEqual(Math.floor(next.days[0].capacity * 1.1));
    const firstJava = next.days[0].tasks.find((t) => t.trackId === 'java-dsa' && t.type === 'item')!;
    expect(firstJava.itemId).toBe(missed.find((t) => t.trackId === 'java-dsa' && t.type === 'item')!.itemId);
  });

  it('adds a same-day revision when the plan finishes a topic', () => {
    const ds = fourCourses();
    const day = plan(ds, T).days[0];
    const finished = new Set(day.tasks.filter((t) => t.type === 'revision' && t.stage === 'D0').map((t) => t.topicId));
    expect(finished.size).toBeGreaterThan(0);
  });

  it('projects a finish date for every course', () => {
    const p = plan(fourCourses(), T);
    for (const id of ['java-dsa', 'dsa-practice', 'aptitude', 'web-dev']) expect(p.eta.get(id)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('revisions in the plan', () => {
  it('uses at most 25% of a day; overflow moves to later days and is never dropped', () => {
    let ds = fourCourses();
    // 30 topics done before StudyFlow: all their 7-day reviews are due at once
    const backfilled = ds.topics.filter((x) => x.trackId !== 'java-dsa');
    for (const t of backfilled) {
      for (const it of ds.items.filter((i) => i.topicId === t.id)) ds = log(ds, { date: '2026-12-20', kind: 'item', trackId: it.trackId, itemId: it.id, topicId: t.id, progressMin: 30, complete: true, minutesSpent: 0, backfill: true });
    }
    const p = plan(ds, T, 30);
    const reviewed = new Set<string>();
    for (const day of p.days) {
      // same-day reviews of topics finished that day come on top, inside the 10% allowance
      const rev = day.tasks.filter((t) => t.type === 'revision' && t.stage !== 'D0').reduce((s, t) => s + t.minutes, 0);
      expect(rev).toBeLessThanOrEqual(Math.floor(day.capacity * 0.25));
      for (const t of day.tasks) if (t.type === 'revision' && t.stage === 'D7') reviewed.add(t.topicId!);
    }
    for (const t of backfilled) expect(reviewed.has(t.id)).toBe(true); // every due review is placed, none dropped
  });

  it('a random month of skipped and half-done days keeps every guarantee', () => {
    let ds = fourCourses();
    let rnd = 7;
    const rand = () => ((rnd = (rnd * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 30; i++) {
      const date = addDays(T, i);
      const p = schedule(ds, derive(ds), date);
      for (const day of p.days) expect(day.planned).toBeLessThanOrEqual(Math.floor(day.capacity * 1.1));
      const r = rand();
      if (r > 0.2) ds = doDay(ds, date, p.days[0].tasks, r > 0.6 ? 1 : 0.5);
    }
    // every topic that was finished has its revision chain going (nothing dropped)
    const d = derive(ds);
    for (const ts of d.topics.values()) if (ts.watched) expect(ts.next || ts.revisionsDone.D30).toBeTruthy();
  });
});
