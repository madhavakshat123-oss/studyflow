import { describe, expect, it } from 'vitest';
import { addDays, diffDays, range, startOfWeek } from '../dates';
import { derive } from '../derive';
import { defaultSettings, defaultTracks } from '../defaults';
import { schedule, taskKey } from '../scheduler';
import { consistency, revisionStats } from '../analytics';
import { importCSV, parseCSV } from '../csv';
import type { Dataset, Item, Log, Topic } from '../types';

const T0 = '2026-12-14'; // a Monday
let seq = 0;
const id = () => `id${++seq}`;

// Test fixture only: synthetic courses, not real SigmaX data.
function makeDs(opts: { topicsPerTrack?: number; itemsPerTopic?: number; minutes?: number[]; duration?: number } = {}): Dataset {
  const now = 1;
  const tracks = defaultTracks(now);
  const topics: Topic[] = [];
  const items: Item[] = [];
  for (const t of tracks) {
    let order = 0;
    for (let k = 0; k < (opts.topicsPerTrack ?? 10); k++) {
      const tp: Topic = { id: id(), trackId: t.id, module: 'M', title: `${t.short} T${k}`, order: topics.length, problemsTarget: t.id === 'java-dsa' ? 2 : 0, updatedAt: now };
      topics.push(tp);
      for (let j = 0; j < (opts.itemsPerTopic ?? 3); j++) {
        items.push({ id: id(), trackId: t.id, topicId: tp.id, kind: 'lecture', title: `${tp.title} L${j}`, order: ++order, durationMin: opts.duration ?? 30, updatedAt: now });
      }
    }
  }
  const settings = defaultSettings(now);
  if (opts.minutes) settings.weekdayMinutes = opts.minutes;
  return { tracks, topics, items, logs: [], commitments: [], pins: [], settings, planHistory: [] };
}

function log(ds: Dataset, partial: Partial<Log> & Pick<Log, 'date' | 'kind' | 'trackId'>): Log {
  const l: Log = { id: id(), createdAt: ++seq, updatedAt: seq, minutesSpent: 0, ...partial };
  ds.logs.push(l);
  return l;
}

function completeItems(ds: Dataset, its: Item[], date: string) {
  for (const it of its) log(ds, { date, kind: 'item', trackId: it.trackId, itemId: it.id, topicId: it.topicId, complete: true, minutesSpent: it.durationMin });
}

describe('scheduler guarantees', () => {
  it('never plans a day above capacity plus tolerance', () => {
    const ds = makeDs();
    const r = schedule(ds, derive(ds), T0, { horizonDays: 60 });
    for (const day of r.days) {
      expect(day.planned).toBeLessThanOrEqual(Math.floor(day.capacity * 1.1));
      expect(day.overLimit).toBe(false);
    }
  });

  it('plans whole minutes only', () => {
    const ds = makeDs({ duration: 47, topicsPerTrack: 20 });
    ds.settings.weekdayMinutes = [223, 211, 197, 239, 181, 229, 251];
    const r = schedule(ds, derive(ds), T0, { horizonDays: 21 });
    for (const day of r.days) for (const t of day.tasks) expect(Number.isInteger(t.minutes)).toBe(true);
  });

  it('is deterministic', () => {
    const ds = makeDs();
    const a = schedule(ds, derive(ds), T0);
    const b = schedule(ds, derive(ds), T0);
    expect(JSON.stringify(a.days)).toEqual(JSON.stringify(b.days));
  });

  it('schedules every lecture eventually and gives each course a completion date', () => {
    const ds = makeDs();
    const r = schedule(ds, derive(ds), T0);
    for (const t of ds.tracks) expect(r.eta.get(t.id)).not.toBeNull();
    const full = schedule(ds, derive(ds), T0, { horizonDays: 400 });
    const placed = new Set(full.days.flatMap((d) => d.tasks.map((t) => t.key)));
    for (const it of ds.items) expect(placed.has(taskKey.item(it.id))).toBe(true);
  });

  it('does not dump a missed day onto tomorrow', () => {
    const ds = makeDs();
    const yesterday = addDays(T0, -1);
    const before = schedule(ds, derive(ds), yesterday, { horizonDays: 3 });
    ds.planHistory.push({ date: yesterday, taskKeys: before.days[0].tasks.map((t) => t.key) });
    // Nothing was done yesterday. Today must still fit its normal capacity.
    const after = schedule(ds, derive(ds), T0, { horizonDays: 3 });
    // only the documented 10% allowance (a same-day revision) may go over
    expect(after.days[0].planned).toBeLessThanOrEqual(Math.floor(after.days[0].capacity * 1.1));
    expect(after.backlog.carriedTasks).toBeGreaterThan(0);
    expect(after.days[0].tasks.some((t) => t.carriedFrom === yesterday)).toBe(true);
  });

  it('keeps every course moving and roughly follows the weights over four weeks', () => {
    const ds = makeDs({ topicsPerTrack: 40 });
    const r = schedule(ds, derive(ds), T0, { horizonDays: 28 });
    const byTrack = new Map<string, number>();
    let total = 0;
    for (const day of r.days) for (const t of day.tasks) {
      if (t.type === 'revision') continue;
      byTrack.set(t.trackId, (byTrack.get(t.trackId) ?? 0) + t.minutes);
      total += t.minutes;
    }
    for (const t of ds.tracks) {
      const share = (byTrack.get(t.id) ?? 0) / total;
      expect(Math.abs(share - t.weight / 100)).toBeLessThan(0.06);
    }
    // weekly minimum for every course in every full week
    for (let w = 0; w < 4; w++) {
      const days = r.days.slice(w * 7, w * 7 + 7);
      for (const t of ds.tracks) {
        const m = days.flatMap((d) => d.tasks).filter((x) => x.trackId === t.id && x.type !== 'revision').reduce((s, x) => s + x.minutes, 0);
        expect(m).toBeGreaterThanOrEqual(t.minWeeklyMin);
      }
    }
  });

  it('mixes courses every day and does not let revisions crowd out a course', () => {
    const ds = makeDs({ topicsPerTrack: 40, minutes: [240, 240, 240, 240, 240, 240, 240] });
    // a week with lots of Java DSA revision time already logged
    for (let k = 0; k < 8; k++) log(ds, { date: T0, kind: 'revision', trackId: 'java-dsa', topicId: ds.topics[k].id, stage: 'D7', minutesSpent: 15 });
    const r = schedule(ds, derive(ds), addDays(T0, 1), { horizonDays: 7 });
    for (const day of r.days) {
      const courses = new Set(day.tasks.filter((t) => t.type !== 'revision').map((t) => t.trackId));
      expect(courses.size).toBeGreaterThanOrEqual(3);
      expect(day.tasks.some((t) => t.trackId === 'java-dsa' && t.type === 'item')).toBe(true);
      const java = day.tasks.filter((t) => t.trackId === 'java-dsa' && t.type !== 'revision').reduce((s, t) => s + t.minutes, 0);
      const course = day.tasks.filter((t) => t.type !== 'revision').reduce((s, t) => s + t.minutes, 0);
      expect(java / course).toBeGreaterThan(0.25);
      expect(java / course).toBeLessThan(0.6);
    }
  });

  it('groups consecutive short lectures of one topic into one row', async () => {
    const { groupDayTasks, taskKeys } = await import('../group');
    const ds = makeDs({ itemsPerTopic: 6, duration: 8 });
    const d = derive(ds);
    const r = schedule(ds, d, T0);
    const raw = r.days[0].tasks;
    const grouped = groupDayTasks(raw, (id) => ds.tracks.find((t) => t.id === id)!.priority, (id) => d.topics.get(id)!.topic.title);
    expect(grouped.length).toBeLessThan(raw.length);
    expect(grouped.flatMap(taskKeys).sort()).toEqual(raw.map((t) => t.key).sort());
    expect(grouped.reduce((s, t) => s + t.minutes, 0)).toBe(raw.reduce((s, t) => s + t.minutes, 0));
    const g = grouped.find((t) => t.parts)!;
    expect(g.title).toBe(d.topics.get(g.topicId!)!.topic.title);
  });

  it('never plans a revision again after you tick it, even a same-day one done before the topic is finished', () => {
    const ds = makeDs();
    const topic = ds.topics[0];
    const its = ds.items.filter((i) => i.topicId === topic.id);
    completeItems(ds, its.slice(0, -1), T0); // all but the last lecture
    // you tick the same-day revision first
    log(ds, { date: T0, kind: 'revision', trackId: topic.trackId, topicId: topic.id, stage: 'D0', minutesSpent: 10 });
    let r = schedule(ds, derive(ds), T0);
    expect(r.days[0].tasks.some((t) => t.key === taskKey.rev(topic.id, 'D0'))).toBe(false);
    // then the last lecture
    completeItems(ds, its.slice(-1), T0);
    r = schedule(ds, derive(ds), T0);
    const keys = r.days.flatMap((d) => d.tasks.map((t) => t.key));
    expect(keys).not.toContain(taskKey.rev(topic.id, 'D0'));
    expect(r.days[1].tasks.some((t) => t.key === taskKey.rev(topic.id, 'D1'))).toBe(true);
  });

  it("keeps today's plan fixed: ticking removes work and nothing new is pulled in", () => {
    const ds = makeDs({ duration: 20 });
    const first = schedule(ds, derive(ds), T0);
    const planned: Record<string, number> = {};
    for (const t of first.days[0].tasks) planned[t.key] = t.minutes;
    ds.planHistory.push({ date: T0, taskKeys: Object.keys(planned), planned });
    const item = first.days[0].tasks.find((t) => t.type === 'item')!;
    completeItems(ds, ds.items.filter((i) => i.id === item.itemId), T0);
    const after = schedule(ds, derive(ds), T0);
    const keys = after.days[0].tasks.map((t) => t.key);
    expect(keys).not.toContain(item.key);
    for (const k of keys) expect(Object.keys(planned)).toContain(k);
    expect(keys.length).toBe(first.days[0].tasks.length - 1);
    // a partly planned lecture logged as "only today's part" also leaves today
    const other = after.days[0].tasks.find((t) => t.type === 'item')!;
    log(ds, { date: T0, kind: 'item', trackId: other.trackId, itemId: other.itemId, progressMin: other.minutes, minutesSpent: other.minutes });
    const again = schedule(ds, derive(ds), T0);
    expect(again.days[0].tasks.map((t) => t.key)).not.toContain(other.key);
    // tomorrow is still planned normally
    expect(again.days[1].tasks.length).toBeGreaterThan(0);
  });

  it('gives rest days no work', () => {
    const ds = makeDs();
    ds.settings.restDates = [addDays(T0, 2)];
    const r = schedule(ds, derive(ds), T0);
    expect(r.days[2].tasks).toHaveLength(0);
    expect(r.days[2].rest).toBe(true);
  });

  it('subtracts commitments and time already logged today', () => {
    const ds = makeDs();
    ds.commitments.push({ id: id(), date: addDays(T0, 1), minutes: 60, label: 'Exam', updatedAt: 1 });
    const it = ds.items[0];
    log(ds, { date: T0, kind: 'item', trackId: it.trackId, itemId: it.id, progressMin: 20, minutesSpent: 20 });
    const r = schedule(ds, derive(ds), T0);
    expect(r.days[0].capacity).toBe(120 - 20);
    expect(r.days[1].capacity).toBe(120 - 60);
  });

  it('records partial progress and continues the same lecture', () => {
    const ds = makeDs();
    const it = ds.items[0];
    log(ds, { date: addDays(T0, -1), kind: 'item', trackId: it.trackId, itemId: it.id, progressMin: 12, minutesSpent: 12 });
    const d = derive(ds);
    expect(d.items.get(it.id)!.remaining).toBe(18);
    const r = schedule(ds, d, T0);
    const t = r.days[0].tasks.find((x) => x.itemId === it.id)!;
    expect(t.minutes).toBe(18);
    expect(t.reason).toMatch(/already started/);
  });

  it('places pinned tasks on their date and not earlier', () => {
    const ds = makeDs();
    const target = ds.items[0];
    ds.pins.push({ id: id(), taskKey: taskKey.item(target.id), date: addDays(T0, 3), updatedAt: 1 });
    const r = schedule(ds, derive(ds), T0);
    for (let i = 0; i < 3; i++) expect(r.days[i].tasks.some((t) => t.itemId === target.id)).toBe(false);
    expect(r.days[3].tasks.find((t) => t.itemId === target.id)?.pinned).toBe(true);
  });
});

describe('revision and mastery', () => {
  it('runs the D0 → D1 → D7 → D30 chain from actual completion dates', () => {
    const ds = makeDs();
    const topic = ds.topics[0];
    const its = ds.items.filter((i) => i.topicId === topic.id);
    completeItems(ds, its, T0);
    let d = derive(ds);
    expect(d.topics.get(topic.id)!.next).toEqual({ stage: 'D0', due: T0 });
    log(ds, { date: T0, kind: 'revision', trackId: topic.trackId, topicId: topic.id, stage: 'D0', minutesSpent: 10 });
    d = derive(ds);
    expect(d.topics.get(topic.id)!.next).toEqual({ stage: 'D1', due: addDays(T0, 1) });
    // D1 done two days late → D7 counts from that day
    log(ds, { date: addDays(T0, 3), kind: 'revision', trackId: topic.trackId, topicId: topic.id, stage: 'D1', minutesSpent: 10 });
    d = derive(ds);
    expect(d.topics.get(topic.id)!.next).toEqual({ stage: 'D7', due: addDays(T0, 9) });
  });

  it('schedules a same-day revision when a topic is finished in the plan', () => {
    const ds = makeDs();
    const r = schedule(ds, derive(ds), T0, { horizonDays: 14 });
    const firstTopic = ds.topics[0];
    const lastItem = ds.items.filter((i) => i.topicId === firstTopic.id).at(-1)!;
    const finishDay = r.days.find((day) => day.tasks.some((t) => t.itemId === lastItem.id && !t.isPartial))!;
    expect(finishDay.tasks.some((t) => t.key === taskKey.rev(firstTopic.id, 'D0'))).toBe(true);
  });

  it('never drops revisions when many fall due at once; spreads them under the cap', () => {
    const ds = makeDs({ topicsPerTrack: 15 });
    // 60 topics finished long ago, none revised
    completeItems(ds, ds.items, addDays(T0, -40));
    const r = schedule(ds, derive(ds), T0, { horizonDays: 120 });
    for (const day of r.days) {
      const revMin = day.tasks.filter((t) => t.type === 'revision' && !t.pinned).reduce((s, t) => s + t.minutes, 0);
      expect(revMin).toBeLessThanOrEqual(Math.max(day.capacity * 0.25, 10) + 10);
    }
    for (const tp of ds.topics) {
      expect(r.days.some((day) => day.tasks.some((t) => t.key === taskKey.rev(tp.id, 'D0')))).toBe(true);
    }
    expect(r.backlog.overdueRevisions).toBe(ds.topics.length);
  });

  it('starts revision of backfilled topics at the 7-day review', () => {
    const ds = makeDs();
    const topic = ds.topics[0];
    for (const it of ds.items.filter((i) => i.topicId === topic.id)) {
      log(ds, { date: T0, kind: 'item', trackId: it.trackId, itemId: it.id, complete: true, backfill: true, minutesSpent: 0 });
    }
    expect(derive(ds).topics.get(topic.id)!.next).toEqual({ stage: 'D7', due: T0 });
    // backfilled topics get revisions but no automatic implement/practice tasks
    const keys = schedule(ds, derive(ds), T0).days.flatMap((x) => x.tasks.map((t) => t.key));
    expect(keys).toContain(taskKey.rev(topic.id, 'D7'));
    expect(keys).not.toContain(taskKey.impl(topic.id));
  });

  it('adds implement and practice tasks after a topic is watched, and tracks mastery', () => {
    const ds = makeDs();
    const topic = ds.topics[0];
    completeItems(ds, ds.items.filter((i) => i.topicId === topic.id), addDays(T0, -1));
    const r = schedule(ds, derive(ds), T0);
    const keys = r.days.flatMap((d) => d.tasks.map((t) => t.key));
    expect(keys).toContain(taskKey.impl(topic.id));
    expect(keys).toContain(taskKey.prac(topic.id));
    for (const stage of ['D0', 'D1', 'D7'] as const) {
      log(ds, { date: T0, kind: 'revision', trackId: topic.trackId, topicId: topic.id, stage, minutesSpent: 10 });
    }
    log(ds, { date: T0, kind: 'implement', trackId: topic.trackId, topicId: topic.id, implemented: true, understood: 4, minutesSpent: 25 });
    log(ds, { date: T0, kind: 'practice', trackId: topic.trackId, topicId: topic.id, attempted: 3, solvedUnaided: 2, minutesSpent: 40 });
    expect(derive(ds).topics.get(topic.id)!.mastered).toBe(true);
  });
});

describe('random 60-day simulation', () => {
  it('keeps every guarantee when days are missed or partly done', () => {
    const ds = makeDs({ topicsPerTrack: 20 });
    let rand = 7;
    const rnd = () => ((rand = (rand * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    for (const date of range(T0, 60)) {
      const r = schedule(ds, derive(ds), date, { horizonDays: 7 });
      for (const day of r.days) expect(day.planned).toBeLessThanOrEqual(Math.floor(day.capacity * 1.1));
      ds.planHistory.push({ date, taskKeys: r.days[0].tasks.map((t) => t.key) });
      const roll = rnd();
      if (roll < 0.25) continue; // missed day
      for (const t of r.days[0].tasks) {
        const frac = roll < 0.5 ? 0.5 : 1;
        if (t.type === 'item') log(ds, { date, kind: 'item', trackId: t.trackId, itemId: t.itemId, topicId: t.topicId, progressMin: Math.round(t.minutes * frac), minutesSpent: Math.round(t.minutes * frac) });
        else if (t.type === 'revision' && frac === 1) log(ds, { date, kind: 'revision', trackId: t.trackId, topicId: t.topicId, stage: t.stage, minutesSpent: t.minutes });
        else if (t.type === 'implement' && frac === 1) log(ds, { date, kind: 'implement', trackId: t.trackId, topicId: t.topicId, implemented: true, minutesSpent: t.minutes });
        else if (t.type === 'practice') log(ds, { date, kind: 'practice', trackId: t.trackId, topicId: t.topicId, solvedUnaided: 1, attempted: 1, minutesSpent: t.minutes });
      }
    }
    const end = addDays(T0, 60);
    const d = derive(ds);
    const r = schedule(ds, d, end);
    // Work is never lost: every unfinished lecture is still scheduled somewhere.
    const full = schedule(ds, d, end, { horizonDays: 600 });
    const placed = new Set(full.days.flatMap((x) => x.tasks.map((t) => t.key)));
    for (const [itemId, st] of d.items) if (!st.done) expect(placed.has(taskKey.item(itemId))).toBe(true);
    expect(r.days[0].planned).toBeLessThanOrEqual(r.days[0].capacity * 1.1);
    const rs = revisionStats(d, end);
    expect(rs.done).toBeLessThanOrEqual(rs.due);
  });
});

describe('analytics + csv', () => {
  it('counts a streak and skips rest days', () => {
    const ds = makeDs();
    ds.settings.weekdayMinutes = [0, 120, 120, 120, 120, 120, 120]; // Sundays off
    const it = ds.items[0];
    // Sat 12, (Sun 13 off), Mon 14
    for (const date of ['2026-12-12', '2026-12-14']) log(ds, { date, kind: 'item', trackId: it.trackId, itemId: it.id, progressMin: 5, minutesSpent: 5 });
    expect(consistency(ds, T0).streak).toBe(2);
    expect(startOfWeek(T0, 1)).toBe(T0);
    expect(diffDays(addDays(T0, 10), T0)).toBe(10);
  });

  it('imports CSV with quotes, keeps order, and reports bad rows', () => {
    const tracks = defaultTracks(1);
    const csv = 'track,module,topic,title,kind,duration_min,problems_target\n' + 'Java DSA,Sorting,Merge Sort,"Merge Sort, part 1",lecture,35,3\n' + 'java dsa,Sorting,Merge Sort,Merge Sort part 2,lecture,,\n' + 'C++ DSA,X,Y,Z,lecture,30,\n' + 'Web Dev,HTML,Basics,Intro,lecture,abc,\n';
    expect(parseCSV(csv)[1][3]).toBe('Merge Sort, part 1');
    const r = importCSV(csv, tracks, [], new Map(), id, 1);
    expect(r.items).toHaveLength(2);
    expect(r.topics).toHaveLength(1);
    expect(r.topics[0].problemsTarget).toBe(3);
    expect(r.items[1].durationMin).toBe(30);
    expect(r.items.map((i) => i.order)).toEqual([1, 2]);
    expect(r.errors).toHaveLength(2);
  });
});
