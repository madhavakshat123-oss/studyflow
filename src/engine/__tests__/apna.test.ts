import { describe, expect, it } from 'vitest';
import { defaultTrackFor, parseSnapshot, planImport, SKIP, unitDone } from '../apna';
import { bookmarkletSource, BOOKMARK_VERSION } from '../bookmark';
import { derive } from '../derive';
import type { Dataset } from '../types';
import { allCourses, applyImport, emptyDataset, importText, log, newId, plan, smallCourse, snapshotText, unit } from './fixtures';

const titleOf = (ds: Dataset, id?: string) => ds.items.find((i) => i.id === id)?.title;
const itemByTitle = (ds: Dataset, title: string) => ds.items.find((i) => i.title === title && !i.deleted)!;
const isDone = (ds: Dataset, title: string) => derive(ds).items.get(itemByTitle(ds, title).id)!.done;

describe('Apna College snapshot', () => {
  it('only accepts data copied by the bookmark', () => {
    expect(() => parseSnapshot('hello')).toThrow(/bookmark/);
    expect(() => parseSnapshot('{"app":"Other"}')).toThrow(/bookmark/);
    const s = parseSnapshot(snapshotText('2026-12-25', allCourses()));
    expect(s.v).toBe(3);
    expect(s.courses.map((c) => c.id)).toEqual(['sigmax', 'aptitude-qs-library', 'sigmax-web-development']);
  });

  it('counts a unit done if Apna marks it complete, or a video watched to 90%', () => {
    const [id, title, type, dur] = unit('x', 'x', { min: 20 });
    const u = { id, title, type, durationSec: dur, completed: false, activeSec: 0, latestAt: 0 };
    expect(unitDone(u)).toBe(false);
    expect(unitDone({ ...u, activeSec: dur * 0.9 })).toBe(true);
    expect(unitDone({ ...u, activeSec: dur * 0.89 })).toBe(false);
    expect(unitDone({ ...u, completed: true, activeSec: dur * 0.25 })).toBe(true); // Apna marks complete at 25%
  });

  it('maps sections to courses by default', () => {
    const sig = { id: 'sigmax', title: 'SigmaX', sections: [] };
    const s = (title: string) => ({ id: title, title, units: [] });
    for (const t of ['Welcome', 'Join Telegram', 'Certificate', 'Feedback', 'Mentorship Session', 'Upcoming', 'Installation']) expect(defaultTrackFor(sig, s(t))).toBe(SKIP);
    expect(defaultTrackFor(sig, s('Practice Session Recordings'))).toBe('dsa-practice');
    expect(defaultTrackFor(sig, s('Recursion'))).toBe('java-dsa');
    expect(defaultTrackFor({ id: 'aptitude-qs-library', title: 'Aptitude', sections: [] }, s('Percentages'))).toBe('aptitude');
    expect(defaultTrackFor({ id: 'sigmax-web-development', title: 'Web Dev', sections: [] }, s('HTML'))).toBe('web-dev');
  });
});

describe('importing', () => {
  it('first import: finished lectures count as done before StudyFlow (no time)', () => {
    const { ds, plan: p } = importText(emptyDataset(), snapshotText('2026-12-17', allCourses({ doneThrough: 4 }, 3, 1)), '2026-12-17');
    expect(ds.settings.apnaSince).toBe('2026-12-17');
    const done = p.logs.filter((l) => l.kind === 'item');
    expect(done).toHaveLength(8);
    for (const l of done) expect(l).toMatchObject({ backfill: true, minutesSpent: 0, date: '2026-12-17' });
    expect(p.perTrack['java-dsa'].doneBefore).toBe(4);
  });

  it('later imports log newly finished lectures on the day Apna says, with real minutes capped at 3x the length', () => {
    let { ds } = importText(emptyDataset(), snapshotText('2026-12-17', allCourses({ doneThrough: 3 })), '2026-12-17');
    const text = snapshotText('2026-12-20', allCourses({ doneThrough: 3 })).replace(/\["L4","Topic 2 · Lecture 1","ivideo",1200,0,0,0\]/, JSON.stringify(unit('L4', 'Topic 2 · Lecture 1', { done: '2026-12-19', activeMin: 25 }))).replace(/\["L5","Topic 2 · Lecture 2","ivideo",1200,0,0,0\]/, JSON.stringify(unit('L5', 'Topic 2 · Lecture 2', { done: '2026-12-19', activeMin: 200 })));
    const r = importText(ds, text, '2026-12-20');
    ds = r.ds;
    const l4 = r.plan.logs.find((l) => titleOf(ds, l.itemId) === 'Topic 2 · Lecture 1')!;
    const l5 = r.plan.logs.find((l) => titleOf(ds, l.itemId) === 'Topic 2 · Lecture 2')!;
    expect(l4).toMatchObject({ date: '2026-12-19', minutesSpent: 25, complete: true });
    expect(l4.backfill).toBeFalsy();
    expect(l5.minutesSpent).toBe(60); // 3 x 20 min
  });

  it('re-importing never duplicates anything', () => {
    const text = snapshotText('2026-12-20', allCourses({ doneThrough: 5, rewatched: { 'Topic 1 · Lecture 1': '2026-12-19' } }, 2, 2));
    let { ds } = importText(emptyDataset(), snapshotText('2026-12-17', allCourses({ doneThrough: 5 }, 2, 2)), '2026-12-17');
    ds = importText(ds, text, '2026-12-20').ds;
    const again = importText(ds, text, '2026-12-20');
    expect(again.plan.logs).toHaveLength(0);
    expect(again.plan.items).toHaveLength(0);
    expect(again.plan.topics).toHaveLength(0);
    expect(again.plan.undo).toHaveLength(0);
  });

  it('keeps topics you deleted deleted', () => {
    let { ds } = importText(emptyDataset(), snapshotText('2026-12-17', allCourses()), '2026-12-17');
    const t = ds.topics.find((x) => x.title === 'Topic 3')!;
    ds = { ...ds, topics: ds.topics.map((x) => (x.id === t.id ? { ...x, deleted: true } : x)), items: ds.items.map((i) => (i.topicId === t.id ? { ...i, deleted: true } : i)) };
    const r = importText(ds, snapshotText('2026-12-18', allCourses({ doneThrough: 9 })), '2026-12-18');
    expect(r.plan.topics.some((x) => x.id === t.id)).toBe(false);
    expect(r.plan.items.some((i) => i.topicId === t.id)).toBe(false);
    expect(derive(r.ds).topics.has(t.id)).toBe(false);
  });

  it('turns the SigmaX GSoC session into the GSoC "watch" task instead of Java DSA time', () => {
    const ds0 = emptyDataset({ gsoc: true });
    const { ds } = importText(ds0, snapshotText('2026-12-17', allCourses()), '2026-12-17');
    const watch = ds.items.find((i) => i.id === 'gsoc-watch')!;
    expect(watch.trackId).toBe('gsoc');
    expect(watch.extId).toBe('apna:sigmax:G1');
    expect(watch.durationMin).toBe(35);
    expect(ds.items.filter((i) => i.trackId === 'java-dsa' && /gsoc/i.test(i.title))).toHaveLength(0);
  });
});

describe('Apna College is the source of truth for SigmaX lectures', () => {
  it('counts every lecture before the furthest finished one as done, and un-ticks later ones Apna has not done', () => {
    let { ds } = importText(emptyDataset(), snapshotText('2026-12-17', allCourses({ doneThrough: 3 })), '2026-12-17');
    // In StudyFlow you ticked Topic 2 lecture 1-3 and Topic 3 lecture 1
    for (const title of ['Topic 2 · Lecture 1', 'Topic 2 · Lecture 2', 'Topic 2 · Lecture 3', 'Topic 3 · Lecture 1']) {
      const it = itemByTitle(ds, title);
      ds = log(ds, { date: '2026-12-18', kind: 'item', trackId: it.trackId, itemId: it.id, topicId: it.topicId, progressMin: 20, complete: true, minutesSpent: 20 });
    }
    // On Apna: Topic 2 lecture 2 is your furthest (lecture 1 skipped); Topic 2 lecture 3 and Topic 3 not done
    const r = importText(ds, snapshotText('2026-12-19', allCourses({ doneThrough: 3, done: { 'Topic 2 · Lecture 2': '2026-12-18' } })), '2026-12-19');
    expect(isDone(r.ds, 'Topic 2 · Lecture 1')).toBe(true);
    expect(isDone(r.ds, 'Topic 2 · Lecture 2')).toBe(true);
    expect(isDone(r.ds, 'Topic 2 · Lecture 3')).toBe(false);
    expect(isDone(r.ds, 'Topic 3 · Lecture 1')).toBe(false);
    expect(r.plan.perTrack['java-dsa'].undone).toBe(2);
    const first = plan(r.ds, '2026-12-19').days[0].tasks.find((t) => t.trackId === 'java-dsa' && t.type === 'item')!;
    expect(first.title).toBe('Topic 2 · Lecture 3');
  });

  it('changes nothing if nothing is finished on Apna yet', () => {
    let { ds } = importText(emptyDataset(), snapshotText('2026-12-17', allCourses()), '2026-12-17');
    const it = itemByTitle(ds, 'Topic 1 · Lecture 1');
    ds = log(ds, { date: '2026-12-18', kind: 'item', trackId: it.trackId, itemId: it.id, topicId: it.topicId, progressMin: 20, complete: true, minutesSpent: 20 });
    const r = importText(ds, snapshotText('2026-12-19', allCourses()), '2026-12-19');
    expect(r.plan.undo).toHaveLength(0);
    expect(isDone(r.ds, 'Topic 1 · Lecture 1')).toBe(true);
  });
});

describe('re-watching a finished topic counts as revising it', () => {
  it('counts as the 7-day review when that is next, once per topic per day', () => {
    let { ds } = importText(emptyDataset(), snapshotText('2026-12-17', allCourses({ doneThrough: 6 }, 0, 6)), '2026-12-17');
    const r = importText(ds, snapshotText('2026-12-20', [...allCourses({ doneThrough: 6, rewatched: { 'Topic 1 · Lecture 2': '2026-12-19', 'Topic 1 · Lecture 3': '2026-12-19' } }, 0, 0).slice(0, 2), { ...smallCourse('sigmax-web-development', 'Web Dev', 'w', 12, 6, 25) }]), '2026-12-20');
    const revs = r.plan.logs.filter((l) => l.kind === 'revision');
    expect(revs).toHaveLength(1);
    expect(revs[0]).toMatchObject({ date: '2026-12-19', stage: 'D7' });
    ds = r.ds;
    expect(importText(ds, snapshotText('2026-12-20', allCourses({ doneThrough: 6, rewatched: { 'Topic 1 · Lecture 2': '2026-12-19' } }, 0, 6)), '2026-12-20').plan.logs.filter((l) => l.kind === 'revision')).toHaveLength(0);
  });

  it('in Java DSA never uses up the held 30-day review: it counts as a quick extra review', () => {
    let { ds } = importText(emptyDataset(), snapshotText('2026-12-17', allCourses({ doneThrough: 3 })), '2026-12-17');
    const topic1 = ds.topics.find((t) => t.title === 'Topic 1')!;
    ds = log(ds, { date: '2026-12-18', kind: 'revision', trackId: 'java-dsa', topicId: topic1.id, stage: 'D7', minutesSpent: 15 });
    const r = importText(ds, snapshotText('2026-12-21', allCourses({ doneThrough: 3, rewatched: { 'Topic 1 · Lecture 1': '2026-12-20' } })), '2026-12-21');
    const rev = r.plan.logs.find((l) => l.kind === 'revision')!;
    expect(rev.stage).toBeUndefined();
    expect(rev.date).toBe('2026-12-20');
    expect(derive(r.ds).topics.get(topic1.id)!.revisionsDone.D30).toBeUndefined();
  });

  it('does not count watching a lecture for the first time as a revision', () => {
    const { ds } = importText(emptyDataset(), snapshotText('2026-12-17', allCourses({ doneThrough: 3 })), '2026-12-17');
    const r = importText(ds, snapshotText('2026-12-20', allCourses({ doneThrough: 3, done: { 'Topic 2 · Lecture 1': '2026-12-19', 'Topic 2 · Lecture 2': '2026-12-19', 'Topic 2 · Lecture 3': '2026-12-20' } })), '2026-12-20');
    expect(r.plan.logs.filter((l) => l.kind === 'revision')).toHaveLength(0);
  });
});

describe('import plan is pure and safe', () => {
  it('works with a plain planImport call and an explicit mapping', () => {
    const ds = emptyDataset();
    const snap = parseSnapshot(snapshotText('2026-12-17', allCourses()));
    const p = planImport(ds, derive(ds), snap, { 'sigmax:t1': SKIP }, '2026-12-17', newId);
    expect(p.mapping['sigmax:t1']).toBe(SKIP);
    expect(applyImport(ds, p, '2026-12-17').topics.some((t) => t.title === 'Topic 1')).toBe(false);
  });
});

describe('bookmark', () => {
  const src = bookmarkletSource(['sigmax', 'aptitude-qs-library', 'sigmax-web-development']);
  it('runs only on apnacollege.in and only reads course data', () => {
    expect(src).toContain('apnacollege\\.in');
    expect(src).toContain("'/api/course/'+encodeURIComponent(id)+'?contents&path-player'");
    expect(src).toContain("credentials:'include'");
    expect(src).not.toMatch(/email|password|\.name\b/i);
    expect(src).not.toMatch(/XMLHttpRequest|sendBeacon|method:\s*'POST'/);
  });
  it('shows the progress card with copy feedback', () => {
    expect(src).toContain(`v:${BOOKMARK_VERSION}`);
    for (const s of ['Copied for StudyFlow ✓', 'Progress since your last copy on ', 'Saved as your starting point', 'more done', 'no new lectures', 'Copied ✓', 'Now paste it in StudyFlow.', 'press Cmd+C', 'Close', 'Copy again']) expect(src).toContain(s);
  });
});
