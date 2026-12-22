import { fmtMinutes } from './dates';
import type { PlannedTask } from './types';

/**
 * Display order for a day: tasks you moved, then revisions, then course work
 * by course priority (in course order). Consecutive lectures from the same
 * topic become one row, so a day of short videos reads as a few blocks
 * instead of dozens of rows. The scheduler's output itself is unchanged.
 */
export function groupDayTasks(tasks: PlannedTask[], priorityOf: (trackId: string) => number, topicTitle: (topicId: string) => string): PlannedTask[] {
  const pinned = tasks.filter((t) => t.pinned);
  const revisions = tasks.filter((t) => !t.pinned && t.type === 'revision' && t.stage !== 'D0');
  // A same-day revision comes after the lecture that finishes its topic.
  const sameDay = tasks.filter((t) => !t.pinned && t.type === 'revision' && t.stage === 'D0');
  const work = tasks
    .map((t, i) => ({ t, i }))
    .filter(({ t }) => !t.pinned && t.type !== 'revision')
    .sort((a, b) => priorityOf(a.t.trackId) - priorityOf(b.t.trackId) || a.i - b.i)
    .map(({ t }) => t);
  const out: PlannedTask[] = [...pinned, ...revisions];
  for (let i = 0; i < work.length; ) {
    const t = work[i];
    let j = i + 1;
    if (t.type === 'item' && t.topicId) {
      while (j < work.length && work[j].type === 'item' && work[j].topicId === t.topicId && work[j].trackId === t.trackId) j++;
    }
    if (j - i < 2) {
      out.push(t);
      i++;
      continue;
    }
    const parts = work.slice(i, j);
    const minutes = parts.reduce((s, p) => s + p.minutes, 0);
    const carried = parts.map((p) => p.carriedFrom).filter(Boolean).sort()[0];
    const moduleName = t.subtitle.includes(' · ') ? t.subtitle.split(' · ')[0] : '';
    out.push({
      ...t,
      key: `group:${t.topicId}:${t.date}:${parts[0].key}`,
      title: topicTitle(t.topicId!) || t.title,
      subtitle: `${parts.length} lectures${moduleName ? ` · ${moduleName}` : ''}`,
      minutes,
      partOfRemaining: parts.reduce((s, p) => s + p.partOfRemaining, 0),
      isPartial: parts.some((p) => p.isPartial),
      carriedFrom: carried,
      reason: `${parts.length} lectures from this topic, ${fmtMinutes(minutes)} in all, in course order. ${parts[parts.length - 1].reason.replace(/^Carried over from [^;]+; it stays first in its course queue instead of piling onto one day\. /, '')}`,
      parts: parts.map((p) => ({ key: p.key, itemId: p.itemId!, title: p.title, minutes: p.minutes, isPartial: p.isPartial, partOfRemaining: p.partOfRemaining, carriedFrom: p.carriedFrom })),
    });
    i = j;
  }
  return [...out, ...sameDay];
}

/** Every underlying task key of a displayed row. */
export const taskKeys = (t: PlannedTask) => (t.parts ? t.parts.map((p) => p.key) : [t.key]);
