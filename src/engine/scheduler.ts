import { addDays, diffDays, fmtLong, fmtMinutes, fmtShort, startOfWeek, weekday } from './dates';
import { STAGE_LABEL, type Derived, live, nextRevision, stageGap } from './derive';
import type { Dataset, DayPlan, ISODate, PlannedTask, RevisionStage, TaskType, Track } from './types';
import { REVISION_STAGES } from './types';

/*
 * Adaptive scheduler.
 *
 * The plan is rebuilt from current state every time something is logged. A
 * missed task is never copied onto tomorrow: it simply stays first in its
 * course's queue and comes back at that course's next slot.
 *
 * For each day:
 *   1. capacity = minutes for that weekday - commitments (rest day = 0);
 *      today also subtracts minutes already logged today
 *   2. pinned tasks (moved by you) are placed first
 *   3. due revisions, oldest first, up to `revisionCap` of the day
 *   4. deadline work: a milestone with a due date (a goal such as GSoC, or a
 *      course target date) gets the minutes a day that finish it on time,
 *      up to `deadlineCap` of the day
 *   5. course time: each slot goes to the course furthest below its weekly
 *      share (weights), with a weekly minimum so every course keeps moving
 *   6. same-day revision for a topic finished that day, inside the tolerance
 * A "syllabus first" course queues its lectures before its mastery tasks and
 * practice-session recordings. While lectures remain it gets light revision only:
 * one short review about a week after each topic, at most 10% of a day; its
 * 30-day and pre-StudyFlow revisions wait. When the last lecture is done its whole
 * share of time switches to revision (the final revision), then its practice.
 * Simulation continues past the horizon to project completion dates.
 */

interface QTask {
  key: string;
  type: TaskType;
  trackId: string;
  topicId?: string;
  itemId?: string;
  title: string;
  subtitle: string;
  remaining: number;
  started: boolean; // part of it was already done
  start?: ISODate; // not before this day (milestone start)
  due?: ISODate; // finish by this day (milestone due date or course target)
  milestone?: string;
  syllabus?: boolean; // a syllabus lecture of a "syllabus first" course
}

/** Recordings that practise or revisit the course rather than teach new syllabus. */
export const EXTRA_SESSION = /\b(practice|revision|doubt)[- ]?sessions?\b|\blive sessions?\b/i;

interface RevTask {
  key: string;
  topicId: string;
  trackId: string;
  stage: RevisionStage;
  due: ISODate;
  title: string;
  order: number;
}

export interface ScheduleResult {
  days: DayPlan[];
  eta: Map<string, ISODate | null>;
  etaReason: Map<string, string>;
  backlog: { overdueRevisions: number; carriedTasks: number; carriedMinutes: number };
  loggedToday: number;
  capacityToday: number;
  /** Planned finish day of each milestone (topic with a due date) still open. */
  milestones: Map<string, ISODate | null>;
  /** Day the final revision starts for each "syllabus first" course with lectures left. */
  syllabusDone: Map<string, ISODate>;
}

export const taskKey = {
  item: (id: string) => `item:${id}`,
  impl: (topicId: string) => `impl:${topicId}`,
  prac: (topicId: string) => `prac:${topicId}`,
  rev: (topicId: string, stage: RevisionStage) => `rev:${topicId}:${stage}`,
};

export function isRestDay(ds: Dataset, date: ISODate): boolean {
  return ds.settings.restDates.includes(date) || ds.settings.weekdayMinutes[weekday(date)] <= 0;
}

export function capacityFor(ds: Dataset, date: ISODate): number {
  if (ds.settings.restDates.includes(date)) return 0;
  const base = ds.settings.weekdayMinutes[weekday(date)] ?? 0;
  const busy = live(ds.commitments)
    .filter((c) => c.date === date)
    .reduce((s, c) => s + c.minutes, 0);
  return Math.max(0, base - busy);
}

export function minutesLogged(ds: Dataset, date: ISODate): number {
  return live(ds.logs)
    .filter((l) => l.date === date && !l.backfill)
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
  return true;
}

export function schedule(
  ds: Dataset,
  d: Derived,
  todayDate: ISODate,
  opts: { maxDays?: number; horizonDays?: number } = {},
): ScheduleResult {
  const st = ds.settings;
  const horizon = opts.horizonDays ?? st.horizonDays;
  const maxDays = opts.maxDays ?? 730;
  const tracks = d.activeTracks;
  const trackById = new Map(tracks.map((t) => [t.id, t]));

  // ---------- pins (only future-facing pins count) ----------
  const pinDate = new Map<string, ISODate>();
  for (const p of live(ds.pins)) if (p.date >= todayDate) pinDate.set(p.taskKey, p.date);
  const pinnedLater = (key: string, date: ISODate) => {
    const pd = pinDate.get(key);
    return pd !== undefined && pd > date;
  };

  // ---------- carried-over detection from plan history ----------
  const firstPlanned = new Map<string, ISODate>();
  for (const h of [...ds.planHistory].sort((a, b) => (a.date < b.date ? -1 : 1))) {
    if (h.date >= todayDate) continue;
    for (const k of h.taskKeys) if (!firstPlanned.has(k)) firstPlanned.set(k, h.date);
  }
  let carriedTasks = 0;
  let carriedMinutes = 0;

  // ---------- build queues ----------
  const queues = new Map<string, QTask[]>();
  const topicPending = new Map<string, number>();
  const topicOrder = new Map<string, number>();
  let orderCounter = 0;

  const timing = (track: Track, topicId?: string): Pick<QTask, 'start' | 'due' | 'milestone'> => {
    const tp = topicId ? d.topics.get(topicId)?.topic : undefined;
    const due = tp?.dueDate || track.targetDate || undefined;
    return { start: tp?.startDate || undefined, due, milestone: tp?.dueDate ? tp.title : due ? track.name : undefined };
  };

  const masteryTasks = (topicId: string): QTask[] => {
    const ts = d.topics.get(topicId);
    const track = ts && trackById.get(ts.topic.trackId);
    if (!ts || !track) return [];
    const out: QTask[] = [];
    if (track.mastery.implement && !ts.implemented) {
      out.push({
        key: taskKey.impl(topicId),
        type: 'implement',
        trackId: track.id,
        topicId,
        title: `Implement ${ts.topic.title} yourself`,
        subtitle: 'From memory, no reference code',
        remaining: st.implementMinutes,
        started: false,
        ...timing(track, topicId),
      });
    }
    const need = ts.topic.problemsTarget - ts.solvedUnaided;
    if (track.mastery.practice && ts.topic.problemsTarget > 0 && need > 0) {
      out.push({
        key: taskKey.prac(topicId),
        type: 'practice',
        trackId: track.id,
        topicId,
        title: `Practice ${ts.topic.title}`,
        subtitle: `${ts.solvedUnaided}/${ts.topic.problemsTarget} solved without help`,
        remaining: need * st.practiceMinutes,
        started: ts.solvedUnaided > 0,
        ...timing(track, topicId),
      });
    }
    return out;
  };

  for (const t of tracks) {
    const q: QTask[] = [];
    // Syllabus first: mastery work and practice-session recordings wait until every lecture is done.
    const later: QTask[] = [];
    const extra = t.syllabusFirst ? later : q;
    const items = d.itemsByTrack.get(t.id) ?? [];
    for (const tp of d.topicsByTrack.get(t.id) ?? []) topicOrder.set(tp.id, orderCounter++);
    // Mastery work for topics already watched goes first: it is the oldest.
    // Topics finished before StudyFlow (backfilled) get revisions only, so a
    // large backfill can't block new lectures; their mastery is logged by hand.
    for (const tp of d.topicsByTrack.get(t.id) ?? []) {
      const ts = d.topics.get(tp.id);
      if (ts?.watched && !ts.backfilled) extra.push(...masteryTasks(tp.id));
    }
    const lastIdx = new Map<string, number>();
    items.forEach((it, i) => lastIdx.set(it.topicId, i));
    items.forEach((it, i) => {
      const is = d.items.get(it.id)!;
      if (!is.done) {
        const tp = d.topics.get(it.topicId)?.topic;
        const tm = timing(t, it.topicId);
        const isExtra = !!t.syllabusFirst && EXTRA_SESSION.test(`${tp?.title ?? ''} ${it.title}`);
        (isExtra ? later : q).push({
          syllabus: !!t.syllabusFirst && !isExtra,
          key: taskKey.item(it.id),
          type: 'item',
          trackId: t.id,
          topicId: it.topicId,
          itemId: it.id,
          title: it.title,
          subtitle: t.goal && tp ? [tp.title, tm.due ? `due ${fmtShort(tm.due)}` : ''].filter(Boolean).join(' · ') : [tp?.module, tp?.title].filter(Boolean).join(' · '),
          remaining: is.remaining,
          started: is.doneMin > 0,
          ...tm,
        });
        topicPending.set(it.topicId, (topicPending.get(it.topicId) ?? 0) + 1);
      }
      if (lastIdx.get(it.topicId) === i && !d.topics.get(it.topicId)?.watched) {
        extra.push(...masteryTasks(it.topicId));
      }
    });
    q.push(...later);
    queues.set(t.id, q);
  }

  // Syllabus first: 30-day and pre-StudyFlow revisions wait for the final revision,
  // which starts once the course has no syllabus lectures left.
  const syllabusOpen = new Set<string>();
  const finalRevision = new Set<string>(); // revision keys released for the final revision
  const finalKind = (r: { topicId: string; stage: RevisionStage }) => r.stage === 'D30' || !!d.topics.get(r.topicId)?.backfilled;
  const syllabusDone = new Map<string, ISODate>();
  const LIGHT_REVISION_SHARE = 0.1;
  const finishedOn = new Map<string, ISODate>(); // topics finished, real or planned
  for (const ts of d.topics.values()) if (ts.watchedOn) finishedOn.set(ts.topic.id, ts.watchedOn);
  const recapped = new Set<string>();
  const revisedOn = new Map<string, ISODate>(); // last day each topic was revised (logged or planned)
  for (const ts of d.topics.values()) for (const day of Object.values(ts.revisionsDone)) if (day && day > (revisedOn.get(ts.topic.id) ?? '')) revisedOn.set(ts.topic.id, day);
  const refreshSyllabusOpen = (date?: ISODate) => {
    for (const t of tracks) {
      if (!t.syllabusFirst) continue;
      const open = queues.get(t.id)!.some((x) => x.syllabus);
      if (open) syllabusOpen.add(t.id);
      else if (syllabusOpen.delete(t.id) && date) {
        syllabusDone.set(t.id, date);
        // The last lecture is done: everything held becomes due now, in syllabus order.
        for (const r of revs) {
          if (r.trackId !== t.id || !finalKind(r)) continue;
          finalRevision.add(r.key);
          if (r.due < date) r.due = date;
        }
      }
    }
  };
  refreshSyllabusOpen();
  const heldForFinal = (r: { topicId: string; trackId: string; stage: RevisionStage }) => syllabusOpen.has(r.trackId) && finalKind(r);

  // ---------- revisions ----------
  const revs: RevTask[] = [];
  const addRev = (topicId: string, stage: RevisionStage, due: ISODate) => {
    const ts = d.topics.get(topicId)!;
    const tr = trackById.get(ts.topic.trackId);
    if (!tr || tr.goal) return;
    revs.push({
      key: taskKey.rev(topicId, stage),
      topicId,
      trackId: ts.topic.trackId,
      stage,
      due,
      title: `Revise ${ts.topic.title}`,
      order: topicOrder.get(topicId) ?? 0,
    });
  };
  for (const ts of d.topics.values()) if (ts.next) addRev(ts.topic.id, ts.next.stage, ts.next.due);
  const overdueRevisions = revs.filter((r) => r.due < todayDate && !heldForFinal(r)).length;

  for (const [key, date] of firstPlanned) {
    if (isTaskDone(key, d)) continue;
    carriedTasks++;
    const [kind, id] = key.split(':');
    if (kind === 'item') carriedMinutes += d.items.get(id)?.remaining ?? 0;
    void date;
  }

  // ---------- simulation ----------
  const loggedToday = minutesLogged(ds, todayDate);
  const days: DayPlan[] = [];
  const eta = new Map<string, ISODate | null>();
  const etaReason = new Map<string, string>();
  const lastWorkDate = new Map<string, ISODate>();
  const weekStartOf = (date: ISODate) => startOfWeek(date, st.weekStartsOn);
  let weekStart = weekStartOf(todayDate);
  const plannedWeek = new Map<string, number>();
  // This week's course work counts toward each course's share (revisions and notes don't).
  for (const l of live(ds.logs)) {
    if (l.backfill || l.date < weekStart || l.date > todayDate) continue;
    if (l.kind === 'revision' || l.kind === 'reflection') continue;
    plannedWeek.set(l.trackId, (plannedWeek.get(l.trackId) ?? 0) + (l.minutesSpent || 0));
  }
  const minRev = Math.min(...REVISION_STAGES.map((s) => st.revisionMinutes[s]));

  const queuesEmpty = () => [...queues.values()].every((q) => q.length === 0);
  let capacitySeen = 0;

  // Study days ahead (a day with time left counts), for deadline pacing.
  const availPrefix: number[] = [0];
  for (let k = 0; k < maxDays; k++) {
    const c = k === 0 ? Math.max(0, capacityFor(ds, todayDate) - loggedToday) : capacityFor(ds, addDays(todayDate, k));
    availPrefix.push(availPrefix[k] + (c > 0 ? 1 : 0));
  }
  const studyDaysBetween = (from: number, to: number) => {
    const a = Math.max(0, Math.min(maxDays, from));
    const b = Math.max(0, Math.min(maxDays, to + 1));
    return b > a ? availPrefix[b] - availPrefix[a] : 0;
  };
  const deadlineCap = st.deadlineCap ?? 0.5;
  const sharedTrack = (t: Track) => !(t.goal && t.weight <= 0); // zero-share goals take only deadline time
  const notYet = (x: QTask, date: ISODate) => !!x.start && x.start > date;
  const milestones = new Map<string, ISODate | null>();
  for (const tp of d.topics.values()) if (tp.topic.dueDate && !tp.watched && trackById.has(tp.topic.trackId)) milestones.set(tp.topic.id, null);

  for (let i = 0; i < maxDays; i++) {
    if (i >= horizon && queuesEmpty()) break;
    const date = addDays(todayDate, i);
    refreshSyllabusOpen(date);
    if (weekStartOf(date) !== weekStart) {
      weekStart = weekStartOf(date);
      plannedWeek.clear();
    }
    const fullCap = capacityFor(ds, date);
    const cap = i === 0 ? Math.max(0, fullCap - loggedToday) : fullCap;
    capacitySeen += cap;
    const hardLimit = Math.floor(cap * (1 + st.overloadTolerance));
    const tasks: PlannedTask[] = [];
    let used = 0;
    const record = i < horizon;
    const dayTrack = new Map<string, number>();

    const place = (
      q: QTask | RevTask,
      minutes: number,
      reason: string,
      extra: Partial<PlannedTask> = {},
    ) => {
      const isRev = 'stage' in q;
      const total = isRev ? minutes : (q as QTask).remaining;
      const task: PlannedTask = {
        key: q.key,
        type: isRev ? 'revision' : (q as QTask).type,
        date,
        trackId: q.trackId,
        topicId: q.topicId,
        itemId: isRev ? undefined : (q as QTask).itemId,
        stage: isRev ? (q as RevTask).stage : undefined,
        title: q.title,
        subtitle: isRev
          ? `${STAGE_LABEL[(q as RevTask).stage]} revision`
          : (q as QTask).subtitle,
        minutes,
        partOfRemaining: total,
        isPartial: minutes < total,
        pinned: false,
        overdueDays: isRev ? Math.max(0, diffDays(date, (q as RevTask).due)) : 0,
        carriedFrom: firstPlanned.get(q.key),
        reason,
        ...extra,
      };
      if (task.carriedFrom && i === 0) {
        task.reason = `Carried over from ${fmtLong(task.carriedFrom)}; it stays first in its course queue instead of piling onto one day. ${task.reason}`;
      }
      tasks.push(task);
      used += minutes;
      dayTrack.set(q.trackId, (dayTrack.get(q.trackId) ?? 0) + minutes);
      if (!isRev) {
        plannedWeek.set(q.trackId, (plannedWeek.get(q.trackId) ?? 0) + minutes);
        lastWorkDate.set(q.trackId, date);
      }
    };

    const finishQTask = (q: QTask) => {
      if (q.type === 'item' && q.topicId) {
        const left = (topicPending.get(q.topicId) ?? 0) - 1;
        topicPending.set(q.topicId, left);
        if (left === 0 && milestones.has(q.topicId)) milestones.set(q.topicId, date);
        if (left === 0) finishedOn.set(q.topicId, date);
        const ts = d.topics.get(q.topicId);
        if (left === 0 && ts && !ts.watched) {
          // Continue from any revision already logged, so a ticked revision never comes back.
          const nx = nextRevision(date, false, ts.revisionsDone, ts.weak, !!trackById.get(q.trackId)?.syllabusFirst);
          if (nx) addRev(q.topicId, nx.stage, nx.due < date ? date : nx.due);
        }
      }
    };

    const placeRevision = (r: RevTask, reasonPrefix = '', opts: { daily?: boolean } = {}) => {
      const m = st.revisionMinutes[r.stage];
      const isFinal = finalRevision.has(r.key);
      const late = isFinal || opts.daily ? 0 : diffDays(date, r.due);
      const when = opts.daily ? 'today’s short review' : late > 0 ? `${late} day${late > 1 ? 's' : ''} overdue; the oldest revisions go first` : isFinal ? 'next in the final revision' : 'due today';
      const tr = trackById.get(r.trackId);
      const final = isFinal ? `Final revision: every ${tr?.short ?? ''} lecture is done, so its time now goes to the revisions held back, in syllabus order. ` : '';
      const about = opts.daily && tr
        ? `While you cover the ${tr.short} syllabus you revise a little every day: one earlier topic, oldest first, so you don't forget it. The full revision starts automatically after the last lecture.`
        : tr?.syllabusFirst && syllabusOpen.has(r.trackId)
          ? `Light revision while you cover the ${tr.short} syllabus: one short review about a week after each topic, at most ${Math.round(LIGHT_REVISION_SHARE * 100)}% of a day, so you don't forget it. The full revision starts automatically after the last lecture.`
          : 'Spaced reviews at day 0, 1, 7 and 30 fix the topic in long-term memory.';
      place(r, m, `${reasonPrefix}${final}${STAGE_LABEL[r.stage]} revision, ${when}. ${about}`, isFinal || opts.daily ? { overdueDays: 0 } : {});
      revisedOn.set(r.topicId, date);
      revs.splice(revs.indexOf(r), 1);
      const idx = REVISION_STAGES.indexOf(r.stage);
      if (idx < REVISION_STAGES.length - 1) {
        let next = REVISION_STAGES[idx + 1];
        if (tr?.syllabusFirst && next === 'D1') next = 'D7';
        addRev(r.topicId, next, addDays(date, stageGap(next, d.topics.get(r.topicId)?.weak)));
      }
    };

    // 1. pinned tasks
    for (const [key, pd] of pinDate) {
      if (pd !== date) continue;
      const r = revs.find((x) => x.key === key);
      if (r) {
        placeRevision(r, 'You moved this here. ');
        tasks[tasks.length - 1].pinned = true;
        continue;
      }
      for (const q of queues.values()) {
        const idx = q.findIndex((x) => x.key === key);
        if (idx === -1) continue;
        const task = q[idx];
        place(task, task.remaining, 'You moved this here, so it is placed before automatic work.', { pinned: true });
        q.splice(idx, 1);
        finishQTask(task);
        break;
      }
    }

    // 2. due revisions within the revision budget
    if (cap > 0) {
      const budget = Math.min(cap, Math.max(cap * st.revisionCap, minRev));
      let revUsed = 0;
      // Syllabus first: light revision while lectures remain; once they're done the
      // course's whole share of the day goes to its (final) revision.
      const W = tracks.filter((t) => sharedTrack(t)).reduce((s, t) => s + t.weight, 0) || 1;
      const ownUsed = new Map<string, number>();
      const ownBudget = (t: Track) =>
        syllabusOpen.has(t.id) ? Math.max(Math.floor(cap * LIGHT_REVISION_SHARE), st.revisionMinutes.D7) : Math.max(Math.floor((cap * t.weight) / W), minRev);
      const due = revs
        .filter((r) => r.due <= date && !pinnedLater(r.key, date) && !heldForFinal(r))
        .sort((a, b) => (a.due === b.due ? a.order - b.order : a.due < b.due ? -1 : 1));
      for (const r of due) {
        const m = st.revisionMinutes[r.stage];
        if (used + m > cap) continue;
        const tr = trackById.get(r.trackId);
        if (tr?.syllabusFirst) {
          const u = ownUsed.get(tr.id) ?? 0;
          if (u + m > ownBudget(tr)) continue;
          if (syllabusOpen.has(tr.id) && revUsed + m > budget) continue;
          placeRevision(r);
          ownUsed.set(tr.id, u + m);
          if (syllabusOpen.has(tr.id)) revUsed += m;
          // Final revision is the course's own work now: it counts toward its weekly share.
          else plannedWeek.set(tr.id, (plannedWeek.get(tr.id) ?? 0) + m);
          continue;
        }
        if (revUsed + m > budget) continue;
        placeRevision(r);
        revUsed += m;
      }
      // Syllabus first: a little revision every study day, even when no 7-day review
      // is due: the oldest topic from before StudyFlow still waiting, else the next
      // 7-day review a little early. 30-day reviews stay for the full revision, so
      // every topic is revised once more at the end.
      for (const t of tracks) {
        if (!t.syllabusFirst || !syllabusOpen.has(t.id) || (ownUsed.get(t.id) ?? 0) > 0) continue;
        const pool = revs.filter((r) => r.trackId === t.id && !pinnedLater(r.key, date));
        const held = pool.filter((r) => finalKind(r) && r.stage !== 'D30').sort((a, b) => a.order - b.order || (a.due < b.due ? -1 : 1));
        const early = pool.filter((r) => !finalKind(r)).sort((a, b) => (a.due === b.due ? a.order - b.order : a.due < b.due ? -1 : 1));
        // An early 7-day review only when it's nearly due, so reviews stay spaced out.
        const recentlyRevised = (id: string) => (revisedOn.get(id) ?? '') >= addDays(date, -3);
        const soon = early.filter((r) => r.due <= addDays(date, 3) && !recentlyRevised(r.topicId));
        const pick = held.find((r) => !recentlyRevised(r.topicId)) ?? soon[0];
        if (pick) {
          const m = st.revisionMinutes[pick.stage];
          if (used + m > cap || m > ownBudget(t)) continue;
          placeRevision(pick, '', { daily: true });
          ownUsed.set(t.id, m);
          revUsed += m;
          continue;
        }
        // Nothing left to revise early: a quick recap of the topic finished most recently
        // (it uses the next-day review slot, which syllabus-first courses skip otherwise).
        const recent = [...finishedOn.entries()]
          .filter(([id, on]) => on <= date && d.topics.get(id)?.topic.trackId === t.id && !d.topics.get(id)?.revisionsDone.D1 && !recapped.has(id) && !recentlyRevised(id))
          .sort((a, b) => (a[1] === b[1] ? (topicOrder.get(b[0]) ?? 0) - (topicOrder.get(a[0]) ?? 0) : a[1] < b[1] ? 1 : -1))[0];
        if (!recent) {
          // Last resort: the next 7-day review, a little early.
          const r = early[0];
          if (!r) continue;
          const m = st.revisionMinutes[r.stage];
          if (used + m > cap || m > ownBudget(t)) continue;
          placeRevision(r, '', { daily: true });
          ownUsed.set(t.id, m);
          revUsed += m;
          continue;
        }
        const m = st.revisionMinutes.D1;
        if (used + m > cap) continue;
        const tp = d.topics.get(recent[0])!.topic;
        recapped.add(tp.id);
        revisedOn.set(tp.id, date);
        place(
          { key: taskKey.rev(tp.id, 'D1'), topicId: tp.id, trackId: t.id, stage: 'D1', due: date, title: `Revise ${tp.title}`, order: topicOrder.get(tp.id) ?? 0 },
          m,
          `Quick recap of the topic you finished most recently. While you cover the ${t.short} syllabus you revise a little every day, so you don't forget it; the full revision starts automatically after the last lecture.`,
          { overdueDays: 0, subtitle: 'Quick recap' },
        );
        ownUsed.set(t.id, m);
        revUsed += m;
      }
    }

    // 3. deadline work: the pace that finishes each open milestone on time
    if (cap > 0) {
      const budget = Math.floor(cap * deadlineCap);
      let dlUsed = 0;
      const paced: { t: Track; rate: number; bind: QTask; late: boolean }[] = [];
      for (const t of tracks) {
        let cum = 0;
        let best: { rate: number; bind: QTask; late: boolean } | null = null;
        for (const x of queues.get(t.id)!) {
          if (pinnedLater(x.key, date)) continue;
          if (notYet(x, date)) break; // later work in this queue waits for it
          cum += x.remaining;
          if (!x.due) continue;
          const dueIdx = diffDays(x.due, todayDate);
          const late = dueIdx < i;
          const rate = late ? cum : cum / Math.max(1, studyDaysBetween(i, dueIdx));
          if (!best || rate > best.rate) best = { rate, bind: x, late };
        }
        if (best) paced.push({ t, ...best });
      }
      paced.sort((a, b) => b.rate - a.rate);
      for (const p of paced) {
        const q = queues.get(p.t.id)!;
        let want = Math.ceil(p.rate) - (dayTrack.get(p.t.id) ?? 0);
        while (want > 0 && dlUsed < budget && used < cap) {
          const qi = q.findIndex((x) => !pinnedLater(x.key, date));
          if (qi === -1) break;
          const task = q[qi];
          if (notYet(task, date) || !task.due) break;
          const room = Math.min(cap - used, budget - dlUsed + st.minChunkMin);
          let chunk = Math.min(task.remaining, want, room);
          if (chunk < task.remaining && task.remaining - chunk < st.minChunkMin) {
            // Never leave a crumb: take the rest if it fits, otherwise leave a real piece for later.
            chunk = task.remaining <= room ? task.remaining : task.remaining - st.minChunkMin;
          }
          if (chunk < task.remaining && chunk < st.minChunkMin) {
            // Too small to split well here: start it on a day with room for a real piece.
            if (task.remaining < 2 * st.minChunkMin || st.minChunkMin > room) break;
            chunk = st.minChunkMin;
          }
          if (chunk <= 0) break;
          const pace = fmtMinutes(Math.ceil(p.rate));
          const why = p.late
            ? `“${p.bind.milestone}” was due ${fmtShort(p.bind.due!)}; catching up comes first (at most ${Math.round(deadlineCap * 100)}% of a day, so your courses keep moving).`
            : task.milestone === p.bind.milestone
              ? `“${task.milestone}” is due ${fmtShort(task.due!)}: about ${pace} a day finishes it on time.`
              : `Part of “${task.milestone}” (due ${fmtShort(task.due!)}). About ${pace} a day keeps every ${p.t.short} milestone on time; the tightest is “${p.bind.milestone}”, due ${fmtShort(p.bind.due!)}.`;
          const what = task.started ? 'Continues a task you already started. ' : '';
          const split = chunk < task.remaining ? `Split: ${fmtMinutes(chunk)} now, ${fmtMinutes(task.remaining - chunk)} later. ` : '';
          place(task, chunk, what + split + why);
          task.remaining -= chunk;
          task.started = true;
          want -= chunk;
          dlUsed += chunk;
          if (task.remaining <= 0) {
            q.splice(qi, 1);
            finishQTask(task);
          }
        }
      }
    }

    // 4. course time
    // Syllabus first also means priority: until its last lecture the course gets at
    // least its share of each day's course time, whatever the week's balance says.
    // The share counts everything the course already has today (revisions too) and
    // leaves out goal time, and a lecture never pushes it more than 10 minutes past it.
    // The first lecture of the day always counts, so the course moves every day.
    const goalToday = tracks.filter((t) => !sharedTrack(t)).reduce((s, t) => s + (dayTrack.get(t.id) ?? 0), 0);
    const dayBase = Math.max(0, cap - goalToday);
    const courseDay = new Map<string, number>();
    const Wall = tracks.filter((t) => sharedTrack(t)).reduce((s, t) => s + t.weight, 0) || 1;
    const dailyPriority = (t: Track, q: QTask, chunk: number) => {
      if (!t.syllabusFirst || !q.syllabus || !sharedTrack(t)) return false;
      if (!(courseDay.get(t.id) ?? 0)) return true;
      return (dayTrack.get(t.id) ?? 0) + chunk <= (t.weight / Wall) * dayBase + 10;
    };
    const blocked = new Set<string>();
    for (let guard = 0; guard < 200; guard++) {
      const room = cap - used;
      if (room <= 0) break;
      const candidates: { t: Track; q: QTask; qi: number; chunk: number }[] = [];
      for (const t of tracks) {
        if (blocked.has(t.id)) continue;
        const q = queues.get(t.id)!;
        const qi = q.findIndex((x) => !pinnedLater(x.key, date));
        if (qi === -1) continue;
        const task = q[qi];
        if (notYet(task, date)) continue;
        let chunk = Math.min(task.remaining, room);
        if (chunk < task.remaining) {
          // Never leave a piece shorter than minChunk on either side of a split.
          if (task.remaining - chunk < st.minChunkMin) chunk = task.remaining - st.minChunkMin;
          if (chunk < st.minChunkMin) {
            blocked.add(t.id);
            continue;
          }
        }
        candidates.push({ t, q: task, qi, chunk });
      }
      if (!candidates.length) break;
      // A zero-share goal only gets course time when no course has work left.
      const shared = candidates.filter((c) => sharedTrack(c.t));
      if (shared.length) candidates.splice(0, candidates.length, ...shared);
      const W = candidates.reduce((s, c) => s + c.t.weight, 0) || 1;
      const weekTotal = [...plannedWeek.entries()].reduce((s, [id, v]) => s + (sharedTrack(trackById.get(id) ?? ({} as Track)) ? v : 0), 0);
      const daysLeft = Math.max(1, 7 - diffDays(date, weekStart));
      let best: (typeof candidates)[number] | null = null;
      let bestScore = -Infinity;
      let bestFloor = false;
      let bestDaily = false;
      for (const c of candidates) {
        const mine = plannedWeek.get(c.t.id) ?? 0;
        const share = (c.t.weight / W) * (weekTotal + c.chunk) - mine;
        const floor = (c.t.minWeeklyMin - mine) / daysLeft;
        const daily = dailyPriority(c.t, c.q, c.chunk);
        const score = daily ? 1e6 - (dayTrack.get(c.t.id) ?? 0) : Math.max(share, floor);
        if (score > bestScore + 1e-9 || (Math.abs(score - bestScore) < 1e-9 && best && c.t.priority < best.t.priority)) {
          best = c;
          bestScore = score;
          bestFloor = !daily && floor > share;
          bestDaily = daily;
        }
      }
      const c = best!;
      const mine = plannedWeek.get(c.t.id) ?? 0;
      const below = Math.round((c.t.weight / W) * weekTotal - mine);
      let why: string;
      if (bestDaily) why = `${c.t.name} comes first until its syllabus is done: a lecture every day, up to its ${c.t.weight}% share of the day, whatever the week's balance.`;
      else if (bestFloor) why = `Keeps ${c.t.name} moving: it needs at least ${fmtMinutes(c.t.minWeeklyMin)} a week.`;
      else if (below > 0) why = `${c.t.name} is ${fmtMinutes(below)} below its ${c.t.weight}% share this week.`;
      else if (!sharedTrack(c.t)) why = `Your courses have no work that fits here, so ${c.t.name} gets ahead of its deadlines.`;
      else if (candidates.length === 1) why = `${c.t.name} is the only course with work that fits here.`;
      else why = `${c.t.name} has the highest share (${c.t.weight}%) among courses at their target.`;
      let what = '';
      if (c.q.type === 'item') {
        if (c.q.started) what = 'Continues a lecture you already started. ';
        else what = `Next in ${c.t.short}. `;
        if (c.chunk < c.q.remaining) what += `Split: ${fmtMinutes(c.chunk)} now, ${fmtMinutes(c.q.remaining - c.chunk)} on a later day. `;
      } else if (c.q.type === 'implement') {
        what = 'You have watched this topic; coding it without help is what turns watching into mastery. ';
      } else if (c.q.type === 'practice') {
        what = 'Problems solved without help count toward mastering this topic. ';
      }
      place(c.q, c.chunk, what + why);
      courseDay.set(c.t.id, (courseDay.get(c.t.id) ?? 0) + c.chunk);
      c.q.remaining -= c.chunk;
      c.q.started = true;
      if (c.q.remaining <= 0) {
        queues.get(c.t.id)!.splice(c.qi, 1);
        finishQTask(c.q);
      }
    }

    // 5. same-day revision for topics finished today, inside the tolerance
    for (const r of revs.filter((x) => x.stage === 'D0' && x.due === date && !pinnedLater(x.key, date))) {
      const m = st.revisionMinutes.D0;
      if (cap > 0 && used + m <= hardLimit) placeRevision(r, 'You finish this topic today. ');
    }

    if (record) {
      days.push({
        date,
        capacity: cap,
        planned: used,
        rest: fullCap === 0,
        tasks,
        overLimit: used > hardLimit,
      });
    }
  }

  for (const t of tracks) {
    const q = queues.get(t.id)!;
    const state = d.tracks.get(t.id)!;
    if (state.itemsTotal === 0) {
      eta.set(t.id, null);
      etaReason.set(t.id, 'Add this course’s lectures to get a completion date.');
    } else if (q.length === 0) {
      const last = lastWorkDate.get(t.id);
      eta.set(t.id, last ?? todayDate);
      etaReason.set(t.id, last ? `Last planned session on ${fmtShort(last)} at your current hours and weights.` : 'Complete.');
    } else {
      eta.set(t.id, null);
      etaReason.set(
        t.id,
        capacitySeen === 0
          ? 'No study hours are set, so nothing can be scheduled.'
          : `Not within ${Math.round(maxDays / 365)} years at the current hours. Add hours or raise this course’s share.`,
      );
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
