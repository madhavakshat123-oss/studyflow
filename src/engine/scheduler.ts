import { addDays, diffDays, fmtLong, fmtMinutes, fmtShort, startOfWeek, weekday } from './dates';
import { STAGE_GAP, STAGE_LABEL, type Derived, live, nextRevision } from './derive';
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
 *   4. course time: each slot goes to the course furthest below its weekly
 *      share (weights), with a weekly minimum so every course keeps moving
 *   5. same-day revision for a topic finished that day, inside the tolerance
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
}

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
      });
    }
    return out;
  };

  for (const t of tracks) {
    const q: QTask[] = [];
    const items = d.itemsByTrack.get(t.id) ?? [];
    for (const tp of d.topicsByTrack.get(t.id) ?? []) topicOrder.set(tp.id, orderCounter++);
    // Mastery work for topics already watched goes first: it is the oldest.
    // Topics finished before StudyFlow (backfilled) get revisions only, so a
    // large backfill can't block new lectures; their mastery is logged by hand.
    for (const tp of d.topicsByTrack.get(t.id) ?? []) {
      const ts = d.topics.get(tp.id);
      if (ts?.watched && !ts.backfilled) q.push(...masteryTasks(tp.id));
    }
    const lastIdx = new Map<string, number>();
    items.forEach((it, i) => lastIdx.set(it.topicId, i));
    items.forEach((it, i) => {
      const is = d.items.get(it.id)!;
      if (!is.done) {
        const tp = d.topics.get(it.topicId)?.topic;
        q.push({
          key: taskKey.item(it.id),
          type: 'item',
          trackId: t.id,
          topicId: it.topicId,
          itemId: it.id,
          title: it.title,
          subtitle: [tp?.module, tp?.title].filter(Boolean).join(' · '),
          remaining: is.remaining,
          started: is.doneMin > 0,
        });
        topicPending.set(it.topicId, (topicPending.get(it.topicId) ?? 0) + 1);
      }
      if (lastIdx.get(it.topicId) === i && !d.topics.get(it.topicId)?.watched) {
        q.push(...masteryTasks(it.topicId));
      }
    });
    queues.set(t.id, q);
  }

  // ---------- revisions ----------
  const revs: RevTask[] = [];
  const addRev = (topicId: string, stage: RevisionStage, due: ISODate) => {
    const ts = d.topics.get(topicId)!;
    if (!trackById.has(ts.topic.trackId)) return;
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
  const overdueRevisions = revs.filter((r) => r.due < todayDate).length;

  for (const [key, date] of firstPlanned) {
    if (isTaskDone(key, d)) continue;
    carriedTasks++;
    const [kind, id] = key.split(':');
    if (kind === 'item') carriedMinutes += d.items.get(id)?.remaining ?? 0;
    void date;
  }

  // ---------- simulation ----------
  const loggedToday = minutesLogged(ds, todayDate);
  // Today's plan is fixed when it's first made: ticks remove work, nothing new is pulled in.
  const frozen = ds.planHistory.find((h) => h.date === todayDate && !h.deleted && h.planned)?.planned;
  const todayLogs = live(ds.logs).filter((l) => l.date === todayDate && !l.backfill);
  const loggedTodayFor = (key: string) => {
    const [kind, id] = key.split(':');
    if (kind === 'item') return todayLogs.filter((l) => l.kind === 'item' && l.itemId === id).reduce((a, l) => a + (l.progressMin ?? 0), 0);
    if (kind === 'prac') return todayLogs.filter((l) => l.kind === 'practice' && l.topicId === id).reduce((a, l) => a + (l.minutesSpent || 0), 0);
    if (kind === 'impl') return todayLogs.filter((l) => l.kind === 'implement' && l.topicId === id).reduce((a, l) => a + (l.minutesSpent || 0), 0);
    return 0;
  };
  const days: DayPlan[] = [];
  const eta = new Map<string, ISODate | null>();
  const etaReason = new Map<string, string>();
  const lastWorkDate = new Map<string, ISODate>();
  const weekStartOf = (date: ISODate) => startOfWeek(date, st.weekStartsOn);
  let weekStart = weekStartOf(todayDate);
  const plannedWeek = new Map<string, number>();
  // This week's course work (not revisions or notes) counts toward the weekly minimum.
  for (const l of live(ds.logs)) {
    if (l.backfill || l.date < weekStart || l.date > todayDate) continue;
    if (l.kind === 'revision' || l.kind === 'reflection') continue;
    plannedWeek.set(l.trackId, (plannedWeek.get(l.trackId) ?? 0) + (l.minutesSpent || 0));
  }
  const minRev = Math.min(...REVISION_STAGES.map((s) => st.revisionMinutes[s]));

  const queuesEmpty = () => [...queues.values()].every((q) => q.length === 0);
  let capacitySeen = 0;

  for (let i = 0; i < maxDays; i++) {
    if (i >= horizon && queuesEmpty()) break;
    const date = addDays(todayDate, i);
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
      if (!isRev) {
        plannedWeek.set(q.trackId, (plannedWeek.get(q.trackId) ?? 0) + minutes);
        lastWorkDate.set(q.trackId, date);
      }
    };

    const finishQTask = (q: QTask) => {
      if (q.type === 'item' && q.topicId) {
        const left = (topicPending.get(q.topicId) ?? 0) - 1;
        topicPending.set(q.topicId, left);
        const ts = d.topics.get(q.topicId);
        if (left === 0 && ts && !ts.watched) {
          // Continue from any revision you already logged (e.g. a same-day one done early).
          const nx = nextRevision(date, false, ts.revisionsDone);
          if (nx) addRev(q.topicId, nx.stage, nx.due < date ? date : nx.due);
        }
      }
    };

    const placeRevision = (r: RevTask, reasonPrefix = '') => {
      const m = st.revisionMinutes[r.stage];
      const late = diffDays(date, r.due);
      const when = late > 0 ? `${late} day${late > 1 ? 's' : ''} overdue; the oldest revisions go first` : 'due today';
      place(r, m, `${reasonPrefix}${STAGE_LABEL[r.stage]} revision, ${when}. Spaced reviews at day 0, 1, 7 and 30 fix the topic in long-term memory.`);
      revs.splice(revs.indexOf(r), 1);
      const idx = REVISION_STAGES.indexOf(r.stage);
      if (idx < REVISION_STAGES.length - 1) {
        const next = REVISION_STAGES[idx + 1];
        addRev(r.topicId, next, addDays(date, STAGE_GAP[next]));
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

    // 1b. the rest of today's plan as it was first made
    const isFrozenDay = i === 0 && !!frozen;
    if (isFrozenDay) {
      for (const [key, mins] of Object.entries(frozen!)) {
        if (pinDate.has(key) && pinDate.get(key) !== date) continue;
        if (tasks.some((t) => t.key === key)) continue;
        if (key.startsWith('rev:')) {
          const r = revs.find((x) => x.key === key && x.due <= date);
          if (r) placeRevision(r, "Part of today's plan. ");
          continue;
        }
        const left = mins - loggedTodayFor(key);
        if (left <= 0) continue;
        for (const q of queues.values()) {
          const idx = q.findIndex((x) => x.key === key);
          if (idx === -1) continue;
          const task = q[idx];
          const chunk = Math.min(left, task.remaining);
          place(task, chunk, "Part of today's plan, set when you first opened StudyFlow today. Finished work is ticked off and nothing new is added until tomorrow (use Start fresh to rebuild today).");
          task.remaining -= chunk;
          task.started = true;
          if (task.remaining <= 0) {
            q.splice(idx, 1);
            finishQTask(task);
          }
          break;
        }
      }
    }

    // 2. due revisions within the revision budget
    if (cap > 0) {
      const budget = Math.min(cap, Math.max(cap * st.revisionCap, minRev));
      let revUsed = 0;
      const due = revs
        .filter((r) => r.due <= date && !pinnedLater(r.key, date))
        .sort((a, b) => (a.due === b.due ? a.order - b.order : a.due < b.due ? -1 : 1));
      for (const r of due) {
        const m = st.revisionMinutes[r.stage];
        if (used + m > cap || revUsed + m > budget) continue;
        placeRevision(r);
        revUsed += m;
      }
    }

    // 3. course time. What's left of the day is shared by your course weights,
    //    so every day mixes your courses instead of one course taking a whole
    //    day. A weekly minimum tops up a course that is falling short, and time
    //    a course can't use goes to your highest-priority course with work left.
    const nextTask = (t: Track) => {
      const q = queues.get(t.id)!;
      const qi = q.findIndex((x) => !pinnedLater(x.key, date));
      return qi === -1 ? null : { q: q[qi], qi };
    };
    const splitChunk = (task: QTask, allowed: number): number => {
      let chunk = Math.floor(Math.min(task.remaining, allowed));
      if (chunk >= task.remaining) return task.remaining;
      // Never leave a piece shorter than minChunk on either side of a split.
      if (task.remaining - chunk < st.minChunkMin) chunk = task.remaining - st.minChunkMin;
      return chunk >= st.minChunkMin ? chunk : 0;
    };
    const commit = (t: Track, nt: { q: QTask; qi: number }, chunk: number, why: string) => {
      let what = '';
      if (nt.q.type === 'item') {
        what = nt.q.started ? 'Continues a lecture you already started. ' : `Next in ${t.short}. `;
        if (chunk < nt.q.remaining) what += `Split: ${fmtMinutes(chunk)} now, ${fmtMinutes(nt.q.remaining - chunk)} on a later day. `;
      } else if (nt.q.type === 'implement') {
        what = 'You have watched this topic; coding it without help is what turns watching into mastery. ';
      } else if (nt.q.type === 'practice') {
        what = 'Problems solved without help count toward mastering this topic. ';
      }
      place(nt.q, chunk, what + why);
      usedBy.set(t.id, (usedBy.get(t.id) ?? 0) + chunk);
      nt.q.remaining -= chunk;
      nt.q.started = true;
      if (nt.q.remaining <= 0) {
        queues.get(t.id)!.splice(nt.qi, 1);
        finishQTask(nt.q);
      }
    };
    const usedBy = new Map<string, number>();
    const room0 = isFrozenDay ? 0 : cap - used;
    if (room0 > 0) {
      const active = tracks.filter((t) => nextTask(t));
      const W = active.reduce((s, t) => s + t.weight, 0) || 1;
      const daysLeft = Math.max(1, 7 - diffDays(date, weekStart));
      const quota = new Map<string, number>();
      const floorFor = new Set<string>();
      const weekCourse = active.reduce((s, t) => s + (plannedWeek.get(t.id) ?? 0), 0);
      for (const t of active) {
        const share = (room0 * t.weight) / W;
        // A course behind its share this week may get up to double its daily share,
        // so it catches up gradually instead of taking over a whole day.
        const behind = Math.max(0, (t.weight / W) * (weekCourse + room0) - (plannedWeek.get(t.id) ?? 0) - share);
        const base = share + Math.min(behind, share);
        const need = Math.max(0, t.minWeeklyMin - (plannedWeek.get(t.id) ?? 0)) / daysLeft;
        if (need > base + 1) floorFor.add(t.id);
        quota.set(t.id, Math.max(base, need));
      }
      const totalQuota = [...quota.values()].reduce((a, b) => a + b, 0);
      if (totalQuota > room0) for (const [k, v] of quota) quota.set(k, (v * room0) / totalQuota);

      // Phase 1: each course fills its share of today.
      const blocked = new Set<string>();
      for (let guard = 0; guard < 2000; guard++) {
        const room = cap - used;
        if (room <= 0) break;
        let best: Track | null = null;
        let bestLeft = 0;
        for (const t of active) {
          if (blocked.has(t.id)) continue;
          const left = quota.get(t.id)! - (usedBy.get(t.id) ?? 0);
          if (left > 0.5 && (left > bestLeft + 1e-9 || (Math.abs(left - bestLeft) < 1e-9 && best && t.priority < best.priority))) {
            best = t;
            bestLeft = left;
          }
        }
        if (!best) break;
        const nt = nextTask(best);
        if (!nt) {
          blocked.add(best.id);
          continue;
        }
        const q = quota.get(best.id)!;
        // A whole lecture may overshoot the share a little rather than be cut in two.
        const slack = Math.max(10, q * 0.5);
        let allowed = nt.q.remaining <= bestLeft + slack ? nt.q.remaining : Math.max(bestLeft, (usedBy.get(best.id) ?? 0) === 0 ? st.minChunkMin : 0);
        allowed = Math.min(allowed, room);
        const chunk = splitChunk(nt.q, allowed);
        if (chunk <= 0) {
          blocked.add(best.id);
          continue;
        }
        const why = floorFor.has(best.id)
          ? `Keeps ${best.name} moving: it needs at least ${fmtMinutes(best.minWeeklyMin)} a week.`
          : `${best.name} gets ${best.weight}% of each day's course time (about ${fmtMinutes(q)} today).`;
        commit(best, nt, chunk, why);
      }

      // Phase 2: time no course could use goes to the highest-priority course with work.
      for (let guard = 0; guard < 2000; guard++) {
        const room = cap - used;
        if (room <= 0) break;
        let placed = false;
        for (const t of tracks) {
          const nt = nextTask(t);
          if (!nt) continue;
          const chunk = splitChunk(nt.q, room);
          if (chunk <= 0) continue;
          commit(t, nt, chunk, `Spare time today goes to ${t.name}, your highest-priority course with work left.`);
          placed = true;
          break;
        }
        if (!placed) break;
      }
    }

    // 4. same-day revision for topics finished today, inside the tolerance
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
  };
}
