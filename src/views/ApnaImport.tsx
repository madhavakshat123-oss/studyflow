import { useMemo, useState } from 'react';
import { BOOKMARK_VERSION, bookmarkletURL, DEFAULT_APNA_COURSES, defaultTrackFor, migrateMapping, parseSnapshot, planImport, sectionKey, SKIP, unitDone, unitKind, type ApnaSnapshot } from '../engine/apna';
import { fmtMinutes } from '../engine/dates';
import { useApp } from '../state';
import { applyApnaImport, uid } from '../store';
import { Icon, Sheet, useToast } from '../ui/components';

export function ApnaImport({ onClose }: { onClose: () => void }) {
  const { ds, d, todayDate } = useApp();
  const toast = useToast();
  const [snap, setSnap] = useState<ApnaSnapshot | null>(null);
  const [error, setError] = useState('');
  const [text, setText] = useState('');
  const [mapping, setMapping] = useState<Record<string, string>>(ds.settings.apnaMapping ?? {});
  const [upgraded, setUpgraded] = useState<string[]>([]);
  const [showSetup, setShowSetup] = useState(!ds.settings.apnaLastImport);
  const [busy, setBusy] = useState(false);
  const [codeCopied, setCodeCopied] = useState(false);
  const courseIds = ds.settings.apnaCourses ?? DEFAULT_APNA_COURSES;
  const tracks = ds.tracks.filter((t) => !t.deleted && t.active).sort((a, b) => a.priority - b.priority);
  const link = useMemo(() => bookmarkletURL(courseIds), [courseIds]);

  const load = (raw: string) => {
    try {
      const parsed = parseSnapshot(raw);
      const m = migrateMapping(ds.settings.apnaMapping ?? {}, parsed, ds.settings.apnaDefaultsVersion ?? 1);
      setMapping(m.mapping);
      setUpgraded(m.changed);
      setSnap(parsed);
      setError('');
    } catch (e: any) {
      setError(e.message);
      setSnap(null);
    }
  };

  const plan = useMemo(() => (snap ? planImport(ds, d, snap, mapping, todayDate, uid) : null), [snap, mapping, ds, d, todayDate]);

  const paste = async () => {
    try {
      const t = await navigator.clipboard.readText();
      setText(t);
      load(t);
    } catch {
      setError('StudyFlow couldn’t read the clipboard. Paste into the box below instead (Cmd+V).');
    }
  };

  const apply = async () => {
    if (!plan) return;
    setBusy(true);
    try {
      const undo = await applyApnaImport(plan);
      const total = (k: 'newlyDone' | 'newItems' | 'undone' | 'revised') => Object.values(plan.perTrack).reduce((s, x) => s + x[k], 0);
      const parts = [`${total('newItems')} new`, `${total('newlyDone')} newly done`];
      if (total('undone')) parts.push(`${total('undone')} un-ticked`);
      if (total('revised')) parts.push(`${total('revised')} revised`);
      toast(`Updated from Apna College: ${parts.join(', ')} · plan rebuilt`, {
        label: 'Undo',
        run: () => void undo().then(() => toast('Import undone: everything is back as it was')),
      });
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet title="Update from Apna College" onClose={onClose}>
      <div className="card" style={{ background: 'var(--card-2)' }}>
        <button className="btn ghost sm" style={{ marginLeft: -8 }} onClick={() => setShowSetup(!showSetup)}>
          <Icon name="chevron" size={14} /> {showSetup ? 'Hide' : 'Show'} how it works
        </button>
        {showSetup && (
          <ol className="small muted" style={{ margin: '8px 0 0', paddingLeft: 18, display: 'grid', gap: 8 }}>
            <li>
              <b style={{ color: 'var(--text)' }}>Once:</b> drag this button to Safari's Favorites bar (View → Show Favorites Bar):{' '}
              <a
                href={link}
                className="chip accent"
                style={{ textDecoration: 'none', cursor: 'grab' }}
                onClick={(e) => {
                  e.preventDefault();
                  toast('Drag it to the Favorites bar instead of clicking it here');
                }}
              >
                StudyFlow: copy progress
              </a>
              <div className="tiny faint" style={{ marginTop: 4 }}>
                Using StudyFlow from the Dock, or already have the bookmark? Click{' '}
                <button
                  className="btn ghost sm"
                  style={{ minHeight: 0, padding: '0 4px', color: codeCopied ? 'var(--good)' : undefined }}
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(link);
                      setCodeCopied(true);
                      toast('Bookmark code copied ✓ Now paste it into the bookmark in Safari');
                      window.setTimeout(() => setCodeCopied(false), 2500);
                    } catch {
                      toast('Couldn’t copy. Click Copy code again.');
                    }
                  }}
                >
                  {codeCopied ? 'Copied ✓' : 'Copy code'}
                </button>
                , then in Safari right-click the bookmark → Edit Address… → Cmd+A, Cmd+V → Return. On iPhone: edit the bookmark and replace its address with the copied code.
              </div>
            </li>
            <li>
              <b style={{ color: 'var(--text)' }}>Each day:</b> open apnacollege.in in Safari (logged in) and click the bookmark. It reads your three courses, copies them, and shows how much each course moved since your last copy.
            </li>
            <li>
              Come back here and tap <b style={{ color: 'var(--text)' }}>Paste</b>, check the preview, then <b style={{ color: 'var(--text)' }}>Apply</b>. Your plan, reminders and widget update.
            </li>
          </ol>
        )}
        <p className="tiny faint" style={{ marginBottom: 0 }}>
          The bookmark reads course outlines and your per-lecture progress only (no name, email or password) and sends nothing anywhere: the data goes to your clipboard and into StudyFlow on this device. To show your progress since last time, it keeps only the lecture counts from your last copy in Safari on this device.
        </p>
      </div>

      <div className="row-actions" style={{ marginTop: 12 }}>
        <button className="btn primary" onClick={() => void paste()}>
          <Icon name="download" size={16} /> Paste
        </button>
        <span className="small faint">{ds.settings.apnaLastImport ? `Last update ${new Date(ds.settings.apnaLastImport).toLocaleString()}` : 'Not imported yet'}</span>
      </div>
      {!snap && (
        <textarea
          className="input"
          style={{ marginTop: 10, minHeight: 64 }}
          placeholder="…or paste here"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            if (e.target.value.trim()) load(e.target.value);
          }}
        />
      )}
      {error && <div className="callout warn" style={{ marginTop: 10 }}>{error}</div>}

      {snap && plan && (
        <>
          <div className="section-title" style={{ marginTop: 16 }}>
            <h2>Preview</h2>
            <span className="small muted">Read {new Date(snap.at).toLocaleString()}</span>
          </div>
          <div className="card flush" style={{ background: 'var(--card-2)' }}>
            {tracks.map((t) => {
              const s = plan.perTrack[t.id];
              if (!s) return null;
              return (
                <div className="row" key={t.id}>
                  <span className="dot" style={{ background: t.color }} />
                  <div className="row-main">
                    <div className="row-title">{t.name}</div>
                    <div className="row-sub">
                      {[s.newItems && `${s.newItems} new`, s.updatedItems && `${s.updatedItems} updated`, s.doneBefore && `${s.doneBefore} done before StudyFlow`, s.newlyDone && `${s.newlyDone} newly done (${fmtMinutes(s.minutesLogged)})`, s.caughtUp && `${s.caughtUp} earlier lecture${s.caughtUp === 1 ? '' : 's'} counted as done (you're past ${s.caughtUp === 1 ? 'it' : 'them'})`, s.undone && `${s.undone} lecture${s.undone === 1 ? '' : 's'} un-ticked (not done on Apna College yet)`, s.revised && `${s.revised} topic${s.revised === 1 ? '' : 's'} counted as revised (you re-watched ${s.revised === 1 ? 'it' : 'them'})`].filter(Boolean).join(' · ') || 'No changes'}
                    </div>
                  </div>
                </div>
              );
            })}
            {Object.keys(plan.perTrack).length === 0 && <div className="empty small">No changes.</div>}
          </div>
          {(snap.v ?? 1) < BOOKMARK_VERSION && (
            <div className="callout" style={{ marginTop: 10 }}>
              Your bookmark is an old version. To get the progress card and copy confirmation, open <b>How it works</b> above, click <b>Copy code</b>, then in Safari right-click the bookmark → <b>Edit Address…</b> → paste. This import still works as usual.
            </div>
          )}
          {upgraded.length > 0 && <p className="tiny" style={{ color: '#64aaff' }}>Now included: {upgraded.join(', ')} (with the GSoC mentorship recording). Change it under "Which course each section feeds" if you prefer.</p>}
          {plan.noDuration > 0 && <p className="tiny faint">{plan.noDuration} video{plan.noDuration > 1 ? 's have' : ' has'} no length on Apna College; 30 minutes is used. You can edit any lecture's minutes in Courses.</p>}

          <details style={{ marginTop: 12 }}>
            <summary className="btn sm">Which course each section feeds</summary>
            {snap.courses.map((c) => (
              <div key={c.id} style={{ marginTop: 12 }}>
                <h3 style={{ marginBottom: 6 }}>{c.title}</h3>
                <div className="card flush" style={{ background: 'var(--card-2)' }}>
                  {c.sections.map((s) => {
                    const key = sectionKey(c.id, s.id);
                    const value = mapping[key] ?? defaultTrackFor(c, s);
                    const study = s.units.filter((u) => unitKind(u.type)).length;
                    const done = s.units.filter((u) => unitKind(u.type) && unitDone(u)).length;
                    return (
                      <div className="row" key={key}>
                        <div className="row-main">
                          <div className="row-title" style={{ fontWeight: 500 }}>{s.title || 'Untitled'}</div>
                          <div className="row-sub">{study ? `${done}/${study} done` : 'Notes only'}</div>
                        </div>
                        <select className="input" style={{ width: 150, minHeight: 32, padding: '4px 8px' }} value={value} onChange={(e) => setMapping({ ...mapping, [key]: e.target.value })}>
                          <option value={SKIP}>Skip</option>
                          {tracks.map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.short}
                            </option>
                          ))}
                        </select>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </details>

          <div className="spacer" />
          <button className="btn primary block" disabled={busy} onClick={() => void apply()}>
            Apply and rebuild my plan
          </button>
          <button className="btn ghost block" style={{ marginTop: 6 }} onClick={() => { setSnap(null); setText(''); }}>
            Paste different data
          </button>
        </>
      )}
    </Sheet>
  );
}
