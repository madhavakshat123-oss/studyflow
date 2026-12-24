import { addDays, diffDays, weekday } from './dates';
import type { Dataset, ISODate, Item, Settings, Topic, Track } from './types';

/*
 * GSoC 2027 as a sub-goal next to your SigmaX courses.
 *
 * Built from the SigmaX GSoC mentorship session (20 Dec 2026): learn Git and one
 * language, pick active orgs, contribute steadily from December ("first floor"),
 * take on bigger issues and write the proposal in February-March ("the apartment"),
 * with the official 2027 dates: accepted orgs 18 Feb, applications 15-30 Mar,
 * results 29 Apr. Everything you need for the application is due 14 Mar, the day
 * before the application form opens.
 *
 * Ids are fixed so two devices that both add the goal write the same records.
 */

export const GSOC_VERSION = 1;
export const GSOC_TRACK_ID = 'gsoc';
export const GSOC_COLOR = '#e24d8b';
export const GSOC_APPLY_OPENS: ISODate = '2027-03-15';
export const GSOC_APPLY_CLOSES: ISODate = '2027-03-30';
export const GSOC_READY_BY: ISODate = '2027-03-14';
const WATCH_ID = 'gsoc-watch';
const WATCH_TITLE = 'GSoC session: watch the must-watch parts (see watch guide)';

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
    title: 'Foundations: Git, GitHub and the GSoC rules',
    due: '2027-01-10',
    tasks: [
      [WATCH_ID, WATCH_TITLE, 80],
      ['gsoc-t01', 'Read the official GSoC Contributor Guide and FAQ', 60],
      ['gsoc-t02', 'Git basics: commit, branch, merge, log (practise in a test repo)', 90],
      ['gsoc-t03', 'GitHub flow: fork, clone, branch, push, open a pull request', 90],
      ['gsoc-t04', 'Sync a fork with upstream and resolve a merge conflict', 60],
      ['gsoc-t05', 'Polish your GitHub profile: README and pinned projects', 45],
      ['gsoc-t06', 'Write a short bio: skills, projects, links (for proposals)', 30],
    ],
  },
  {
    id: 'gsoc-m2',
    title: 'Choose your organisations',
    due: '2027-01-24',
    tasks: [
      ['gsoc-t07', 'Filter gsocorganizations.dev by your language; list 10 orgs', 60],
      ['gsoc-t08', 'Check each org is active (commits, PRs, chat); shortlist 3', 90],
      ['gsoc-t09', 'Read the ideas pages and past successful projects of your 3 orgs', 90],
      ['gsoc-t10', 'Join their chat or mailing list and introduce yourself', 45],
      ['gsoc-t11', 'Read CONTRIBUTING.md, code of conduct and setup docs (top org)', 60],
      ['gsoc-t12', 'Set up your top org’s project locally; run it and its tests', 150],
    ],
  },
  {
    id: 'gsoc-m3',
    title: 'First floor: start contributing',
    due: '2027-02-17',
    tasks: [
      ['gsoc-t13', 'Find a good first issue, ask to work on it, reproduce it', 60],
      ['gsoc-t14', 'Fix the issue and open your first pull request', 150],
      ['gsoc-t15', 'Act on review comments until the pull request is merged', 60],
      ['gsoc-t16', 'Review 3 open pull requests to learn the codebase', 60],
      ['gsoc-t17', 'Community check-in 1: answer a question or join a call', 30],
      ['gsoc-t18', 'Second contribution: a small fix, docs or tests', 120],
      ['gsoc-t19', 'Make one contribution in your second org', 150],
      ['gsoc-t20', 'Community check-in 2: answer a question or join a call', 30],
      ['gsoc-t21', 'Pick a mid-level issue and agree the approach with maintainers', 60],
      ['gsoc-t22', 'Solve the mid-level issue and open a pull request', 240],
    ],
  },
  {
    id: 'gsoc-m4',
    title: 'Pick your 2027 project',
    start: '2027-02-18',
    due: '2027-02-24',
    tasks: [
      ['gsoc-t23', 'Check the accepted orgs list (out 18 Feb) and their 2027 ideas', 45],
      ['gsoc-t24', 'Choose one project idea and ask its mentors your questions', 60],
    ],
  },
  {
    id: 'gsoc-m5',
    title: 'The apartment: proposal and a significant contribution',
    due: GSOC_READY_BY,
    tasks: [
      ['gsoc-t25', 'Significant issue linked to your idea: build it, open a PR', 300],
      ['gsoc-t26', 'Proposal draft: about you, why this org, your merged PRs', 120],
      ['gsoc-t27', 'Proposal draft: project details, approach and mock-ups', 180],
      ['gsoc-t28', 'Proposal draft: week-by-week timeline and time commitment', 90],
      ['gsoc-t29', 'Get the draft reviewed by a mentor or senior contributor', 45],
      ['gsoc-t30', 'Revise the proposal using the feedback', 90],
      ['gsoc-t31', 'Keep contributing while your proposal is reviewed', 150],
      ['gsoc-t32', 'Final proof-read; export the proposal as a PDF', 45],
    ],
  },
  {
    id: 'gsoc-m6',
    title: 'Apply early in the window',
    start: GSOC_APPLY_OPENS,
    due: '2027-03-20',
    tasks: [['gsoc-t33', 'Submit your proposal on the GSoC site (closes 30 Mar, 11:30 pm IST)', 30]],
  },
  {
    id: 'gsoc-m7',
    title: 'Keep going until results',
    start: '2027-03-21',
    due: '2027-04-28',
    tasks: [['gsoc-t34', 'Keep contributing to your org until results on 29 April', 120]],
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
  settings: Partial<Settings>;
  addedPerDay: number;
  taskCount: number;
  movedSession: boolean;
}

/**
 * The records that add the GSoC goal to an existing plan. Nothing you have done is
 * touched: courses, logs and settings stay; the goal is added beside them and the
 * daily hours grow by what the goal needs. Returns null when it is already there.
 */
export function planGsocGoal(ds: Dataset, todayDate: ISODate, opts: { addHours?: boolean } = {}): GsocUpgrade | null {
  if ((ds.settings.gsocVersion ?? 0) >= GSOC_VERSION) return null;
  const now = Date.now();
  const existing = ds.tracks.find((t) => t.id === GSOC_TRACK_ID);
  const liveTracks = ds.tracks.filter((t) => !t.deleted && t.id !== GSOC_TRACK_ID);
  const track: Track = {
    id: GSOC_TRACK_ID,
    name: 'GSoC 2027',
    short: 'GSoC',
    color: GSOC_COLOR,
    weight: 0,
    minWeeklyMin: 0,
    priority: liveTracks.reduce((m, t) => Math.max(m, t.priority), 0) + 1,
    targetDate: null,
    active: true,
    mastery: { implement: false, practice: false },
    goal: true,
    updatedAt: existing?.updatedAt ?? now,
  };

  const maxTopicOrder = ds.topics.filter((t) => !t.deleted).reduce((m, t) => Math.max(m, t.order), 0);
  const topics: Topic[] = GSOC_MILESTONES.map((m, i) => {
    const prev = ds.topics.find((t) => t.id === m.id);
    return {
      id: m.id,
      trackId: GSOC_TRACK_ID,
      module: 'GSoC 2027',
      title: m.title,
      order: prev && !prev.deleted ? prev.order : maxTopicOrder + 1 + i,
      problemsTarget: 0,
      startDate: m.start ?? null,
      dueDate: m.due,
      updatedAt: prev?.updatedAt ?? now,
    };
  });

  // The SigmaX GSoC recording becomes the goal's first task (80 minutes of
  // must-watch parts) instead of 2 h 51 min of Java DSA. Its progress is kept.
  const session = ds.items.find((i) => !i.deleted && i.kind === 'lecture' && isGsocSessionUnit(i.title) && i.trackId !== GSOC_TRACK_ID);
  const items: Item[] = [];
  let order = 0;
  const minutesByMilestone = new Map<string, number>();
  for (const m of GSOC_MILESTONES) {
    for (const [id, title, minutes] of m.tasks) {
      order++;
      minutesByMilestone.set(m.id, (minutesByMilestone.get(m.id) ?? 0) + minutes);
      if (id === WATCH_ID && session) {
        items.push({ ...session, trackId: GSOC_TRACK_ID, topicId: m.id, kind: 'task', title, order, durationMin: minutes });
        continue;
      }
      const prev = ds.items.find((x) => x.id === id);
      items.push({ id, trackId: GSOC_TRACK_ID, topicId: m.id, kind: 'task', title, order, durationMin: minutes, updatedAt: prev?.updatedAt ?? now });
    }
  }

  const addedPerDay = opts.addHours === false ? 0 : minutesPerDayNeeded(ds.settings, todayDate, minutesByMilestone);
  const settings: Partial<Settings> = { gsocVersion: GSOC_VERSION, gsocNoticeSeen: false };
  if (addedPerDay > 0) {
    settings.gsocPrevWeekdayMinutes = [...ds.settings.weekdayMinutes];
    settings.weekdayMinutes = ds.settings.weekdayMinutes.map((m) => (m > 0 ? m + addedPerDay : 0));
  }
  return { track, topics, items, settings, addedPerDay, taskCount: items.length, movedSession: !!session };
}

/** Days until the application form opens (negative once it has). */
export const daysToApply = (todayDate: ISODate) => diffDays(GSOC_APPLY_OPENS, todayDate);
