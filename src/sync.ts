import type { SupabaseClient, Session } from '@supabase/supabase-js';
import { db, getMeta, setMeta, SYNC_KINDS, type SyncKind, table } from './db';
import { onLocalChange } from './store';

/*
 * Offline-first sync with Supabase.
 * - Every local write lands in IndexedDB first and is queued in `outbox`.
 * - push(): sends queued records to `sf_push`, which keeps a record only if it
 *   is newer than the server copy (last write wins per record).
 * - pull(): fetches records changed since the last server revision and applies
 *   each one only if it is newer than the local copy.
 * Progress is derived from append-only logs, so the usual case (logging on
 * both devices) never conflicts. Only the publishable/anon key is used here;
 * Row Level Security limits every row to its owner.
 */

export interface SyncConfig {
  url: string;
  anonKey: string;
}

export type SyncStatus =
  | { state: 'off' }
  | { state: 'signed-out' }
  | { state: 'idle'; lastSync?: number; pending: number }
  | { state: 'syncing'; pending: number }
  | { state: 'offline'; pending: number }
  | { state: 'error'; message: string; pending: number };

let client: SupabaseClient | null = null;
let clientKey = '';
let status: SyncStatus = { state: 'off' };
const statusListeners = new Set<(s: SyncStatus) => void>();

export function onSyncStatus(fn: (s: SyncStatus) => void) {
  statusListeners.add(fn);
  fn(status);
  return () => statusListeners.delete(fn);
}
function setStatus(s: SyncStatus) {
  status = s;
  for (const fn of statusListeners) fn(s);
}

const envConfig = (): SyncConfig | null => {
  const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
  return url && anonKey ? { url, anonKey } : null;
};

export async function getConfig(): Promise<SyncConfig | null> {
  return (await getMeta<SyncConfig>('supabase')) ?? envConfig();
}

export async function saveConfig(cfg: SyncConfig | null) {
  if (cfg && /service_role|sb_secret_/i.test(cfg.anonKey + atobSafe(cfg.anonKey))) {
    throw new Error('That is a secret service-role key. Use the publishable (anon) key instead.');
  }
  await setMeta('supabase', cfg);
  client = null;
  await startSync();
}

function atobSafe(key: string) {
  try {
    const part = key.split('.')[1];
    return part ? atob(part.replace(/-/g, '+').replace(/_/g, '/')) : '';
  } catch {
    return '';
  }
}

export async function getClient(): Promise<SupabaseClient | null> {
  const cfg = await getConfig();
  if (!cfg) return null;
  const k = cfg.url + cfg.anonKey;
  if (!client || clientKey !== k) {
    // Loaded only when sync is configured, so the app starts fast offline.
    const { createClient } = await import('@supabase/supabase-js');
    client = createClient(cfg.url, cfg.anonKey, {
      auth: { persistSession: true, autoRefreshToken: true, storageKey: 'studyflow-auth' },
    });
    clientKey = k;
  }
  return client;
}

export async function getSession(): Promise<Session | null> {
  const c = await getClient();
  if (!c) return null;
  const { data } = await c.auth.getSession();
  return data.session;
}

export async function signUp(email: string, password: string) {
  const c = await getClient();
  if (!c) throw new Error('Add your Supabase URL and key first.');
  const { data, error } = await c.auth.signUp({ email, password });
  if (error) throw error;
  if (data.session) await syncNow();
  return !!data.session;
}

export async function signIn(email: string, password: string) {
  const c = await getClient();
  if (!c) throw new Error('Add your Supabase URL and key first.');
  const { error } = await c.auth.signInWithPassword({ email, password });
  if (error) throw error;
  await syncNow();
}

export async function signOut() {
  const c = await getClient();
  await c?.auth.signOut();
  await setMeta('lastRev', 0);
  setStatus({ state: 'signed-out' });
}

async function pendingCount() {
  return db.outbox.count();
}

async function push(c: SupabaseClient) {
  const entries = await db.outbox.toArray();
  for (let i = 0; i < entries.length; i += 400) {
    const batch = entries.slice(i, i + 400);
    const records = [];
    for (const e of batch) {
      const data = await table(e.kind).get(e.id);
      if (!data) continue;
      records.push({ kind: e.kind, id: e.id, data, updated_at: data.updatedAt ?? 0, deleted: !!data.deleted });
    }
    if (records.length) {
      const { error } = await c.rpc('sf_push', { records });
      if (error) throw error;
    }
    // Remove only entries not rewritten while we were pushing.
    await db.transaction('rw', db.outbox, async () => {
      for (const e of batch) {
        const cur = await db.outbox.get(e.key);
        if (cur && cur.updatedAt === e.updatedAt) await db.outbox.delete(e.key);
      }
    });
  }
}

async function pull(c: SupabaseClient) {
  let lastRev = (await getMeta<number>('lastRev')) ?? 0;
  let applied = 0;
  for (let guard = 0; guard < 100; guard++) {
    const { data, error } = await c
      .from('sf_records')
      .select('kind,id,data,updated_at,deleted,rev')
      .gt('rev', lastRev)
      .order('rev', { ascending: true })
      .limit(1000);
    if (error) throw error;
    if (!data?.length) break;
    await db.transaction('rw', [...SYNC_KINDS.map((k) => table(k)), db.outbox, db.meta], async () => {
      for (const row of data as { kind: SyncKind; id: string; data: any; updated_at: number; deleted: boolean; rev: number }[]) {
        if (!SYNC_KINDS.includes(row.kind)) continue;
        const key = row.kind === 'planHistory' ? row.data?.date ?? row.id : row.id;
        const local = await table(row.kind).get(key);
        if (!local || (local.updatedAt ?? 0) < row.updated_at) {
          await table(row.kind).put({ ...row.data, deleted: row.deleted, updatedAt: row.updated_at });
          applied++;
        }
        lastRev = Math.max(lastRev, row.rev);
      }
      await db.meta.put({ key: 'lastRev', value: lastRev });
    });
    if (data.length < 1000) break;
  }
  return applied;
}

let running: Promise<void> | null = null;
let again = false;

export async function syncNow(): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    try {
      do {
        again = false;
        const c = await getClient();
        if (!c) {
          setStatus({ state: 'off' });
          return;
        }
        const session = (await c.auth.getSession()).data.session;
        if (!session) {
          setStatus({ state: 'signed-out' });
          return;
        }
        if (!navigator.onLine) {
          setStatus({ state: 'offline', pending: await pendingCount() });
          return;
        }
        setStatus({ state: 'syncing', pending: await pendingCount() });
        await push(c);
        await pull(c);
        const lastSync = Date.now();
        await setMeta('lastSync', lastSync);
        setStatus({ state: 'idle', lastSync, pending: await pendingCount() });
      } while (again);
    } catch (e: any) {
      setStatus({ state: 'error', message: e?.message ?? String(e), pending: await pendingCount() });
    } finally {
      running = null;
    }
  })();
  return running;
}

let started = false;
let timer: ReturnType<typeof setTimeout> | null = null;

export async function startSync() {
  const c = await getClient();
  if (!c) {
    setStatus({ state: 'off' });
    return;
  }
  if (!started) {
    started = true;
    onLocalChange(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void syncNow(), 1500);
    });
    window.addEventListener('online', () => void syncNow());
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void syncNow();
    });
    setInterval(() => {
      if (document.visibilityState === 'visible') void syncNow();
    }, 60_000);
  }
  c.auth.onAuthStateChange((_e, session) => {
    if (!session) setStatus({ state: 'signed-out' });
  });
  await syncNow();
}

// ---------- widget feed ----------
function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function getWidgetToken(rotate = false): Promise<string | null> {
  const c = await getClient();
  if (!c || !(await getSession())) return null;
  let token = await getMeta<string>('widgetToken');
  if (!token || rotate) {
    token = randomToken();
    const user_id = (await getSession())!.user.id;
    const { error } = await c.from('sf_widget').upsert({ user_id, token, payload: {}, updated_at: new Date().toISOString() });
    if (error) throw error;
    await setMeta('widgetToken', token);
  }
  return token;
}

let lastPayload = '';
export async function publishWidget(payload: unknown) {
  const json = JSON.stringify(payload);
  if (json === lastPayload) return;
  const c = await getClient();
  const session = c && navigator.onLine ? await getSession() : null;
  if (!c || !session) return;
  const token = await getMeta<string>('widgetToken');
  if (!token) return;
  const { error } = await c.from('sf_widget').upsert({ user_id: session.user.id, token, payload, updated_at: new Date().toISOString() });
  if (!error) lastPayload = json;
}
