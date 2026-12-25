import { useSyncExternalStore } from 'react';

/*
 * App updates.
 *
 * Every build writes its id (short git SHA · build time IST) into the code and
 * into version.json next to index.html. The app compares the two on open, every
 * 30 minutes and whenever it comes back into view. version.json is fetched past
 * every cache, so a new deploy is noticed even when the service worker hasn't
 * looked yet (Safari "Add to Dock" apps check rarely).
 *
 * Update now: registration.update() -> skip waiting -> reload. If no service
 * worker is ready with the new version, the old caches and worker are cleared
 * and the page is reloaded past the cache, so the new version always loads.
 */

export const BUILD: string = __BUILD__;

export type UpdateStatus = 'current' | 'checking' | 'ready' | 'offline' | 'updating';
let status: UpdateStatus = 'current';
let latest: string | null = null;
let lastCheck = 0;
let reg: ServiceWorkerRegistration | undefined;
const listeners = new Set<() => void>();

function set(s: UpdateStatus) {
  status = s;
  for (const fn of listeners) fn();
}

export function useUpdateStatus() {
  const s = useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => status,
  );
  return { status: s, latest, lastCheck };
}

/** Is `remote` a different build from the one running? */
export function isNewBuild(remote: unknown, running = BUILD): boolean {
  return typeof remote === 'string' && remote.length > 0 && remote !== running;
}

async function fetchLatest(): Promise<string | null> {
  const r = await fetch(`./version.json?t=${Date.now()}`, { cache: 'no-store' });
  if (!r.ok) return null;
  const j = await r.json();
  return typeof j?.build === 'string' ? j.build : null;
}

export async function checkForUpdate(): Promise<UpdateStatus> {
  if (status === 'updating') return status;
  if (status !== 'ready') set('checking');
  try {
    await reg?.update();
  } catch {
    /* offline or no worker */
  }
  try {
    latest = await fetchLatest();
    lastCheck = Date.now();
    set(isNewBuild(latest) ? 'ready' : 'current');
  } catch {
    set(status === 'ready' ? 'ready' : 'offline');
  }
  return status;
}

export function startUpdates() {
  // Remove the one-off ?v= that a forced reload adds.
  const url = new URL(location.href);
  if (url.searchParams.has('v')) {
    url.searchParams.delete('v');
    history.replaceState(null, '', url.toString());
  }
  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker
      .register('./sw.js', { scope: './' })
      .then((r) => {
        reg = r;
      })
      .catch(() => {});
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController && status !== 'updating') set('ready');
    });
  }
  void checkForUpdate();
  setInterval(() => void checkForUpdate(), 30 * 60 * 1000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void checkForUpdate();
  });
}

function reloadPastCache() {
  const url = new URL(location.href);
  url.searchParams.set('v', Date.now().toString(36));
  location.replace(url.toString());
}

const waitFor = (p: Promise<unknown>, ms: number) => Promise.race([p.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), ms))]);

export async function updateNow(): Promise<void> {
  set('updating');
  let online = true;
  try {
    await fetchLatest();
  } catch {
    online = false;
  }
  if (!online) {
    location.reload(); // offline: reload from the app's own cache
    return;
  }
  try {
    reg = reg ?? (await navigator.serviceWorker?.getRegistration());
    await reg?.update();
    const sw = reg?.waiting ?? reg?.installing;
    if (sw) {
      const switched = new Promise<void>((res) => navigator.serviceWorker.addEventListener('controllerchange', () => res(), { once: true }));
      sw.postMessage({ type: 'SKIP_WAITING' });
      if (await waitFor(switched, 8000)) return reloadPastCache();
    }
  } catch {
    /* fall through to the forced reload */
  }
  // No worker ready with the new version: clear the old one and load past the cache.
  try {
    for (const k of await caches.keys()) await caches.delete(k);
  } catch {
    /* no caches */
  }
  try {
    for (const r of (await navigator.serviceWorker?.getRegistrations()) ?? []) await r.unregister();
  } catch {
    /* no workers */
  }
  reloadPastCache();
}
