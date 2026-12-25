// Made-up test data only. Nothing here comes from a real person's progress.
import { addDays } from '../dates';
import { defaultSettings, defaultTracks } from '../defaults';
import { derive } from '../derive';
import { parseSnapshot, planImport, type ApnaSnapshot, type ImportPlan } from '../apna';
import { planGsocGoal } from '../gsoc';
import { schedule } from '../scheduler';
import type { Dataset, Log, PlannedTask } from '../types';

let seq = 0;
export const newId = () => `id${++seq}`;

/** Weekdays 5h45m, weekends 6h45m (index 0 = Sunday). */
export const HOURS = [405, 345, 345, 345, 345, 345, 405];

export function emptyDataset(opts: { gsoc?: boolean; today?: string } = {}): Dataset {
  const ds: Dataset = {
    tracks: defaultTracks(1),
    topics: [],
    items: [],
    logs: [],
    commitments: [],
    pins: [],
    settings: { ...defaultSettings(1), onboarded: true, weekdayMinutes: [...HOURS] },
    planHistory: [],
  };
  if (opts.gsoc) addGsoc(ds, opts.today ?? '2026-12-24', false);
  return ds;
}

export function addGsoc(ds: Dataset, today: string, addHours = true) {
  const g = planGsocGoal(ds, today, { addHours })!;
  ds.tracks.push(g.track);
  ds.topics.push(...g.topics);
  ds.items.push(...g.items);
  ds.logs.push(...g.logs);
  ds.settings = { ...ds.settings, ...g.settings };
  return g;
}

export const ts = (day: string, hour = 15) => Math.floor(Date.parse(`${day}T${String(hour).padStart(2, '0')}:00:00+05:30`) / 1000);

export type Unit = [id: string, title: string, type: string, durationSec: number, completed: 0 | 1, activeSec: number, latestAt: number];

/** A unit: done (with completion day), re-watched (later latest day), or not started. */
export function unit(id: string, title: string, opts: { min?: number; done?: string; rewatched?: string; type?: string; activeMin?: number; completed?: boolean } = {}): Unit {
  const sec = (opts.min ?? 20) * 60;
  const done = !!opts.done;
  const latest = opts.rewatched ?? opts.done;
  return [id, title, opts.type ?? 'ivideo', sec, (opts.completed ?? done) ? 1 : 0, opts.activeMin != null ? opts.activeMin * 60 : done ? sec : 0, latest ? ts(latest) : 0];
}

export interface SectionSpec {
  id: string;
  title: string;
  units: Unit[];
}

export function snapshotText(at: string, courses: { id: string; title: string; sections: SectionSpec[] }[], v = 3): string {
  return JSON.stringify({ app: 'StudyFlow', kind: 'apna', v, at: Date.parse(`${at}T20:00:00+05:30`), courses });
}

/**
 * A made-up "SigmaX" course: `topics` Java sections with `per` lectures each,
 * plus practice-session recordings and live sessions (with a GSoC session).
 * Lectures 1..doneThrough are finished on `doneOn` (or per-title overrides).
 */
export function sigmaxCourse(o: { topics?: number; per?: number; doneThrough?: number; doneOn?: string; done?: Record<string, string>; rewatched?: Record<string, string>; skip?: string[]; minutes?: number } = {}) {
  const topics = o.topics ?? 12;
  const per = o.per ?? 3;
  let k = 0;
  const sections: SectionSpec[] = [{ id: 'welcome', title: 'Welcome to SigmaX', units: [unit('w1', 'Welcome', { min: 5 })] }];
  for (let s = 1; s <= topics; s++) {
    const units: Unit[] = [];
    for (let j = 1; j <= per; j++) {
      k++;
      const title = `Topic ${s} · Lecture ${j}`;
      const doneDay = o.skip?.includes(title) ? undefined : (o.done?.[title] ?? (k <= (o.doneThrough ?? 0) ? (o.doneOn ?? '2026-12-01') : undefined));
      units.push(unit(`L${k}`, title, { min: o.minutes ?? 20, done: doneDay, rewatched: o.rewatched?.[title] }));
    }
    sections.push({ id: `t${s}`, title: `Topic ${s}`, units });
  }
  sections.push({ id: 'ps', title: 'Practice Session Recordings', units: Array.from({ length: 12 }, (_, i) => unit(`P${i + 1}`, `Practice Session ${i + 1}`, { min: 90 })) });
  sections.push({ id: 'live', title: 'Live Sessions', units: [unit('G1', 'GSoC Mentorship Session', { min: 171 })] });
  return { id: 'sigmax', title: 'SigmaX (Java DSA)', sections };
}

/** A course of `n` lectures in sections of 6 ("<title> part 1", "part 2", ...). */
export function smallCourse(id: string, title: string, prefix: string, n: number, done: number, min = 15) {
  const sections: SectionSpec[] = [];
  for (let i = 0; i < n; i++) {
    if (i % 6 === 0) sections.push({ id: `${prefix}s${i / 6 + 1}`, title: `${title} part ${i / 6 + 1}`, units: [] });
    sections.at(-1)!.units.push(unit(`${prefix}${i}`, `${title} ${i + 1}`, { min, done: i < done ? '2026-12-01' : undefined }));
  }
  return { id, title, sections };
}

/** SigmaX (Java DSA + practice sessions), 60 aptitude lectures and 60 web lectures. */
export function allCourses(java: Parameters<typeof sigmaxCourse>[0] = {}, aptDone = 0, webDone = 0) {
  return [sigmaxCourse(java), smallCourse('aptitude-qs-library', 'Aptitude', 'a', 60, aptDone), smallCourse('sigmax-web-development', 'Web Dev', 'w', 60, webDone, 25)];
}

/** Apply an import plan to a dataset in memory, the way the app saves it. */
export function applyImport(ds: Dataset, plan: ImportPlan, at: string): Dataset {
  const upsert = <T extends { id: string }>(xs: T[], ys: T[]) => [...xs.filter((x) => !ys.some((y) => y.id === x.id)), ...ys];
  return {
    ...ds,
    topics: upsert(ds.topics, plan.topics),
    items: upsert(ds.items, plan.items),
    logs: [...ds.logs.map((l) => (plan.undo.includes(l.id) ? { ...l, deleted: true } : l)), ...plan.logs.map((l) => ({ ...l, id: newId(), createdAt: Date.parse(at), updatedAt: Date.parse(at) }))],
    settings: { ...ds.settings, apnaMapping: plan.mapping, apnaSince: plan.since, apnaLastImport: Date.parse(at) },
  };
}

export function importText(ds: Dataset, text: string, today: string): { ds: Dataset; plan: ImportPlan } {
  const snap: ApnaSnapshot = parseSnapshot(text);
  const plan = planImport(ds, derive(ds), snap, ds.settings.apnaMapping ?? {}, today, newId);
  return { ds: applyImport(ds, plan, today), plan };
}

export function plan(ds: Dataset, today: string, horizonDays = 14) {
  return schedule(ds, derive(ds), today, { horizonDays });
}

export function log(ds: Dataset, l: Omit<Log, 'id' | 'createdAt' | 'updatedAt'>): Dataset {
  return { ...ds, logs: [...ds.logs, { createdAt: seq, updatedAt: 1, id: newId(), ...l }] };
}

/** Do exactly what the plan says for `date` (complete every task), as the app would log it. */
export function doDay(ds: Dataset, date: string, tasks: PlannedTask[], fraction = 1): Dataset {
  let out = ds;
  const d = derive(ds);
  for (const t of tasks.slice(0, Math.ceil(tasks.length * fraction))) {
    if (t.type === 'item' && t.itemId) {
      const rem = d.items.get(t.itemId)!.remaining;
      out = log(out, { date, kind: 'item', trackId: t.trackId, itemId: t.itemId, topicId: t.topicId, progressMin: t.minutes, complete: t.minutes >= rem, minutesSpent: t.minutes });
    } else if (t.type === 'revision') {
      out = log(out, { date, kind: 'revision', trackId: t.trackId, topicId: t.topicId, stage: t.stage, minutesSpent: t.minutes, understood: 4 });
    } else if (t.type === 'implement') {
      out = log(out, { date, kind: 'implement', trackId: t.trackId, topicId: t.topicId, implemented: true, minutesSpent: t.minutes });
    } else if (t.type === 'practice') {
      out = log(out, { date, kind: 'practice', trackId: t.trackId, topicId: t.topicId, attempted: 1, solvedUnaided: 1, minutesSpent: t.minutes });
    }
  }
  return out;
}

export const days = (from: string, n: number) => Array.from({ length: n }, (_, i) => addDays(from, i));
