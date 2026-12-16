import 'fake-indexeddb/auto';
import { beforeAll, describe, expect, it, vi } from 'vitest';

// In-memory stand-in for Supabase that applies the same rules as supabase/schema.sql:
// last write wins by updated_at, and every change gets a new server rev.
const server = new Map<string, { kind: string; id: string; data: any; updated_at: number; deleted: boolean; rev: number }>();
let rev = 0;
function query(rows: any[]) {
  const chain: any = {
    select: () => chain,
    gt: (_c: string, v: number) => query(rows.filter((r) => r.rev > v)),
    order: () => query([...rows].sort((a, b) => a.rev - b.rev)),
    limit: (n: number) => query(rows.slice(0, n)),
    upsert: async () => ({ error: null }),
    then: (res: any) => res({ data: rows, error: null }),
  };
  return chain;
}
const fake = {
  auth: {
    getSession: async () => ({ data: { session: { user: { id: 'u1', email: 'me@example.com' } } } }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
  },
  rpc: async (_fn: string, { records }: { records: any[] }) => {
    for (const r of records) {
      const key = `${r.kind}:${r.id}`;
      const cur = server.get(key);
      if (!cur || cur.updated_at < r.updated_at) server.set(key, { ...r, rev: ++rev });
    }
    return { error: null };
  },
  from: () => query([...server.values()]),
};
vi.mock('@supabase/supabase-js', () => ({ createClient: () => fake }));

let online = true;
vi.stubGlobal('navigator', { get onLine() { return online; } });

const { db, setMeta, SYNC_KINDS, table } = await import('../db');
const store = await import('../store');
const sync = await import('../sync');

async function wipeDevice() {
  for (const k of SYNC_KINDS) await table(k).clear();
  await db.outbox.clear();
  await db.meta.delete('lastRev');
}

describe('offline-first sync', () => {
  beforeAll(async () => {
    await store.ensureSeed();
    await setMeta('supabase', { url: 'https://example.supabase.co', anonKey: 'x'.repeat(40) });
  });

  it('pushes local work and restores it on a fresh device', async () => {
    await store.saveSettings({ onboarded: true, weekdayMinutes: [0, 90, 90, 90, 90, 90, 240] });
    await store.addTopicWithItems({ trackId: 'java-dsa', module: 'Sorting', title: 'Merge Sort', count: 2, duration: 30, kind: 'lecture', problemsTarget: 2 });
    const items = await db.items.toArray();
    await store.logItemProgress(items[0], 30, 32, '2026-12-17');
    expect(await db.outbox.count()).toBeGreaterThan(0);
    await sync.syncNow();
    expect(await db.outbox.count()).toBe(0);
    expect([...server.values()].filter((r) => r.kind === 'items')).toHaveLength(2);

    const before = await store.loadDataset();
    await wipeDevice();
    expect(await db.items.count()).toBe(0);
    await store.ensureSeed(); // what a fresh device does on first launch
    expect((await db.settings.get('settings'))!.onboarded).toBe(false);
    await sync.syncNow();
    expect((await db.settings.get('settings'))!.onboarded).toBe(true);
    const after = await store.loadDataset();
    expect(after!.items.map((i) => i.id).sort()).toEqual(before!.items.map((i) => i.id).sort());
    expect(after!.logs).toHaveLength(1);
    expect(after!.settings.weekdayMinutes).toEqual(before!.settings.weekdayMinutes);
  });

  it('keeps the newer edit when two devices change the same record', async () => {
    const item = (await db.items.toArray())[0];
    // Another device saved a newer title to the server
    server.set(`items:${item.id}`, { kind: 'items', id: item.id, data: { ...item, title: 'From phone' }, updated_at: Date.now() + 60_000, deleted: false, rev: ++rev });
    // This device edits it with an older timestamp-equivalent (now)
    await store.updateItem(item.id, { title: 'From Mac' });
    await sync.syncNow();
    expect((await db.items.get(item.id))!.title).toBe('From phone');
    expect(server.get(`items:${item.id}`)!.data.title).toBe('From phone');
  });

  it('queues changes offline and sends them when back online', async () => {
    online = false;
    const item = (await db.items.toArray())[1];
    await store.logItemProgress(item, 10, 10, '2026-12-17');
    await sync.syncNow();
    expect(await db.outbox.count()).toBeGreaterThan(0);
    const logsOnServer = [...server.values()].filter((r) => r.kind === 'logs').length;
    online = true;
    await sync.syncNow();
    expect(await db.outbox.count()).toBe(0);
    expect([...server.values()].filter((r) => r.kind === 'logs').length).toBe(logsOnServer + 1);
  });

  it('deletes sync as soft deletes, so undo works everywhere', async () => {
    const log = (await db.logs.toArray())[0];
    await store.undoLogs([log.id]);
    await sync.syncNow();
    expect(server.get(`logs:${log.id}`)!.deleted).toBe(true);
    await wipeDevice();
    await store.ensureSeed();
    await sync.syncNow();
    expect((await db.logs.get(log.id))!.deleted).toBe(true);
  });

  it('refuses a service-role key', async () => {
    const fakeServiceJwt = `x.${btoa(JSON.stringify({ role: 'service_role' }))}.y`;
    await expect(sync.saveConfig({ url: 'https://example.supabase.co', anonKey: fakeServiceJwt })).rejects.toThrow(/service-role/);
    await expect(sync.saveConfig({ url: 'https://example.supabase.co', anonKey: 'sb_secret_abc123abc123abc123' })).rejects.toThrow(/service-role/);
  });
});
