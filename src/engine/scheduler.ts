import { addDays, diffDays, fmtLong, fmtMinutes, fmtShort, startOfWeek, weekday } from './dates';
import { type Derived, live } from './derive';
import { followUp, nextRevision, STAGE_LABEL } from './revisions';
import type { Dataset, DayPlan, ISODate, PlannedTask, RevisionStage, TaskType, Track } from './types';
import { REVISION_STAGES } from './types';

export { EXTRA_SESSION } from './derive';

/*
 * The planner. Pure: the same records always give the same plan.
 *
 * The plan is rebuilt from the current state every time something changes, so
 * yesterday's list is never copied forward. A missed task simply stays first in
 * its course's queue and comes back at that course's next slot.
 *
 * Each day, in order:
 *   1. capacity = weekday minutes - commitments (rest day = 0); today also
 *      subtracts the minutes already logged today
 *   2. moved tasks (pins) on their chosen day
 *   3. due revisions, oldest first, at most `revisionCap` of the day. A
 *      syllabus-first course still covering lectures gets light revision: due
 *      7-day reviews within 10% of the day, and on days with none due one short
 *      review anyway (an earlier topic, pre-StudyFlow first, or a quick recap);
 *      its 30-day and pre-StudyFlow reviews are held for the final revision
 *   4. deadline work (goal milestones) paced to finish on time, at most
 *      `deadlineCap` of the day, never before a milestone's start date
 *   5. course time: a syllabus-first course gets a lecture every study day and
 *      up to its share of the day's non-goal time; the rest goes slot by slot to
 *      the course furthest below its weekly share (with weekly minimums)
 *   6. same-day revision for topics the plan finishes, inside the overload allowance
 * The simulation runs on past the horizon to find each course's finish date.
 */

/** Share of a day a syllabus-first course may spend on its light revision. */
export const LIGHT_REVISION_SHARE = 0.1;
/** A syllabus-first course never revises the same topic again within this many days. */
export const REVISION_SPACING_DAYS = 3;

interface Work {
  key: string;
  type: TaskType;
  trackId: string;
  topicId?: string;
  itemId?: string;
  title: string;
  subtitle: string;
  remaining: number;
  started: boolean;
  start?: ISODate;
  due?: ISODate;
  milestone?: string;
  syllabus: boolean;
}

interface Rev {
  key: string;
  topicId: string;
  trackId: string;
  stage: RevisionStage;
  due: ISODate;
  order: number;
}

export interface ScheduleResult {
  days: DayPlan[];
  eta: Map<string, ISODate | null>;
  etaReason: Map<string, string>;
  backlog: { overdueRevisions: number; carriedTasks: number; carriedMinutes: number };
  loggedToday: number;
  capacityToday: number;
  /** Planned finish day of each open milestone (a topic with a due date). */
  milestones: Map<string, ISODate | null>;
  /** Day of the last syllabus lecture of each syllabus-first course (its full revision starts the next day). */
  syllabusDone: Map<string, ISODate>;
}

export const taskKey = {
  item: (id: string) => `item:${id}`,
  impl: (topicId: string) => `impl:${topicId}`,
  prac: (topicId: string) => `prac:${topicId}`,
  rev: (topicId: string, stage: RevisionStage) => `rev:${topicId}:${stage}`,
  recap: (topicId: string) => `recap:${topicId}`,
};

export function isRestDay(ds: Dataset, date: ISODate): boolean {
  return ds.settings.restDates.includes(date) || (ds.settings.weekdayMinutes[weekday(date)] ?? 0) <= 0;
}

export function capacityFor(ds: Dataset, date: ISODate): number {
  if (ds.settings.restDates.includes(date)) return 0;
  const base = ds.settings.weekdayMinutes[weekday(date)] ?? 0;
  const busy = live(ds.commitments)
    .filter((c) => c.date === date)
    .reduce((s, c) => s + c.minutes, 0);
  return Math.max(0, base - busy);
}

export function minutesLogged(ds: Dataset, date: ISODate, trackId?: string): number {
  return live(ds.logs)
    .filter((l) => l.date === date && !l.backfill && (!trackId || l.trackId === trackId))
    .reduce((s, l) => s + (l.minutesSpent || 0), 0);
}

export function isTaskDone(key: string, d: Derived): boolean {
  const [kind, id, stage] = key.split(':');
  if (kind === 'item') return d.items.get(id)?.done ?? true;
  const ts = d.topics.get(id);
  if (!ts) return true;
  if (kind === 'impl') return ts.implemented;
  if (kind === 'prac') return ts.solvedUnaided >= ts.topic.problemsTarget;
  if (kind === 'rev') {
    const idx = REVISION_STAGES.indexOf(stage as RevisionStage);
    return REVISION_STAGES.slice(idx).some((s) => ts.revisionsDone[s]);
  }
  return true; // quick recaps are never carried over
}

export function schedule(ds: Dataset, d: Derived, todayDate: ISODate, opts: { maxDays?: number; horizonDays?: number } = {}): ScheduleResult {
  const st = ds.settings;
  const horizon = opts.horizonDays ?? st.horizonDays;
  const maxDays = opts.maxDays ?? 730;
  const minChunk = st.minChunkMin;
  const tracks = d.activeTracks;
  const trackById = new Map(tracks.map((t) => [t.id, t]));
  const shared = (t: Track) => !(t.goal && t.weight <= 0);
  const sharedWeight = tracks.filter(shared).reduce((s, t) => s + t.weight, 0) || 1;
  const recapMin = st.revisionMinutes.D0;
  const minRev = Math.min(...REVISION_STAGES.map((s) => st.revisionMinutes[s]));
  const deadlineCap = st.deadlineCap ?? 0.5;

  // ---------- moved tasks ----------
  const pinDate = new Map<string, ISODate>();
  for (const p of live(ds.pins)) if (p.date >= todayDate) pinDate.set(p.taskKey, p.date);
  const pinnedLater = (key: string, date: ISODate) => (pinDate.get(key) ?? '') > date;

  // ---------- "carried over" labels ----------
  const firstPlanned = new Map<string, ISODate>();
  for (const h of [...live(ds.planHistory)].sort((a, b) => (a.date < b.date ? -1 : 1))) {
    if (h.date >= todayDate) continue;
    for (const k of h.taskKeys) if (!firstPlanned.has(k)) firstPlanned.set(k, h.date);
  }
  let carriedTasks = 0;
  let carriedMinutes = 0;
  for (const key of firstPlanned.keys()) {
    if (isTaskDone(key, d)) continue;
    carriedTasks++;
    const [kind, id] = key.split(':');
    if (kind === 'item') carriedMinutes += d.items.get(id)?.remaining ?? 0;
  }

  // ---------- topic order (syllabus order) ----------
  const topicOrder = new Map<string, number>();
  let n = 0;
  for (const t of tracks) for (const tp of d.topicsByTrack.get(t.id) ?? []) topicOrder.set(tp.id, n++);

  const timing = (track: Track, topicId?: string) => {
    const tp = topicId ? d.topics.get(topicId)?.topic : undefined;
    const due = tp?.dueDate || track.targetDate || undefined;
    return { start: tp?.startDate || undefined, due, milestone: tp?.dueDate ? tp.title : due ? track.name : undefined };
  };

  const masteryWork = (topicId: string): Work[] => {
    const ts = d.topics.get(topicId);
    const track = ts && trackById.get(ts.topic.trackId);
    if (!ts || !track || track.goal) return [];
    const out: Work[] = [];
    if (track.mastery.implement && !ts.implemented) {
      out.push({ key: taskKey.impl(topicId), type: 'implement', trackId: track.id, topicId, title: `Implement ${ts.topic.title} yourself`, subtitle: 'From memory, no reference code', remaining: st.implementMinutes, started: false, syllabus: false, ...timing(track, topicId) });
    }
    const need = ts.topic.problemsTarget - ts.solvedUnaided;
    if (track.mastery.practice && ts.topic.problemsTarget > 0 && need > 0) {
      out.push({ key: taskKey.prac(topicId), type: 'practice', trackId: track.id, topicId, title: `Practice ${ts.topic.title}`, subtitle: `${ts.solvedUnaided}/${ts.topic.problemsTarget} solved without help`, remaining: need * st.practiceMinutes, started: ts.solvedUnaided > 0, syllabus: false, ...timing(track, topicId) });
    }
    return out;
  };

  const itemWork = (t: Track, itemId: string): Work => {
    const is = d.items.get(itemId)!;
    const tp = d.topics.get(is.item.topicId)?.topic;
    const tm = timing(t, is.item.topicId);
    const subtitle = t.goal && tp ? [tp.title, tm.due ? `due ${fmtShort(tm.due)}` : ''].filter(Boolean).join(' · ') : [tp?.module, tp?.title].filter(Boolean).join(' · ');
    return { key: taskKey.item(itemId), type: 'item', trackId: t.id, topicId: is.item.topicId, itemId, title: is.item.title, subtitle, remaining: is.remaining, started: is.doneMin > 0, syllabus: is.syllabus, ...tm };
  };

  // ---------- queues ----------
  const syllabusOpen = new Set([...d.syllabusOpen].filter((id) => trackById.has(id)));
  const finishedInPlan = new Map<string, ISODate>();
  const queues = new Map<string, Work[]>();
  /** Work a syllabus-first course does after its last lecture: per topic, its other items then its mastery tasks. */
  const afterSyllabus = (t: Track): Work[] => {
    const out: Work[] = [];
    for (const tp of d.topicsByTrack.get(t.id) ?? []) {
      for (const it of d.itemsByTrack.get(t.id) ?? []) {
        const is = d.items.get(it.id)!;
        if (it.topicId === tp.id && !is.done && !is.syllabus) out.push(itemWork(t, it.id));
      }
      const ts = d.topics.get(tp.id)!;
      if ((ts.watched && !ts.backfilled) || finishedInPlan.has(tp.id)) out.push(...masteryWork(tp.id));
    }
    return out;
  };
  for (const t of tracks) {
    const items = d.itemsByTrack.get(t.id) ?? [];
    if (syllabusOpen.has(t.id)) {
      queues.set(t.id, items.filter((it) => d.items.get(it.id)!.syllabus && !d.items.get(it.id)!.done).map((it) => itemWork(t, it.id)));
      continue;
    }
    const q: Work[] = [];
    // Mastery work for topics already watched is the oldest work, so it goes first.
    // Topics finished before StudyFlow get revisions only, so a big backfill can't block new lectures.
    for (const tp of d.topicsByTrack.get(t.id) ?? []) {
      const ts = d.topics.get(tp.id)!;
      if (ts.watched && !ts.backfilled) q.push(...masteryWork(tp.id));
    }
    const lastIdx = new Map<string, number>();
    items.forEach((it, i) => lastIdx.set(it.topicId, i));
    items.forEach((it, i) => {
      if (!d.items.get(it.id)!.done) q.push(itemWork(t, it.id));
      if (lastIdx.get(it.topicId) === i && !d.topics.get(it.topicId)?.watched) q.push(...masteryWork(it.topicId));
    });
    queues.set(t.id, q);
  }

  // Items still needed for each open topic to count as finished.
  const finishLeft = new Map<string, Set<string>>();
  for (const ts of d.topics.values()) {
    if (ts.watched || !trackById.has(ts.topic.trackId)) continue;
    const t = trackById.get(ts.topic.trackId)!;
    const its = (d.itemsByTrack.get(t.id) ?? []).filter((i) => i.topicId === ts.topic.id);
    const syl = its.filter((i) => d.items.get(i.id)!.syllabus);
    const taught = its.filter((i) => i.kind !== 'problem');
    const need = t.syllabusFirst && syl.length ? syl : taught.length ? taught : its;
    finishLeft.set(ts.topic.id, new Set(need.filter((i) => !d.items.get(i.id)!.done).map((i) => i.id)));
  }

  // ---------- revisions ----------
  const revs: Rev[] = [];
  const addRev = (topicId: string, stage: RevisionStage, due: ISODate) => {
    const ts = d.topics.get(topicId);
    const tr = ts && trackById.get(ts.topic.trackId);
    if (!ts || !tr || tr.goal) return;
    revs.push({ key: taskKey.rev(topicId, stage), topicId, trackId: tr.id, stage, due, order: topicOrder.get(topicId) ?? 0 });
  };
  for (const ts of d.topics.values()) if (ts.next) addRev(ts.topic.id, ts.next.stage, ts.next.due);
  const lastRevised = new Map<string, ISODate>();
  for (const ts of d.topics.values()) if (ts.lastRevisedOn) lastRevised.set(ts.topic.id, ts.lastRevisedOn);
  const recentlyRevised = (topicId: string, date: ISODate) => (lastRevised.get(topicId) ?? '') >= addDays(date, -REVISION_SPACING_DAYS);
  const isBackfilled = (topicId: string) => !!d.topics.get(topicId)?.backfilled && !finishedInPlan.has(topicId);
  /** Syllabus first: 30-day reviews and reviews of topics done before StudyFlow wait for the final revision. */
  const held = (r: Rev) => syllabusOpen.has(r.trackId) && (r.stage === 'D30' || isBackfilled(r.topicId));
  /** Syllabus first, lectures done: due reviews are the course's own work (its final revision), in syllabus order. */
  const finalMode = (trackId: string) => !!trackById.get(trackId)?.syllabusFirst && !syllabusOpen.has(trackId);
  const overdueRevisions = revs.filter((r) => r.due < todayDate && !held(r)).length;
  /** Reviews in a final revision still to do (the course isn't finished until they are). */
  const finalPass = new Set(revs.filter((r) => finalMode(r.trackId) && r.due <= todayDate).map((r) => r.key));

  // ---------- simulation state ----------
  const loggedToday = minutesLogged(ds, todayDate);
  const days: DayPlan[] = [];
  const eta = new Map<string, ISODate | null>();
  const etaReason = new Map<string, string>();
  const lastWorkDate = new Map<string, ISODate>();
  const syllabusDone = new Map<string, ISODate>();
  const milestones = new Map<string, ISODate | null>();
  for (const ts of d.topics.values()) if (ts.topic.dueDate && !ts.watched && trackById.has(ts.topic.trackId)) milestones.set(ts.topic.id, null);

  const weekOf = (date: ISODate) => startOfWeek(date, st.weekStartsOn);
  let weekStart = weekOf(todayDate);
  const weekMin = new Map<string, number>();
  for (const l of live(ds.logs)) {
    if (l.backfill || l.date < weekStart || l.date > todayDate || l.kind === 'reflection') continue;
    weekMin.set(l.trackId, (weekMin.get(l.trackId) ?? 0) + (l.minutesSpent || 0));
  }

  // Study days ahead (a day with time left), for deadline pacing.
  const studyPrefix: number[] = [0];
  for (let k = 0; k < maxDays; k++) {
    const c = k === 0 ? Math.max(0, capacityFor(ds, todayDate) - loggedToday) : capacityFor(ds, addDays(todayDate, k));
    studyPrefix.push(studyPrefix[k] + (c > 0 ? 1 : 0));
  }
  const studyDaysBetween = (from: number, to: number) => {
    const a = Math.max(0, Math.min(maxDays, from));
    const b = Math.max(0, Math.min(maxDays, to + 1));
    return b > a ? studyPrefix[b] - studyPrefix[a] : 0;
  };
  const notYet = (w: Work, date: ISODate) => !!w.start && w.start > date;
  let capacitySeen = 0;

  const workLeft = () => {
    for (const [id, q] of queues) if (q.length || syllabusOpen.has(id)) return true;
    return finalPass.size > 0; // a final revision counts toward the course's finish date
  };

  for (let i = 0; i < maxDays; i++) {
    if (i >= horizon && !workLeft()) break;
    const date = addDays(todayDate, i);
    if (weekOf(date) !== weekStart) {
      weekStart = weekOf(date);
      weekMin.clear();
    }
    const fullCap = capacityFor(ds, date);
    const cap = i === 0 ? Math.max(0, fullCap - loggedToday) : fullCap;
    capacitySeen += cap;
    const hardLimit = Math.floor(cap * (1 + st.overloadTolerance));
    const tasks: PlannedTask[] = [];
    let used = 0;
    const dayMin = new Map<string, number>(); // minutes per course today (logged + planned)
    const lectureToday = new Set<string>(); // courses with a lecture today
    if (i === 0) {
      for (const l of live(ds.logs)) {
        if (l.date !== todayDate || l.backfill) continue;
        dayMin.set(l.trackId, (dayMin.get(l.trackId) ?? 0) + (l.minutesSpent || 0));
        if (l.kind === 'item' && l.itemId && d.items.get(l.itemId)?.syllabus) lectureToday.add(l.trackId);
      }
    }

    const place = (w: { key: string; trackId: string; topicId?: string; title: string }, type: TaskType, minutes: number, total: number, reason: string, extra: Partial<PlannedTask> = {}) => {
      const task: PlannedTask = {
        key: w.key,
        type,
        date,
        trackId: w.trackId,
        topicId: w.topicId,
        title: w.title,
        subtitle: '',
        minutes,
        partOfRemaining: total,
        isPartial: minutes < total,
        pinned: false,
        overdueDays: 0,
        carriedFrom: firstPlanned.get(w.key),
        reason,
        ...extra,
      };
      if (task.carriedFrom && i === 0) task.reason = `Carried over from ${fmtLong(task.carriedFrom)}: it stays first in its course queue instead of piling onto one day. ${task.reason}`;
      const same = tasks.find((x) => x.key === task.key);
      if (same) {
        // More of a task already on today's list: one row, more minutes.
        same.minutes += minutes;
        same.isPartial = same.minutes < same.partOfRemaining;
      } else tasks.push(task);
      used += minutes;
      dayMin.set(w.trackId, (dayMin.get(w.trackId) ?? 0) + minutes);
      weekMin.set(w.trackId, (weekMin.get(w.trackId) ?? 0) + minutes);
      if (type !== 'revision' || extra.final) lastWorkDate.set(w.trackId, date);
    };

    const topicFinished = (topicId: string, trackId: string) => {
      finishedInPlan.set(topicId, date);
      if (milestones.has(topicId)) milestones.set(topicId, date);
      const ts = d.topics.get(topicId)!;
      const nx = nextRevision({ finishedOn: date, backfilled: false, done: ts.revisionsDone, weak: ts.weak, light: !!trackById.get(trackId)?.syllabusFirst });
      if (nx) addRev(topicId, nx.stage, nx.due < date ? date : nx.due);
    };

    const closeSyllabus = (t: Track) => {
      syllabusOpen.delete(t.id);
      syllabusDone.set(t.id, date);
      // Full revision from tomorrow: every topic in syllabus order, then the course's other work.
      const tomorrow = addDays(date, 1);
      for (const r of revs) {
        if (r.trackId !== t.id) continue;
        r.due = tomorrow;
        finalPass.add(r.key);
      }
      queues.get(t.id)!.push(...afterSyllabus(t));
    };

    /** Place (part of) a queued task. Returns true when it is finished. */
    const placeWork = (w: Work, chunk: number, reason: string, extra: Partial<PlannedTask> = {}): boolean => {
      place(w, w.type, chunk, w.remaining, reason, { itemId: w.itemId, subtitle: w.subtitle, ...extra });
      if (w.type === 'item' && w.syllabus) lectureToday.add(w.trackId);
      w.remaining -= chunk;
      w.started = true;
      if (w.remaining > 0) return false;
      const q = queues.get(w.trackId)!;
      q.splice(q.indexOf(w), 1);
      if (w.type === 'item' && w.topicId && w.itemId) {
        const left = finishLeft.get(w.topicId);
        if (left?.delete(w.itemId) && left.size === 0) topicFinished(w.topicId, w.trackId);
      }
      const t = trackById.get(w.trackId)!;
      if (syllabusOpen.has(t.id) && !q.some((x) => x.syllabus)) closeSyllabus(t);
      return true;
    };

    const placeRevision = (r: Rev, reason: string, extra: Partial<PlannedTask> = {}) => {
      const m = st.revisionMinutes[r.stage];
      const ts = d.topics.get(r.topicId)!;
      place({ ...r, title: `Revise ${ts.topic.title}` }, 'revision', m, m, reason, { stage: r.stage, subtitle: `${STAGE_LABEL[r.stage]} revision`, overdueDays: Math.max(0, diffDays(date, r.due)), ...extra });
      lastRevised.set(r.topicId, date);
      revs.splice(revs.indexOf(r), 1);
      finalPass.delete(r.key);
      const nx = followUp(r.stage, date, ts.weak, !!trackById.get(r.trackId)?.syllabusFirst);
      if (nx) addRev(r.topicId, nx.stage, nx.due);
    };

    /** Split a task so neither piece is shorter than the smallest lecture piece. Returns 0 if it can't be split there. */
    const fit = (remaining: number, want: number): number => {
      if (want >= remaining) return remaining;
      if (want < minChunk) return 0;
      if (remaining - want < minChunk) return remaining - minChunk >= minChunk ? remaining - minChunk : 0;
      return want;
    };

    // ---- 1. moved tasks ----
    if (cap > 0) {
      for (const [key, pd] of pinDate) {
        if (pd !== date) continue;
        const r = revs.find((x) => x.key === key);
        if (r) {
          if (used + st.revisionMinutes[r.stage] <= hardLimit) placeRevision(r, 'You moved this here.', { pinned: true });
          continue;
        }
        for (const q of queues.values()) {
          const w = q.find((x) => x.key === key);
          if (!w) continue;
          const chunk = fit(w.remaining, hardLimit - used);
          if (chunk > 0) placeWork(w, chunk, 'You moved this here, so it comes before automatic work.', { pinned: true });
          break;
        }
      }
    }

    // ---- 2. revisions ----
    if (cap > 0) {
      const revBudget = Math.min(cap, Math.max(Math.floor(cap * st.revisionCap), minRev));
      const lightBudget = Math.max(Math.floor(cap * LIGHT_REVISION_SHARE), cap >= 60 ? recapMin : 0);
      let revUsed = 0;
      const lightUsed = new Map<string, number>();
      const due = revs
        .filter((r) => r.due <= date && !held(r) && !finalMode(r.trackId) && !pinnedLater(r.key, date))
        .sort((a, b) => (a.due === b.due ? a.order - b.order : a.due < b.due ? -1 : 1));
      for (const r of due) {
        const m = st.revisionMinutes[r.stage];
        if (used + m > cap || revUsed + m > revBudget) continue;
        const tr = trackById.get(r.trackId)!;
        const late = diffDays(date, r.due);
        const when = late > 0 ? `${late} day${late > 1 ? 's' : ''} overdue; the oldest revisions go first` : 'due today';
        if (syllabusOpen.has(tr.id)) {
          if ((lightUsed.get(tr.id) ?? 0) + m > lightBudget || recentlyRevised(r.topicId, date)) continue;
          placeRevision(r, `${STAGE_LABEL[r.stage]} review, ${when}. While you cover the ${tr.short} syllabus you get light revision: one review about a week after each topic, at most ${Math.round(LIGHT_REVISION_SHARE * 100)}% of the day. The full revision starts by itself after the last lecture.`);
          lightUsed.set(tr.id, (lightUsed.get(tr.id) ?? 0) + m);
        } else {
          placeRevision(r, `${STAGE_LABEL[r.stage]} revision, ${when}. Reviews on day 0, 1, 7 and 30 fix the topic in long-term memory.`);
        }
        revUsed += m;
      }
      // Syllabus first: one short revision every study day, even with no review due.
      for (const t of tracks) {
        if (!syllabusOpen.has(t.id) || (lightUsed.get(t.id) ?? 0) > 0) continue;
        const pool = revs.filter((r) => r.trackId === t.id && !pinnedLater(r.key, date) && !recentlyRevised(r.topicId, date));
        const earlier = pool.filter((r) => isBackfilled(r.topicId) && r.stage !== 'D30').sort((a, b) => a.order - b.order);
        const soon = pool.filter((r) => !held(r) && r.due <= addDays(date, REVISION_SPACING_DAYS)).sort((a, b) => (a.due === b.due ? a.order - b.order : a.due < b.due ? -1 : 1));
        const pick = earlier[0] ?? soon[0];
        if (pick) {
          const m = st.revisionMinutes[pick.stage];
          if (m > lightBudget || used + m > cap) continue;
          const why = earlier[0]
            ? `No ${t.short} review is due today, so you revise an earlier topic, the ones done before StudyFlow first.`
            : `No ${t.short} review is due today, so this one comes a little early.`;
          placeRevision(pick, `${why} One short revision every study day keeps old topics fresh while you finish the syllabus.`, { overdueDays: 0, subtitle: earlier[0] ? 'Earlier topic review' : `${STAGE_LABEL[pick.stage]} revision` });
          lightUsed.set(t.id, m);
          continue;
        }
        // Nothing to revise early: a quick recap of the topic finished most recently.
        const finished = (d.topicsByTrack.get(t.id) ?? [])
          .map((tp) => ({ id: tp.id, on: finishedInPlan.get(tp.id) ?? d.topics.get(tp.id)!.watchedOn }))
          .filter((x): x is { id: string; on: ISODate } => !!x.on && x.on < date && !recentlyRevised(x.id, date))
          .sort((a, b) => (a.on === b.on ? (topicOrder.get(b.id) ?? 0) - (topicOrder.get(a.id) ?? 0) : a.on < b.on ? 1 : -1));
        const recent = finished[0];
        if (!recent || recapMin > lightBudget || used + recapMin > cap) continue;
        const tp = d.topics.get(recent.id)!.topic;
        place({ key: taskKey.recap(tp.id), trackId: t.id, topicId: tp.id, title: `Revise ${tp.title}` }, 'revision', recapMin, recapMin, `Quick recap of ${tp.title}, the topic you finished most recently. One short revision every study day keeps it fresh while you finish the ${t.short} syllabus.`, { subtitle: 'Quick recap', recap: true });
        lastRevised.set(tp.id, date);
        lightUsed.set(t.id, recapMin);
      }
    }

    // ---- 3. deadline work ----
    if (cap > 0) {
      const budget = Math.floor(cap * deadlineCap);
      let dlUsed = 0;
      const paced: { t: Track; rate: number; bind: Work; late: boolean }[] = [];
      for (const t of tracks) {
        let cum = 0;
        let best: { rate: number; bind: Work; late: boolean } | null = null;
        for (const w of queues.get(t.id)!) {
          if (pinnedLater(w.key, date)) continue;
          if (notYet(w, date)) break; // later work in this queue waits for it
          cum += w.remaining;
          if (!w.due) continue;
          const dueIdx = diffDays(w.due, todayDate);
          const late = dueIdx < i;
          const rate = late ? cum : cum / Math.max(1, studyDaysBetween(i, dueIdx));
          if (!best || rate > best.rate) best = { rate, bind: w, late };
        }
        if (best) paced.push({ t, ...best });
      }
      paced.sort((a, b) => Number(b.late) - Number(a.late) || b.rate - a.rate);
      for (const p of paced) {
        const q = queues.get(p.t.id)!;
        let want = Math.ceil(p.rate) - (dayMin.get(p.t.id) ?? 0);
        while (want > 0 && dlUsed < budget && used < cap) {
          const w = q.find((x) => !pinnedLater(x.key, date));
          if (!w || notYet(w, date) || !w.due) break;
          const room = Math.min(cap - used, budget - dlUsed);
          let chunk = fit(w.remaining, Math.min(w.remaining, Math.max(want, minChunk), room));
          if (chunk > room) chunk = 0;
          if (chunk <= 0) break;
          const pace = fmtMinutes(Math.ceil(p.rate));
          const why = p.late
            ? `“${p.bind.milestone}” was due ${fmtShort(p.bind.due!)}; catching up comes first, within ${Math.round(deadlineCap * 100)}% of the day so your courses keep moving.`
            : w.milestone === p.bind.milestone
              ? `“${w.milestone}” is due ${fmtShort(w.due!)}: about ${pace} a day finishes it on time.`
              : `Part of “${w.milestone}” (due ${fmtShort(w.due!)}). About ${pace} a day keeps every ${p.t.short} milestone on time; the tightest is “${p.bind.milestone}”, due ${fmtShort(p.bind.due!)}.`;
          const split = chunk < w.remaining ? `Split: ${fmtMinutes(chunk)} now, ${fmtMinutes(w.remaining - chunk)} later. ` : '';
          placeWork(w, chunk, (w.started ? 'Continues a task you started. ' : '') + split + why);
          want -= chunk;
          dlUsed += chunk;
        }
      }
    }

    // ---- 4. course time ----
    const goalToday = tracks.filter((t) => !shared(t)).reduce((s, t) => s + (dayMin.get(t.id) ?? 0), 0);
    const dayBase = Math.max(0, fullCap - goalToday);
    const lectureReason = (w: Work, chunk: number) => {
      const what = w.started ? `Continues a ${trackById.get(w.trackId)?.goal ? 'task' : 'lecture'} you started. ` : '';
      return what + (chunk < w.remaining ? `Split: ${fmtMinutes(chunk)} now, ${fmtMinutes(w.remaining - chunk)} on a later day. ` : '');
    };
    // 4a. Syllabus first = priority: a lecture every study day, up to the course's share of the day.
    for (const t of tracks) {
      if (cap <= 0 || !syllabusOpen.has(t.id) || !shared(t)) continue;
      const target = (t.weight / sharedWeight) * dayBase;
      for (let guard = 0; guard < 100; guard++) {
        const room = cap - used;
        const w = queues.get(t.id)!.find((x) => x.syllabus && !pinnedLater(x.key, date));
        if (!w || room <= 0 || notYet(w, date)) break;
        const have = dayMin.get(t.id) ?? 0;
        const first = !lectureToday.has(t.id);
        let want = target - have;
        if (first) want = Math.max(want, Math.min(w.remaining, minChunk));
        if (want <= 0) break;
        // a whole lecture if it fits the share (10 minutes of slack), else a piece of at least 20 minutes
        let chunk = w.remaining <= want + 10 ? w.remaining : fit(w.remaining, Math.floor(want));
        if (chunk > room) chunk = fit(w.remaining, room);
        if (chunk <= 0) break;
        const share = Math.round((t.weight / sharedWeight) * 100);
        placeWork(w, chunk, `${lectureReason(w, chunk)}${t.name} comes first until its syllabus is done: a lecture every study day and up to its ${share}% share of the day, whatever the week's balance says.`);
      }
    }
    // 4b. Weekly balance: each slot to the course furthest below its weekly share.
    const blocked = new Set<string>();
    for (let guard = 0; guard < 300; guard++) {
      const room = cap - used;
      if (room <= 0) break;
      type Cand = { t: Track; w?: Work; r?: Rev; chunk: number };
      const cands: Cand[] = [];
      for (const t of tracks) {
        if (blocked.has(t.id)) continue;
        if (finalMode(t.id)) {
          const r = revs.filter((x) => x.trackId === t.id && x.due <= date && !pinnedLater(x.key, date)).sort((a, b) => a.order - b.order)[0];
          if (r) {
            const m = st.revisionMinutes[r.stage];
            if (m <= room) cands.push({ t, r, chunk: m });
            else blocked.add(t.id);
            continue;
          }
          // The course's other work waits until its final revision is through.
          if (revs.some((x) => x.trackId === t.id && finalPass.has(x.key))) continue;
        }
        const w = queues.get(t.id)!.find((x) => !pinnedLater(x.key, date));
        if (!w || notYet(w, date)) continue;
        const chunk = fit(w.remaining, Math.min(w.remaining, room));
        if (chunk <= 0) {
          blocked.add(t.id);
          continue;
        }
        cands.push({ t, w, chunk });
      }
      if (!cands.length) break;
      // A goal without a share only gets course time when no course has work left.
      const pool = cands.some((c) => shared(c.t)) ? cands.filter((c) => shared(c.t)) : cands;
      const W = pool.reduce((s, c) => s + c.t.weight, 0) || 1;
      const weekTotal = tracks.filter(shared).reduce((s, t) => s + (weekMin.get(t.id) ?? 0), 0);
      const daysLeft = Math.max(1, 7 - diffDays(date, weekStart));
      let best: Cand | null = null;
      let bestScore = -Infinity;
      let bestFloor = false;
      for (const c of pool) {
        const mine = weekMin.get(c.t.id) ?? 0;
        const deficit = (c.t.weight / W) * (weekTotal + c.chunk) - mine;
        const floor = (c.t.minWeeklyMin - mine) / daysLeft;
        const score = Math.max(deficit, floor);
        if (score > bestScore + 1e-9 || (Math.abs(score - bestScore) < 1e-9 && best && c.t.priority < best.t.priority)) {
          best = c;
          bestScore = score;
          bestFloor = floor > deficit;
        }
      }
      const c = best!;
      const below = Math.round((c.t.weight / W) * weekTotal - (weekMin.get(c.t.id) ?? 0));
      let why: string;
      if (!shared(c.t)) why = `Your courses have no work that fits here, so ${c.t.name} gets ahead of its deadlines.`;
      else if (bestFloor) why = `Keeps ${c.t.name} moving: it needs at least ${fmtMinutes(c.t.minWeeklyMin)} a week.`;
      else if (below > 0) why = `${c.t.name} is ${fmtMinutes(below)} below its ${c.t.weight}% share this week.`;
      else if (pool.length === 1) why = `${c.t.name} is the only course with work that fits here.`;
      else why = `${c.t.name} has the largest share (${c.t.weight}%) among courses at their target this week.`;
      if (c.r) {
        placeRevision(c.r, `Final revision: every ${c.t.short} lecture is done, so its share of the day goes to revising every topic in syllabus order. ${why}`, { final: true, subtitle: 'Final revision', overdueDays: 0 });
        continue;
      }
      const w = c.w!;
      let what = '';
      if (w.type === 'item') what = w.started ? lectureReason(w, c.chunk) : `Next in ${c.t.short}. ${lectureReason(w, c.chunk)}`;
      else if (w.type === 'implement') what = 'You have watched this topic; coding it without help turns watching into mastery. ';
      else if (w.type === 'practice') what = 'Problems solved without help count toward mastering this topic. ';
      placeWork(w, c.chunk, what + why);
    }

    // ---- 5. same-day revision for topics finished today ----
    for (const r of revs.filter((x) => x.stage === 'D0' && x.due === date && !held(x) && !pinnedLater(x.key, date))) {
      const m = st.revisionMinutes.D0;
      if (cap > 0 && used + m <= hardLimit) placeRevision(r, 'You finish this topic today: a short same-day review fixes it before you sleep on it.');
    }

    if (i < horizon) days.push({ date, capacity: cap, planned: used, rest: fullCap === 0, tasks, overLimit: used > hardLimit });
  }

  // ---------- finish dates ----------
  for (const t of tracks) {
    const q = queues.get(t.id)!;
    const state = d.tracks.get(t.id)!;
    if (state.itemsTotal === 0) {
      eta.set(t.id, null);
      etaReason.set(t.id, 'Add this course’s lectures to get a finish date.');
    } else if (q.length === 0 && !syllabusOpen.has(t.id)) {
      const last = lastWorkDate.get(t.id);
      eta.set(t.id, last ?? todayDate);
      etaReason.set(t.id, last ? `Last planned session on ${fmtShort(last)} at your current hours and shares.` : 'Complete.');
    } else {
      eta.set(t.id, null);
      etaReason.set(t.id, capacitySeen === 0 ? 'No study hours are set, so nothing can be planned.' : `Not within ${Math.round(maxDays / 365)} years at the current hours. Add hours or raise this course’s share.`);
    }
  }

  return {
    days,
    eta,
    etaReason,
    backlog: { overdueRevisions, carriedTasks, carriedMinutes },
    loggedToday,
    capacityToday: capacityFor(ds, todayDate),
    milestones,
    syllabusDone,
  };
}
