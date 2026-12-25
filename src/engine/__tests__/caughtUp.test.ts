import { describe, expect, it } from 'vitest';
import { derive } from '../derive';
import { defaultSettings, defaultTracks } from '../defaults';
import { planImport, type ApnaSnapshot } from '../apna';
import type { Dataset } from '../types';

// Synthetic fixture only: no real course data.
const T0 = '2026-12-25';
let n = 0;
const id = () => `z${++n}`;
const unit = (uid: string, title: string, completed: boolean) => ({ id: uid, title, type: 'ivideo', durationSec: 600, completed, activeSec: completed ? 600 : 0, latestAt: completed ? Date.parse('2026-12-24T10:00:00Z') / 1000 : 0 });

function ds(): Dataset {
  const settings = { ...defaultSettings(1), onboarded: true, apnaSince: '2026-12-17' };
  return { tracks: defaultTracks(1), topics: [], items: [], logs: [], commitments: [], pins: [], settings, planHistory: [] };
}

describe('import continues a syllabus-first course from your furthest finished lecture', () => {
  const snap: ApnaSnapshot = {
    at: Date.parse('2026-12-25T06:00:00Z'),
    courses: [
      {
        id: 'sigmax',
        title: 'SigmaX',
        sections: [
          { id: 's1', title: 'Recursion', units: [unit('a', 'Intro', true), unit('b', 'Print sum of N natural numbers', false), unit('c', 'Factorial', true)] },
          { id: 's2', title: 'Divide & Conquer', units: [unit('d', 'Merge Sort', true), unit('e', 'Quick Sort', false), unit('f', 'Quick Sort Code', false)] },
          { id: 'p', title: 'Practice Session Recordings', units: [unit('ps', 'Practice Session 1 (Recording)', false)] },
        ],
      },
    ],
  };
  const mapping = { 'sigmax:s1': 'java-dsa', 'sigmax:s2': 'java-dsa', 'sigmax:p': 'java-dsa' };

  it('counts skipped lectures before the furthest finished one as done, and nothing after it', () => {
    const data = ds();
    const r = planImport(data, derive(data), snap, mapping, T0, id);
    const byTitle = (t: string) => r.items.find((i) => i.title === t)!.id;
    const doneIds = new Set(r.logs.filter((l) => l.complete).map((l) => l.itemId));
    expect(doneIds.has(byTitle('Print sum of N natural numbers'))).toBe(true); // skipped, before Merge Sort
    expect(doneIds.has(byTitle('Quick Sort'))).toBe(false); // where you continue
    expect(doneIds.has(byTitle('Quick Sort Code'))).toBe(false);
    expect(doneIds.has(byTitle('Practice Session 1 (Recording)'))).toBe(false); // extra sessions aren't syllabus
    const gap = r.logs.find((l) => l.itemId === byTitle('Print sum of N natural numbers'))!;
    expect(gap).toMatchObject({ backfill: true, minutesSpent: 0, notes: 'Before your latest lecture' });
    expect(r.perTrack['java-dsa'].caughtUp).toBe(1);
  });

  it('does nothing extra for courses without syllabus first', () => {
    const data = ds();
    data.tracks = data.tracks.map((t) => ({ ...t, syllabusFirst: false }));
    const r = planImport(data, derive(data), snap, mapping, T0, id);
    expect(r.perTrack['java-dsa'].caughtUp).toBeUndefined();
    expect(r.logs.filter((l) => l.complete)).toHaveLength(3);
  });
});

/** Apply an import to a dataset in memory, the way the app saves it. */
function apply(data: Dataset, r: ReturnType<typeof planImport>): Dataset {
  const upsert = <T extends { id: string }>(xs: T[], ys: T[]) => [...xs.filter((x) => !ys.some((y) => y.id === x.id)), ...ys];
  const undo = new Set(r.undo);
  return {
    ...data,
    topics: upsert(data.topics, r.topics),
    items: upsert(data.items, r.items),
    logs: [...data.logs.map((l) => (undo.has(l.id) ? { ...l, deleted: true } : l)), ...r.logs.map((l) => ({ ...l, id: id(), createdAt: n, updatedAt: n }))],
    settings: { ...data.settings, apnaMapping: r.mapping, apnaSince: r.since },
  };
}

describe('Apna College decides where you are in Java DSA', () => {
  const at = (day: string) => Date.parse(`${day}T10:00:00Z`) / 1000;
  const u = (uid: string, title: string, completed: boolean, latest = completed ? '2026-12-10' : '') => ({ id: uid, title, type: 'ivideo', durationSec: 600, completed, activeSec: completed ? 600 : 0, latestAt: latest ? at(latest) : 0 });
  const snapOf = (recursionLatest = '2026-12-10', mergeLatest = '2026-12-25'): ApnaSnapshot => ({
    at: at('2026-12-25'),
    courses: [
      {
        id: 'sigmax',
        title: 'SigmaX',
        sections: [
          { id: 'r', title: 'Recursion', units: [u('r1', 'Recursion Intro', true, recursionLatest), u('r2', 'Factorial', true)] },
          { id: 'dc', title: 'Divide & Conquer', units: [u('d1', 'Merge Sort Code', true, mergeLatest), u('d2', 'Quick Sort', false), u('d3', 'Quick Sort Code', false), u('d4', 'Worst Case in Quick Sort', false)] },
          { id: 'tc', title: 'Time & Space Complexity', units: [u('t1', 'Introduction', false), u('t2', 'What is Time Complexity?', false)] },
        ],
      },
    ],
  });
  const mapping = { 'sigmax:r': 'java-dsa', 'sigmax:dc': 'java-dsa', 'sigmax:tc': 'java-dsa' };

  it('un-ticks lectures StudyFlow has done but Apna College has not, so the plan continues at Quick Sort', async () => {
    let data = ds();
    data = apply(data, planImport(data, derive(data), snapOf(), mapping, T0, id));
    // Quick Sort lectures and one later lecture got ticked in StudyFlow (by hand, or by an old import).
    const byTitle = (t: string) => data.items.find((i) => i.title === t)!;
    for (const t of ['Quick Sort', 'Quick Sort Code', 'Worst Case in Quick Sort', 'Introduction']) {
      const it = byTitle(t);
      data.logs.push({ id: id(), createdAt: n, updatedAt: n, date: '2026-12-25', kind: 'item', trackId: 'java-dsa', itemId: it.id, topicId: it.topicId, complete: true, minutesSpent: 10 });
    }
    expect(derive(data).items.get(byTitle('Quick Sort').id)!.done).toBe(true);

    const r = planImport(data, derive(data), snapOf(), mapping, T0, id);
    expect(r.undo).toHaveLength(4);
    expect(r.perTrack['java-dsa'].undone).toBe(4);
    data = apply(data, r);
    const d = derive(data);
    for (const t of ['Quick Sort', 'Quick Sort Code', 'Worst Case in Quick Sort', 'Introduction']) expect(d.items.get(byTitle(t).id)!.done).toBe(false);
    expect(d.items.get(byTitle('Merge Sort Code').id)!.done).toBe(true);
    const { schedule } = await import('../scheduler');
    const first = schedule(data, d, T0, { horizonDays: 1 }).days[0].tasks.find((t) => t.trackId === 'java-dsa' && t.type === 'item');
    expect(first?.title).toBe('Quick Sort');
    // A second import changes nothing more.
    expect(planImport(data, d, snapOf(), mapping, T0, id).undo).toHaveLength(0);
  });

  it('leaves StudyFlow alone while nothing is finished on Apna College', () => {
    let data = ds();
    const empty: ApnaSnapshot = { at: at('2026-12-25'), courses: [{ id: 'sigmax', title: 'SigmaX', sections: [{ id: 'r', title: 'Recursion', units: [u('r1', 'Recursion Intro', false), u('r2', 'Factorial', false)] }] }] };
    data = apply(data, planImport(data, derive(data), empty, mapping, T0, id));
    const it = data.items.find((i) => i.title === 'Factorial')!;
    data.logs.push({ id: id(), createdAt: n, updatedAt: n, date: '2026-12-25', kind: 'item', trackId: 'java-dsa', itemId: it.id, topicId: it.topicId, complete: true, minutesSpent: 10 });
    expect(planImport(data, derive(data), empty, mapping, T0, id).undo).toHaveLength(0);
  });

  it('counts re-watching a finished topic as revising it, once', () => {
    let data = ds();
    data = apply(data, planImport(data, derive(data), snapOf(), mapping, T0, id));
    const recursion = data.topics.find((t) => t.title === 'Recursion')!;
    const before = derive(data).topics.get(recursion.id)!.next!;
    // You re-watch Recursion on 23 Dec, after StudyFlow started (17 Dec).
    const r = planImport(data, derive(data), snapOf('2026-12-23'), mapping, T0, id);
    const rev = r.logs.filter((l) => l.kind === 'revision');
    expect(rev).toEqual([expect.objectContaining({ date: '2026-12-23', topicId: recursion.id, stage: before.stage, minutesSpent: 0, notes: 'Re-watched on Apna College' })]);
    expect(r.perTrack['java-dsa'].revised).toBe(1);
    data = apply(data, r);
    expect(derive(data).topics.get(recursion.id)!.revisionsDone[before.stage]).toBe('2026-12-23');
    // Importing again doesn't count it twice; an unfinished topic you're watching isn't a revision.
    expect(planImport(data, derive(data), snapOf('2026-12-23'), mapping, T0, id).logs.filter((l) => l.kind === 'revision')).toHaveLength(0);
  });

  it('keeps the 30-day review for the final revision: a re-watch after the 7-day review counts as a quick extra review', () => {
    let data = ds();
    data = apply(data, planImport(data, derive(data), snapOf(), mapping, T0, id));
    const recursion = data.topics.find((t) => t.title === 'Recursion')!;
    data.logs.push({ id: id(), createdAt: n, updatedAt: n, date: '2026-12-21', kind: 'revision', trackId: 'java-dsa', topicId: recursion.id, stage: 'D7', minutesSpent: 15 });
    expect(derive(data).topics.get(recursion.id)!.next!.stage).toBe('D30');
    const r = planImport(data, derive(data), snapOf('2026-12-24'), mapping, T0, id);
    expect(r.logs.filter((l) => l.kind === 'revision')).toEqual([expect.objectContaining({ date: '2026-12-24', stage: 'D1' })]);
    data = apply(data, r);
    expect(derive(data).topics.get(recursion.id)!.next!.stage).toBe('D30'); // still waiting for the final revision
  });

  it('counts a re-watch even when it also finishes the last lecture of the topic', () => {
    let data = ds();
    const s1 = snapOf();
    s1.courses[0].sections[0].units[1] = u('r2', 'Factorial', false);
    data = apply(data, planImport(data, derive(data), s1, mapping, T0, id));
    // On 23 Dec you re-watch the intro and finish Factorial.
    const s2 = snapOf('2026-12-23');
    s2.courses[0].sections[0].units[1] = u('r2', 'Factorial', true, '2026-12-23');
    const r = planImport(data, derive(data), s2, mapping, T0, id);
    expect(r.logs.filter((l) => l.kind === 'revision')).toEqual([expect.objectContaining({ date: '2026-12-23' })]);
  });
});
