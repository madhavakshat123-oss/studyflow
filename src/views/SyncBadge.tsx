import { useEffect, useState } from 'react';
import { onSyncStatus, type SyncStatus } from '../sync';
import { Icon } from '../ui/components';

export function useSyncStatus() {
  const [s, setS] = useState<SyncStatus>({ state: 'off' });
  useEffect(() => {
    const off = onSyncStatus(setS);
    return () => void off();
  }, []);
  return s;
}

export function syncLabel(s: SyncStatus): { text: string; color: string } {
  switch (s.state) {
    case 'off':
      return { text: 'On this device', color: 'var(--text-3)' };
    case 'signed-out':
      return { text: 'Sync: signed out', color: 'var(--warn)' };
    case 'syncing':
      return { text: 'Syncing…', color: 'var(--accent)' };
    case 'offline':
      return { text: s.pending ? `Offline · ${s.pending} to sync` : 'Offline', color: 'var(--warn)' };
    case 'error':
      return { text: 'Sync error', color: 'var(--bad)' };
    default:
      return { text: s.pending ? `${s.pending} waiting` : 'Synced', color: 'var(--good)' };
  }
}

export function SyncBadge({ onClick }: { onClick?: () => void }) {
  const s = useSyncStatus();
  const { text, color } = syncLabel(s);
  return (
    <button className="chip" style={{ border: 0, gap: 6 }} onClick={onClick} title={s.state === 'error' ? s.message : text}>
      <span style={{ color }}>
        <Icon name="cloud" size={15} />
      </span>
      {text}
    </button>
  );
}
