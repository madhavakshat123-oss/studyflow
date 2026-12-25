import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../db';
import { parseSnapshot, planImport } from '../engine/apna';
import { exportBackupText } from '../engine/backup';
import { derive } from '../engine/derive';
import { allCourses, emptyDataset, importText, log, snapshotText } from '../engine/__tests__/fixtures';
import { applyApnaImport, ensureSeed, importBackup, loadDataset, uid } from '../store';

// Made-up data only.
beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

function oldBackup() {
  let ds = emptyDataset({ gsoc: true });
  ds = importText(ds, snapshotText('2026-12-17', allCourses({ doneThrough: 9 }, 2, 2)), '2026-12-17').ds;
  ds.settings = { ...ds.settings, weekdayMinutes: [405, 345, 345, 345, 345, 345, 405], replanV1: true, syllabusFirstAuto: true };
  const raw = JSON.parse(exportBackupText(ds));
  raw.data.planHistory = [{ date: '2026-12-20', taskKeys: ['item:a'] }]; // older files had no ids here
  return { ds, text: JSON.stringify(raw) };
}

describe('backup import (IndexedDB)', () => {
  it('restores a backup into a fresh app (defaults and onboarding don’t win), and re-importing changes nothing', async () => {
    await ensureSeed(); // a fresh install with default hours
    const { ds, text } = oldBackup();
    const r1 = await importBackup(text);
    expect(r1.restored).toBe(true);
    const after = (await loadDataset())!;
    expect(after.settings.weekdayMinutes).toEqual([405, 345, 345, 345, 345, 345, 405]);
    expect(after.settings.onboarded).toBe(true);
    expect(after.items.filter((i) => !i.deleted)).toHaveLength(ds.items.length);
    expect(after.logs).toHaveLength(ds.logs.length);
    const r2 = await importBackup(text);
    expect(r2.restored).toBe(false);
    expect(r2.changed).toBe(0);
    expect((await loadDataset())!.logs).toHaveLength(ds.logs.length);
  });

  it('merges into an app with data: only newer records replace yours', async () => {
    const { text } = oldBackup();
    await importBackup(text);
    const s = (await db.settings.get('settings'))!;
    await db.settings.put({ ...s, weekdayMinutes: [0, 60, 60, 60, 60, 60, 0], updatedAt: s.updatedAt + 1000 });
    await importBackup(text);
    expect((await db.settings.get('settings'))!.weekdayMinutes).toEqual([0, 60, 60, 60, 60, 60, 0]);
  });
});

describe('Apna import undo (IndexedDB)', () => {
  it('undo brings back a lecture the import un-ticked, and removes what it added', async () => {
    const { text } = oldBackup();
    await importBackup(text);
    // tick Topic 4 · Lecture 1 in StudyFlow (not done on Apna)
    let ds = (await loadDataset())!;
    const it = ds.items.find((i) => i.title === 'Topic 4 · Lecture 1')!;
    ds = log(ds, { date: '2026-12-20', kind: 'item', trackId: 'java-dsa', itemId: it.id, topicId: it.topicId, progressMin: 20, complete: true, minutesSpent: 20 });
    await db.logs.put(ds.logs.at(-1)!);
    ds = (await loadDataset())!;
    expect(derive(ds).items.get(it.id)!.done).toBe(true);
    const logsBefore = ds.logs.filter((l) => !l.deleted).length;

    const snap = parseSnapshot(snapshotText('2026-12-21', allCourses({ doneThrough: 9, done: { 'Topic 3 · Lecture 1': '2026-12-20' } }, 2, 2)));
    const plan = planImport(ds, derive(ds), snap, ds.settings.apnaMapping ?? {}, '2026-12-21', uid);
    expect(plan.undo.length).toBeGreaterThan(0);
    const undo = await applyApnaImport(plan);
    expect(derive((await loadDataset())!).items.get(it.id)!.done).toBe(false);

    await undo();
    const back = (await loadDataset())!;
    expect(derive(back).items.get(it.id)!.done).toBe(true);
    expect(back.logs.filter((l) => !l.deleted)).toHaveLength(logsBefore);
    expect(back.settings.apnaLastImport).toBe(ds.settings.apnaLastImport);
  });
});
