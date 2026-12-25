import { BUILD } from '../lib/updates';
import { ImportBackupButton } from './BackupImport';
import { useState } from 'react';
import { fmtMinutes } from '../engine/dates';
import { useApp } from '../state';
import { ensureGsocGoal, saveSettings } from '../store';
import { Icon, Stepper } from '../ui/components';
import { Sync } from './Settings';

export function Onboarding() {
  const { ds } = useApp();
  const [step, setStep] = useState(0);
  const [weekday, setWeekday] = useState(ds.settings.weekdayMinutes[1] || 120);
  const [weekend, setWeekend] = useState(ds.settings.weekdayMinutes[6] || 180);
  const [sundayOff, setSundayOff] = useState(false);
  const finish = async () => {
    await saveSettings({ weekdayMinutes: [sundayOff ? 0 : weekend, weekday, weekday, weekday, weekday, weekday, weekend], onboarded: true });
    await ensureGsocGoal();
  };
  return (
    <div className="onboard page">
      <div className="brand" style={{ padding: 0, marginBottom: 24 }}>
        <div className="brand-mark">
          <Icon name="repeat" size={18} stroke={2.2} />
        </div>
        StudyFlow
      </div>
      {step === 0 && (
        <>
          <h1>Clear the backlog without burning out.</h1>
          <p className="muted" style={{ fontSize: 17 }}>
            Log what you actually did each day. StudyFlow re-plans the next two weeks across your four SigmaX courses. It keeps revisions on schedule and never piles a missed day onto tomorrow.
          </p>
          <div className="card" style={{ marginTop: 20 }}>
            {['Java DSA · 40%', 'DSA Problem Solving · 30%', 'English Aptitude · 15%', 'Full Stack Web Development · 15%'].map((t, i) => (
              <div key={t} className="small" style={{ padding: '6px 0', display: 'flex', gap: 10, alignItems: 'center' }}>
                <span className="dot" style={{ background: ds.tracks.find((x) => x.priority === i + 1)?.color }} /> {t}
              </div>
            ))}
            <p className="tiny faint" style={{ marginBottom: 0 }}>You can change these shares any time in Settings.</p>
          </div>
          <div className="spacer" />
          <button className="btn primary block" onClick={() => setStep(1)}>
            Set my study hours
          </button>
          <button className="btn ghost block" style={{ marginTop: 8 }} onClick={() => setStep(9)}>
            I already use StudyFlow on another device
          </button>
          <div className="card" style={{ marginTop: 12, background: 'var(--card-2)' }}>
            <div className="small" style={{ fontWeight: 600 }}>Used StudyFlow before? No data here yet — Import a backup</div>
            <p className="tiny muted" style={{ margin: '4px 0 8px' }}>
              A Safari “Add to Dock” app has its own storage, separate from Safari tabs, so a newly added one starts empty. Importing your latest backup brings back your courses, progress and hours.
            </p>
            <ImportBackupButton label="Import a backup" />
          </div>
          <p className="tiny faint" style={{ textAlign: 'center', marginTop: 12 }}>
            Version <span className="num">{BUILD}</span>
          </p>
        </>
      )}
      {step === 9 && (
        <>
          <h1>Sync from your other device</h1>
          <p className="muted">Enter the same Supabase details and sign in. Your courses, logs and settings download, and this screen closes by itself.</p>
          <Sync />
          <div className="spacer" />
          <button className="btn ghost block" onClick={() => setStep(0)}>
            Back
          </button>
        </>
      )}
      {step === 1 && (
        <>
          <h1>How much can you study?</h1>
          <p className="muted">Be realistic: the plan never asks for more than this (plus 10% for a same-day revision). You can set each day separately later.</p>
          <div className="card flush">
            <div className="setting-row">
              <span>Monday – Friday</span>
              <Stepper value={weekday} step={15} max={720} onChange={setWeekday} format={fmtMinutes} />
            </div>
            <div className="setting-row">
              <span>Saturday{sundayOff ? '' : ' & Sunday'}</span>
              <Stepper value={weekend} step={15} max={720} onChange={setWeekend} format={fmtMinutes} />
            </div>
            <div className="setting-row">
              <span>Sunday off</span>
              <button className={`switch ${sundayOff ? 'on' : ''}`} role="switch" aria-checked={sundayOff} aria-label="Sunday off" onClick={() => setSundayOff(!sundayOff)} />
            </div>
          </div>
          <p className="small muted">{fmtMinutes(weekday * 5 + weekend * (sundayOff ? 1 : 2))} a week.</p>
          <button className="btn primary block" onClick={() => setStep(2)}>
            Continue
          </button>
        </>
      )}
      {step === 2 && (
        <>
          <h1>Add your lectures</h1>
          <p className="muted">
            StudyFlow never invents lecture counts. In <b>Courses</b>, tap <b>Update from Apna College</b>: a bookmark copies your SigmaX lecture lists and progress, and StudyFlow builds the plan from them. You can also add topics by hand or import a CSV.
          </p>
          <div className="callout">Each day, click the bookmark on apnacollege.in and paste into StudyFlow: lectures you finished there are ticked off with the time you spent, and tomorrow is re-planned.</div>
          <div className="spacer" />
          <button className="btn primary block" onClick={() => void finish()}>
            Open StudyFlow
          </button>
        </>
      )}
    </div>
  );
}
