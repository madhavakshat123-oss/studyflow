import { useState } from 'react';
import { fmtLong, fmtMinutes, fmtShort, relativeDay } from '../engine/dates';
import { live } from '../engine/derive';
import type { DayPlan, Topic } from '../engine/types';
import { useApp } from '../state';
import { addCommitment, pinTask, removeCommitment, startFresh, toggleRestDate } from '../store';
import { Bar, Icon, Sheet, Stepper, useToast } from '../ui/components';
import { ReflectionSheet, TaskRow } from './TaskRow';

export function Plan() {
  const { plan, days, ds, todayDate } = useApp();
  const toast = useToast();
  const [reflect, setReflect] = useState<{ topic: Topic; prompt: string } | null>(null);
  const [showHow, setShowHow] = useState(false);
  const totalPlanned = plan.days.reduce((s, d) => s + d.planned, 0);
  const weights = ds.tracks.filter((t) => t.active && !t.deleted).map((t) => `${t.short} ${t.weight}%`).join(' · ');
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">Next 14 days · {fmtMinutes(totalPlanned)}</div>
          <h1>Plan</h1>
        </div>
        <div className="row-actions">
          <button className="btn sm" onClick={() => setShowHow(!showHow)}>
            <Icon name="info" size={16} /> How it plans
          </button>
          <button
            className="btn sm"
            title="Clear carried-over labels and tasks you moved; your progress stays"
            onClick={async () => {
              if (!confirm('Start the plan fresh from today? Carried-over labels and the days you moved tasks to are cleared. Everything you have done stays.')) return;
              await startFresh(todayDate);
              toast('Plan rebuilt from today');
            }}
          >
            <Icon name="repeat" size={16} /> Start fresh from today
          </button>
        </div>
      </div>
      {showHow && (
        <div className="callout" style={{ marginBottom: 14 }}>
          The plan is rebuilt every time you log or import. Each day gets your available minutes, minus commitments. Moved tasks go first, then due revisions (up to {Math.round(ds.settings.revisionCap * 100)}% of the day), then the rest of the day is shared by your weights ({weights}), so every day has a mix. A course that fell behind this week gets a little extra each day until it catches up, and every course has a weekly minimum. Short lectures from one topic are shown together. Missed work is never piled onto tomorrow: it stays first in its course and comes back at that course's next slot. No day goes over its time by more than {Math.round(ds.settings.overloadTolerance * 100)}%. Tap a task to see why it's there. Drag a task to another day (or use Move) to fix it in place.
        </div>
      )}
      {(plan.backlog.carriedTasks > 0 || plan.backlog.overdueRevisions > 0) && (
        <div className="callout warn" style={{ marginBottom: 14 }}>
          Backlog: {plan.backlog.carriedTasks} carried-over task{plan.backlog.carriedTasks === 1 ? '' : 's'}
          {plan.backlog.carriedMinutes ? ` (${fmtMinutes(plan.backlog.carriedMinutes)} of lectures)` : ''} and {plan.backlog.overdueRevisions} overdue revision{plan.backlog.overdueRevisions === 1 ? '' : 's'}. They're spread over the coming days below, never dropped.
        </div>
      )}
      {days.map((day) => (
        <DayCard key={day.date} day={day} onAfterDone={(topic, prompt) => setReflect({ topic, prompt })} />
      ))}
      {reflect && <ReflectionSheet topic={reflect.topic} prompt={reflect.prompt} onClose={() => setReflect(null)} />}
    </div>
  );
}

function DayCard({ day, onAfterDone }: { day: DayPlan; onAfterDone: (t: Topic, p: string) => void }) {
  const { ds, todayDate } = useApp();
  const toast = useToast();
  const [over, setOver] = useState(false);
  const [adding, setAdding] = useState(false);
  const commitments = live(ds.commitments).filter((c) => c.date === day.date);
  const isRestDate = ds.settings.restDates.includes(day.date);
  const pct = day.capacity ? (day.planned / day.capacity) * 100 : 0;
  return (
    <div
      className={`card flush ${over ? 'drop-target' : ''}`}
      style={{ marginBottom: 12 }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('text/studyflow-task')) {
          e.preventDefault();
          setOver(true);
        }
      }}
      onDragLeave={() => setOver(false)}
      onDrop={async (e) => {
        setOver(false);
        const raw = e.dataTransfer.getData('text/studyflow-task');
        if (raw) {
          const keys: string[] = raw.startsWith('[') ? JSON.parse(raw) : [raw];
          for (const k of keys) await pinTask(k, day.date);
          toast(`Moved to ${fmtShort(day.date)}`);
        }
      }}
    >
      <div className="day-head">
        <div>
          <h3>
            {relativeDay(day.date, todayDate)}
            {relativeDay(day.date, todayDate) !== fmtShort(day.date) && <span className="muted" style={{ fontWeight: 500 }}> · {fmtLong(day.date)}</span>}
          </h3>
          <div className="tiny muted num">{day.rest ? 'Rest day' : `${fmtMinutes(day.planned)} of ${fmtMinutes(day.capacity)}${day.date === todayDate ? ' left today' : ''}`}</div>
        </div>
        <div className="row-actions">
          <button className="btn sm" onClick={() => setAdding(true)} title="Add a commitment">
            <Icon name="plus" size={15} /> Busy
          </button>
          <button className={`btn sm ${isRestDate ? 'primary' : ''}`} onClick={() => void toggleRestDate(day.date)}>
            {isRestDate ? 'Rest day ✓' : 'Rest'}
          </button>
        </div>
      </div>
      {!day.rest && (
        <div style={{ padding: '0 16px 8px' }}>
          <Bar value={pct} color={day.overLimit ? 'var(--bad)' : pct > 100 ? 'var(--warn)' : 'var(--accent)'} height={4} />
        </div>
      )}
      {commitments.length > 0 && (
        <div className="chips" style={{ padding: '0 16px 10px' }}>
          {commitments.map((c) => (
            <span key={c.id} className="chip">
              {c.label} · −{fmtMinutes(c.minutes)}
              <button className="btn ghost sm" style={{ minHeight: 0, padding: 0 }} aria-label="Remove" onClick={() => void removeCommitment(c.id)}>
                <Icon name="close" size={12} />
              </button>
            </span>
          ))}
        </div>
      )}
      {day.tasks.map((t) => (
        <TaskRow key={t.key + t.date} task={t} onAfterDone={onAfterDone} draggable />
      ))}
      {!day.tasks.length && <div className="empty small" style={{ padding: 14 }}>{day.rest ? 'Nothing scheduled. Drop a task here to study anyway.' : 'Free time.'}</div>}
      {adding && <CommitmentSheet date={day.date} onClose={() => setAdding(false)} />}
    </div>
  );
}

function CommitmentSheet({ date, onClose }: { date: string; onClose: () => void }) {
  const [label, setLabel] = useState('');
  const [minutes, setMinutes] = useState(60);
  return (
    <Sheet title={`Busy on ${fmtLong(date)}`} onClose={onClose}>
      <label className="field">
        <span>What is it?</span>
        <input className="input" autoFocus placeholder="Exam, class, event…" value={label} onChange={(e) => setLabel(e.target.value)} />
      </label>
      <div className="spacer" />
      <label className="field">
        <span>Study time it takes away</span>
        <Stepper value={minutes} step={15} max={1440} onChange={setMinutes} format={fmtMinutes} />
      </label>
      <div className="spacer" />
      <button
        className="btn primary block"
        onClick={async () => {
          await addCommitment({ date, minutes, label: label.trim() || 'Busy' });
          onClose();
        }}
      >
        Add
      </button>
    </Sheet>
  );
}
