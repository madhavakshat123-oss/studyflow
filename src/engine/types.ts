// Core data model. Every synced record carries id, updatedAt (ms) and deleted.
// Progress is never stored directly: it is derived from append-only logs, so
// two devices can't disagree about how much you have done.

export type ISODate = string; // 'YYYY-MM-DD' in the user's local time zone

export interface SyncMeta {
  id: string;
  updatedAt: number;
  deleted?: boolean;
}

export interface MasterySteps {
  implement: boolean; // schedule an "implement it yourself" task after a topic is watched
  practice: boolean; // schedule practice until problemsTarget is reached
}

export interface Track extends SyncMeta {
  name: string;
  short: string;
  color: string;
  weight: number; // share of course time, percent (0-100)
  minWeeklyMin: number; // floor so every course keeps moving
  priority: number; // 1 = highest, used to break ties
  targetDate?: ISODate | null;
  active: boolean;
  mastery: MasterySteps;
  /** A goal (e.g. GSoC 2027) made of tasks with milestone dates: no revisions,
   *  ratings or mastery steps; its time comes from its deadlines, not a share. */
  goal?: boolean;
  /** Finish the syllabus first: lectures come before mastery tasks and practice-session
   *  recordings, and 30-day plus pre-StudyFlow revisions wait for the final revision,
   *  which starts once every lecture is done. Short revisions of new topics continue. */
  syllabusFirst?: boolean;
}

export interface Topic extends SyncMeta {
  trackId: string;
  module: string;
  title: string;
  order: number;
  problemsTarget: number; // problems to solve without help before mastery
  extId?: string; // e.g. apna:<course>:<section> for imported topics
  startDate?: ISODate | null; // milestone: its tasks are not planned before this day
  dueDate?: ISODate | null; // milestone: its tasks are paced to finish by this day
}

export type ItemKind = 'lecture' | 'problem' | 'task';

export interface Item extends SyncMeta {
  trackId: string;
  topicId: string;
  kind: ItemKind;
  title: string;
  order: number; // global order inside the track
  durationMin: number;
  extId?: string; // e.g. apna:<course>:<unit> for imported lectures
}

export type RevisionStage = 'D0' | 'D1' | 'D7' | 'D30';
export const REVISION_STAGES: RevisionStage[] = ['D0', 'D1', 'D7', 'D30'];

export type LogKind = 'item' | 'revision' | 'implement' | 'practice' | 'reflection';

export interface Log extends SyncMeta {
  date: ISODate;
  createdAt: number;
  kind: LogKind;
  trackId: string;
  itemId?: string;
  topicId?: string;
  progressMin?: number; // minutes of the item covered by this entry
  complete?: boolean; // item finished
  minutesSpent: number; // real time spent, for analytics
  stage?: RevisionStage;
  attempted?: number;
  solvedUnaided?: number;
  understood?: number; // 1-5 self rating
  implemented?: boolean;
  difficulty?: number; // 1-5
  notes?: string;
  backfill?: boolean; // marks work done before StudyFlow existed (no time, revision starts at D7)
}

export interface Commitment extends SyncMeta {
  date: ISODate;
  minutes: number; // minutes this commitment removes from that day
  label: string;
}

export interface Pin extends SyncMeta {
  taskKey: string; // see taskKey() in scheduler
  date: ISODate;
}

export interface Settings extends SyncMeta {
  weekdayMinutes: number[]; // index 0 = Sunday
  restDates: ISODate[];
  overloadTolerance: number; // 0.1 = a day may reach 110% only for pinned work and same-day revision
  revisionCap: number; // max share of a day for revisions
  horizonDays: number;
  revisionMinutes: Record<RevisionStage, number>;
  implementMinutes: number;
  practiceMinutes: number;
  minChunkMin: number; // smallest piece of a lecture worth scheduling
  weekStartsOn: 0 | 1;
  studyStartTime: string; // 'HH:MM' used for calendar export and reminders
  reminderTime: string; // daily reminder 'HH:MM'
  onboarded: boolean;
  // Apna College import
  apnaCourses?: string[]; // course ids the bookmark reads
  apnaMapping?: Record<string, string>; // '<course>:<section>' -> track id or 'skip'
  apnaSince?: ISODate; // first import day: earlier completions count as done before StudyFlow
  apnaLastImport?: number;
  apnaDefaultsVersion?: number; // which set of default section choices the saved mapping came from
  // GSoC goal
  gsocVersion?: number; // GSoC task list version added to this plan
  gsocPrevWeekdayMinutes?: number[]; // daily hours before the GSoC goal added time
  gsocNoticeSeen?: boolean;
  deadlineCap?: number; // max share of a day that deadline-paced goal work may take (default 0.5)
  syllabusFirstSet?: boolean; // "syllabus first" was switched on for Java DSA once
  syllabusFirstAuto?: boolean; // Java DSA set to syllabus first automatically, light revision (26 Dec 2026)
  replanV1?: boolean; // kept for old backups; no longer used
}

export interface PlanHistory {
  id?: string; // = date when synced
  updatedAt?: number;
  deleted?: boolean;
  date: ISODate;
  taskKeys: string[];
}

export interface Dataset {
  tracks: Track[];
  topics: Topic[];
  items: Item[];
  logs: Log[];
  commitments: Commitment[];
  pins: Pin[];
  settings: Settings;
  planHistory: PlanHistory[];
}

export type TaskType = 'item' | 'revision' | 'implement' | 'practice';

export interface PlannedTask {
  key: string; // stable id of the work, e.g. item:<id>, rev:<topic>:D7
  type: TaskType;
  date: ISODate;
  trackId: string;
  topicId?: string;
  itemId?: string;
  stage?: RevisionStage;
  title: string;
  subtitle: string;
  minutes: number; // minutes planned for this date
  partOfRemaining: number; // remaining minutes of the whole task before this chunk
  isPartial: boolean; // chunk smaller than what is left
  pinned: boolean;
  overdueDays: number;
  carriedFrom?: ISODate;
  reason: string;
  /** A short extra review (no stage): ticking it doesn't move the topic's revision chain. */
  recap?: boolean;
  /** Part of a syllabus-first course's final revision. */
  final?: boolean;
}

export interface DayPlan {
  date: ISODate;
  capacity: number; // minutes available
  planned: number; // minutes placed
  rest: boolean;
  tasks: PlannedTask[];
  overLimit: boolean;
}
