import { describe, expect, it } from 'vitest';
import { followUp, nextRevision } from '../revisions';

const base = { backfilled: false, weak: false, light: false };

describe('revision chain', () => {
  it('runs day 0 / 1 / 7 / 30, each counted from when the previous one was actually done', () => {
    expect(nextRevision({ ...base, finishedOn: '2027-01-01', done: {} })).toEqual({ stage: 'D0', due: '2027-01-01' });
    expect(nextRevision({ ...base, finishedOn: '2027-01-01', done: { D0: '2027-01-01' } })).toEqual({ stage: 'D1', due: '2027-01-02' });
    // next-day review done 3 days late: the 7-day review moves with it
    expect(nextRevision({ ...base, finishedOn: '2027-01-01', done: { D0: '2027-01-01', D1: '2027-01-05' } })).toEqual({ stage: 'D7', due: '2027-01-11' });
    expect(nextRevision({ ...base, finishedOn: '2027-01-01', done: { D0: '2027-01-01', D1: '2027-01-02', D7: '2027-01-08' } })).toEqual({ stage: 'D30', due: '2027-01-31' });
    expect(nextRevision({ ...base, finishedOn: '2027-01-01', done: { D0: '2027-01-01', D1: '2027-01-02', D7: '2027-01-08', D30: '2027-01-31' } })).toBeUndefined();
  });

  it('brings topics rated 1-2/5 back sooner (0 / 1 / 4 / 14)', () => {
    const weak = { ...base, weak: true, finishedOn: '2027-01-01' };
    expect(nextRevision({ ...weak, done: { D0: '2027-01-01', D1: '2027-01-02' } })).toEqual({ stage: 'D7', due: '2027-01-05' });
    expect(nextRevision({ ...weak, done: { D0: '2027-01-01', D1: '2027-01-02', D7: '2027-01-05' } })).toEqual({ stage: 'D30', due: '2027-01-15' });
  });

  it('starts topics done before StudyFlow at the 7-day review', () => {
    expect(nextRevision({ ...base, backfilled: true, finishedOn: '2026-12-17', done: {} })).toEqual({ stage: 'D7', due: '2026-12-17' });
  });

  it('light revision (syllabus first): one 7-day review a week after the topic, no same-day or next-day review', () => {
    expect(nextRevision({ ...base, light: true, finishedOn: '2027-01-01', done: {} })).toEqual({ stage: 'D7', due: '2027-01-08' });
    expect(nextRevision({ ...base, light: true, weak: true, finishedOn: '2027-01-01', done: {} })).toEqual({ stage: 'D7', due: '2027-01-05' });
    expect(followUp('D0', '2027-01-01', false, true)).toEqual({ stage: 'D7', due: '2027-01-08' });
    expect(followUp('D7', '2027-01-08', false, true)).toEqual({ stage: 'D30', due: '2027-01-31' });
  });

  it('has no revisions for a topic that is not finished', () => {
    expect(nextRevision({ ...base, done: {} })).toBeUndefined();
  });
});
