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
