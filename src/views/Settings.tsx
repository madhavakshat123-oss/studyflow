import { useEffect, useState } from 'react';
import { fmtLong, fmtMinutes } from '../engine/dates';
import { REVISION_STAGES } from '../engine/types';
import { STAGE_LABEL } from '../engine/derive';
import { buildICS } from '../lib/ics';
import { scriptableScript } from '../lib/scriptable';
import { useApp } from '../state';
import { exportBackup, saveSettings, saveTrack, saveWeights, toggleRestDate } from '../store';
import { BUILD, checkForUpdate, updateNow, useUpdateStatus } from '../lib/updates';
import { ImportBackupButton } from './BackupImport';
import { getConfig, getSession, getWidgetToken, saveConfig, signIn, signOut, signUp, syncNow, type SyncConfig } from '../sync';
import { download, Icon, Segmented, Stepper, Switch, useToast } from '../ui/components';
import { syncLabel, useSyncStatus } from './SyncBadge';
import { setMeta, getMeta } from '../db';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function Settings() {
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">StudyFlow</div>
          <h1>Settings</h1>
        </div>
      </div>
      <div className="cols">
        <div>
          <Hours />
          <Allocation />
          <RestDays />
          <SchedulerDetails />
        </div>
        <div>
          <Sync />
          <Widget />
          <Reminders />
          <Backup />
          <Install />
        </div>
      </div>
    </div>
  );
}

function Section({ title, children, note }: { title: string; children: React.ReactNode; note?: React.ReactNode }) {
  return (
    <>
      <div className="section-title">
        <h2>{title}</h2>
      </div>
      <div className="card flush">{children}</div>
      {note && <p className="tiny faint" style={{ margin: '8px 6px 0' }}>{note}</p>}
    </>
  );
}

function Hours() {
  const { ds } = useApp();
  const mins = ds.settings.weekdayMinutes;
  const order = ds.settings.weekStartsOn === 1 ? [1, 2, 3, 4, 5, 6, 0] : [0, 1, 2, 3, 4, 5, 6];
  const week = mins.reduce((a, b) => a + b, 0);
  return (
    <Section title="Study time" note={`${fmtMinutes(week)} a week. Set a day to 0 to make it a weekly rest day.`}>
      {order.map((wd) => (
        <div className="setting-row" key={wd}>
          <span>{DAYS[wd]}</span>
          <Stepper
            value={mins[wd]}
            step={15}
            max={720}
            format={(v) => (v ? fmtMinutes(v) : 'Rest')}
            onChange={(v) => {
              const next = [...mins];
              next[wd] = v;
              void saveSettings({ weekdayMinutes: next });
            }}
          />
        </div>
      ))}
    </Section>
  );
}

function Allocation() {
  const { ds } = useApp();
  const all = ds.tracks.filter((t) => !t.deleted).sort((a, b) => a.priority - b.priority);
  const goals = all.filter((t) => t.goal && t.weight <= 0);
  const tracks = all.filter((t) => !goals.includes(t));
  const sum = tracks.filter((t) => t.active).reduce((s, t) => s + t.weight, 0);
  const balance = () => {
    const active = tracks.filter((t) => t.active);
    const total = active.reduce((s, t) => s + t.weight, 0) || 1;
    const w: Record<string, number> = {};
    let acc = 0;
    active.forEach((t, i) => {
      w[t.id] = i === active.length - 1 ? 100 - acc : Math.round((t.weight / total) * 100);
      acc += w[t.id];
    });
    void saveWeights(w);
  };
  return (
    <Section
      title="Course allocation"
      note={
        <>
          Shares of course time (revisions come first). Total {sum}%{sum !== 100 && <> · <button className="btn ghost sm" onClick={balance}>Scale to 100%</button></>}. The weekly minimum keeps every course moving even when another is behind.
        </>
      }
    >
      {tracks.map((t) => (
        <div key={t.id} style={{ padding: '12px 16px', borderTop: t.priority > 1 ? '1px solid var(--sep)' : undefined }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="dot" style={{ background: t.color }} />
            <span style={{ flex: 1, fontWeight: 600 }}>{t.name}</span>
            <span className="num" style={{ width: 44, textAlign: 'right', fontWeight: 650 }}>{t.weight}%</span>
            <Switch on={t.active} label={`${t.name} active`} onChange={(v) => void saveTrack(t.id, { active: v })} />
          </div>
          <input type="range" min={0} max={100} step={5} value={t.weight} disabled={!t.active} aria-label={`${t.name} share`} onChange={(e) => void saveTrack(t.id, { weight: Number(e.target.value) })} />
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }} className="small muted">
            <span>Weekly minimum</span>
            <Stepper value={t.minWeeklyMin} step={15} max={1200} format={fmtMinutes} onChange={(v) => void saveTrack(t.id, { minWeeklyMin: v })} />
          </div>
        </div>
      ))}
      {goals.map((t) => (
        <div key={t.id} style={{ padding: '12px 16px', borderTop: '1px solid var(--sep)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="dot" style={{ background: t.color }} />
            <span style={{ flex: 1, fontWeight: 600 }}>{t.name}</span>
            <Switch on={t.active} label={`${t.name} active`} onChange={(v) => void saveTrack(t.id, { active: v })} />
          </div>
          <div className="small muted" style={{ marginTop: 4 }}>
            Paced by its milestone dates (up to half a day), not by a share. Turn it off to pause the goal; its progress is kept.
          </div>
        </div>
      ))}
    </Section>
  );
}

function RestDays() {
  const { ds, todayDate } = useApp();
  const [date, setDate] = useState('');
  const upcoming = ds.settings.restDates.filter((x) => x >= todayDate);
  return (
    <Section title="Rest days" note="Rest days get nothing scheduled. Missed work is spread over later days, not piled onto the next one.">
      <div className="setting-row">
        <input className="input" type="date" min={todayDate} value={date} onChange={(e) => setDate(e.target.value)} style={{ maxWidth: 200 }} />
        <button className="btn sm" disabled={!date || ds.settings.restDates.includes(date)} onClick={() => { void toggleRestDate(date); setDate(''); }}>
          Add rest day
        </button>
      </div>
      {upcoming.map((x) => (
        <div className="setting-row" key={x}>
          <span>{fmtLong(x, todayDate)}</span>
          <button className="btn sm danger" onClick={() => void toggleRestDate(x)}>Remove</button>
        </div>
      ))}
    </Section>
  );
}

function SchedulerDetails() {
  const { ds } = useApp();
  const s = ds.settings;
  return (
    <Section title="Scheduler" note="Revisions follow day 0, 1, 7 and 30, each counted from when you actually did the previous one.">
      <div className="setting-row">
        <span>Allowed overload</span>
        <Stepper value={Math.round(s.overloadTolerance * 100)} step={5} max={30} format={(v) => `${v}%`} onChange={(v) => void saveSettings({ overloadTolerance: v / 100 })} />
      </div>
      <div className="setting-row">
        <span>Max revision share of a day</span>
        <Stepper value={Math.round(s.revisionCap * 100)} step={5} min={10} max={60} format={(v) => `${v}%`} onChange={(v) => void saveSettings({ revisionCap: v / 100 })} />
      </div>
      {REVISION_STAGES.map((st) => (
        <div className="setting-row" key={st}>
          <span>{STAGE_LABEL[st]} revision</span>
          <Stepper value={s.revisionMinutes[st]} step={5} min={5} max={120} format={fmtMinutes} onChange={(v) => void saveSettings({ revisionMinutes: { ...s.revisionMinutes, [st]: v } })} />
        </div>
      ))}
      <div className="setting-row">
        <span>"Implement it yourself" task</span>
        <Stepper value={s.implementMinutes} step={5} min={5} max={180} format={fmtMinutes} onChange={(v) => void saveSettings({ implementMinutes: v })} />
      </div>
      <div className="setting-row">
        <span>Time per practice problem</span>
        <Stepper value={s.practiceMinutes} step={5} min={5} max={120} format={fmtMinutes} onChange={(v) => void saveSettings({ practiceMinutes: v })} />
      </div>
      <div className="setting-row">
        <span>Shortest piece of a split lecture</span>
        <Stepper value={s.minChunkMin} step={5} min={10} max={60} format={fmtMinutes} onChange={(v) => void saveSettings({ minChunkMin: v })} />
      </div>
      <div className="setting-row">
        <span>Week starts on</span>
        <Segmented value={String(s.weekStartsOn) as '0' | '1'} options={[{ value: '1', label: 'Monday' }, { value: '0', label: 'Sunday' }]} onChange={(v) => void saveSettings({ weekStartsOn: Number(v) as 0 | 1 })} />
      </div>
    </Section>
  );
}

export function Sync() {
  const toast = useToast();
  const status = useSyncStatus();
  const [cfg, setCfg] = useState<SyncConfig>({ url: '', anonKey: '' });
  const [hasCfg, setHasCfg] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [user, setUser] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void (async () => {
      const c = await getConfig();
      if (c) {
        setCfg(c);
        setHasCfg(true);
      }
      setUser((await getSession())?.user.email ?? null);
    })();
  }, [status.state]);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e: any) {
      toast(e?.message ?? String(e));
    } finally {
      setBusy(false);
    }
  };
  const label = syncLabel(status);
  return (
    <Section
      title="Cloud sync"
      note="Sync uses your own free Supabase project. Run supabase/schema.sql there once. Only the publishable (anon) key goes here, never the service-role key. Everything works offline and syncs when you're back online."
    >
      <div className="setting-row">
        <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ color: label.color }}><Icon name="cloud" size={18} /></span>
          {label.text}
        </span>
        {user && (
          <button className="btn sm" disabled={busy} onClick={() => void run(syncNow)}>
            Sync now
          </button>
        )}
      </div>
      {status.state === 'error' && <div className="setting-row small" style={{ color: '#ff6961' }}>{status.message}</div>}
      {!hasCfg ? (
        <div style={{ padding: '4px 16px 16px', display: 'grid', gap: 10 }}>
          <input className="input" placeholder="Project URL (https://xxxx.supabase.co)" value={cfg.url} onChange={(e) => setCfg({ ...cfg, url: e.target.value.trim() })} />
          <input className="input" placeholder="Publishable / anon key" value={cfg.anonKey} onChange={(e) => setCfg({ ...cfg, anonKey: e.target.value.trim() })} />
          <button className="btn primary" disabled={!cfg.url.startsWith('https://') || cfg.anonKey.length < 20 || busy} onClick={() => void run(async () => { await saveConfig(cfg); setHasCfg(true); })}>
            Connect Supabase
          </button>
        </div>
      ) : !user ? (
        <div style={{ padding: '4px 16px 16px', display: 'grid', gap: 10 }}>
          <input className="input" type="email" autoComplete="email" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} />
          <input className="input" type="password" autoComplete="current-password" placeholder="Password (8+ characters)" value={password} onChange={(e) => setPassword(e.target.value)} />
          <div className="grid grid-2">
            <button className="btn primary" disabled={busy || !email || password.length < 8} onClick={() => void run(async () => { await signIn(email, password); toast('Signed in, syncing'); })}>
              Sign in
            </button>
            <button className="btn" disabled={busy || !email || password.length < 8} onClick={() => void run(async () => { const ok = await signUp(email, password); toast(ok ? 'Account created, syncing' : 'Check your email to confirm, then sign in here'); })}>
              Create account
            </button>
          </div>
          <button className="btn ghost sm" onClick={() => void run(async () => { await saveConfig(null); setHasCfg(false); setCfg({ url: '', anonKey: '' }); })}>
            Change Supabase project
          </button>
        </div>
      ) : (
        <div className="setting-row">
          <span className="small muted">Signed in as {user}</span>
          <button className="btn sm" onClick={() => void run(signOut)}>Sign out</button>
        </div>
      )}
    </Section>
  );
}

function Widget() {
  const toast = useToast();
  const status = useSyncStatus();
  const [script, setScript] = useState<string | null>(null);
  const signedIn = status.state === 'idle' || status.state === 'syncing' || status.state === 'offline' || status.state === 'error';
  const make = async (rotate: boolean) => {
    try {
      const token = await getWidgetToken(rotate);
      const cfg = await getConfig();
      if (!token || !cfg) throw new Error('Turn on cloud sync and sign in first.');
      setScript(scriptableScript({ supabaseUrl: cfg.url, anonKey: cfg.anonKey, token, appUrl: location.origin + location.pathname }));
      if (rotate) toast('New widget token: the old script stops working');
    } catch (e: any) {
      toast(e?.message ?? String(e));
    }
  };
  return (
    <Section
      title="iPhone widget"
      note="This is a Scriptable widget, not a native WidgetKit widget. It runs in the free Scriptable app, and iOS decides how often it refreshes (roughly every 15–60 minutes). A native widget would need Xcode and an Apple Developer account."
    >
      <div style={{ padding: '12px 16px', display: 'grid', gap: 10 }}>
        <ol className="small muted" style={{ margin: 0, paddingLeft: 18 }}>
          <li>Install <b>Scriptable</b> from the App Store.</li>
          <li>Copy the script below, then in Scriptable tap + and paste it. Name it StudyFlow.</li>
          <li>Run it once and allow notifications (this also schedules reminders).</li>
          <li>Long-press the Home Screen → + → Scriptable → choose the StudyFlow script.</li>
        </ol>
        {!script ? (
          <button className="btn primary" disabled={!signedIn} onClick={() => void make(false)}>
            <Icon name="phone" size={16} /> {signedIn ? 'Create widget script' : 'Needs cloud sync first'}
          </button>
        ) : (
          <>
            <pre className="code">{script.slice(0, 600)}…</pre>
            <div className="grid grid-2">
              <button className="btn primary" onClick={async () => { await navigator.clipboard.writeText(script); toast('Script copied'); }}>
                Copy script
              </button>
              <button className="btn" onClick={() => download('StudyFlow.js', script, 'text/javascript')}>
                Download
              </button>
            </div>
            <button className="btn ghost sm" onClick={() => void make(true)}>Revoke and make a new token</button>
          </>
        )}
      </div>
    </Section>
  );
}

function Reminders() {
  const { ds, plan } = useApp();
  const s = ds.settings;
  return (
    <Section
      title="Reminders"
      note="Calendar events work on iPhone and Mac with no setup beyond import; re-export when your plan changes a lot. The Scriptable script schedules a daily reminder on iPhone at the reminder time."
    >
      <div className="setting-row">
        <span>Study session starts</span>
        <input className="input" type="time" value={s.studyStartTime} style={{ maxWidth: 130 }} onChange={(e) => void saveSettings({ studyStartTime: e.target.value })} />
      </div>
      <div className="setting-row">
        <span>Daily reminder (widget)</span>
        <input className="input" type="time" value={s.reminderTime} style={{ maxWidth: 130 }} onChange={(e) => void saveSettings({ reminderTime: e.target.value })} />
      </div>
      <div className="setting-row">
        <span className="small muted">Next 7 days as calendar events with alerts</span>
        <button className="btn sm" onClick={() => download('StudyFlow-next-7-days.ics', buildICS(plan.days.slice(0, 7), ds.tracks, s.studyStartTime), 'text/calendar')}>
          <Icon name="calendar" size={15} /> Add to Calendar
        </button>
      </div>
    </Section>
  );
}

function Backup() {
  const [last, setLast] = useState<string | null>(null);
  useEffect(() => {
    void getMeta<string>('lastBackup').then((v) => setLast(v ?? null));
  }, []);
  return (
    <>
    <AppVersion />

    <Section title="Backup" note="Backups merge on import: a record only replaces yours if it is newer. With sync on, Supabase also keeps every earlier version of each record.">
      <div className="setting-row">
        <span className="small muted">{last ? `Last exported ${new Date(last).toLocaleDateString()}` : 'Not exported yet'}</span>
        <div className="row-actions">
          <button
            className="btn sm"
            onClick={async () => {
              const json = await exportBackup();
              const stamp = new Date().toISOString().slice(0, 10);
              download(`StudyFlow-backup-${stamp}.json`, json, 'application/json');
              const now = new Date().toISOString();
              await setMeta('lastBackup', now);
              setLast(now);
            }}
          >
            <Icon name="download" size={15} /> Export
          </button>
          <ImportBackupButton />
        </div>
      </div>
    </Section>
    </>
  );
}

function AppVersion() {
  const { status, latest, lastCheck } = useUpdateStatus();
  const [sha, when] = BUILD.split(' · ');
  const label: Record<string, string> = {
    current: 'You have the newest version.',
    checking: 'Checking for a new version…',
    ready: `New version ready${latest ? ` (${latest.split(' · ')[0]})` : ''}.`,
    offline: 'Offline: can’t check for a new version right now.',
    updating: 'Updating…',
  };
  return (
    <Section title="App version" note="StudyFlow checks for a new version when it opens, every 30 minutes and when you come back to it. Update now loads the newest version right away.">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '12px 16px' }}>
        <div>
          <div className="small">
            Version <b className="num">{sha}</b> · <span className="num">{when}</span>
          </div>
          <div className="tiny muted" style={{ marginTop: 2 }}>
            {label[status]}
            {lastCheck ? ` Checked ${new Date(lastCheck).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.` : ''}
          </div>
        </div>
        <div className="row-actions" style={{ flexShrink: 0 }}>
          <button className="btn sm" disabled={status === 'checking' || status === 'updating'} onClick={() => void checkForUpdate()}>
            Check
          </button>
          <button className={`btn sm${status === 'ready' ? ' primary' : ''}`} disabled={status === 'updating'} onClick={() => void updateNow()}>
            Update now
          </button>
        </div>
      </div>
    </Section>
  );
}

function Install() {
  return (
    <Section title="Install" note="Installed this way, StudyFlow opens in its own window and works offline.">
      <div style={{ padding: '12px 16px' }} className="small">
        <p style={{ marginTop: 0 }}>
          <b>iPhone:</b> open StudyFlow in Safari → Share <span className="kbd">⎋</span> → <b>Add to Home Screen</b>.
        </p>
        <p>
          <b>Mac:</b> open it in Safari → <b>File → Add to Dock</b> (macOS Sonoma or later).
        </p>
        <p className="muted" style={{ marginBottom: 0 }}>
          A Dock app keeps its <b>own storage</b>, separate from Safari tabs. If you remove it and add it again, the new one starts empty: import your latest backup (or update from Apna College) to bring your data back. Export a backup before you remove it.
        </p>
      </div>
    </Section>
  );
}
