import { addDays } from './dates';
import type { Dataset, ISODate, Item, Log, RevisionStage, Topic, Track } from './types';
import { REVISION_STAGES } from './types';

// Days after the previous stage was done. D0 is the day the topic was finished.
export const STAGE_GAP: Record<RevisionStage, number> = { D0: 0, D1: 1, D7: 6, D30: 23 };
// Topics you rate 1-2/5 come back sooner (day 0, 1, 4, 14 instead of 0, 1, 7, 30).
export const WEAK_STAGE_GAP: Record<RevisionStage, number> = { D0: 0, D1: 1, D7: 3, D30: 10 };
export const stageGap = (stage: RevisionStage, weak = false) => (weak ? WEAK_STAGE_GAP : STAGE_GAP)[stage];
export const STAGE_LABEL: Record<RevisionStage, string> = {
  D0: 'Same-day',
  D1: 'Next-day',
  D7: '7-day',
  D30: '30-day',
};

export interface ItemState {
  item: Item;
  doneMin: number;
  remaining: number;
  done: boolean;
  completedOn?: ISODate;
  backfilled: boolean;
}

export interface NextRevision {
  stage: RevisionStage;
  due: ISODate;
}

export interface TopicState {
  topic: Topic;
  itemsTotal: number;
  itemsDone: number;
  watched: boolean;
  watchedOn?: ISODate;
  backfilled: boolean;
  understood?: number;
  weak: boolean; // latest understanding rating is 1 or 2: revise sooner
  implemented: boolean;
  attempted: number;
  solvedUnaided: number;
  revisionsDone: Partial<Record<RevisionStage, ISODate>>;
  next?: NextRevision;
  mastered: boolean;
  masteryScore: number; // 0..1, share of mastery steps met
}

export interface TrackState {
  track: Track;
  itemsTotal: number;
  itemsDone: number;
  minutesTotal: number;
  minutesDone: number;
  remainingMin: number;
  pct: number; // by item count, 0..100
  topicsTotal: number;
  topicsMastered: number;
}

export interface Derived {
  activeTracks: Track[];
  tracks: Map<string, TrackState>;
  topics: Map<string, TopicState>;
  items: Map<string, ItemState>;
  itemsByTrack: Map<string, Item[]>;
  topicsByTrack: Map<string, Topic[]>;
}

export const live = <T extends { deleted?: boolean }>(xs: T[]) => xs.filter((x) => !x.deleted);

export function sortLogs(logs: Log[]): Log[] {
  return [...logs].sort((a, b) => (a.date === b.date ? a.createdAt - b.createdAt : a.date < b.date ? -1 : 1));
}

export function nextRevision(
  watchedOn: ISODate | undefined,
  backfilled: boolean,
  done: Partial<Record<RevisionStage, ISODate>>,
  weak = false,
  light = false, // syllabus first: one short review about a week later, no same-day or next-day one
): NextRevision | undefined {
  if (!watchedOn) return undefined;
  let lastIdx = -1;
  REVISION_STAGES.forEach((s, i) => {
    if (done[s]) lastIdx = i;
  });
  // Work done before StudyFlow skips the same-day and next-day reviews.
  if (lastIdx === -1) {
    if (backfilled) return { stage: 'D7', due: watchedOn };
    if (light) return { stage: 'D7', due: addDays(watchedOn, stageGap('D7', weak)) };
    return { stage: 'D0', due: watchedOn };
  }
  if (lastIdx === REVISION_STAGES.length - 1) return undefined;
  let stage = REVISION_STAGES[lastIdx + 1];
  if (light && stage === 'D1') stage = 'D7';
  const base = done[REVISION_STAGES[lastIdx]]!;
  return { stage, due: addDays(base, stageGap(stage, weak)) };
}

export function derive(ds: Dataset): Derived {
  const tracks = live(ds.tracks).sort((a, b) => a.priority - b.priority);
  const topics = live(ds.topics);
  const items = live(ds.items);
  const logs = sortLogs(live(ds.logs));
  const trackById = new Map(tracks.map((t) => [t.id, t]));

  const itemsByTrack = new Map<string, Item[]>();
  for (const t of tracks) itemsByTrack.set(t.id, []);
  for (const it of items) itemsByTrack.get(it.trackId)?.push(it);
  for (const list of itemsByTrack.values()) list.sort((a, b) => a.order - b.order);

  const topicsByTrack = new Map<string, Topic[]>();
  for (const t of tracks) topicsByTrack.set(t.id, []);
  for (const tp of topics) topicsByTrack.get(tp.trackId)?.push(tp);
  for (const list of topicsByTrack.values()) list.sort((a, b) => a.order - b.order);

  // Item progress from logs
  const itemStates = new Map<string, ItemState>();
  for (const it of items) {
    itemStates.set(it.id, { item: it, doneMin: 0, remaining: it.durationMin, done: false, backfilled: false });
  }
  for (const lg of logs) {
    if (lg.kind !== 'item' || !lg.itemId) continue;
    const st = itemStates.get(lg.itemId);
    if (!st || st.done) continue;
    const add = lg.complete ? st.item.durationMin : Math.max(0, lg.progressMin ?? 0);
    st.doneMin = Math.min(st.item.durationMin, st.doneMin + add);
    if (st.doneMin >= st.item.durationMin) {
      st.done = true;
      st.completedOn = lg.date;
      st.backfilled = !!lg.backfill;
    }
    st.remaining = st.item.durationMin - st.doneMin;
  }

  // Topic state
  const topicStates = new Map<string, TopicState>();
  for (const tp of topics) {
    topicStates.set(tp.id, {
      topic: tp,
      itemsTotal: 0,
      itemsDone: 0,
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
  const lastDone = new Map<string, { date: ISODate; backfill: boolean }>();
  for (const st of itemStates.values()) {
    const ts = topicStates.get(st.item.topicId);
    if (!ts) continue;
    ts.itemsTotal++;
    if (st.done) {
      ts.itemsDone++;
      const prev = lastDone.get(ts.topic.id);
      if (!prev || st.completedOn! > prev.date) lastDone.set(ts.topic.id, { date: st.completedOn!, backfill: st.backfilled });
      else if (st.completedOn === prev.date && !st.backfilled) prev.backfill = false;
    }
  }
  for (const lg of logs) {
    if (!lg.topicId) continue;
    const ts = topicStates.get(lg.topicId);
    if (!ts) continue;
    if (lg.understood != null && lg.understood > 0) ts.understood = lg.understood;
    if (lg.implemented) ts.implemented = true;
    ts.attempted += lg.attempted ?? 0;
    ts.solvedUnaided += lg.solvedUnaided ?? 0;
    if (lg.kind === 'revision' && lg.stage && !ts.revisionsDone[lg.stage]) ts.revisionsDone[lg.stage] = lg.date;
  }
  for (const ts of topicStates.values()) {
    const track = trackById.get(ts.topic.trackId);
    ts.watched = ts.itemsTotal > 0 && ts.itemsDone === ts.itemsTotal;
    if (ts.watched) {
      const ld = lastDone.get(ts.topic.id)!;
      ts.watchedOn = ld.date;
      ts.backfilled = ld.backfill;
    }
    ts.weak = ts.understood != null && ts.understood <= 2;
    if (track?.goal) {
      // Goal milestones (GSoC) are tasks to get done, not lectures to revise.
      ts.next = undefined;
      ts.masteryScore = ts.itemsTotal ? ts.itemsDone / ts.itemsTotal : 0;
      ts.mastered = ts.watched;
      continue;
    }
    ts.next = nextRevision(ts.watchedOn, ts.backfilled, ts.revisionsDone, ts.weak, !!track?.syllabusFirst);
    const steps: boolean[] = [ts.watched, (ts.understood ?? 0) >= 4, !!(ts.revisionsDone.D7 || ts.revisionsDone.D30)];
    if (track?.mastery.implement) steps.push(ts.implemented);
    if (track?.mastery.practice && ts.topic.problemsTarget > 0) steps.push(ts.solvedUnaided >= ts.topic.problemsTarget);
    ts.masteryScore = steps.filter(Boolean).length / steps.length;
    ts.mastered = steps.every(Boolean);
  }

  const trackStates = new Map<string, TrackState>();
  for (const t of tracks) {
    const its = itemsByTrack.get(t.id) ?? [];
    let minutesTotal = 0;
    let minutesDone = 0;
    let itemsDone = 0;
    for (const it of its) {
      const st = itemStates.get(it.id)!;
      minutesTotal += it.durationMin;
      minutesDone += st.doneMin;
      if (st.done) itemsDone++;
    }
    const tps = topicsByTrack.get(t.id) ?? [];
    trackStates.set(t.id, {
      track: t,
      itemsTotal: its.length,
      itemsDone,
      minutesTotal,
      minutesDone,
      remainingMin: minutesTotal - minutesDone,
      pct: its.length ? (itemsDone / its.length) * 100 : 0,
      topicsTotal: tps.length,
      topicsMastered: tps.filter((tp) => topicStates.get(tp.id)?.mastered).length,
    });
  }

  return {
    activeTracks: tracks.filter((t) => t.active),
    tracks: trackStates,
    topics: topicStates,
    items: itemStates,
    itemsByTrack,
    topicsByTrack,
  };
}
