import { addDays } from './dates';
import type { ISODate, RevisionStage } from './types';
import { REVISION_STAGES } from './types';

/*
 * Spaced revision chain.
 *
 * Normal:   day 0, 1, 7, 30 after finishing a topic. Each review is counted from
 *           the day the previous one was actually done (gaps 0, 1, 6, 23).
 * Weak:     topics rated 1-2/5 come back sooner: day 0, 1, 4, 14 (gaps 0, 1, 3, 10).
 * Backfill: topics finished before StudyFlow start at the 7-day review.
 * Light:    a "syllabus first" course: no same-day or next-day review, one 7-day
 *           review about a week after the topic, then the 30-day review (which the
 *           planner holds for the final revision while lectures remain).
 */

/** Days between a stage and the one before it. */
export const STAGE_GAP: Record<RevisionStage, number> = { D0: 0, D1: 1, D7: 6, D30: 23 };
export const WEAK_STAGE_GAP: Record<RevisionStage, number> = { D0: 0, D1: 1, D7: 3, D30: 10 };

export const STAGE_LABEL: Record<RevisionStage, string> = {
  D0: 'Same-day',
  D1: 'Next-day',
  D7: '7-day',
  D30: '30-day',
};

/** Cumulative day of each stage, counted from the day the topic was finished. */
export function daysFromFinish(stage: RevisionStage, weak = false): number {
  const gaps = weak ? WEAK_STAGE_GAP : STAGE_GAP;
  let total = 0;
  for (const s of REVISION_STAGES) {
    total += gaps[s];
    if (s === stage) return total;
  }
  return total;
}

/** Days from stage `from` (done) to stage `to` (next), skipping stages in between. */
export function gapBetween(from: RevisionStage, to: RevisionStage, weak = false): number {
  return daysFromFinish(to, weak) - daysFromFinish(from, weak);
}

export interface ChainInput {
  finishedOn?: ISODate;
  backfilled: boolean;
  done: Partial<Record<RevisionStage, ISODate>>;
  weak: boolean;
  light: boolean;
}

export interface NextRevision {
  stage: RevisionStage;
  due: ISODate;
}

export function nextRevision(c: ChainInput): NextRevision | undefined {
  if (!c.finishedOn) return undefined;
  let lastIdx = -1;
  REVISION_STAGES.forEach((s, i) => {
    if (c.done[s]) lastIdx = i;
  });
  if (lastIdx === -1) {
    if (c.backfilled) return { stage: 'D7', due: c.finishedOn };
    if (c.light) return { stage: 'D7', due: addDays(c.finishedOn, daysFromFinish('D7', c.weak)) };
    return { stage: 'D0', due: c.finishedOn };
  }
  if (lastIdx === REVISION_STAGES.length - 1) return undefined;
  const last = REVISION_STAGES[lastIdx];
  let stage = REVISION_STAGES[lastIdx + 1];
  if (c.light && stage === 'D1') stage = 'D7';
  return { stage, due: addDays(c.done[last]!, gapBetween(last, stage, c.weak)) };
}

/** The stage after `stage` once it is done on `date`. */
export function followUp(stage: RevisionStage, date: ISODate, weak: boolean, light: boolean): NextRevision | undefined {
  const idx = REVISION_STAGES.indexOf(stage);
  if (idx === REVISION_STAGES.length - 1) return undefined;
  let next = REVISION_STAGES[idx + 1];
  if (light && next === 'D1') next = 'D7';
  return { stage: next, due: addDays(date, gapBetween(stage, next, weak)) };
}
