import { useState } from 'react';
import { addDays, fmtLong, fmtMinutes, relativeDay } from '../engine/dates';
import { STAGE_LABEL } from '../engine/derive';
import type { PlannedPart, PlannedTask, Topic } from '../engine/types';
import { taskKeys } from '../engine/group';
import { useApp } from '../state';
import { logImplement, logItemProgress, logPractice, logReflection, logRevision, pinTask, undoLogs, unpinTask } from '../store';
import { Icon, Rating, Sheet, Stepper, useToast } from '../ui/components';

export type AfterDone = (topic: Topic, prompt: string) => void;

export function TaskRow({ task, onAfterDone, draggable, compact }: { task: PlannedTask; onAfterDone: AfterDone; draggable?: boolean; compact?: boolean }) {
  const { ds, d, todayDate } = useApp();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [sheet, setSheet] = useState<'partial' | 'practice' | 'move' | 'finish' | null>(null);
  const [busy, setBusy] = useState(false);
  const track = ds.tracks.find((t) => t.id === task.trackId);
  const topic = task.topicId ? d.topics.get(task.topicId)?.topic : undefined;
  const isToday = task.date === todayDate;

  const undoable = (text: string, ids: string[]) => toast(text, { label: 'Undo', run: () => void undoLogs(ids) });

  /** Mark lectures finished (whole lectures, even if only part was planned today). */
  async function finishParts(parts: PlannedPart[]) {
    const ids: string[] = [];
    let topicDone: Topic | undefined;
    const ts = task.topicId ? d.topics.get(task.topicId) : undefined;
    for (const p of parts) {
      const st = d.items.get(p.itemId);
      if (!st || st.done) continue;
      const r = await logItemProgress(st.item, st.remaining, p.isPartial ? st.remaining : p.minutes);
      ids.push(...r.ids);
    }
    if (ts && ts.itemsTotal - ts.itemsDone === parts.length) topicDone = ts.topic;
    undoable(parts.length === 1 ? `Done: ${parts[0].title}` : `Done: ${parts.length} lectures of ${ts?.topic.title ?? 'this topic'}`, ids);
    if (topicDone) onAfterDone(topicDone, `You finished ${topicDone.title}. How well do you understand it?`);
  }

  async function complete() {
    if (busy) return;
    setBusy(true);
    try {
      if (task.parts) {
        await finishParts(task.parts);
      } else if (task.type === 'item' && task.itemId && task.isPartial) {
        setSheet('finish');
      } else if (task.type === 'item' && task.itemId) {
        const item = d.items.get(task.itemId)!.item;
        const ts = d.topics.get(item.topicId);
        const lastOfTopic = ts && ts.itemsTotal - ts.itemsDone === 1 && task.minutes >= d.items.get(item.id)!.remaining;
        const { ids } = await logItemProgress(item, task.minutes, task.minutes);
        undoable(task.isPartial ? `Logged ${fmtMinutes(task.minutes)} of ${item.title}` : `Done: ${item.title}`, ids);
        if (lastOfTopic && ts) onAfterDone(ts.topic, `You finished ${ts.topic.title}. How well do you understand it?`);
      } else if (task.type === 'revision' && topic && task.stage) {
        const ids = await logRevision(topic, task.stage, task.minutes);
        undoable(`${STAGE_LABEL[task.stage]} revision logged`, ids);
        onAfterDone(topic, `How well did you remember ${topic.title}?`);
      } else if (task.type === 'implement' && topic) {
        const ids = await logImplement(topic, true, task.minutes);
        undoable(`Implemented ${topic.title}`, ids);
        onAfterDone(topic, `How confident are you with ${topic.title} now?`);
      } else if (task.type === 'practice') {
        setSheet('practice');
      }
    } finally {
      setBusy(false);
    }
  }

  const onDragStart = (e: React.DragEvent) => {
    e.dataTransfer.setData('text/studyflow-task', task.parts ? JSON.stringify(taskKeys(task)) : task.key);
    e.dataTransfer.effectAllowed = 'move';
  };

  return (
    <>
      <div className={`row task`} draggable={draggable} onDragStart={draggable ? onDragStart : undefined} onClick={() => setOpen((o) => !o)}>
        {isToday ? (
          <button
            className="check"
            aria-label={`Mark ${task.title} done`}
            onClick={(e) => {
              e.stopPropagation();
              void complete();
            }}
          >
            <Icon name="check" size={15} stroke={2.6} />
          </button>
        ) : (
          <span className="track-bar" style={{ background: track?.color, minHeight: 34 }} />
        )}
        <div className="row-main">
          <div className="row-title">{task.title}</div>
          <div className="row-sub">
            <span className="dot" style={{ background: track?.color, marginRight: 6 }} />
            {track?.short}
            {task.subtitle ? ` · ${task.subtitle}` : ''}
          </div>
          {!compact && (task.carriedFrom || task.overdueDays > 0 || task.pinned || task.isPartial) && (
            <div className="chips" style={{ marginTop: 6 }}>
              {task.carriedFrom && <span className="chip warn">Carried over</span>}
              {task.overdueDays > 0 && <span className="chip bad">{task.overdueDays}d overdue</span>}
              {task.pinned && <span className="chip accent">Moved by you</span>}
              {task.isPartial && <span className="chip">Part {fmtMinutes(task.minutes)} of {fmtMinutes(task.partOfRemaining)}</span>}
            </div>
          )}
        </div>
        <span className="chip num">{fmtMinutes(task.minutes)}</span>
        {draggable && (
          <span className="faint" style={{ cursor: 'grab' }} aria-hidden>
            <Icon name="grip" size={18} />
          </span>
        )}
      </div>
      {open && (
        <div className="task-reason">
          <div>
            <b style={{ color: 'var(--text)' }}>Why {isToday ? 'today' : relativeDay(task.date, todayDate).toLowerCase()}:</b> {task.reason}
          </div>
          {task.parts && (
            <ol className="small" style={{ margin: '8px 0 0', paddingLeft: 18, color: 'var(--text)' }}>
              {task.parts.map((p) => (
                <li key={p.key}>
                  {p.title} <span className="faint">· {fmtMinutes(p.minutes)}{p.isPartial ? ` of ${fmtMinutes(p.partOfRemaining)}` : ''}</span>
                </li>
              ))}
            </ol>
          )}
          <div className="task-actions">
            {isToday && task.type !== 'practice' && (
              <button className="btn sm" onClick={() => setSheet('partial')}>
                Did part of it
              </button>
            )}
            {isToday && task.type === 'practice' && (
              <button className="btn sm" onClick={() => setSheet('practice')}>
                Log problems
              </button>
            )}
            <button className="btn sm" onClick={() => setSheet('move')}>
              <Icon name="move" size={15} /> Move
            </button>
            {task.pinned && (
              <button className="btn sm" onClick={() => void unpinTask(task.key)}>
                <Icon name="pin" size={15} /> Let StudyFlow place it
              </button>
            )}
          </div>
        </div>
      )}
      {sheet === 'partial' && !task.parts && <PartialSheet task={task} onClose={() => setSheet(null)} onAfterDone={onAfterDone} />}
      {sheet === 'partial' && task.parts && <PartsSheet task={task} onClose={() => setSheet(null)} onFinish={finishParts} />}
      {sheet === 'finish' && <FinishSheet task={task} onClose={() => setSheet(null)} onFinishWhole={() => finishParts([{ key: task.key, itemId: task.itemId!, title: task.title, minutes: task.minutes, isPartial: true, partOfRemaining: task.partOfRemaining }])} />}
      {sheet === 'practice' && topic && <PracticeSheet topic={topic} minutes={task.minutes} onClose={() => setSheet(null)} />}
      {sheet === 'move' && <MoveSheet task={task} onClose={() => setSheet(null)} />}
    </>
  );
}

function PartialSheet({ task, onClose, onAfterDone }: { task: PlannedTask; onClose: () => void; onAfterDone: AfterDone }) {
  const { d } = useApp();
  const toast = useToast();
  const item = task.itemId ? d.items.get(task.itemId) : undefined;
  const max = item ? item.remaining : task.minutes;
  const [progress, setProgress] = useState(Math.min(max, Math.round(max / 2 / 5) * 5 || 5));
  const [spent, setSpent] = useState<number | null>(null);
  const topic = task.topicId ? d.topics.get(task.topicId)?.topic : undefined;
  const save = async () => {
    const minutes = spent ?? progress;
    if (task.type === 'item' && item) {
      const { ids, complete } = await logItemProgress(item.item, progress, minutes);
      toast(complete ? `Done: ${item.item.title}` : `Saved ${fmtMinutes(progress)}; ${fmtMinutes(max - progress)} left`, { label: 'Undo', run: () => void undoLogs(ids) });
    } else if (task.type === 'implement' && topic) {
      const ids = await logImplement(topic, false, minutes);
      toast('Attempt saved; the task stays until you implement it without help', { label: 'Undo', run: () => void undoLogs(ids) });
      onAfterDone(topic, `What made ${topic.title} hard to implement?`);
    } else if (task.type === 'revision' && topic && task.stage) {
      const ids = await logRevision(topic, task.stage, minutes);
      toast('Revision logged', { label: 'Undo', run: () => void undoLogs(ids) });
    }
    onClose();
  };
  return (
    <Sheet title={task.type === 'item' ? 'How much did you watch?' : 'Time spent'} onClose={onClose}>
      <p className="muted small" style={{ marginTop: 0 }}>{task.title}</p>
      {task.type === 'item' && (
        <label className="field">
          <span>
            Covered <b className="num">{fmtMinutes(progress)}</b> of {fmtMinutes(max)} left
          </span>
          <input type="range" min={5} max={max} step={5} value={progress} onChange={(e) => setProgress(Number(e.target.value))} />
        </label>
      )}
      {task.type === 'implement' && <p className="small muted">Logging an attempt that needed help. The task stays in your plan until you implement it without help.</p>}
      <div className="spacer" />
      <label className="field">
        <span>Actual time spent</span>
        <Stepper value={spent ?? progress} min={0} max={600} step={5} onChange={setSpent} format={fmtMinutes} />
      </label>
      <div className="spacer" />
      <button className="btn primary block" onClick={() => void save()}>
        Save
      </button>
    </Sheet>
  );
}

export function PracticeSheet({ topic, minutes, onClose }: { topic: Topic; minutes: number; onClose: () => void }) {
  const toast = useToast();
  const [attempted, setAttempted] = useState(1);
  const [solved, setSolved] = useState(1);
  const [spent, setSpent] = useState(minutes);
  return (
    <Sheet title={`Practice · ${topic.title}`} onClose={onClose}>
      <div className="grid grid-2">
        <label className="field">
          <span>Attempted</span>
          <Stepper value={attempted} onChange={(v) => { setAttempted(v); if (solved > v) setSolved(v); }} />
        </label>
        <label className="field">
          <span>Solved without help</span>
          <Stepper value={solved} max={attempted} onChange={setSolved} />
        </label>
      </div>
      <div className="spacer" />
      <label className="field">
        <span>Time spent</span>
        <Stepper value={spent} min={0} max={600} step={5} onChange={setSpent} format={fmtMinutes} />
      </label>
      <div className="spacer" />
      <button
        className="btn primary block"
        onClick={async () => {
          const ids = await logPractice(topic, attempted, solved, spent);
          toast(`${solved}/${attempted} solved without help`, { label: 'Undo', run: () => void undoLogs(ids) });
          onClose();
        }}
      >
        Save
      </button>
    </Sheet>
  );
}

function MoveSheet({ task, onClose }: { task: PlannedTask; onClose: () => void }) {
  const { plan, todayDate } = useApp();
  const toast = useToast();
  const days = Array.from({ length: 14 }, (_, i) => addDays(todayDate, i));
  return (
    <Sheet title="Move to…" onClose={onClose}>
      <p className="muted small" style={{ marginTop: 0 }}>
        {task.title}. Moved tasks stay on the day you pick; everything else re-plans around them.
      </p>
      <div className="card flush" style={{ background: 'var(--card-2)' }}>
        {days.map((date) => {
          const day = plan.days.find((x) => x.date === date);
          const load = day ? `${fmtMinutes(day.planned)} / ${fmtMinutes(day.capacity)}` : '';
          return (
            <button
              key={date}
              className="row"
              style={{ width: '100%', border: 0, background: 'none', textAlign: 'left' }}
              disabled={date === task.date}
              onClick={async () => {
                for (const k of taskKeys(task)) await pinTask(k, date);
                toast(`Moved to ${fmtLong(date)}`);
                onClose();
              }}
            >
              <div className="row-main">
                <div className="row-title">{relativeDay(date, todayDate) === fmtLong(date) ? fmtLong(date) : `${relativeDay(date, todayDate)} · ${fmtLong(date)}`}</div>
                <div className="row-sub">{day?.rest ? 'Rest day' : load}</div>
              </div>
              {date === task.date && <span className="chip">Current</span>}
            </button>
          );
        })}
      </div>
    </Sheet>
  );
}

export function ReflectionSheet({ topic, prompt, onClose }: { topic: Topic; prompt: string; onClose: () => void }) {
  const [understood, setUnderstood] = useState<number | undefined>();
  const [difficulty, setDifficulty] = useState<number | undefined>();
  const [notes, setNotes] = useState('');
  return (
    <Sheet title={topic.title} onClose={onClose}>
      <p className="muted" style={{ marginTop: 0 }}>{prompt}</p>
      <div className="field">
        <span>Understanding</span>
        <Rating value={understood} onChange={setUnderstood} labels={['Lost', 'Could teach it']} />
      </div>
      <div className="spacer" />
      <div className="field">
        <span>Difficulty</span>
        <Rating value={difficulty} onChange={setDifficulty} labels={['Easy', 'Very hard']} />
      </div>
      <div className="spacer" />
      <label className="field">
        <span>Notes (optional)</span>
        <input className="input" placeholder="What tripped you up?" value={notes} onChange={(e) => setNotes(e.target.value)} />
      </label>
      <div className="spacer" />
      <div className="grid grid-2">
        <button className="btn block" onClick={onClose}>
          Skip
        </button>
        <button
          className="btn primary block"
          onClick={async () => {
            await logReflection(topic, { understood, difficulty, notes: notes.trim() || undefined });
            onClose();
          }}
        >
          Save
        </button>
      </div>
    </Sheet>
  );
}

function FinishSheet({ task, onClose, onFinishWhole }: { task: PlannedTask; onClose: () => void; onFinishWhole: () => Promise<void> }) {
  const { d } = useApp();
  const toast = useToast();
  const st = task.itemId ? d.items.get(task.itemId) : undefined;
  if (!st) return null;
  return (
    <Sheet title="Did you finish it?" onClose={onClose}>
      <p className="muted small" style={{ marginTop: 0 }}>
        {task.title}: today's plan had {fmtMinutes(task.minutes)} of the {fmtMinutes(st.remaining)} left.
      </p>
      <div style={{ display: 'grid', gap: 8 }}>
        <button
          className="btn primary block"
          onClick={async () => {
            await onFinishWhole();
            onClose();
          }}
        >
          I finished the whole lecture
        </button>
        <button
          className="btn block"
          onClick={async () => {
            const { ids } = await logItemProgress(st.item, task.minutes, task.minutes);
            toast(`Saved ${fmtMinutes(task.minutes)}; ${fmtMinutes(st.remaining - task.minutes)} left for another day`, { label: 'Undo', run: () => void undoLogs(ids) });
            onClose();
          }}
        >
          Only today's part ({fmtMinutes(task.minutes)})
        </button>
      </div>
    </Sheet>
  );
}

function PartsSheet({ task, onClose, onFinish }: { task: PlannedTask; onClose: () => void; onFinish: (parts: PlannedPart[]) => Promise<void> }) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const parts = task.parts ?? [];
  return (
    <Sheet title="Which ones did you finish?" onClose={onClose}>
      <div className="card flush" style={{ background: 'var(--card-2)' }}>
        {parts.map((p) => {
          const on = picked.has(p.key);
          return (
            <button
              key={p.key}
              className="row"
              style={{ width: '100%', border: 0, background: 'none', textAlign: 'left' }}
              onClick={() => {
                const next = new Set(picked);
                if (on) next.delete(p.key);
                else next.add(p.key);
                setPicked(next);
              }}
            >
              <span className={`check ${on ? 'on' : ''}`} aria-hidden>
                <Icon name="check" size={14} stroke={2.6} />
              </span>
              <div className="row-main">
                <div className="row-title" style={{ fontWeight: 500 }}>{p.title}</div>
              </div>
              <span className="faint small num">{fmtMinutes(p.minutes)}</span>
            </button>
          );
        })}
      </div>
      <div className="spacer" />
      <button
        className="btn primary block"
        disabled={!picked.size}
        onClick={async () => {
          await onFinish(parts.filter((p) => picked.has(p.key)));
          onClose();
        }}
      >
        Mark {picked.size || ''} as done
      </button>
    </Sheet>
  );
}
