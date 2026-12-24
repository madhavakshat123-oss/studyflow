import { addDays, diffDays, weekday } from './dates';
import type { Dataset, ISODate, Item, Log, Settings, Topic, Track } from './types';

/*
 * GSoC 2027 as a sub-goal next to your SigmaX courses.
 *
 * Version 2 is the concrete plan agreed on 24 Dec 2026: Java first, JabRef as the
 * organisation (OpenMRS or Jenkins as backups), tools and Git practice done that day,
 * then Gradle + JUnit on your own SigmaX DSA code, JabRef running locally, first
 * pull requests, and the proposal. Official 2027 dates: accepted orgs 18 Feb,
 * applications 15-30 Mar, results 29 Apr. Everything you need for the application
 * is due 14 Mar, the day before the form opens. April is exam month: light touch.
 *
 * The milestones follow the SigmaX GSoC mentorship session (20 Dec 2026): how to
 * prepare, exploring an org like its live demo, "first floor" (Dec-Jan: steady small
 * contributions) and "the apartment" (Feb-Mar: a significant contribution and the
 * proposal). Its must-watch parts come right before the step each one explains.
 * Version 3 follows the session's "small fixes across different orgs": OpenMRS joins as
 * a light second org (one small fix by 17 Feb), so 18 Feb has a fallback with history.
 *
 * Ids are fixed so two devices that both add the goal write the same records.
 * Ids kept from version 1 keep the progress you logged on them.
 */

export const GSOC_VERSION = 3;
export const GSOC_TRACK_ID = 'gsoc';
export const GSOC_COLOR = '#e24d8b';
export const GSOC_ORG = 'JabRef';
export const GSOC_APPLY_OPENS: ISODate = '2027-03-15';
export const GSOC_APPLY_CLOSES: ISODate = '2027-03-30';
export const GSOC_READY_BY: ISODate = '2027-03-14';
const WATCH_ID = 'gsoc-watch';
const WATCH_TITLE = 'SigmaX GSoC session 32:00–52:50, 2:09–2:14, 2:30–2:39: how to prepare, dates, The PLAN';
/** The title version 1 gave the watch task, to find it when updating. */
const WATCH_TITLE_V1 = 'GSoC session: watch the must-watch parts (see watch guide)';
/** Session parts that sit later in the plan; ticked too if you already watched the whole recording. */
export const GSOC_SESSION_PART_IDS = ['gsoc-t45', 'gsoc-t46'];

/** Finished on 24 Dec 2026 in the setup session: ticked off when the plan is added (no time logged). */
export const GSOC_DONE_ON: ISODate = '2026-12-24';
export const GSOC_DONE_IDS = ['gsoc-t35', 'gsoc-t02', 'gsoc-t03', 'gsoc-t08'];
/** Version 1 tasks the JabRef plan replaces. Kept if you logged any work on them. */
export const GSOC_RETIRED_IDS = ['gsoc-t07', 'gsoc-t12', 'gsoc-t19', 'gsoc-t20'];

interface MilestoneDef {
  id: string;
  title: string;
  start?: ISODate;
  due: ISODate;
  tasks: [id: string, title: string, minutes: number][];
}

export const GSOC_MILESTONES: MilestoneDef[] = [
  {
    id: 'gsoc-m1',
    title: 'How to prepare: Mac set up, Git practised, org chosen',
    due: '2026-12-31',
    tasks: [
      ['gsoc-t35', 'Install Homebrew, Git, GitHub CLI, JDK 25 (Temurin) and IntelliJ', 60],
      ['gsoc-t02', 'Git basics: branch, status, diff, commit (practised on first-contributions)', 45],
      ['gsoc-t03', 'Fork, branch, push, pull request: first-contributions PR merged', 60],
      ['gsoc-t08', 'Choose your organisation: JabRef (Java); backups OpenMRS, Jenkins', 30],
      [WATCH_ID, WATCH_TITLE, 35],
      ['gsoc-t01', 'Read the official GSoC Contributor Guide, rules and FAQ', 60],
    ],
  },
  {
    id: 'gsoc-m2',
    title: 'How to prepare: Gradle and JUnit with your SigmaX DSA code',
    due: '2026-12-31',
    tasks: [
      ['gsoc-t36', 'gradle-junit-practice: write BinarySearch and 5 JUnit tests yourself', 75],
      ['gsoc-t37', 'Break BinarySearch on purpose: predict which tests fail, run, read the report', 30],
      ['gsoc-t38', 'Add JUnit tests to 3 Java DSA problems you solved in SigmaX this week', 90],
      ['gsoc-t39', 'Push gradle-junit-practice to your GitHub (all code written by you)', 20],
    ],
  },
  {
    id: 'gsoc-m3',
    title: 'Explore your org like the session demo: JabRef on your Mac',
    due: '2027-01-10',
    tasks: [
      ['gsoc-t45', 'SigmaX GSoC session 1:00:00–1:25:50: live demo of exploring an org (watch at 1.5×)', 20],
      ['gsoc-t40', 'Fork JabRef, turn off Actions on the fork, clone with submodules, add upstream', 45],
      ['gsoc-t11', 'Read JabRef’s CONTRIBUTING.md, code of conduct and AI rules', 45],
      ['gsoc-t41', 'Open JabRef in IntelliJ (JDK 25) and build it with Gradle', 90],
      ['gsoc-t42', 'Run JabRef from source and run some of its tests', 60],
      ['gsoc-t43', 'Find where one menu action lives in the code (Claude explains, you take notes)', 60],
    ],
  },
  {
    id: 'gsoc-m4',
    title: 'First floor: join the JabRef and OpenMRS communities',
    due: '2027-01-24',
    tasks: [
      ['gsoc-t10', 'JabRef: read its forum for a few days, then introduce yourself with 2 real questions', 30],
      ['gsoc-t09', 'Read JabRef’s GSoC page, its past GSoC projects and who mentored them', 45],
      ['gsoc-t16', 'Read 3 recently merged JabRef PRs and their review comments', 60],
      ['gsoc-t13', 'Pick a good first issue, comment “Can I work on this?”, then reproduce it', 60],
      ['gsoc-t44', 'Understand the code around your issue (Claude explains, you take notes)', 90],
      ['gsoc-t47', 'Second org: join OpenMRS’s forum; read its GSoC page, past projects and AI rules', 45],
    ],
  },
  {
    id: 'gsoc-m5',
    title: 'First floor: small fixes in JabRef and OpenMRS',
    due: '2027-02-17',
    tasks: [
      ['gsoc-t14', 'Fix your first issue yourself and open a pull request', 150],
      ['gsoc-t15', 'Act on review comments until it is merged', 60],
      ['gsoc-t48', 'OpenMRS: install JDK 21 and Maven, then get it running on your Mac', 120],
      ['gsoc-t49', 'OpenMRS: pick a beginner ticket, ask to take it, fix it, open a pull request', 180],
      ['gsoc-t04', 'Sync your fork with upstream; update your branch when main moves', 30],
      ['gsoc-t18', 'Second contribution: a small fix, docs or tests', 120],
      ['gsoc-t17', 'Community check-in: answer a question or help a newcomer', 30],
      ['gsoc-t05', 'GitHub profile: honest READMEs; pin projects you can explain', 45],
      ['gsoc-t06', 'Write a short bio: skills, projects, links (for the proposal)', 30],
      ['gsoc-t21', 'Pick a mid-level issue and agree the approach with maintainers', 60],
      ['gsoc-t22', 'Work on the mid-level issue and open a pull request', 240],
      ['gsoc-t46', 'SigmaX GSoC session 1:50–2:07: how a selected proposal looks (before you pick your project)', 20],
    ],
  },
  {
    id: 'gsoc-m6',
    title: 'Orgs announced 18 Feb: pick your 2027 project',
    start: '2027-02-18',
    due: '2027-02-24',
    tasks: [
      ['gsoc-t23', 'Check the accepted list (18 Feb): JabRef first, else OpenMRS; decide on a second proposal', 45],
      ['gsoc-t24', 'Choose one project idea and ask its mentors your questions in public', 60],
    ],
  },
  {
    id: 'gsoc-m7',
    title: 'The apartment: a significant pull request and your proposal',
    due: GSOC_READY_BY,
    tasks: [
      ['gsoc-t25', 'Significant issue linked to your idea: build it, open a PR', 300],
      ['gsoc-t51', 'Join a discussion: suggest an idea on an issue or the forum (silence is normal)', 45],
      ['gsoc-t26', 'Proposal draft: about you, why this org, links to your merged PRs', 120],
      ['gsoc-t27', 'Proposal draft: project details, approach and mock-ups', 180],
      ['gsoc-t28', 'Proposal draft: week-by-week timeline and time commitment', 90],
      ['gsoc-t29', 'Share the draft with JabRef mentors and ask for feedback', 45],
      ['gsoc-t30', 'Revise the proposal using the feedback', 90],
      ['gsoc-t31', 'Keep contributing while your proposal is reviewed', 105],
      ['gsoc-t32', 'Final proof-read; export the proposal as a PDF', 45],
    ],
  },
  {
    id: 'gsoc-m8',
    title: 'Apply early in the window',
    start: GSOC_APPLY_OPENS,
    due: '2027-03-20',
    tasks: [['gsoc-t33', 'Submit your proposal on the GSoC site (closes 30 Mar, 11:30 pm IST)', 30]],
  },
  {
    id: 'gsoc-m9',
    title: 'April exams: light touch until results',
    start: '2027-03-21',
    due: '2027-04-28',
    tasks: [['gsoc-t34', 'Keep contributing and stay in touch with mentors until results on 29 Apr (lighter in exams)', 120]],
  },
];

export const isGsocSessionUnit = (title: string) => /\bgsoc\b/i.test(title);

function studyDays(settings: Settings, from: ISODate, to: ISODate): number {
  let n = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) {
    if (!settings.restDates.includes(d) && (settings.weekdayMinutes[weekday(d)] ?? 0) > 0) n++;
  }
  return n;
}

/**
 * Extra minutes a study day needs so the goal's busiest stretch fits without
 * taking time from your courses. Milestones that can't start yet (a start date)
 * open a new stretch; inside a stretch the work adds up milestone by milestone.
 */
export function minutesPerDayNeeded(settings: Settings, todayDate: ISODate, minutesByMilestone: Map<string, number>): number {
  let peak = 0;
  let groupStart = todayDate;
  let cum = 0;
  for (const m of GSOC_MILESTONES) {
    const start = m.start && m.start > groupStart ? m.start : groupStart;
    if (start !== groupStart) {
      groupStart = start;
      cum = 0;
    }
    cum += minutesByMilestone.get(m.id) ?? 0;
    if (m.due < todayDate || cum === 0) continue;
    const days = Math.max(1, studyDays(settings, groupStart, m.due));
    peak = Math.max(peak, cum / days);
  }
  return peak > 0 ? Math.ceil(peak / 15) * 15 : 0;
}

export interface GsocUpgrade {
  track: Track;
  topics: Topic[];
  items: Item[];
  /** Version 1 tasks the new plan no longer needs (written as deleted). */
  retired: Item[];
  /** Completion of the tasks finished on 24 Dec (backfill: no study time is added). */
  logs: Log[];
  settings: Partial<Settings>;
  addedPerDay: number;
  taskCount: number;
  movedSession: boolean;
  fromVersion: number;
}

/** Extra minutes a study day already has for GSoC (0 if you kept your old hours). */
function addedNow(s: Settings): number {
  const prev = s.gsocPrevWeekdayMinutes;
  if (!prev) return 0;
  const diffs = s.weekdayMinutes.map((m, i) => (m > 0 ? m - (prev[i] ?? 0) : 0)).filter((x) => x > 0);
  return diffs.length ? Math.min(...diffs) : 0;
}

/**
 * The records that add (or update) the GSoC goal in an existing plan. Courses, logs
 * and course progress are never touched. Updating from version 1 keeps every task
 * you logged work on; the daily time only changes by the difference the new list
 * needs, and only if you kept the extra time the first version added.
 * Returns null when this version is already there or you deleted the goal.
 */
export function planGsocGoal(ds: Dataset, todayDate: ISODate, opts: { addHours?: boolean } = {}): GsocUpgrade | null {
  const fromVersion = ds.settings.gsocVersion ?? 0;
  if (fromVersion >= GSOC_VERSION) return null;
  const existing = ds.tracks.find((t) => t.id === GSOC_TRACK_ID);
  if (existing?.deleted && fromVersion > 0) return null;
  const now = Date.now();
  const liveTracks = ds.tracks.filter((t) => !t.deleted && t.id !== GSOC_TRACK_ID);
  const keep = existing && !existing.deleted ? existing : undefined;
  const track: Track = {
    id: GSOC_TRACK_ID,
    name: 'GSoC 2027',
    short: 'GSoC',
    color: keep?.color ?? GSOC_COLOR,
    weight: keep?.weight ?? 0,
    minWeeklyMin: keep?.minWeeklyMin ?? 0,
    priority: keep?.priority ?? liveTracks.reduce((m, t) => Math.max(m, t.priority), 0) + 1,
    targetDate: null,
    active: keep?.active ?? true,
    mastery: { implement: false, practice: false },
    goal: true,
    updatedAt: existing?.updatedAt ?? now,
  };

  const maxTopicOrder = ds.topics.filter((t) => !t.deleted && t.trackId !== GSOC_TRACK_ID).reduce((m, t) => Math.max(m, t.order), 0);
  const topics: Topic[] = GSOC_MILESTONES.map((m, i) => {
    const prev = ds.topics.find((t) => t.id === m.id);
    return {
      id: m.id,
      trackId: GSOC_TRACK_ID,
      module: 'GSoC 2027',
      title: m.title,
      order: maxTopicOrder + 1 + i,
      problemsTarget: 0,
      startDate: m.start ?? null,
      dueDate: m.due,
      updatedAt: prev?.updatedAt ?? now,
    };
  });

  const liveLogs = ds.logs.filter((l) => !l.deleted);
  const logged = new Set(liveLogs.filter((l) => l.itemId).map((l) => l.itemId!));
  const completed = new Set(liveLogs.filter((l) => l.kind === 'item' && l.complete && l.itemId).map((l) => l.itemId!));
  const logIds = new Set(ds.logs.map((l) => l.id));

  // The SigmaX GSoC recording is the "watch" task: version 1 may already have moved
  // it into the goal; otherwise it moves now (its first 35 must-watch minutes, progress kept).
  const watchInGoal = ds.items.find(
    (i) => !i.deleted && i.trackId === GSOC_TRACK_ID && (i.id === WATCH_ID || i.title === WATCH_TITLE || i.title === WATCH_TITLE_V1 || !!i.extId?.startsWith('apna:')),
  );
  const session = watchInGoal
    ? undefined
    : ds.items.find((i) => !i.deleted && i.kind === 'lecture' && isGsocSessionUnit(i.title) && i.trackId !== GSOC_TRACK_ID);
  // Watched the whole recording already? Then its later must-watch parts are done too.
  const watchSource = watchInGoal ?? session;
  const sessionWatched = !!watchSource && completed.has(watchSource.id);
  const doneIds = sessionWatched ? [...GSOC_DONE_IDS, ...GSOC_SESSION_PART_IDS] : GSOC_DONE_IDS;
  const items: Item[] = [];
  let order = 0;
  const minutesByMilestone = new Map<string, number>();
  for (const m of GSOC_MILESTONES) {
    for (const [id, title, minutes] of m.tasks) {
      order++;
      let item: Item;
      if (id === WATCH_ID && (watchInGoal || session)) {
        item = { ...(watchInGoal ?? session)!, trackId: GSOC_TRACK_ID, topicId: m.id, kind: 'task', title, order, durationMin: minutes };
      } else {
        const prev = ds.items.find((x) => x.id === id);
        if (prev?.deleted) continue; // you deleted this task: leave it deleted
        item = { id, trackId: GSOC_TRACK_ID, topicId: m.id, kind: 'task', title, order, durationMin: minutes, updatedAt: prev?.updatedAt ?? now };
        if (prev?.extId) item.extId = prev.extId;
      }
      items.push(item);
      const done = completed.has(item.id) || doneIds.includes(item.id);
      if (!done) minutesByMilestone.set(m.id, (minutesByMilestone.get(m.id) ?? 0) + minutes);
    }
  }

  const logs: Log[] = [];
  for (const id of doneIds) {
    const it = items.find((i) => i.id === id);
    const logId = `gsoc-done-${id}`;
    if (!it || completed.has(id) || logIds.has(logId)) continue;
    const part = GSOC_SESSION_PART_IDS.includes(id);
    logs.push({
      id: logId,
      createdAt: now,
      updatedAt: now,
      date: GSOC_DONE_ON,
      kind: 'item',
      trackId: GSOC_TRACK_ID,
      itemId: id,
      topicId: it.topicId,
      progressMin: it.durationMin,
      complete: true,
      minutesSpent: 0,
      backfill: true,
      notes: part ? 'You already watched the whole SigmaX GSoC session' : 'Done on 24 Dec 2026 in the setup session',
    });
  }

  const retired = ds.items
    .filter((i) => !i.deleted && i.trackId === GSOC_TRACK_ID && GSOC_RETIRED_IDS.includes(i.id) && !logged.has(i.id))
    .map((i) => ({ ...i, deleted: true }));

  // Daily time: a new plan adds what the goal's busiest stretch needs. Updating from
  // version 1 only shifts the extra time by the difference, and leaves it alone if
  // you chose to keep your old hours.
  const s = ds.settings;
  const needed = minutesPerDayNeeded(s, todayDate, minutesByMilestone);
  const settings: Partial<Settings> = { gsocVersion: GSOC_VERSION, gsocNoticeSeen: false };
  let addedPerDay = 0;
  if (opts.addHours !== false) {
    if (fromVersion === 0 && needed > 0) {
      addedPerDay = needed;
      settings.gsocPrevWeekdayMinutes = [...s.weekdayMinutes];
      settings.weekdayMinutes = s.weekdayMinutes.map((m) => (m > 0 ? m + needed : 0));
    } else if (fromVersion > 0 && s.gsocPrevWeekdayMinutes) {
      const prev = s.gsocPrevWeekdayMinutes;
      const delta = needed - addedNow(s);
      addedPerDay = needed;
      if (delta !== 0) settings.weekdayMinutes = s.weekdayMinutes.map((m, i) => (m > 0 ? Math.max(prev[i] ?? 0, m + delta) : 0));
    }
  }
  return { track, topics, items, retired, logs, settings, addedPerDay, taskCount: items.length, movedSession: !!session, fromVersion };
}

/** Days until the application form opens (negative once it has). */
export const daysToApply = (todayDate: ISODate) => diffDays(GSOC_APPLY_OPENS, todayDate);
