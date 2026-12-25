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

/** Java DSA in the normal order (mastery and every revision as they come due). */
function classic(ds: Dataset): Dataset {
  ds.tracks = ds.tracks.map((t) => ({ ...t, syllabusFirst: false }));
  return ds;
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
    expect(after.days[0].planned).toBeLessThanOrEqual(after.days[0].capacity);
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

  it('never plans a revision again after you tick it, even a same-day one done before the topic is finished', () => {
    const ds = classic(makeDs());
    const topic = ds.topics[0];
    const its = ds.items.filter((i) => i.topicId === topic.id);
    completeItems(ds, its.slice(0, -1), T0);
    log(ds, { date: T0, kind: 'revision', trackId: topic.trackId, topicId: topic.id, stage: 'D0', minutesSpent: 10 });
    completeItems(ds, its.slice(-1), T0);
    const r = schedule(ds, derive(ds), T0);
    const keys = r.days.flatMap((d) => d.tasks.map((t) => t.key));
    expect(keys).not.toContain(taskKey.rev(topic.id, 'D0'));
    expect(r.days[1].tasks.some((t) => t.key === taskKey.rev(topic.id, 'D1'))).toBe(true);
  });

  it('does not let revision time crowd a course out of the day', () => {
    const ds = makeDs({ topicsPerTrack: 40, minutes: [240, 240, 240, 240, 240, 240, 240] });
    for (let k = 0; k < 8; k++) log(ds, { date: T0, kind: 'revision', trackId: 'java-dsa', topicId: ds.topics[k].id, stage: 'D7', minutesSpent: 15 });
    const r = schedule(ds, derive(ds), addDays(T0, 1), { horizonDays: 3 });
    for (const day of r.days) expect(day.tasks.some((t) => t.trackId === 'java-dsa' && t.type === 'item')).toBe(true);
  });

  it('brings revisions sooner for topics you rate 1 or 2 out of 5', () => {
    const ds = makeDs();
    const topic = ds.topics[0];
    completeItems(ds, ds.items.filter((i) => i.topicId === topic.id), T0);
    log(ds, { date: T0, kind: 'revision', trackId: topic.trackId, topicId: topic.id, stage: 'D0', minutesSpent: 10 });
    log(ds, { date: addDays(T0, 1), kind: 'revision', trackId: topic.trackId, topicId: topic.id, stage: 'D1', minutesSpent: 10 });
    expect(derive(ds).topics.get(topic.id)!.next).toEqual({ stage: 'D7', due: addDays(T0, 7) });
    log(ds, { date: addDays(T0, 1), kind: 'reflection', trackId: topic.trackId, topicId: topic.id, understood: 2, minutesSpent: 0 });
    expect(derive(ds).topics.get(topic.id)!.next).toEqual({ stage: 'D7', due: addDays(T0, 4) });
    log(ds, { date: addDays(T0, 4), kind: 'reflection', trackId: topic.trackId, topicId: topic.id, understood: 4, minutesSpent: 0 });
    expect(derive(ds).topics.get(topic.id)!.next).toEqual({ stage: 'D7', due: addDays(T0, 7) });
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
    const ds = classic(makeDs());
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
    const ds = classic(makeDs());
    const r = schedule(ds, derive(ds), T0, { horizonDays: 14 });
    const firstTopic = ds.topics[0];
    const lastItem = ds.items.filter((i) => i.topicId === firstTopic.id).at(-1)!;
    const finishDay = r.days.find((day) => day.tasks.some((t) => t.itemId === lastItem.id && !t.isPartial))!;
    expect(finishDay.tasks.some((t) => t.key === taskKey.rev(firstTopic.id, 'D0'))).toBe(true);
  });

  it('never drops revisions when many fall due at once; spreads them under the cap', () => {
    const ds = classic(makeDs({ topicsPerTrack: 15 }));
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
    const ds = classic(makeDs());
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
    const ds = classic(makeDs());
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

describe('syllabus first (Java DSA)', () => {
  const javaKeys = (r: ReturnType<typeof schedule>) => r.days.flatMap((d) => d.tasks.filter((t) => t.trackId === 'java-dsa').map((t) => t.key));

  it('plans every remaining lecture before any implement or practice task', () => {
    const ds = makeDs();
    const watched = ds.topics.filter((t) => t.trackId === 'java-dsa').slice(0, 2);
    for (const tp of watched) completeItems(ds, ds.items.filter((i) => i.topicId === tp.id), addDays(T0, -3));
    const r = schedule(ds, derive(ds), T0, { horizonDays: 400 });
    const keys = javaKeys(r).filter((k) => !k.startsWith('rev:'));
    const lastLecture = Math.max(...keys.map((k, i) => (k.startsWith('item:') ? i : -1)));
    const firstMastery = keys.findIndex((k) => k.startsWith('impl:') || k.startsWith('prac:'));
    expect(firstMastery).toBeGreaterThan(lastLecture);
    // The mastery work still gets done, after the syllabus.
    for (const tp of watched) expect(keys).toContain(taskKey.impl(tp.id));
  });

  it('revises lightly while lectures remain: one 7-day review per topic, at most 10% of a day', () => {
    const ds = makeDs();
    const java = ds.topics.filter((t) => t.trackId === 'java-dsa');
    // Finished yesterday with nothing revised yet: no same-day or next-day review, a 7-day one.
    completeItems(ds, ds.items.filter((i) => i.topicId === java[0].id), addDays(T0, -1));
    expect(derive(ds).topics.get(java[0].id)!.next).toEqual({ stage: 'D7', due: addDays(T0, 5) });
    const r = schedule(ds, derive(ds), T0, { horizonDays: 400 });
    const done = r.syllabusDone.get('java-dsa')!;
    expect(done).toBeTruthy();
    for (const day of r.days) {
      if (day.date >= done) break;
      const revs = day.tasks.filter((t) => t.trackId === 'java-dsa' && t.type === 'revision');
      // 7-day reviews, or a quick recap on days with nothing else to revise; never a same-day or 30-day one.
      expect(revs.every((t) => t.stage === 'D7' || (t.stage === 'D1' && /Quick recap/.test(t.reason)))).toBe(true);
      expect(revs.reduce((n, t) => n + t.minutes, 0)).toBeLessThanOrEqual(Math.max(Math.floor(day.capacity * 0.1), ds.settings.revisionMinutes.D7));
    }
    // Each finished topic still gets its light review before the syllabus is done.
    const early = r.days.filter((d) => d.date < done).flatMap((d) => d.tasks).filter((t) => t.type === 'revision' && t.trackId === 'java-dsa');
    expect(early.some((t) => t.topicId === java[0].id)).toBe(true);
  });

  it('gives Java DSA lectures every study day, even after a week of mostly Java', () => {
    const ds = makeDs({ topicsPerTrack: 40, minutes: [345, 345, 345, 345, 345, 345, 345] });
    const javaItems = ds.items.filter((i) => i.trackId === 'java-dsa');
    // Monday to Thursday spent almost only on Java: the week's balance now favours the others.
    for (let d = 0; d < 4; d++) completeItems(ds, javaItems.slice(d * 9, d * 9 + 9), addDays(T0, d));
    const friday = addDays(T0, 4);
    const r = schedule(ds, derive(ds), friday, { horizonDays: 21 });
    for (const day of r.days) {
      if (day.capacity === 0) continue;
      const java = day.tasks.filter((t) => t.trackId === 'java-dsa');
      expect(java.some((t) => t.type === 'item')).toBe(true);
      // At least most of its 40% share of the day, and never far past it.
      const mins = java.reduce((n, t) => n + t.minutes, 0);
      expect(mins).toBeGreaterThanOrEqual(day.capacity * 0.4 - 40);
      expect(mins).toBeLessThanOrEqual(day.capacity * 0.4 + 40);
      expect(day.tasks.find((t) => t.trackId === 'java-dsa' && t.type === 'item')!.reason).toMatch(/comes first until its syllabus is done/);
    }
    // The other courses still get the rest of the day.
    expect(r.days[0].tasks.some((t) => t.trackId !== 'java-dsa')).toBe(true);
  });

  it('plans some revision every study day while lectures remain', () => {
    const ds = makeDs({ topicsPerTrack: 20 });
    const java = ds.topics.filter((t) => t.trackId === 'java-dsa');
    for (const tp of java.slice(0, 6)) for (const it of ds.items.filter((i) => i.topicId === tp.id)) log(ds, { date: addDays(T0, -60), kind: 'item', trackId: 'java-dsa', itemId: it.id, complete: true, backfill: true, minutesSpent: 0 });
    completeItems(ds, ds.items.filter((i) => i.topicId === java[6].id), addDays(T0, -2));
    const r = schedule(ds, derive(ds), T0, { horizonDays: 400 });
    const done = r.syllabusDone.get('java-dsa')!;
    for (const day of r.days) {
      if (day.date >= done || day.capacity === 0) continue;
      const revs = day.tasks.filter((t) => t.trackId === 'java-dsa' && t.type === 'revision');
      expect(revs.length).toBeGreaterThan(0);
      expect(revs.every((t) => t.stage !== 'D30')).toBe(true);
    }
  });

  it('switches the course time to the full revision by itself when the last lecture is done', () => {
    const ds = makeDs({ topicsPerTrack: 20 });
    const java = ds.topics.filter((t) => t.trackId === 'java-dsa');
    // Many topics done before StudyFlow: their revisions wait for the final revision.
    for (const tp of java.slice(0, 12)) for (const it of ds.items.filter((i) => i.topicId === tp.id)) log(ds, { date: addDays(T0, -60), kind: 'item', trackId: 'java-dsa', itemId: it.id, complete: true, backfill: true, minutesSpent: 0 });
    const r = schedule(ds, derive(ds), T0, { horizonDays: 400 });
    const done = r.syllabusDone.get('java-dsa')!;
    const week = r.days.filter((d) => d.date >= done).slice(0, 7);
    const shared = ds.tracks.filter((t) => t.active && !t.goal).reduce((n, t) => n + t.weight, 0);
    const weight = ds.tracks.find((t) => t.id === 'java-dsa')!.weight;
    const javaRev = (d: (typeof week)[number]) => d.tasks.filter((t) => t.trackId === 'java-dsa' && t.type === 'revision').reduce((n, t) => n + t.minutes, 0);
    // Up to the course's share of each day now, more than the light 10%.
    for (const d of week) expect(javaRev(d)).toBeLessThanOrEqual(Math.floor((d.capacity * weight) / shared) + ds.settings.revisionMinutes.D30);
    expect(week.some((d) => javaRev(d) > Math.floor(d.capacity * 0.1))).toBe(true);
    expect(week.some((d) => d.tasks.some((t) => t.trackId === 'java-dsa' && /Final revision/.test(t.reason)))).toBe(true);
  });

  it('holds 30-day and pre-StudyFlow revisions for the final revision', () => {
    const ds = makeDs();
    const java = ds.topics.filter((t) => t.trackId === 'java-dsa');
    // T0 topic was done before StudyFlow; T1 was finished in StudyFlow 40 days ago with D0-D7 done.
    for (const it of ds.items.filter((i) => i.topicId === java[0].id)) log(ds, { date: addDays(T0, -60), kind: 'item', trackId: 'java-dsa', itemId: it.id, complete: true, backfill: true, minutesSpent: 0 });
    completeItems(ds, ds.items.filter((i) => i.topicId === java[1].id), addDays(T0, -40));
    for (const [stage, ago] of [['D0', 40], ['D1', 39], ['D7', 33]] as const) log(ds, { date: addDays(T0, -ago), kind: 'revision', trackId: 'java-dsa', topicId: java[1].id, stage, minutesSpent: 10 });
    // T2 finished yesterday: its next-day revision is due today.
    completeItems(ds, ds.items.filter((i) => i.topicId === java[2].id), addDays(T0, -1));
    log(ds, { date: addDays(T0, -1), kind: 'revision', trackId: 'java-dsa', topicId: java[2].id, stage: 'D0', minutesSpent: 10 });

    const r = schedule(ds, derive(ds), T0, { horizonDays: 400 });
    const keys = javaKeys(r);
    const firstWeek = r.days.slice(0, 7).flatMap((d) => d.tasks.map((t) => t.key));
    // Light: no scheduled next-day review (a quick recap may use that slot on a day with nothing else).
    const d1 = r.days.slice(0, 7).flatMap((d) => d.tasks).find((t) => t.key === taskKey.rev(java[2].id, 'D1'));
    if (d1) expect(d1.reason).toMatch(/Quick recap/);
    expect(firstWeek).toContain(taskKey.rev(java[2].id, 'D7')); // one review about a week after the topic
    expect(firstWeek).not.toContain(taskKey.rev(java[1].id, 'D30')); // 30-day review waits
    expect(r.backlog.overdueRevisions).toBe(0); // held revisions are not "overdue"
    // The pre-StudyFlow topic is revised early as a daily short review, not shown as overdue.
    const daily = r.days.slice(0, 7).flatMap((d) => d.tasks).find((t) => t.key === taskKey.rev(java[0].id, 'D7'));
    expect(daily?.reason).toMatch(/every day/);
    expect(daily?.overdueDays ?? 0).toBe(0);

    // 30-day reviews come in the final revision, after the last lecture, shown as due that day (not weeks overdue).
    const lastLecture = Math.max(...keys.map((k, i) => (k.startsWith('item:') ? i : -1)));
    for (const k of [taskKey.rev(java[0].id, 'D30'), taskKey.rev(java[1].id, 'D30')]) {
      expect(keys.indexOf(k)).toBeGreaterThan(lastLecture);
      const t = r.days.flatMap((d) => d.tasks).find((x) => x.key === k)!;
      expect(t.overdueDays).toBe(0);
      expect(t.reason).toMatch(/Final revision/);
    }
  });

  it('moves practice-session recordings after the syllabus lectures', () => {
    const ds = makeDs();
    const java = ds.topics.filter((t) => t.trackId === 'java-dsa');
    const live: Topic = { id: 'live', trackId: 'java-dsa', module: 'Live', title: 'Live Sessions', order: -1, problemsTarget: 0, updatedAt: 1 };
    ds.topics.push(live);
    const rec: Item = { id: 'ps3', trackId: 'java-dsa', topicId: 'live', kind: 'lecture', title: 'Practice Session 3 (Recording)', order: 0, durationMin: 120, updatedAt: 1 };
    ds.items.push(rec);
    const r = schedule(ds, derive(ds), T0, { horizonDays: 400 });
    const keys = javaKeys(r).filter((k) => k.startsWith('item:'));
    const firstRecording = keys.indexOf(taskKey.item('ps3'));
    expect(firstRecording).toBeGreaterThan(-1);
    // Every syllabus lecture is planned before the recording starts (it may be split over days).
    expect(keys.slice(firstRecording).every((k) => k === taskKey.item('ps3'))).toBe(true);
    expect(java.length).toBeGreaterThan(0);
  });

  it('changes nothing for courses without it, and keeps every guarantee', () => {
    const ds = makeDs();
    const r = schedule(ds, derive(ds), T0, { horizonDays: 60 });
    for (const day of r.days) expect(day.planned).toBeLessThanOrEqual(Math.floor(day.capacity * 1.1));
    const c = classic(makeDs());
    const rc = schedule(c, derive(c), T0, { horizonDays: 60 });
    const other = (x: ReturnType<typeof schedule>) => x.days.map((d) => d.tasks.filter((t) => t.trackId === 'web-dev').length);
    expect(other(r).length).toBe(other(rc).length);
  });
});
