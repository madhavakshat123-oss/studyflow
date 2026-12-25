import type { Settings, Track } from './types';

// The four courses with the starting allocation you chose. No lectures are
// created here: lecture lists come only from you (manual entry or CSV).
export function defaultTracks(now: number): Track[] {
  return [
    {
      id: 'java-dsa',
      name: 'Java DSA',
      short: 'Java DSA',
      color: '#338ced',
      weight: 40,
      minWeeklyMin: 120,
      priority: 1,
      targetDate: null,
      active: true,
      mastery: { implement: true, practice: true },
      syllabusFirst: true,
      updatedAt: now,
    },
    {
      id: 'dsa-practice',
      name: 'DSA Problem Solving',
      short: 'Problem Solving',
      color: '#e76624',
      weight: 30,
      minWeeklyMin: 90,
      priority: 2,
      targetDate: null,
      active: true,
      mastery: { implement: false, practice: false },
      updatedAt: now,
    },
    {
      id: 'aptitude',
      name: 'English Aptitude',
      short: 'Aptitude',
      color: '#00a888',
      weight: 15,
      minWeeklyMin: 60,
      priority: 3,
      targetDate: null,
      active: true,
      mastery: { implement: false, practice: false },
      updatedAt: now,
    },
    {
      id: 'web-dev',
      name: 'Full Stack Web Development',
      short: 'Web Dev',
      color: '#d28e05',
      weight: 15,
      minWeeklyMin: 60,
      priority: 4,
      targetDate: null,
      active: true,
      mastery: { implement: true, practice: false },
      updatedAt: now,
    },
  ];
}

export function defaultSettings(now: number): Settings {
  return {
    id: 'settings',
    updatedAt: now,
    // Placeholder hours until you set your own during setup.
    weekdayMinutes: [180, 120, 120, 120, 120, 120, 180],
    restDates: [],
    overloadTolerance: 0.1,
    revisionCap: 0.25,
    horizonDays: 14,
    revisionMinutes: { D0: 10, D1: 10, D7: 15, D30: 20 },
    implementMinutes: 25,
    practiceMinutes: 20,
    minChunkMin: 20,
    weekStartsOn: 1,
    studyStartTime: '19:00',
    reminderTime: '18:30',
    onboarded: false,
  };
}
