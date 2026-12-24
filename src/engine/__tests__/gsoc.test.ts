import { describe, expect, it } from 'vitest';
import { addDays } from '../dates';
import { derive } from '../derive';
import { defaultSettings, defaultTracks } from '../defaults';
import { schedule } from '../scheduler';
import { GSOC_DONE_IDS, GSOC_MILESTONES, GSOC_READY_BY, GSOC_SESSION_PART_IDS, GSOC_TRACK_ID, GSOC_VERSION, planGsocGoal } from '../gsoc';
import { planImport, type ApnaSnapshot } from '../apna';
import type { Dataset, Item, Log, Topic } from '../types';

// Test fixture only: synthetic courses, not real SigmaX data.
const T0 = '2026-12-24';
let seq = 0;
const id = () => `x${++seq}`;

function courseDs(lectures = 200): Dataset {
  const tracks = defaultTracks(1);
  const topics: Topic[] = [];
  const items: Item[] = [];
  for (const t of tracks) {
    let order = 0;
    for (let k = 0; k < Math.ceil(lectures / 10); k++) {
      const tp: Topic = { id: id(), trackId: t.id, module: 'M', title: `${t.short} T${k}`, order: topics.length, problemsTarget: 0, updatedAt: 1 };
      topics.push(tp);
      for (let j = 0; j < 10; j++) items.push({ id: id(), trackId: t.id, topicId: tp.id, kind: 'lecture', title: `${tp.title} L${j}`, order: ++order, durationMin: 20, updatedAt: 1 });
    }
  }
  const settings = { ...defaultSettings(1), onboarded: true, weekdayMinutes: [300, 240, 240, 240, 240, 240, 300] };
  return { tracks, topics, items, logs: [], commitments: [], pins: [], settings, planHistory: [] };
}

function withGsoc(ds: Dataset): Dataset {
  const up = planGsocGoal(ds, T0)!;
  return {
    ...ds,
    tracks: [...ds.tracks, up.track],
    topics: [...ds.topics, ...up.topics],
    items: [...ds.items.filter((i) => !up.items.some((u) => u.id === i.id) && !up.retired.some((u) => u.id === i.id)), ...up.items, ...up.retired],
    logs: [...ds.logs, ...up.logs],
    settings: { ...ds.settings, ...up.settings },
  };
}

describe('GSoC goal', () => {
  it('is added beside the courses without touching them, once', () => {
    const ds = courseDs();
    ds.logs.push({ id: 'l1', createdAt: 1, updatedAt: 1, date: '2026-12-20', kind: 'item', trackId: 'java-dsa', itemId: ds.items[0].id, topicId: ds.items[0].topicId, complete: true, minutesSpent: 20 });
    const up = planGsocGoal(ds, T0)!;
    expect(up.track).toMatchObject({ id: GSOC_TRACK_ID, goal: true, weight: 0, active: true });
    expect(up.topics.map((t) => t.dueDate)).toEqual(GSOC_MILESTONES.map((m) => m.due));
    expect(up.items.every((i) => i.trackId === GSOC_TRACK_ID && i.kind === 'task')).toBe(true);
    // No course item is changed; only settings gain the extra time.
    expect(up.items.some((i) => ds.items.some((c) => c.id === i.id))).toBe(false);
    expect(up.addedPerDay).toBe(45);
    expect(up.settings.weekdayMinutes).toEqual([345, 285, 285, 285, 285, 285, 345]);
    expect(up.settings.gsocPrevWeekdayMinutes).toEqual([300, 240, 240, 240, 240, 240, 300]);
    // The tasks finished in the 24 Dec setup session are ticked, with no study time counted.
    expect(up.logs.map((l) => l.itemId)).toEqual(GSOC_DONE_IDS);
    expect(up.logs.every((l) => l.complete && l.backfill && l.minutesSpent === 0)).toBe(true);
    const after = withGsoc(ds);
    expect(after.logs).toHaveLength(1 + GSOC_DONE_IDS.length);
    expect(after.logs.filter((l) => l.trackId !== GSOC_TRACK_ID)).toEqual([ds.logs[0]]);
    expect(planGsocGoal(after, T0)).toBeNull();
    expect(after.settings.gsocVersion).toBe(GSOC_VERSION);
  });

  it('moves the SigmaX GSoC recording into the goal and keeps its progress', () => {
    const ds = courseDs();
    const rec: Item = { id: 'rec', trackId: 'java-dsa', topicId: ds.topics[0].id, kind: 'lecture', title: 'GSoC Mentorship Session (Recording)', order: 999, durationMin: 171, extId: 'apna:sigmax:u1', updatedAt: 1 };
    ds.items.push(rec);
    ds.logs.push({ id: 'p', createdAt: 1, updatedAt: 1, date: T0, kind: 'item', trackId: 'java-dsa', itemId: 'rec', topicId: rec.topicId, progressMin: 30, minutesSpent: 30 });
    const up = planGsocGoal(ds, T0)!;
    expect(up.movedSession).toBe(true);
    const moved = up.items.find((i) => i.id === 'rec')!;
    expect(moved).toMatchObject({ trackId: GSOC_TRACK_ID, topicId: 'gsoc-m1', durationMin: 35, extId: 'apna:sigmax:u1' });
    expect(up.items.some((i) => i.id === 'gsoc-watch')).toBe(false);
    const d = derive(withGsoc(ds));
    expect(d.items.get('rec')!.remaining).toBe(5);
    // Still unwatched: the later session parts stay to do.
    expect(up.logs.some((l) => GSOC_SESSION_PART_IDS.includes(l.itemId!))).toBe(false);
  });

  it('meets every milestone and keeps the course pace with the extra time', () => {
    const base = courseDs();
    const ds = withGsoc(base);
    const plan = schedule(ds, derive(ds), T0, { horizonDays: 150 });
    for (const m of GSOC_MILESTONES) expect(plan.milestones.get(m.id)! <= m.due).toBe(true);
    // Nothing needed for the application is left after the day before the form opens.
    const prep = GSOC_MILESTONES.filter((m) => m.due <= GSOC_READY_BY).map((m) => m.id);
    for (const m of prep) expect(plan.milestones.get(m)! <= GSOC_READY_BY).toBe(true);
    // Courses finish no later than before (the added time covers the goal).
    const before = schedule(base, derive(base), T0, { horizonDays: 150 });
    for (const t of base.tracks) expect(plan.eta.get(t.id)! <= addDays(before.eta.get(t.id)!, 2)).toBe(true);
    // No day over capacity plus tolerance.
    for (const day of plan.days) expect(day.planned).toBeLessThanOrEqual(Math.floor(day.capacity * 1.1));
  });

  it('never plans a milestone before its start date and makes no revisions or ratings for goal tasks', () => {
    const ds = withGsoc(courseDs());
    const plan = schedule(ds, derive(ds), T0, { horizonDays: 120 });
    const startOf = new Map(GSOC_MILESTONES.map((m) => [m.id, m.start]));
    for (const day of plan.days) {
      for (const t of day.tasks) {
        if (t.trackId !== GSOC_TRACK_ID) continue;
        expect(t.type).toBe('item');
        const start = startOf.get(t.topicId!);
        if (start) expect(day.date >= start).toBe(true);
      }
    }
    // Finish milestone 1: no revision appears for it.
    const m1 = ds.items.filter((i) => i.topicId === 'gsoc-m1');
    for (const it of m1) ds.logs.push({ id: id(), createdAt: ++seq, updatedAt: seq, date: T0, kind: 'item', trackId: GSOC_TRACK_ID, itemId: it.id, topicId: it.topicId, complete: true, minutesSpent: it.durationMin } as Log);
    const d = derive(ds);
    expect(d.topics.get('gsoc-m1')!.watched).toBe(true);
    expect(d.topics.get('gsoc-m1')!.next).toBeUndefined();
    const p2 = schedule(ds, d, T0, { horizonDays: 40 });
    expect(p2.days.flatMap((x) => x.tasks).some((t) => t.type === 'revision' && t.topicId === 'gsoc-m1')).toBe(false);
  });

  it('catches up a late milestone with at most half of a day', () => {
    const ds = withGsoc(courseDs());
    const late = '2027-01-15'; // milestone 1 was due 10 Jan and nothing is done
    const plan = schedule(ds, derive(ds), late, { horizonDays: 5 });
    for (const day of plan.days) {
      const g = day.tasks.filter((t) => t.trackId === GSOC_TRACK_ID).reduce((s, t) => s + t.minutes, 0);
      expect(g).toBeLessThanOrEqual(Math.floor(day.capacity * 0.5) + ds.settings.minChunkMin);
      expect(day.tasks.some((t) => t.trackId !== GSOC_TRACK_ID)).toBe(true);
    }
    expect(plan.days[0].tasks.find((t) => t.trackId === GSOC_TRACK_ID)!.reason).toMatch(/was due/);
  });

  it('Apna import keeps the recording in the goal and only brings its completion', () => {
    const ds = withGsoc(courseDs());
    const snap: ApnaSnapshot = {
      at: Date.parse('2026-12-24T10:00:00Z'),
      courses: [{ id: 'sigmax', title: 'SigmaX', sections: [{ id: 'live', title: 'Live Sessions', units: [{ id: 'u9', title: 'GSoC Mentorship Session (Recording)', type: 'ivideo', durationSec: 10269, completed: true, activeSec: 9000, latestAt: Date.parse('2026-12-24T09:00:00Z') / 1000 }] }] }],
    };
    ds.settings.apnaSince = '2026-12-17';
    const r = planImport(ds, derive(ds), snap, { 'sigmax:live': 'java-dsa' }, T0, id);
    const adopted = r.items.find((i) => i.id === 'gsoc-watch')!;
    expect(adopted).toMatchObject({ trackId: GSOC_TRACK_ID, extId: 'apna:sigmax:u9', durationMin: 35 });
    expect(r.items.some((i) => i.trackId === 'java-dsa' && /gsoc/i.test(i.title))).toBe(false);
    expect(r.logs).toHaveLength(1);
    expect(r.logs[0]).toMatchObject({ itemId: 'gsoc-watch', trackId: GSOC_TRACK_ID, complete: true });
    // A second import with the item already in the goal changes nothing.
    ds.items = ds.items.map((i) => (i.id === 'gsoc-watch' ? adopted : i));
    const again = planImport(ds, derive(ds), { ...snap, courses: [{ ...snap.courses[0], sections: [{ ...snap.courses[0].sections[0], units: [{ ...snap.courses[0].sections[0].units[0], completed: false, activeSec: 0 }] }] }] }, { 'sigmax:live': 'java-dsa' }, T0, id);
    expect(again.items).toHaveLength(0);
    expect(again.logs).toHaveLength(0);
  });
  it('ticks the later session parts when the whole recording is already watched', () => {
    const ds = courseDs();
    const rec: Item = { id: 'rec', trackId: 'java-dsa', topicId: ds.topics[0].id, kind: 'lecture', title: 'GSoC Mentorship Session (Recording)', order: 999, durationMin: 171, extId: 'apna:sigmax:u1', updatedAt: 1 };
    ds.items.push(rec);
    ds.logs.push({ id: 'w', createdAt: 1, updatedAt: 1, date: '2026-12-22', kind: 'item', trackId: 'java-dsa', itemId: 'rec', topicId: rec.topicId, progressMin: 171, complete: true, minutesSpent: 171 });
    const up = planGsocGoal(ds, T0)!;
    const parts = up.logs.filter((l) => GSOC_SESSION_PART_IDS.includes(l.itemId!));
    expect(parts.map((l) => l.itemId)).toEqual(GSOC_SESSION_PART_IDS);
    expect(parts.every((l) => l.complete && l.minutesSpent === 0)).toBe(true);
  });

  it('updates a version 1 plan without losing logged work or changing the hours again', () => {
    const v1Watch: Item = { id: 'rec', trackId: GSOC_TRACK_ID, topicId: 'gsoc-m1', kind: 'task', title: 'GSoC session: watch the must-watch parts (see watch guide)', order: 1, durationMin: 80, extId: 'apna:sigmax:u1', updatedAt: 1 };
    const kept: Item = { id: 'gsoc-t07', trackId: GSOC_TRACK_ID, topicId: 'gsoc-m2', kind: 'task', title: 'Filter orgs', order: 8, durationMin: 60, updatedAt: 1 };
    const dropped: Item = { id: 'gsoc-t12', trackId: GSOC_TRACK_ID, topicId: 'gsoc-m2', kind: 'task', title: 'Set up top org', order: 13, durationMin: 150, updatedAt: 1 };
    const base = courseDs();
    const ds: Dataset = {
      ...base,
      tracks: [...base.tracks, { ...planGsocGoal(base, T0)!.track }],
      items: [...base.items, v1Watch, kept, dropped],
      logs: [{ id: 'k', createdAt: 1, updatedAt: 1, date: T0, kind: 'item', trackId: GSOC_TRACK_ID, itemId: 'gsoc-t07', topicId: 'gsoc-m2', progressMin: 20, minutesSpent: 20 }],
      settings: { ...base.settings, gsocVersion: 1, gsocPrevWeekdayMinutes: [300, 240, 240, 240, 240, 240, 300], weekdayMinutes: [345, 285, 285, 285, 285, 285, 345] },
    };
    const up = planGsocGoal(ds, T0)!;
    expect(up.fromVersion).toBe(1);
    // The recording stays the watch task (found by its old title), with its new length.
    expect(up.items.find((i) => i.id === 'rec')).toMatchObject({ title: expect.stringMatching(/^SigmaX GSoC session 32:00/), durationMin: 35, extId: 'apna:sigmax:u1' });
    expect(up.items.some((i) => i.id === 'gsoc-watch')).toBe(false);
    // A replaced task with work logged on it is kept; an untouched one is retired.
    expect(up.retired.map((i) => i.id)).toEqual(['gsoc-t12']);
    expect(up.retired.every((i) => i.deleted)).toBe(true);
    // The same 45 extra minutes are needed, so the hours are not changed again.
    expect(up.settings.weekdayMinutes).toBeUndefined();
    expect(planGsocGoal({ ...ds, settings: { ...ds.settings, ...up.settings } }, T0)).toBeNull();
  });
  it('updates the live version 2 plan: adds the new tasks, keeps ticks and hours, no duplicate logs', () => {
    const base = courseDs();
    const v2 = withGsoc(base);
    // Pretend the plan on the device is version 2 with some work logged.
    const t13 = v2.items.find((i) => i.id === 'gsoc-t13')!;
    const live: Dataset = {
      ...v2,
      logs: [...v2.logs, { id: 'w13', createdAt: 2, updatedAt: 2, date: '2027-01-12', kind: 'item', trackId: GSOC_TRACK_ID, itemId: 'gsoc-t13', topicId: t13.topicId, progressMin: 30, minutesSpent: 30 }],
      settings: { ...v2.settings, gsocVersion: 2 },
    };
    const up = planGsocGoal(live, T0)!;
    expect(up.fromVersion).toBe(2);
    for (const id of ['gsoc-t47', 'gsoc-t48', 'gsoc-t49', 'gsoc-t51']) expect(up.items.some((i) => i.id === id)).toBe(true);
    expect(up.logs).toHaveLength(0); // the 24 Dec ticks are already there
    expect(up.retired).toHaveLength(0);
    expect(up.settings.weekdayMinutes).toBeUndefined();
    const after = withGsoc(live);
    expect(derive(after).items.get('gsoc-t13')!.remaining).toBe(30);
  });
});
