import { nextRevision, type NextRevision } from './revisions';
import type { Dataset, ISODate, Item, Log, RevisionStage, Topic, Track } from './types';

export { STAGE_LABEL } from './revisions';

/*
 * Everything the app shows is derived from the records: progress is never stored,
 * it comes from the append-only logs. Deleted (soft-deleted) records are ignored.
 */

/** Recordings that practise or revisit the course rather than teach new syllabus. */
export const EXTRA_SESSION = /\b(practice|revision|doubt)[- ]?sessions?\b|\blive sessions?\b/i;

export interface ItemState {
  item: Item;
  doneMin: number;
  remaining: number;
  done: boolean;
  completedOn?: ISODate;
  backfilled: boolean;
  /** A lecture of a "syllabus first" course that teaches new syllabus. */
  syllabus: boolean;
}

export interface TopicState {
  topic: Topic;
  itemsTotal: number;
  itemsDone: number;
  /** Every lecture of the topic is done (its revisions can start). */
  watched: boolean;
  watchedOn?: ISODate;
  /** Finished before StudyFlow: no time logged, revisions start at the 7-day review. */
  backfilled: boolean;
  understood?: number;
  weak: boolean;
  implemented: boolean;
  attempted: number;
  solvedUnaided: number;
  revisionsDone: Partial<Record<RevisionStage, ISODate>>;
  /** Last day the topic was revised in any way (a quick recap or a re-watch too). */
  lastRevisedOn?: ISODate;
  next?: NextRevision;
  mastered: boolean;
  masteryScore: number;
}

export interface TrackState {
  track: Track;
  itemsTotal: number;
  itemsDone: number;
  minutesTotal: number;
  minutesDone: number;
  remainingMin: number;
  pct: number;
  topicsTotal: number;
  topicsMastered: number;
  /** Syllabus lectures still to watch (syllabus-first courses only). */
  syllabusLeft: number;
}

export interface Derived {
  activeTracks: Track[];
  tracks: Map<string, TrackState>;
  topics: Map<string, TopicState>;
  items: Map<string, ItemState>;
  itemsByTrack: Map<string, Item[]>;
  topicsByTrack: Map<string, Topic[]>;
  /** Syllabus-first courses whose syllabus is still open (light revision mode). */
  syllabusOpen: Set<string>;
}

export const live = <T extends { deleted?: boolean }>(xs: T[]) => xs.filter((x) => !x.deleted);

export function sortLogs(logs: Log[]): Log[] {
  return [...logs].sort((a, b) => (a.date === b.date ? (a.createdAt ?? 0) - (b.createdAt ?? 0) : a.date < b.date ? -1 : 1));
}

export function isSyllabusItem(track: Track | undefined, item: Item, topic: Topic | undefined): boolean {
  return !!track?.syllabusFirst && !track.goal && item.kind === 'lecture' && !EXTRA_SESSION.test(`${topic?.title ?? ''} ${item.title}`);
}

/** The items that must be done for a topic to count as finished. */
export function finishItems(track: Track | undefined, items: Item[], states: Map<string, ItemState>): Item[] {
  if (track?.syllabusFirst) {
    const syl = items.filter((i) => states.get(i.id)?.syllabus);
    if (syl.length) return syl;
  }
  const taught = items.filter((i) => i.kind !== 'problem');
  return taught.length ? taught : items;
}

export function derive(ds: Dataset): Derived {
  const tracks = live(ds.tracks).sort((a, b) => a.priority - b.priority);
  const trackById = new Map(tracks.map((t) => [t.id, t]));
  const topics = live(ds.topics).filter((t) => trackById.has(t.trackId));
  const topicById = new Map(topics.map((t) => [t.id, t]));
  const items = live(ds.items).filter((i) => trackById.has(i.trackId));
  const logs = sortLogs(live(ds.logs));

  const itemsByTrack = new Map<string, Item[]>(tracks.map((t) => [t.id, []]));
  for (const it of items) itemsByTrack.get(it.trackId)!.push(it);
  for (const list of itemsByTrack.values()) list.sort((a, b) => a.order - b.order);
  const topicsByTrack = new Map<string, Topic[]>(tracks.map((t) => [t.id, []]));
  for (const tp of topics) topicsByTrack.get(tp.trackId)!.push(tp);
  for (const list of topicsByTrack.values()) list.sort((a, b) => a.order - b.order);

  // ---- items ----
  const itemStates = new Map<string, ItemState>();
  for (const it of items) {
    itemStates.set(it.id, {
      item: it,
      doneMin: 0,
      remaining: it.durationMin,
      done: false,
      backfilled: false,
      syllabus: isSyllabusItem(trackById.get(it.trackId), it, topicById.get(it.topicId)),
    });
  }
  for (const lg of logs) {
    if (lg.kind !== 'item' || !lg.itemId) continue;
    const st = itemStates.get(lg.itemId);
    if (!st || st.done) continue;
    st.doneMin = lg.complete ? st.item.durationMin : Math.min(st.item.durationMin, st.doneMin + Math.max(0, lg.progressMin ?? 0));
    st.remaining = st.item.durationMin - st.doneMin;
    if (st.doneMin >= st.item.durationMin) {
      st.done = true;
      st.remaining = 0;
      st.completedOn = lg.date;
      st.backfilled = !!lg.backfill;
    }
  }

  // ---- syllabus-first courses still covering lectures ----
  const syllabusOpen = new Set<string>();
  for (const st of itemStates.values()) if (st.syllabus && !st.done) syllabusOpen.add(st.item.trackId);

  // ---- topics ----
  const itemsByTopic = new Map<string, Item[]>();
  for (const it of items) itemsByTopic.set(it.topicId, [...(itemsByTopic.get(it.topicId) ?? []), it]);
  const topicStates = new Map<string, TopicState>();
  for (const tp of topics) {
    const its = itemsByTopic.get(tp.id) ?? [];
    topicStates.set(tp.id, {
      topic: tp,
      itemsTotal: its.length,
      itemsDone: its.filter((i) => itemStates.get(i.id)!.done).length,
      watched: false,
      backfilled: false,
      weak: false,
      implemented: false,
      attempted: 0,
      solvedUnaided: 0,
      revisionsDone: {},
      mastered: false,
      masteryScore: 0,
    });
  }
  for (const lg of logs) {
    if (!lg.topicId) continue;
    const ts = topicStates.get(lg.topicId);
    if (!ts) continue;
    if (lg.understood != null && lg.understood > 0) ts.understood = lg.understood;
    if (lg.implemented) ts.implemented = true;
    ts.attempted += lg.attempted ?? 0;
    ts.solvedUnaided += lg.solvedUnaided ?? 0;
    if (lg.kind === 'revision') {
      if (lg.stage && !ts.revisionsDone[lg.stage]) ts.revisionsDone[lg.stage] = lg.date;
      if (!ts.lastRevisedOn || lg.date > ts.lastRevisedOn) ts.lastRevisedOn = lg.date;
    }
  }
  for (const ts of topicStates.values()) {
    const track = trackById.get(ts.topic.trackId);
    const its = itemsByTopic.get(ts.topic.id) ?? [];
    const need = finishItems(track, its, itemStates);
    ts.watched = need.length > 0 && need.every((i) => itemStates.get(i.id)!.done);
    if (ts.watched) {
      ts.watchedOn = need.map((i) => itemStates.get(i.id)!.completedOn!).sort().at(-1);
      ts.backfilled = need.every((i) => itemStates.get(i.id)!.backfilled);
    }
    ts.weak = ts.understood != null && ts.understood <= 2;
    if (track?.goal) {
      ts.masteryScore = ts.itemsTotal ? ts.itemsDone / ts.itemsTotal : 0;
      ts.mastered = ts.itemsTotal > 0 && ts.itemsDone === ts.itemsTotal;
      continue;
    }
    ts.next = nextRevision({
      finishedOn: ts.watchedOn,
      backfilled: ts.backfilled,
      done: ts.revisionsDone,
      weak: ts.weak,
      light: !!track?.syllabusFirst, // light chain for every topic of a syllabus-first course
    });
    const steps = [ts.watched, (ts.understood ?? 0) >= 4, !!(ts.revisionsDone.D7 || ts.revisionsDone.D30)];
    if (track?.mastery.implement) steps.push(ts.implemented);
    if (track?.mastery.practice && ts.topic.problemsTarget > 0) steps.push(ts.solvedUnaided >= ts.topic.problemsTarget);
    ts.masteryScore = steps.filter(Boolean).length / steps.length;
    ts.mastered = steps.every(Boolean);
  }

  // ---- courses ----
  const trackStates = new Map<string, TrackState>();
  for (const t of tracks) {
    const its = itemsByTrack.get(t.id)!;
    let minutesTotal = 0;
    let minutesDone = 0;
    let itemsDone = 0;
    let syllabusLeft = 0;
    for (const it of its) {
      const st = itemStates.get(it.id)!;
      minutesTotal += it.durationMin;
      minutesDone += st.doneMin;
      if (st.done) itemsDone++;
      else if (st.syllabus) syllabusLeft++;
    }
    const tps = topicsByTrack.get(t.id)!;
    trackStates.set(t.id, {
      track: t,
      itemsTotal: its.length,
      itemsDone,
      minutesTotal,
      minutesDone,
      remainingMin: minutesTotal - minutesDone,
      pct: its.length ? (itemsDone / its.length) * 100 : 0,
      topicsTotal: tps.length,
      topicsMastered: tps.filter((tp) => topicStates.get(tp.id)!.mastered).length,
      syllabusLeft,
    });
  }

  return {
    activeTracks: tracks.filter((t) => t.active),
    tracks: trackStates,
    topics: topicStates,
    items: itemStates,
    itemsByTrack,
    topicsByTrack,
    syllabusOpen,
  };
}
