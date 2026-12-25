import { db, type SyncKind, table } from './db';
import { APNA_DEFAULTS_VERSION, type ImportPlan } from './engine/apna';
import { BACKUP_KINDS, exportBackupText, hasStudyData, parseBackup, rowsToWrite } from './engine/backup';
import { importCSV } from './engine/csv';
import { defaultSettings, defaultTracks } from './engine/defaults';
import { derive } from './engine/derive';
import type { Commitment, Dataset, Item, ItemKind, Log, Pin, RevisionStage, Settings, Topic, Track } from './engine/types';
import { today } from './engine/dates';

export const uid = () => crypto.randomUUID();

type Listener = () => void;
const listeners = new Set<Listener>();
export function onLocalChange(fn: Listener) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
function emit() {
  for (const fn of listeners) fn();
}

/** Write records and queue them for sync, in one transaction. */
export async function putRecords(kind: SyncKind, records: any[]) {
  if (!records.length) return;
  const now = Date.now();
  await db.transaction('rw', table(kind), db.outbox, async () => {
    for (const r of records) {
      r.updatedAt = Math.max(now, (r.updatedAt ?? 0) + 1);
      if (kind === 'planHistory') r.id = r.date;
      await table(kind).put(r);
      await db.outbox.put({ key: `${kind}:${r.id}`, kind, id: r.id, updatedAt: r.updatedAt });
    }
  });
  emit();
}

export async function loadDataset(): Promise<Dataset | null> {
  const [tracks, topics, items, logs, commitments, pins, settingsRows, planHistory] = await Promise.all([
    db.tracks.toArray(),
    db.topics.toArray(),
    db.items.toArray(),
    db.logs.toArray(),
    db.commitments.toArray(),
    db.pins.toArray(),
    db.settings.toArray(),
    db.planHistory.toArray(),
  ]);
  const settings = settingsRows.find((s) => s.id === 'settings');
  if (!settings) return null;
  return { tracks, topics, items, logs, commitments, pins, settings, planHistory: planHistory.filter((p) => !p.deleted) };
}

export async function ensureSeed() {
  const s = await db.settings.get('settings');
  if (s) return;
  const now = Date.now();
  // Seeds are written with updatedAt = 1 so any synced copy from another device wins.
  await db.transaction('rw', db.settings, db.tracks, async () => {
    if (!(await db.settings.get('settings'))) {
      await db.settings.put({ ...defaultSettings(now), updatedAt: 1 });
      for (const t of defaultTracks(now)) await db.tracks.put({ ...t, updatedAt: 1 });
    }
  });
}

// ---------- settings & tracks ----------
export async function saveSettings(patch: Partial<Settings>) {
  const cur = (await db.settings.get('settings'))!;
  await putRecords('settings', [{ ...cur, ...patch }]);
}

export async function saveTrack(id: string, patch: Partial<Track>) {
  const cur = await db.tracks.get(id);
  if (cur) await putRecords('tracks', [{ ...cur, ...patch }]);
}

export async function saveWeights(weights: Record<string, number>) {
  const tracks = await db.tracks.bulkGet(Object.keys(weights));
  await putRecords(
    'tracks',
    tracks.filter(Boolean).map((t) => ({ ...t!, weight: weights[t!.id] })),
  );
}

// ---------- course content ----------
async function maxOrder(trackId: string) {
  const items = await db.items.where('trackId').equals(trackId).toArray();
  return items.filter((i) => !i.deleted).reduce((m, i) => Math.max(m, i.order), 0);
}

export async function addTopicWithItems(input: {
  trackId: string;
  module: string;
  title: string;
  count: number;
  duration: number;
  kind: ItemKind;
  problemsTarget: number;
  itemTitles?: string[];
}) {
  const topics = await db.topics.toArray();
  const topic: Topic = {
    id: uid(),
    trackId: input.trackId,
    module: input.module.trim(),
    title: input.title.trim(),
    order: topics.reduce((m, t) => Math.max(m, t.order), 0) + 1,
    problemsTarget: input.problemsTarget,
    updatedAt: 0,
  };
  let order = await maxOrder(input.trackId);
  const items: Item[] = [];
  for (let i = 0; i < input.count; i++) {
    const label = input.kind === 'problem' ? 'Problem' : input.kind === 'task' ? 'Task' : 'Lecture';
    items.push({
      id: uid(),
      trackId: input.trackId,
      topicId: topic.id,
      kind: input.kind,
      title: input.itemTitles?.[i]?.trim() || (input.count === 1 ? topic.title : `${topic.title} · ${label} ${i + 1}`),
      order: ++order,
      durationMin: input.duration,
      updatedAt: 0,
    });
  }
  await putRecords('topics', [topic]);
  await putRecords('items', items);
}

export async function updateTopic(id: string, patch: Partial<Topic>) {
  const cur = await db.topics.get(id);
  if (cur) await putRecords('topics', [{ ...cur, ...patch }]);
}

export async function deleteTopic(id: string) {
  const cur = await db.topics.get(id);
  if (!cur) return;
  const items = await db.items.where('topicId').equals(id).toArray();
  await putRecords('items', items.map((i) => ({ ...i, deleted: true })));
  await putRecords('topics', [{ ...cur, deleted: true }]);
}

export async function updateItem(id: string, patch: Partial<Item>) {
  const cur = await db.items.get(id);
  if (cur) await putRecords('items', [{ ...cur, ...patch }]);
}

export async function deleteItem(id: string) {
  await updateItem(id, { deleted: true });
}

export async function importCourseCSV(text: string) {
  const [tracks, topics, items] = await Promise.all([db.tracks.toArray(), db.topics.toArray(), db.items.toArray()]);
  const maxOrders = new Map<string, number>();
  for (const it of items) if (!it.deleted) maxOrders.set(it.trackId, Math.max(maxOrders.get(it.trackId) ?? 0, it.order));
  const res = importCSV(text, tracks.filter((t) => !t.deleted), topics, maxOrders, uid, 0);
  await putRecords('topics', res.topics);
  await putRecords('items', res.items);
  return res;
}

// ---------- logging ----------
function newLog(partial: Omit<Log, 'id' | 'createdAt' | 'updatedAt'>): Log {
  return { id: uid(), createdAt: Date.now(), updatedAt: 0, ...partial };
}

export async function addLogs(logs: Omit<Log, 'id' | 'createdAt' | 'updatedAt'>[]): Promise<string[]> {
  const full = logs.map(newLog);
  await putRecords('logs', full);
  return full.map((l) => l.id);
}

export async function undoLogs(ids: string[]) {
  const rows = (await db.logs.bulkGet(ids)).filter(Boolean) as Log[];
  await putRecords('logs', rows.map((r) => ({ ...r, deleted: true })));
}

/** Bring back logs removed earlier (undo of an import that un-ticked lectures). */
export async function restoreLogs(ids: string[]) {
  const rows = (await db.logs.bulkGet(ids)).filter(Boolean) as Log[];
  await putRecords('logs', rows.map((r) => ({ ...r, deleted: false })));
}

export async function undoLog(id: string) {
  const cur = await db.logs.get(id);
  if (cur) await putRecords('logs', [{ ...cur, deleted: true }]);
}

export async function logItemProgress(item: Item, progressMin: number, minutesSpent: number, date = today(), extra: Partial<Log> = {}) {
  const ds = await loadDataset();
  const st = ds && derive(ds).items.get(item.id);
  const remaining = st?.remaining ?? item.durationMin;
  const complete = progressMin >= remaining;
  const ids = await addLogs([
    {
      date,
      kind: 'item',
      trackId: item.trackId,
      itemId: item.id,
      topicId: item.topicId,
      progressMin: Math.min(progressMin, remaining),
      complete,
      minutesSpent,
      ...extra,
    },
  ]);
  return { complete, ids };
}

/** Complete the next `count` unfinished items of a track, in course order. */
export async function completeNextItems(trackId: string, count: number, minutesSpent: number | null, date = today()) {
  const ds = await loadDataset();
  if (!ds) return { pending: [], ids: [] };
  const d = derive(ds);
  const pending = (d.itemsByTrack.get(trackId) ?? []).filter((i) => !d.items.get(i.id)!.done).slice(0, count);
  const totalRemaining = pending.reduce((s, i) => s + d.items.get(i.id)!.remaining, 0) || 1;
  const logs = pending.map((it) => {
    const rem = d.items.get(it.id)!.remaining;
    return {
      date,
      kind: 'item' as const,
      trackId,
      itemId: it.id,
      topicId: it.topicId,
      progressMin: rem,
      complete: true,
      minutesSpent: minutesSpent == null ? rem : Math.round((minutesSpent * rem) / totalRemaining),
    };
  });
  const ids = await addLogs(logs);
  return { pending, ids };
}

/** Mark everything up to (and including) an item as already done before StudyFlow. */
export async function markDoneUpTo(item: Item) {
  const ds = await loadDataset();
  if (!ds) return 0;
  const d = derive(ds);
  const list = (d.itemsByTrack.get(item.trackId) ?? []).filter((i) => i.order <= item.order && !d.items.get(i.id)!.done);
  await addLogs(
    list.map((it) => ({
      date: today(),
      kind: 'item' as const,
      trackId: it.trackId,
      itemId: it.id,
      topicId: it.topicId,
      progressMin: d.items.get(it.id)!.remaining,
      complete: true,
      minutesSpent: 0,
      backfill: true,
    })),
  );
  return list.length;
}

/** A revision; a quick recap has no stage, so it doesn't move the topic's revision chain. */
export async function logRevision(topic: Topic, stage: RevisionStage | undefined, minutesSpent: number, understood?: number, date = today()) {
  return addLogs([{ date, kind: 'revision', trackId: topic.trackId, topicId: topic.id, stage, minutesSpent, understood }]);
}

export async function logImplement(topic: Topic, implemented: boolean, minutesSpent: number, understood?: number, date = today()) {
  return addLogs([{ date, kind: 'implement', trackId: topic.trackId, topicId: topic.id, implemented, minutesSpent, understood }]);
}

export async function logPractice(topic: Topic, attempted: number, solvedUnaided: number, minutesSpent: number, date = today()) {
  return addLogs([{ date, kind: 'practice', trackId: topic.trackId, topicId: topic.id, attempted, solvedUnaided, minutesSpent }]);
}

export async function logReflection(topic: Topic, fields: { understood?: number; difficulty?: number; notes?: string }, date = today()) {
  if (!fields.understood && !fields.difficulty && !fields.notes) return [];
  return addLogs([{ date, kind: 'reflection', trackId: topic.trackId, topicId: topic.id, minutesSpent: 0, ...fields }]);
}

// ---------- planning ----------
export async function pinTask(taskKey: string, date: string) {
  const existing = (await db.pins.where('taskKey').equals(taskKey).toArray()).filter((p) => !p.deleted);
  const pin: Pin = existing[0] ? { ...existing[0], date } : { id: uid(), taskKey, date, updatedAt: 0 };
  await putRecords('pins', [pin, ...existing.slice(1).map((p) => ({ ...p, deleted: true }))]);
}

export async function unpinTask(taskKey: string) {
  const existing = (await db.pins.where('taskKey').equals(taskKey).toArray()).filter((p) => !p.deleted);
  await putRecords('pins', existing.map((p) => ({ ...p, deleted: true })));
}

export async function addCommitment(c: Omit<Commitment, 'id' | 'updatedAt'>) {
  await putRecords('commitments', [{ ...c, id: uid(), updatedAt: 0 }]);
}

export async function removeCommitment(id: string) {
  const cur = await db.commitments.get(id);
  if (cur) await putRecords('commitments', [{ ...cur, deleted: true }]);
}

export async function toggleRestDate(date: string) {
  const s = (await db.settings.get('settings'))!;
  const restDates = s.restDates.includes(date) ? s.restDates.filter((d) => d !== date) : [...s.restDates, date].sort();
  await saveSettings({ restDates });
}

/** Replan from today: clear carried-over history and moved tasks. Your progress is untouched. */
export async function startFresh(todayDate: string) {
  const history = (await db.planHistory.toArray()).filter((h) => !h.deleted && h.date <= todayDate);
  await putRecords('planHistory', history.map((h) => ({ ...h, deleted: true })));
  const pins = (await db.pins.toArray()).filter((p) => !p.deleted);
  await putRecords('pins', pins.map((p) => ({ ...p, deleted: true })));
}

export async function recordPlanHistory(date: string, taskKeys: string[]) {
  const cur = await db.planHistory.get(date);
  if (cur && !cur.deleted) return;
  await putRecords('planHistory', [{ date, taskKeys, updatedAt: 0 }]);
}

// ---------- backup ----------
export async function exportBackup(): Promise<string> {
  const ds = await loadDataset();
  if (!ds) throw new Error('Nothing to back up yet.');
  return exportBackupText(ds);
}

/**
 * Merge a backup: a record replaces yours only if it is newer. If this app has no
 * study data yet (a fresh install, or a Safari "Add to Dock" app, which keeps its
 * own storage), the backup is restored as it is, settings and hours included.
 */
export async function importBackup(text: string): Promise<{ changed: number; restored: boolean }> {
  const b = parseBackup(text);
  const [items, logs] = await Promise.all([db.items.toArray(), db.logs.toArray()]);
  const restore = !hasStudyData(items, logs);
  let changed = 0;
  for (const kind of BACKUP_KINDS) {
    const local = new Map((await table(kind).toArray()).map((r: any) => [r.id ?? r.date, r]));
    const rows = rowsToWrite(local, b.rows[kind], restore);
    changed += rows.length;
    await putRecords(kind, rows.map((r) => ({ ...r })));
  }
  await ensureGsocGoal().catch(() => false);
  await ensureSyllabusFirst().catch(() => false);
  return { changed, restored: restore };
}

// ---------- Apna College import ----------
/**
 * Save an import. Returns an undo that puts everything back the way it was:
 * lectures it un-ticked are ticked again, new lectures and logs are removed,
 * and changed topics, lectures and settings get their old values.
 */
export async function applyApnaImport(plan: ImportPlan): Promise<() => Promise<void>> {
  const before = {
    topics: (await db.topics.bulkGet(plan.topics.map((t) => t.id))) as (Topic | undefined)[],
    items: (await db.items.bulkGet(plan.items.map((i) => i.id))) as (Item | undefined)[],
    settings: (await db.settings.get('settings'))!,
  };
  await putRecords('topics', plan.topics.map((t) => ({ ...t })));
  await putRecords('items', plan.items.map((i) => ({ ...i })));
  if (plan.undo.length) await undoLogs(plan.undo);
  const ids = await addLogs(plan.logs);
  await saveSettings({ apnaMapping: plan.mapping, apnaSince: plan.since, apnaLastImport: Date.now(), apnaDefaultsVersion: APNA_DEFAULTS_VERSION });
  return async () => {
    await undoLogs(ids);
    if (plan.undo.length) await restoreLogs(plan.undo);
    await putRecords('topics', plan.topics.map((t, k) => ({ ...(before.topics[k] ?? { ...t, deleted: true }) })));
    await putRecords('items', plan.items.map((i, k) => ({ ...(before.items[k] ?? { ...i, deleted: true }) })));
    const s = before.settings;
    await saveSettings({ apnaMapping: s.apnaMapping, apnaSince: s.apnaSince, apnaLastImport: s.apnaLastImport, apnaDefaultsVersion: s.apnaDefaultsVersion });
  };
}

// ---------- GSoC 2027 goal ----------
/**
 * Add the GSoC goal beside your courses, or update it to the newest task list.
 * Course progress, courses and your logs are untouched; the only logs added tick
 * off the setup tasks finished on 24 Dec (no study time is counted for them).
 */
export async function ensureGsocGoal(): Promise<boolean> {
  const ds = await loadDataset();
  if (!ds || !ds.settings.onboarded) return false;
  const { planGsocGoal } = await import('./engine/gsoc');
  const plan = planGsocGoal(ds, today());
  if (!plan) return false;
  await putRecords('tracks', [plan.track]);
  await putRecords('topics', plan.topics);
  await putRecords('items', [...plan.items, ...plan.retired]);
  await putRecords('logs', plan.logs);
  await saveSettings(plan.settings);
  return true;
}

/**
 * Java DSA runs "syllabus first" automatically (asked for on 25 Dec 2026): lectures
 * first with light revision, then the full revision. Turned on once here, so it
 * needs no button; the switch in Courses is only to turn it off later.
 */
export async function ensureSyllabusFirst(): Promise<boolean> {
  const s = await db.settings.get('settings');
  if (!s || s.syllabusFirstAuto) return false;
  const java = await db.tracks.get('java-dsa');
  if (java && !java.deleted && !java.syllabusFirst) await saveTrack('java-dsa', { syllabusFirst: true });
  await saveSettings({ syllabusFirstSet: true, syllabusFirstAuto: true });
  return true;
}

/** Undo the extra daily time the GSoC goal added (the goal stays). */
export async function keepOldGsocHours() {
  const s = (await db.settings.get('settings'))!;
  await saveSettings({ weekdayMinutes: s.gsocPrevWeekdayMinutes ?? s.weekdayMinutes, gsocPrevWeekdayMinutes: undefined, gsocNoticeSeen: true });
}

export async function dismissGsocNotice() {
  await saveSettings({ gsocNoticeSeen: true });
}
