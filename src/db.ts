import Dexie, { type Table } from 'dexie';
import type { Commitment, Item, Log, Pin, PlanHistory, Settings, Topic, Track } from './engine/types';

export type SyncKind = 'tracks' | 'topics' | 'items' | 'logs' | 'commitments' | 'pins' | 'settings' | 'planHistory';
export const SYNC_KINDS: SyncKind[] = ['tracks', 'topics', 'items', 'logs', 'commitments', 'pins', 'settings', 'planHistory'];

export interface OutboxEntry {
  key: string; // `${kind}:${id}`
  kind: SyncKind;
  id: string;
  updatedAt: number;
}

export interface MetaEntry {
  key: string;
  value: unknown;
}

class StudyFlowDB extends Dexie {
  tracks!: Table<Track, string>;
  topics!: Table<Topic, string>;
  items!: Table<Item, string>;
  logs!: Table<Log, string>;
  commitments!: Table<Commitment, string>;
  pins!: Table<Pin, string>;
  settings!: Table<Settings, string>;
  planHistory!: Table<PlanHistory, string>;
  outbox!: Table<OutboxEntry, string>;
  meta!: Table<MetaEntry, string>;

  constructor() {
    super('studyflow');
    this.version(1).stores({
      tracks: 'id',
      topics: 'id, trackId',
      items: 'id, trackId, topicId',
      logs: 'id, date, trackId',
      commitments: 'id, date',
      pins: 'id, taskKey',
      settings: 'id',
      planHistory: 'date',
      outbox: 'key',
      meta: 'key',
    });
  }
}

export const db = new StudyFlowDB();

export function table(kind: SyncKind): Table<any, string> {
  return db[kind] as Table<any, string>;
}

export async function getMeta<T>(key: string): Promise<T | undefined> {
  return (await db.meta.get(key))?.value as T | undefined;
}

export async function setMeta(key: string, value: unknown) {
  await db.meta.put({ key, value });
}
