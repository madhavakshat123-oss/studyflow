import { describe, expect, it } from 'vitest';
import { exportBackupText, hasStudyData, parseBackup, rowsToWrite } from '../backup';
import { emptyDataset } from './fixtures';

describe('backup', () => {
  it('round-trips the export format', () => {
    const ds = emptyDataset({ gsoc: true });
    const text = exportBackupText(ds, new Date('2026-12-25T10:00:00Z'));
    expect(JSON.parse(text)).toMatchObject({ app: 'StudyFlow', version: 1, exportedAt: '2026-12-25T10:00:00.000Z' });
    const b = parseBackup(text);
    expect(b.rows.tracks).toHaveLength(5);
    expect(b.rows.settings[0].id).toBe('settings');
  });

  it('rejects files that are not StudyFlow backups', () => {
    expect(() => parseBackup('nope')).toThrow(/StudyFlow backup/);
    expect(() => parseBackup('{"app":"x"}')).toThrow(/StudyFlow backup/);
  });

  it('keeps plan history keyed by date even in older files without ids', () => {
    const b = parseBackup(JSON.stringify({ app: 'StudyFlow', version: 1, data: { planHistory: [{ date: '2026-12-20', taskKeys: ['a'] }] } }));
    expect(b.rows.planHistory[0].id).toBe('2026-12-20');
    expect(b.rows.logs).toEqual([]);
  });

  it('merges per record: the newer updatedAt wins; nothing is duplicated', () => {
    const local = new Map([['a', { id: 'a', updatedAt: 5, v: 'local' }], ['b', { id: 'b', updatedAt: 9, v: 'local' }]]);
    const incoming = [{ id: 'a', updatedAt: 7, v: 'file' }, { id: 'b', updatedAt: 3, v: 'file' }, { id: 'c', updatedAt: 1, v: 'file' }, { id: 'c', updatedAt: 2, v: 'file2' }];
    expect(rowsToWrite(local, incoming, false)).toEqual([{ id: 'a', updatedAt: 7, v: 'file' }, { id: 'c', updatedAt: 2, v: 'file2' }]);
  });

  it('restores everything into an app that has no study data yet', () => {
    const local = new Map([['settings', { id: 'settings', updatedAt: 99 }]]);
    expect(rowsToWrite(local, [{ id: 'settings', updatedAt: 3 }], true)).toHaveLength(1);
    expect(hasStudyData([{ trackId: 'gsoc' }], [{ id: 'gsoc-done-gsoc-t02' }])).toBe(false);
    expect(hasStudyData([{ trackId: 'java-dsa' }], [])).toBe(true);
  });
});
