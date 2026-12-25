import { toISO } from './dates';
import { type Derived, EXTRA_SESSION, finishItems, isSyllabusItem, type ItemState } from './derive';
import { isGsocSessionUnit } from './gsoc';
import { nextRevision } from './revisions';
import type { Dataset, ISODate, Item, ItemKind, Log, RevisionStage, Topic } from './types';

export { BOOKMARK_VERSION, bookmarkletSource, bookmarkletURL } from './bookmark';

/*
 * Update from Apna College.
 *
 * The bookmark copies a snapshot of your courses (outlines, video lengths and
 * per-lecture progress, nothing personal). StudyFlow turns it into topics,
 * lectures and logs:
 *   - first import: finished lectures count as done before StudyFlow (no time;
 *     their revisions start at the 7-day review)
 *   - later imports: newly finished lectures are logged on the day Apna College
 *     says, with the real minutes you spent (capped at 3x the video's length)
 *   - Apna College is the source of truth for a syllabus-first course (Java DSA):
 *     every lecture before your furthest finished one counts as done, and any
 *     lecture after it that StudyFlow has as done but Apna doesn't is un-ticked
 *   - re-watching a finished topic on a later day counts as revising it
 * Re-importing never duplicates anything: records are matched by Apna ids, and
 * anything you deleted in StudyFlow stays deleted.
 */

export const DEFAULT_APNA_COURSES = ['sigmax', 'aptitude-qs-library', 'sigmax-web-development'];
export const SKIP = 'skip';

export interface ApnaUnit {
  id: string;
  title: string;
  type: string;
  durationSec: number;
  completed: boolean;
  activeSec: number;
  latestAt: number; // unix seconds of last activity
}
export interface ApnaSection {
  id: string;
  title: string;
  units: ApnaUnit[];
}
export interface ApnaCourse {
  id: string;
  title: string;
  sections: ApnaSection[];
}
export interface ApnaSnapshot {
  /** Bookmark version: 2 adds the progress-since-last-copy card, 3 adds copy confirmation. */
  v?: number;
  at: number;
  courses: ApnaCourse[];
}

export function parseSnapshot(text: string): ApnaSnapshot {
  let raw: any;
  try {
    raw = JSON.parse(text.trim());
  } catch {
    throw new Error('That isn’t StudyFlow course data. Click the "StudyFlow: copy progress" bookmark on apnacollege.in first, then paste.');
  }
  if (raw?.app !== 'StudyFlow' || raw?.kind !== 'apna' || !Array.isArray(raw.courses)) {
    throw new Error('That isn’t StudyFlow course data. Click the "StudyFlow: copy progress" bookmark on apnacollege.in first, then paste.');
  }
  const str = (v: unknown, max = 300) => String(v ?? '').slice(0, max);
  const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  return {
    v: num(raw.v) || 1,
    at: num(raw.at),
    courses: raw.courses.map((c: any) => ({
      id: str(c.id, 120),
      title: str(c.title, 200),
      sections: (c.sections ?? []).map((s: any) => ({
        id: str(s.id, 200),
        title: str(s.title).trim(),
        units: (s.units ?? []).map((u: any[]) => ({
          id: str(u[0], 120),
          title: str(u[1]).trim(),
          type: str(u[2], 60),
          durationSec: num(u[3]),
          completed: !!u[4],
          activeSec: num(u[5]),
          latestAt: num(u[6]),
        })),
      })),
    })),
  };
}

export const sectionKey = (courseId: string, sectionId: string) => `${courseId}:${sectionId}`;

/** Sensible starting mapping; you can change every section in the import screen.
 *  Version 2 includes "Live Sessions" (orientation, mentorship and GSoC recordings). */
export const APNA_DEFAULTS_VERSION = 2;
export function defaultTrackFor(course: ApnaCourse, section: ApnaSection, version = APNA_DEFAULTS_VERSION): string {
  const t = section.title.toLowerCase();
  const skipTitle = version < 2 ? /welcome|telegram|live session|certificate|feedback|mentorship|upcoming|installation/ : /welcome|telegram|certificate|feedback|mentorship session|upcoming|installation/;
  if (skipTitle.test(t)) return SKIP;
  const c = `${course.id} ${course.title}`.toLowerCase();
  if (/hinglish|c\+\+|cpp|plus-library|plus library/.test(c)) return SKIP;
  if (/aptitude/.test(c)) return 'aptitude';
  if (/web/.test(c)) return 'web-dev';
  if (/practice session/.test(t)) return 'dsa-practice';
  if (/sigma|dsa|java/.test(c)) return 'java-dsa';
  return SKIP;
}

/**
 * Upgrade a saved mapping to the current defaults: a section whose saved choice is
 * exactly the old default (so you never changed it) takes the new default. Choices
 * you made yourself are kept.
 */
export function migrateMapping(mapping: Record<string, string>, snap: ApnaSnapshot, fromVersion: number) {
  const out = { ...mapping };
  const changed: string[] = [];
  if (fromVersion >= APNA_DEFAULTS_VERSION) return { mapping: out, changed };
  for (const c of snap.courses) {
    for (const s of c.sections) {
      const key = sectionKey(c.id, s.id);
      if (!(key in out)) continue;
      const before = defaultTrackFor(c, s, fromVersion);
      const now = defaultTrackFor(c, s);
      if (out[key] === before && now !== before) {
        out[key] = now;
        changed.push(s.title);
      }
    }
  }
  return { mapping: out, changed };
}

/** Done on Apna College, or a video watched to at least 90% (Apna College sometimes misses those). */
export function unitDone(u: ApnaUnit): boolean {
  return u.completed || (unitKind(u.type) === 'lecture' && u.durationSec > 0 && u.activeSec >= u.durationSec * 0.9);
}

export function unitKind(type: string): ItemKind | null {
  if (type === 'ivideo' || type === 'video') return 'lecture';
  if (/assessment|quiz|exam|code|exercise/i.test(type)) return 'problem';
  return null; // notes (pdf), embeds, certificates aren't study tasks
}

export interface TrackSummary {
  newItems: number;
  updatedItems: number;
  newlyDone: number;
  doneBefore: number;
  minutesLogged: number;
  /** Earlier lectures counted as done because you're past them on Apna College. */
  caughtUp: number;
  /** Lectures ticked in StudyFlow that Apna College hasn't marked done: un-ticked. */
  undone: number;
  /** Finished topics you re-watched on Apna College, counted as revised. */
  revised: number;
}

export type NewLog = Omit<Log, 'id' | 'createdAt' | 'updatedAt'>;

export interface ImportPlan {
  topics: Topic[];
  items: Item[];
  logs: NewLog[];
  /** Ids of existing logs to remove (lectures Apna College says you haven't done). */
  undo: string[];
  mapping: Record<string, string>;
  since: ISODate;
  perTrack: Record<string, TrackSummary>;
  noDuration: number;
  skippedUnits: number;
}

/** The local day of a unit's latest activity on Apna College (never after today). */
function activityDay(u: ApnaUnit, todayDate: ISODate): ISODate | undefined {
  if (!(u.latestAt > 0)) return undefined;
  const day = toISO(new Date(u.latestAt * 1000));
  return day > todayDate ? todayDate : day;
}

export function planImport(
  ds: Dataset,
  d: Derived,
  snap: ApnaSnapshot,
  mapping: Record<string, string>,
  todayDate: ISODate,
  newId: () => string,
  opts: { lectureMin?: number; problemMin?: number } = {},
): ImportPlan {
  const lectureMin = opts.lectureMin ?? 30;
  const problemMin = opts.problemMin ?? ds.settings.practiceMinutes ?? 20;
  const firstImport = !ds.settings.apnaSince;
  const since = ds.settings.apnaSince ?? todayDate;
  const tracks = new Map(ds.tracks.filter((t) => !t.deleted).map((t) => [t.id, t]));
  const goalWatch = ds.items.find((i) => i.id === 'gsoc-watch' && !i.deleted && !i.extId && tracks.get(i.trackId)?.goal);
  const topicsByExt = new Map(ds.topics.filter((t) => t.extId).map((t) => [t.extId!, t]));
  const itemsByExt = new Map(ds.items.filter((i) => i.extId).map((i) => [i.extId!, i]));
  const fullMapping: Record<string, string> = { ...mapping };
  const outTopics = new Map<string, Topic>();
  const outItems = new Map<string, Item>();
  const logs: NewLog[] = [];
  const perTrack: Record<string, TrackSummary> = {};
  const sum = (t: string) => (perTrack[t] ??= { newItems: 0, updatedItems: 0, newlyDone: 0, doneBefore: 0, minutesLogged: 0, caughtUp: 0, undone: 0, revised: 0 });
  const order = new Map<string, number>();
  let topicOrder = 0;
  let noDuration = 0;
  let skippedUnits = 0;

  /** Every imported study unit with its StudyFlow item, in Apna order. */
  const seen: { item: Item; topic: Topic; u: ApnaUnit; goal: boolean }[] = [];
  /** Completion day of items this import marks done, and whether it is a backfill. */
  const newDone = new Map<string, { date: ISODate; backfill: boolean }>();
  const state = (id: string): ItemState | undefined => d.items.get(id);

  const logDone = (item: Item, u: ApnaUnit | null, why?: string) => {
    const remaining = state(item.id)?.remaining ?? item.durationMin;
    const day = u ? (activityDay(u, todayDate) ?? todayDate) : since;
    const backfill = firstImport || !u || day < since;
    if (backfill) {
      logs.push({ date: since, kind: 'item', trackId: item.trackId, itemId: item.id, topicId: item.topicId, progressMin: remaining, complete: true, minutesSpent: 0, backfill: true, notes: why });
      newDone.set(item.id, { date: since, backfill: true });
      if (why) sum(item.trackId).caughtUp++;
      else sum(item.trackId).doneBefore++;
      return;
    }
    const spent = u!.activeSec > 0 ? Math.min(Math.round(u!.activeSec / 60), item.durationMin * 3) : item.durationMin;
    logs.push({ date: day, kind: 'item', trackId: item.trackId, itemId: item.id, topicId: item.topicId, progressMin: remaining, complete: true, minutesSpent: spent, notes: 'From Apna College' });
    newDone.set(item.id, { date: day, backfill: false });
    sum(item.trackId).newlyDone++;
    sum(item.trackId).minutesLogged += spent;
  };

  // ---- 1. outline: topics and items ----
  for (const course of snap.courses) {
    const moduleName = course.title.replace(/\s*\(.*\)\s*$/, '').trim() || course.title;
    for (const section of course.sections) {
      const key = sectionKey(course.id, section.id);
      const trackId = fullMapping[key] ?? defaultTrackFor(course, section);
      fullMapping[key] = trackId;
      const study = section.units.filter((u) => unitKind(u.type));
      skippedUnits += section.units.length - study.length;
      if (trackId === SKIP || !tracks.has(trackId)) {
        skippedUnits += study.length;
        continue;
      }
      if (!study.length) continue;
      topicOrder++;
      const ext = `apna:${course.id}:${section.id}`;
      let topic = topicsByExt.get(ext);
      if (topic?.deleted) {
        skippedUnits += study.length;
        continue; // you deleted this topic: it stays deleted
      }
      if (!topic) {
        topic = { id: newId(), trackId, module: moduleName, title: section.title, order: topicOrder, problemsTarget: 0, extId: ext, updatedAt: 0 };
        outTopics.set(topic.id, topic);
      } else if (topic.trackId !== trackId || topic.title !== section.title || topic.order !== topicOrder || topic.module !== moduleName) {
        topic = { ...topic, trackId, title: section.title, order: topicOrder, module: moduleName };
        outTopics.set(topic.id, topic);
      }
      for (const u of study) {
        const kind = unitKind(u.type)!;
        const uext = `apna:${course.id}:${u.id}`;
        const existing = itemsByExt.get(uext);
        if (existing?.deleted) continue;
        // The SigmaX GSoC session becomes the GSoC goal's "watch" task; it keeps its place there.
        const adopt = !existing && kind === 'lecture' && goalWatch && isGsocSessionUnit(u.title) ? goalWatch : undefined;
        if (adopt || (existing && tracks.get(existing.trackId)?.goal)) {
          const kept = adopt ? { ...adopt, extId: uext } : existing!;
          if (adopt) {
            outItems.set(kept.id, kept);
            sum(kept.trackId).updatedItems++;
          }
          seen.push({ item: kept, topic, u, goal: true });
          continue;
        }
        const ord = (order.get(trackId) ?? 0) + 1;
        order.set(trackId, ord);
        let duration = u.durationSec > 0 ? Math.max(1, Math.round(u.durationSec / 60)) : kind === 'problem' ? problemMin : lectureMin;
        if (kind === 'lecture' && !(u.durationSec > 0)) noDuration++;
        const title = u.title || section.title;
        let item: Item;
        if (!existing) {
          item = { id: newId(), trackId, topicId: topic.id, kind, title, order: ord, durationMin: duration, extId: uext, updatedAt: 0 };
          outItems.set(item.id, item);
          sum(trackId).newItems++;
        } else {
          if (!(u.durationSec > 0)) duration = existing.durationMin; // keep minutes you set by hand
          item = existing;
          if (existing.trackId !== trackId || existing.topicId !== topic.id || existing.title !== title || existing.order !== ord || existing.durationMin !== duration || existing.kind !== kind) {
            item = { ...existing, trackId, topicId: topic.id, title, order: ord, durationMin: duration, kind };
            outItems.set(item.id, item);
            sum(trackId).updatedItems++;
          }
        }
        seen.push({ item, topic, u, goal: false });
      }
    }
  }

  // ---- 2. lectures finished on Apna College ----
  for (const s of seen) if (unitDone(s.u) && !state(s.item.id)?.done) logDone(s.item, s.u);

  // ---- 3. Apna College decides where you are in a syllabus-first course ----
  const undo: string[] = [];
  const unticked = new Set<string>();
  const itemLogs = new Map<string, string[]>();
  for (const l of ds.logs) if (!l.deleted && l.kind === 'item' && l.itemId) itemLogs.set(l.itemId, [...(itemLogs.get(l.itemId) ?? []), l.id]);
  const isSyllabus = (s: (typeof seen)[number]) => !s.goal && isSyllabusItem(tracks.get(s.item.trackId), s.item, s.topic);
  for (const trackId of new Set(seen.filter(isSyllabus).map((s) => s.item.trackId))) {
    const path = seen.filter((s) => isSyllabus(s) && s.item.trackId === trackId);
    const furthest = path.map((s) => unitDone(s.u)).lastIndexOf(true);
    if (furthest < 0) continue; // nothing finished on Apna College yet: change nothing
    path.forEach((s, i) => {
      const doneHere = !!state(s.item.id)?.done || newDone.has(s.item.id);
      if (i < furthest && !doneHere) logDone(s.item, null, 'Before your latest lecture');
      if (i > furthest && !unitDone(s.u) && state(s.item.id)?.done) {
        undo.push(...(itemLogs.get(s.item.id) ?? []));
        unticked.add(s.item.id);
        sum(trackId).undone++;
      }
    });
  }

  // ---- 4. re-watching a finished topic counts as revising it ----
  const doneOn = (id: string): { date: ISODate; backfill: boolean } | undefined => {
    if (unticked.has(id)) return undefined;
    const st = state(id);
    if (st?.done) return { date: st.completedOn!, backfill: st.backfilled };
    return newDone.get(id);
  };
  const allItems = new Map<string, Item>();
  for (const i of ds.items) if (!i.deleted) allItems.set(i.id, i);
  for (const i of outItems.values()) allItems.set(i.id, i);
  const lastRevision = new Map<string, ISODate>();
  for (const l of ds.logs) if (!l.deleted && l.kind === 'revision' && l.topicId && l.date > (lastRevision.get(l.topicId) ?? '')) lastRevision.set(l.topicId, l.date);
  const byTopic = new Map<string, (typeof seen)[number][]>();
  for (const s of seen) if (!s.goal) byTopic.set(s.topic.id, [...(byTopic.get(s.topic.id) ?? []), s]);
  for (const [topicId, units] of byTopic) {
    const topic = units[0].topic;
    const track = tracks.get(topic.trackId);
    if (!track || track.goal) continue;
    const its = [...allItems.values()].filter((i) => i.topicId === topicId);
    const states = new Map<string, ItemState>(its.map((i) => [i.id, { item: i, doneMin: 0, remaining: 0, done: !!doneOn(i.id), backfilled: false, syllabus: isSyllabusItem(track, i, topic) }]));
    const need = finishItems(track, its, states);
    if (!need.length || !need.every((i) => doneOn(i.id))) continue;
    const finished = need.map((i) => doneOn(i.id)!.date).sort().at(-1)!;
    let rewatched = '';
    for (const s of units) {
      const on = doneOn(s.item.id);
      const day = activityDay(s.u, todayDate);
      if (on && day && day > on.date && day > rewatched) rewatched = day;
    }
    if (!rewatched || rewatched <= finished || rewatched < since) continue;
    if ((lastRevision.get(topicId) ?? '') >= rewatched) continue; // once per topic per day
    const ts = d.topics.get(topicId);
    const next = nextRevision({
      finishedOn: finished,
      backfilled: need.every((i) => doneOn(i.id)!.backfill),
      done: ts?.revisionsDone ?? {},
      weak: ts?.weak ?? false,
      light: !!track.syllabusFirst,
    });
    if (!next) continue;
    let stage: RevisionStage | undefined = next.stage === 'D0' ? 'D1' : next.stage;
    // Syllabus first: a re-watch never uses up the 30-day review held for the final revision.
    if (track.syllabusFirst && stage === 'D30') stage = undefined;
    logs.push({ date: rewatched, kind: 'revision', trackId: track.id, topicId, stage, minutesSpent: 0, notes: stage ? 'Re-watched on Apna College' : 'Re-watched on Apna College (quick extra review)' });
    sum(track.id).revised++;
  }

  // ---- 5. lectures you added by hand go after the imported ones ----
  for (const [trackId, max] of order) {
    const manual = ds.items.filter((i) => i.trackId === trackId && !i.extId && !i.deleted).sort((a, b) => a.order - b.order);
    manual.forEach((i, k) => {
      if (i.order !== max + k + 1) outItems.set(i.id, { ...i, order: max + k + 1 });
    });
  }

  return { topics: [...outTopics.values()], items: [...outItems.values()], logs, undo, mapping: fullMapping, since, perTrack, noDuration, skippedUnits };
}

export { EXTRA_SESSION };
