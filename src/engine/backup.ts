import type { Dataset } from './types';

/*
 * Backup file: { app: 'StudyFlow', version: 1, exportedAt, data: Dataset }.
 * Importing merges record by record: an incoming record replaces the local one
 * only if it is newer (updatedAt). Into an app with no study data yet (a fresh
 * install, or a Safari "Add to Dock" app, which has its own storage) the backup
 * is restored as it is, so its settings and hours aren't lost to the defaults.
 */

export const BACKUP_KINDS = ['tracks', 'topics', 'items', 'logs', 'commitments', 'pins', 'settings', 'planHistory'] as const;
export type BackupKind = (typeof BACKUP_KINDS)[number];

export function exportBackupText(ds: Dataset, now = new Date()): string {
  return JSON.stringify({ app: 'StudyFlow', version: 1, exportedAt: now.toISOString(), data: ds }, null, 1);
}

export interface ParsedBackup {
  rows: Record<BackupKind, any[]>;
  exportedAt?: string;
}

export function parseBackup(text: string): ParsedBackup {
  let raw: any;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('This file isn’t a StudyFlow backup (it isn’t valid JSON).');
  }
  if (raw?.app !== 'StudyFlow' || !raw.data || typeof raw.data !== 'object') throw new Error('This file isn’t a StudyFlow backup.');
  const data = raw.data;
  const rows = {} as Record<BackupKind, any[]>;
  for (const kind of BACKUP_KINDS) {
    const v = kind === 'settings' ? (data.settings ? [data.settings] : []) : data[kind];
    rows[kind] = (Array.isArray(v) ? v : [])
      .filter((r: any) => r && typeof r === 'object')
      .map((r: any) => (kind === 'planHistory' ? { ...r, id: r.id ?? r.date } : r))
      .filter((r: any) => typeof r.id === 'string' && r.id.length > 0);
  }
  return { rows, exportedAt: typeof raw.exportedAt === 'string' ? raw.exportedAt : undefined };
}

/** Records with study content: lectures outside the GSoC goal, or logs other than its setup ticks. */
export function hasStudyData(items: { trackId: string; deleted?: boolean }[], logs: { id: string; deleted?: boolean }[]): boolean {
  return items.some((i) => !i.deleted && i.trackId !== 'gsoc') || logs.some((l) => !l.deleted && !l.id.startsWith('gsoc-done-'));
}

/** The incoming rows that should be written: new ones, and newer ones (or all of them when restoring). */
export function rowsToWrite<T extends { id: string; updatedAt?: number }>(local: Map<string, T>, incoming: T[], restore: boolean): T[] {
  const out = new Map<string, T>();
  for (const r of incoming) {
    const cur = local.get(r.id);
    const prev = out.get(r.id);
    if (prev && (prev.updatedAt ?? 0) >= (r.updatedAt ?? 0)) continue; // duplicate id inside the file
    if (!cur || restore || (r.updatedAt ?? 0) > (cur.updatedAt ?? 0)) out.set(r.id, r);
  }
  return [...out.values()];
}
