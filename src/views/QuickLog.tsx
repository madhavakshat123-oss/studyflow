import { useMemo, useState } from 'react';
import { addDays, fmtMinutes } from '../engine/dates';
import { STAGE_LABEL } from '../engine/derive';
import type { Log, Topic } from '../engine/types';
import { useApp } from '../state';
import { addLogs, undoLogs } from '../store';
import { Icon, Rating, Segmented, Sheet, Stepper, useToast } from '../ui/components';

type Draft = Omit<Log, 'id' | 'createdAt' | 'updatedAt'>;

export function QuickLog({ onClose }: { onClose: () => void }) {
  const { ds, d, todayDate } = useApp();
  const toast = useToast();
  const [which, setWhich] = useState<'today' | 'yesterday'>('today');
  const date = which === 'today' ? todayDate : addDays(todayDate, -1);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [partial, setPartial] = useState<Record<string, number>>({});
  const [revised, setRevised] = useState<Set<string>>(new Set());
  const [implemented, setImplemented] = useState<Set<string>>(new Set());
  const [practiceTopic, setPracticeTopic] = useState<string>('');
  const [attempted, setAttempted] = useState(0);
  const [solved, setSolved] = useState(0);
  const [practiceMin, setPracticeMin] = useState(0);
  const [understood, setUnderstood] = useState<number | undefined>();
  const [difficulty, setDifficulty] = useState<number | undefined>();
  const [notes, setNotes] = useState('');
  const [actual, setActual] = useState<number | null>(null);
  const [showMore, setShowMore] = useState(false);

  const pendingByTrack = useMemo(() => {
    const m = new Map<string, { id: string; title: string; remaining: number; topicId: string }[]>();
    for (const t of d.activeTracks) {
      m.set(
        t.id,
        (d.itemsByTrack.get(t.id) ?? [])
          .filter((i) => !d.items.get(i.id)!.done)
          .map((i) => ({ id: i.id, title: i.title, remaining: d.items.get(i.id)!.remaining, topicId: i.topicId })),
      );
    }
    return m;
  }, [d]);

  const revisable = [...d.topics.values()]
    .filter((ts) => ts.next && d.activeTracks.some((t) => t.id === ts.topic.trackId))
    .sort((a, b) => (a.next!.due < b.next!.due ? -1 : 1));
  const dueRevisions = revisable.filter((ts) => ts.next!.due <= date);
  const otherRevisions = revisable.filter((ts) => ts.next!.due > date);
  const needImplement = [...d.topics.values()].filter((ts) => ts.watched && !ts.implemented && ds.tracks.find((t) => t.id === ts.topic.trackId)?.mastery.implement);
  const practiceTopics = [...d.topics.values()].filter((ts) => ts.itemsDone > 0 || ts.watched);

  // Build log entries from the form
  const drafts: Draft[] = [];
  const touched = new Set<string>();
  for (const t of d.activeTracks) {
    const pending = pendingByTrack.get(t.id) ?? [];
    const n = counts[t.id] ?? 0;
    pending.slice(0, n).forEach((it) => {
      drafts.push({ date, kind: 'item', trackId: t.id, itemId: it.id, topicId: it.topicId, progressMin: it.remaining, complete: true, minutesSpent: it.remaining });
      const ts = d.topics.get(it.topicId);
      if (ts && pending.slice(0, n).filter((x) => x.topicId === it.topicId).length === ts.itemsTotal - ts.itemsDone) touched.add(it.topicId);
    });
    const p = partial[t.id] ?? 0;
    const cur = pending[n];
    if (p > 0 && cur) {
      const prog = Math.min(p, cur.remaining);
      drafts.push({ date, kind: 'item', trackId: t.id, itemId: cur.id, topicId: cur.topicId, progressMin: prog, complete: prog >= cur.remaining, minutesSpent: prog });
    }
  }
  for (const topicId of revised) {
    const ts = d.topics.get(topicId)!;
    const stage = ts.next!.stage;
    drafts.push({ date, kind: 'revision', trackId: ts.topic.trackId, topicId, stage, minutesSpent: ds.settings.revisionMinutes[stage] });
    touched.add(topicId);
  }
  for (const topicId of implemented) {
    const ts = d.topics.get(topicId)!;
    drafts.push({ date, kind: 'implement', trackId: ts.topic.trackId, topicId, implemented: true, minutesSpent: ds.settings.implementMinutes });
    touched.add(topicId);
  }
  if (practiceTopic && attempted > 0) {
    const ts = d.topics.get(practiceTopic)!;
    drafts.push({ date, kind: 'practice', trackId: ts.topic.trackId, topicId: practiceTopic, attempted, solvedUnaided: solved, minutesSpent: practiceMin || attempted * ds.settings.practiceMinutes });
    touched.add(practiceTopic);
  }
  const computed = drafts.reduce((s, x) => s + x.minutesSpent, 0);
  const total = actual ?? computed;

  const save = async () => {
    const scale = computed > 0 ? total / computed : 0;
    const final: Draft[] = drafts.map((x) => ({ ...x, minutesSpent: Math.round(x.minutesSpent * scale) }));
    if (understood || difficulty || notes.trim()) {
      const topics: Topic[] = [...touched].map((id) => d.topics.get(id)!.topic);
      if (!topics.length) {
        const first = drafts.find((x) => x.topicId);
        if (first) topics.push(d.topics.get(first.topicId!)!.topic);
      }
      for (const tp of topics) final.push({ date, kind: 'reflection', trackId: tp.trackId, topicId: tp.id, minutesSpent: 0, understood, difficulty, notes: notes.trim() || undefined });
    }
    if (!final.length) return onClose();
    const ids = await addLogs(final);
    toast(`Logged ${fmtMinutes(total)} · plan updated`, { label: 'Undo', run: () => void undoLogs(ids) });
    onClose();
  };

  const toggle = (set: Set<string>, setter: (s: Set<string>) => void, id: string) => {
    const next = new Set(set);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setter(next);
  };

  return (
    <Sheet title="Log progress" onClose={onClose} actions={<Segmented value={which} onChange={setWhich} options={[{ value: 'today', label: 'Today' }, { value: 'yesterday', label: 'Yesterday' }]} />}>
      <div className="card flush" style={{ background: 'var(--card-2)' }}>
        {d.activeTracks.map((t) => {
          const pending = pendingByTrack.get(t.id) ?? [];
          const n = counts[t.id] ?? 0;
          const k0 = pending[0] && d.items.get(pending[0].id)?.item.kind;
          const unit = k0 === 'problem' ? 'problems' : k0 === 'task' ? 'tasks' : 'lectures';
          return (
            <div key={t.id} className="row" style={{ flexWrap: 'wrap' }}>
              <span className="track-bar" style={{ background: t.color, minHeight: 38 }} />
              <div className="row-main">
                <div className="row-title">{t.short}</div>
                <div className="row-sub">{pending.length ? `Next: ${pending[n]?.title ?? 'course complete'}` : d.tracks.get(t.id)!.itemsTotal ? 'Complete' : 'No lectures added'}</div>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4 }}>
                <Stepper value={n} max={pending.length} onChange={(v) => setCounts({ ...counts, [t.id]: v })} />
                <span className="tiny faint">{unit} finished</span>
              </div>
              {showMore && pending[n] && (
                <div style={{ width: '100%', display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingLeft: 16 }}>
                  <span className="small muted">+ part of the next one</span>
                  <Stepper value={partial[t.id] ?? 0} step={5} max={pending[n].remaining} onChange={(v) => setPartial({ ...partial, [t.id]: v })} format={fmtMinutes} />
                </div>
              )}
            </div>
          );
        })}
      </div>
      <button className="btn ghost sm" style={{ marginTop: 6 }} onClick={() => setShowMore(!showMore)}>
        {showMore ? 'Hide partial progress' : 'Log a lecture you only partly watched'}
      </button>

      {revisable.length > 0 && (
        <>
          <h3 style={{ margin: '16px 0 8px' }}>Revised</h3>
          <div className="chips">
            {[...dueRevisions, ...(showMore ? otherRevisions : [])].map((ts) => (
              <button key={ts.topic.id} className={`chip ${revised.has(ts.topic.id) ? 'accent' : ''}`} style={{ border: 0 }} onClick={() => toggle(revised, setRevised, ts.topic.id)}>
                {revised.has(ts.topic.id) && <Icon name="check" size={13} stroke={2.4} />}
                {ts.topic.title} · {STAGE_LABEL[ts.next!.stage]}
              </button>
            ))}
            {!dueRevisions.length && !showMore && <span className="small faint">No revisions due. Tap "partly watched" above to revise early.</span>}
          </div>
        </>
      )}

      {needImplement.length > 0 && (
        <>
          <h3 style={{ margin: '16px 0 8px' }}>Implemented without help</h3>
          <div className="chips">
            {needImplement.map((ts) => (
              <button key={ts.topic.id} className={`chip ${implemented.has(ts.topic.id) ? 'good' : ''}`} style={{ border: 0 }} onClick={() => toggle(implemented, setImplemented, ts.topic.id)}>
                {implemented.has(ts.topic.id) && <Icon name="check" size={13} stroke={2.4} />}
                <Icon name="code" size={13} /> {ts.topic.title}
              </button>
            ))}
          </div>
        </>
      )}

      {practiceTopics.length > 0 && (
        <>
          <h3 style={{ margin: '16px 0 8px' }}>Problems</h3>
          <div className="form-grid">
            <select className="input" value={practiceTopic} onChange={(e) => setPracticeTopic(e.target.value)}>
              <option value="">No problems today</option>
              {practiceTopics.map((ts) => (
                <option key={ts.topic.id} value={ts.topic.id}>
                  {ds.tracks.find((t) => t.id === ts.topic.trackId)?.short} · {ts.topic.title}
                </option>
              ))}
            </select>
          </div>
          {practiceTopic && (
            <div className="grid grid-2" style={{ marginTop: 10 }}>
              <label className="field">
                <span>Attempted</span>
                <Stepper value={attempted} onChange={(v) => { setAttempted(v); if (solved > v) setSolved(v); }} />
              </label>
              <label className="field">
                <span>Solved without help</span>
                <Stepper value={solved} max={attempted} onChange={setSolved} />
              </label>
              <label className="field">
                <span>Time on problems</span>
                <Stepper value={practiceMin || attempted * ds.settings.practiceMinutes} step={5} max={600} onChange={setPracticeMin} format={fmtMinutes} />
              </label>
            </div>
          )}
        </>
      )}

      <h3 style={{ margin: '16px 0 8px' }}>How did it go?</h3>
      <div className="grid grid-2">
        <div className="field">
          <span>Understood</span>
          <Rating value={understood} onChange={setUnderstood} />
        </div>
        <div className="field">
          <span>Difficulty</span>
          <Rating value={difficulty} onChange={setDifficulty} />
        </div>
      </div>
      <input className="input" style={{ marginTop: 10 }} placeholder="Notes or what was hard (optional)" value={notes} onChange={(e) => setNotes(e.target.value)} />

      <div className="card" style={{ background: 'var(--card-2)', marginTop: 16, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <div>
          <div style={{ fontWeight: 600 }}>Actual time spent</div>
          <div className="tiny muted">{actual == null ? 'Estimated from lecture lengths' : `Estimate was ${fmtMinutes(computed)}`}</div>
        </div>
        <Stepper value={total} step={5} max={1440} onChange={(v) => setActual(v)} format={fmtMinutes} />
      </div>
      <div className="spacer" />
      <button className="btn primary block" disabled={!drafts.length && !notes.trim()} onClick={() => void save()}>
        Save{drafts.length ? ` · ${drafts.length} entr${drafts.length === 1 ? 'y' : 'ies'}` : ''}
      </button>
    </Sheet>
  );
}
