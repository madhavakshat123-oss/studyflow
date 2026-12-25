import { importBackup } from '../store';
import { Icon, useToast } from '../ui/components';

/** "Import a backup" file button, used in Settings, Today and onboarding. */
export function ImportBackupButton({ label = 'Import', primary }: { label?: string; primary?: boolean }) {
  const toast = useToast();
  return (
    <label className={`btn sm${primary ? ' primary' : ''}`}>
      <Icon name="upload" size={15} /> {label}
      <input
        type="file"
        accept="application/json,.json"
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          try {
            const r = await importBackup(await f.text());
            toast(r.restored ? `Backup restored: ${r.changed} records` : `Backup merged: ${r.changed} record${r.changed === 1 ? '' : 's'} updated, nothing duplicated`);
          } catch (err: any) {
            toast(err?.message ?? 'Could not read that file');
          }
        }}
      />
    </label>
  );
}
