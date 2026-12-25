import { useState } from 'react';
import { CSV_HEADER, exportCSV, type CsvImportResult } from '../engine/csv';
import { addDays, fmtMinutes, fmtShort } from '../engine/dates';
import { STAGE_LABEL, type TopicState } from '../engine/derive';
import { REVISION_STAGES, type ItemKind, type Topic, type Track } from '../engine/types';
import { useApp } from '../state';
import {
  addTopicWithItems,
  deleteItem,
  deleteTopic,
  importCourseCSV,
  logImplement,
  logItemProgress,
  logReflection,
  markDoneUpTo,
  saveTrack,
  undoLogs,
  updateItem,
  updateTopic,
} from '../store';
import { Bar, download, Icon, Rating, Sheet, Stepper, Switch, useToast } from '../ui/components';
import { PracticeSheet } from './TaskRow';
import { ApnaImport } from './ApnaImport';

export function Courses() {
  const { ds, d, plan } = useApp();
  const [open, setOpen] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [apna, setApna] = useState(false);
  const track = open ? ds.tracks.find((t) => t.id === open) : null;
  if (track) return <TrackDetail track={track} onBack={() => setOpen(null)} />;
  const tracks = ds.tracks.filter((t) => !t.deleted).sort((a, b) => a.priority - b.priority);
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">Apna College SigmaX</div>
          <h1>Courses</h1>
        </div>
        <div className="row-actions">
          <button className="btn primary sm" onClick={() => setApna(true)}>
            <Icon name="repeat" size={15} /> Update from Apna College
          </button>
        </div>
      </div>
      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))' }}>
        {tracks.map((t) => {
          const st = d.tracks.get(t.id);
          const eta = plan.eta.get(t.id);
          return (
            <button key={t.id} className="card" style={{ textAlign: 'left', border: 0, cursor: 'pointer', opacity: t.active ? 1 : 0.55 }} onClick={() => setOpen(t.id)}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 650 }}>
                  <span className="dot" style={{ background: t.color, width: 10, height: 10 }} />
                  {t.name}
                </span>
                <span className="faint">
                  <Icon name="chevron" size={17} />
                </span>
              </div>
              <div style={{ fontSize: 30, fontWeight: 700, letterSpacing: '-0.02em' }} className="num">
                {st ? Math.round(st.pct) : 0}%
              </div>
              <div className="small muted num" style={{ marginBottom: 10 }}>
                {st?.itemsDone ?? 0} of {st?.itemsTotal ?? 0} done · {fmtMinutes(st?.remainingMin ?? 0)} left
              </div>
              <Bar value={st?.pct ?? 0} color={t.color} />
              <div className="tiny muted" style={{ marginTop: 8 }}>
                {!t.active ? 'Paused' : st?.itemsTotal ? (eta ? `Est. finish ${fmtShort(eta)}` : plan.etaReason.get(t.id)) : 'No lectures yet: tap to add'} · {t.goal && t.weight <= 0 ? 'paced by its milestones' : `${t.weight}% of course time`}
              </div>
            </button>
          );
        })}
      </div>
      <div className="card" style={{ marginTop: 16 }}>
        <h3>Course data</h3>
        <p className="small muted">
          Lecture lists come only from you: use <b>Update from Apna College</b> (recommended, it also brings your progress), add topics by hand, or paste a CSV with columns <span className="kbd">{CSV_HEADER}</span>. Leave duration empty for 30 minutes.
        </p>
        <div className="row-actions" style={{ flexWrap: 'wrap' }}>
          <button className="btn sm" onClick={() => setImporting(true)}>
            <Icon name="upload" size={15} /> Import CSV
          </button>
          <button className="btn sm" onClick={() => download('studyflow-template.csv', `${CSV_HEADER}\nJava DSA,<module>,<topic>,<lecture title>,lecture,30,\n`, 'text/csv')}>
            <Icon name="download" size={15} /> Template
          </button>
          <button className="btn sm" onClick={() => download('studyflow-courses.csv', exportCSV(ds.tracks, ds.topics, ds.items), 'text/csv')}>
            <Icon name="download" size={15} /> Export current courses
          </button>
        </div>
      </div>
      {importing && <ImportSheet onClose={() => setImporting(false)} />}
      {apna && <ApnaImport onClose={() => setApna(false)} />}
    </div>
  );
}

function ImportSheet({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState('');
  const [result, setResult] = useState<CsvImportResult | null>(null);
  return (
    <Sheet title="Import lectures from CSV" onClose={onClose}>
      {!result ? (
        <>
          <p className="small muted" style={{ marginTop: 0 }}>
            One row per lecture or problem, in course order. Columns: <span className="kbd">{CSV_HEADER}</span>. The course must be one of: Java DSA, DSA Problem Solving, English Aptitude, Full Stack Web Development (or Problem Solving / Aptitude / Web Dev). New rows are added after what each course already has.
          </p>
          <input
            type="file"
            accept=".csv,text/csv"
            className="input"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (f) setText(await f.text());
            }}
          />
          <div className="spacer" />
          <textarea className="input" rows={8} placeholder={`${CSV_HEADER}\n...`} value={text} onChange={(e) => setText(e.target.value)} />
          <div className="spacer" />
          <button className="btn primary block" disabled={!text.trim()} onClick={async () => setResult(await importCourseCSV(text))}>
            Import
          </button>
        </>
      ) : (
        <>
          {result.summary.length ? (
            <div className="card flush" style={{ background: 'var(--card-2)' }}>
              {result.summary.map((s) => (
                <div className="row" key={s.trackName}>
                  <div className="row-main">{s.trackName}</div>
                  <span className="chip good">
                    +{s.items} items · {s.topics} new topics
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p>Nothing was imported.</p>
          )}
          {result.errors.length > 0 && (
            <div className="callout warn" style={{ marginTop: 12 }}>
              <b>{result.errors.length} row(s) skipped</b>
              <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                {result.errors.slice(0, 8).map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            </div>
          )}
          <div className="spacer" />
          <button className="btn primary block" onClick={onClose}>
            Done
          </button>
        </>
      )}
    </Sheet>
  );
}

function TrackDetail({ track, onBack }: { track: Track; onBack: () => void }) {
  const { d, plan } = useApp();
  const [adding, setAdding] = useState(false);
  const st = d.tracks.get(track.id)!;
  const topics = d.topicsByTrack.get(track.id) ?? [];
  const modules: { name: string; topics: Topic[] }[] = [];
  for (const tp of topics) {
    const m = modules.find((x) => x.name === tp.module);
    if (m) m.topics.push(tp);
    else modules.push({ name: tp.module, topics: [tp] });
  }
  const eta = plan.eta.get(track.id);
  const lateCount = topics.filter((tp) => {
    const f = plan.milestones.get(tp.id);
    return tp.dueDate && f && f > tp.dueDate;
  }).length;
  return (
    <div className="page">
      <button className="btn ghost sm" onClick={onBack} style={{ marginLeft: -8 }}>
        <Icon name="back" size={16} /> Courses
      </button>
      <div className="page-head" style={{ marginTop: 4 }}>
        <div>
          <div className="eyebrow" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span className="dot" style={{ background: track.color }} /> {track.goal && track.weight <= 0 ? 'Paced by its milestone dates' : `${track.weight}% of course time`}
          </div>
          <h1>{track.name}</h1>
        </div>
        <button className="btn primary sm" onClick={() => setAdding(true)}>
          <Icon name="plus" size={15} /> {track.goal ? 'Add tasks' : 'Add topic'}
        </button>
      </div>
      <div className="grid grid-4">
        <div className="card stat">
          <div className="stat-label">Progress</div>
          <div className="stat-value num">{Math.round(st.pct)}%</div>
          <div className="stat-sub">
            {st.itemsDone}/{st.itemsTotal} {track.goal ? 'tasks' : 'items'}
          </div>
        </div>
        <div className="card stat">
          <div className="stat-label">Remaining</div>
          <div className="stat-value num">{fmtMinutes(st.remainingMin)}</div>
          <div className="stat-sub">of {fmtMinutes(st.minutesTotal)}</div>
        </div>
        <div className="card stat">
          <div className="stat-label">Est. finish</div>
          <div className="stat-value">{eta ? fmtShort(eta) : '—'}</div>
          <div className="stat-sub">{eta ? 'At current hours' : plan.etaReason.get(track.id)}</div>
        </div>
        {track.goal ? (
          <div className="card stat">
            <div className="stat-label">Milestones</div>
            <div className="stat-value num">
              {st.topicsMastered}/{st.topicsTotal}
            </div>
            <div className="stat-sub">{lateCount ? `${lateCount} planned late` : 'all on time'}</div>
          </div>
        ) : (
          <div className="card stat">
            <div className="stat-label">Mastered</div>
            <div className="stat-value num">
              {st.topicsMastered}/{st.topicsTotal}
            </div>
            <div className="stat-sub">topics</div>
          </div>
        )}
      </div>
      {track.goal ? (
        <div className="card" style={{ marginTop: 12 }}>
          <p className="small muted" style={{ margin: 0 }}>
            Each milestone below has a due date (some also a start date). StudyFlow gives {track.short} the minutes a day that finish every milestone on time, up to half a day, and your courses share the rest. Change a date and the plan follows. Ticking a task asks for no rating and creates no revisions.
          </p>
        </div>
      ) : (
      <div className="card" style={{ marginTop: 12 }}>
        <div className="form-grid">
          <label className="field">
            <span>Target date (optional: StudyFlow then paces this course to finish by it)</span>
            <input className="input" type="date" value={track.targetDate ?? ''} onChange={(e) => void saveTrack(track.id, { targetDate: e.target.value || null })} />
          </label>
          <label className="field">
            <span>Mastery steps</span>
            <div className="chips" style={{ minHeight: 40, alignItems: 'center' }}>
              <button className={`chip ${track.mastery.implement ? 'accent' : ''}`} style={{ border: 0 }} onClick={() => void saveTrack(track.id, { mastery: { ...track.mastery, implement: !track.mastery.implement } })}>
                Implement yourself
              </button>
              <button className={`chip ${track.mastery.practice ? 'accent' : ''}`} style={{ border: 0 }} onClick={() => void saveTrack(track.id, { mastery: { ...track.mastery, practice: !track.mastery.practice } })}>
                Practice problems
              </button>
            </div>
          </label>
        </div>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--sep)' }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 600 }}>Syllabus first{track.syllabusFirst ? ' · on, automatic' : ''}</div>
            <div className="small muted" style={{ marginTop: 2 }}>
              {track.syllabusFirst
                ? 'Lectures come first, with light revision so you don’t forget: one short review about a week after each topic, at most 10% of a day. When the last lecture is done, this course’s whole share of time switches to the full revision by itself (30-day reviews and topics done before StudyFlow), then implement/practice tasks and practice-session recordings. Nothing to press.'
                : 'Off: each topic gets same-day, next-day, 7-day and 30-day reviews and its practice right after you watch it.'}
            </div>
            {track.syllabusFirst && plan.syllabusDone.get(track.id) && (
              <div className="small" style={{ marginTop: 4 }}>
                Last lecture planned {fmtShort(addDays(plan.syllabusDone.get(track.id)!, -1))} · full revision from {fmtShort(plan.syllabusDone.get(track.id)!)}
              </div>
            )}
          </div>
          <Switch on={!!track.syllabusFirst} label="Syllabus first" onChange={(v) => void saveTrack(track.id, { syllabusFirst: v })} />
        </div>
        {track.targetDate && eta && (
          <p className="small" style={{ marginBottom: 0, color: eta > track.targetDate ? '#ff6961' : '#30d158' }}>
            {eta > track.targetDate
              ? `At your current hours this course finishes ${fmtShort(eta)}, after your target. Add study hours, raise its share in Settings, or move the target.`
              : `On track: estimated ${fmtShort(eta)}, target ${fmtShort(track.targetDate)}.`}
          </p>
        )}
      </div>
      )}

      {!topics.length && (
        <div className="card empty" style={{ marginTop: 12 }}>
          <h3>No topics yet</h3>
          <p className="small">Add topics with their lecture count and length from SigmaX, or import a CSV from the Courses page. Then use "Mark done up to here" on your current lecture.</p>
        </div>
      )}

      {modules.map((m) => (
        <div key={m.name}>
          <div className="section-title">
            <h2>{m.name || 'Topics'}</h2>
          </div>
          <div className="card flush">
            {m.topics.map((tp) => (
              <TopicBlock key={tp.id} ts={d.topics.get(tp.id)!} track={track} />
            ))}
          </div>
        </div>
      ))}
      {adding && <AddTopicSheet track={track} onClose={() => setAdding(false)} />}
    </div>
  );
}

function TopicBlock({ ts, track }: { ts: TopicState; track: Track }) {
  if (track.goal) return <MilestoneBlock ts={ts} track={track} />;
  return <CourseTopicBlock ts={ts} track={track} />;
}

function MilestoneBlock({ ts, track }: { ts: TopicState; track: Track }) {
  const { d, plan, todayDate } = useApp();
  const toast = useToast();
  const [open, setOpen] = useState(!ts.watched && (d.topicsByTrack.get(track.id) ?? []).find((tp) => !d.topics.get(tp.id)?.watched)?.id === ts.topic.id);
  const items = (d.itemsByTrack.get(track.id) ?? []).filter((i) => i.topicId === ts.topic.id);
  const tp = ts.topic;
  const finish = plan.milestones.get(tp.id);
  const late = tp.dueDate && finish ? Math.max(0, Math.round((Date.parse(finish) - Date.parse(tp.dueDate)) / 864e5)) : 0;
  return (
    <div>
      <div className="row task" onClick={() => setOpen(!open)}>
        <span className="faint" style={{ transform: open ? 'rotate(90deg)' : 'none', transition: 'transform .2s', display: 'grid' }}>
          <Icon name="chevron" size={16} />
        </span>
        <div className="row-main">
          <div className="row-title">{tp.title}</div>
          <div className="chips" style={{ marginTop: 5 }}>
            <span className={`chip ${ts.watched ? 'good' : ''}`}>
              {ts.itemsDone}/{ts.itemsTotal} done
            </span>
            {tp.startDate && tp.startDate > todayDate && <span className="chip">Starts {fmtShort(tp.startDate)}</span>}
            {tp.dueDate && <span className={`chip ${ts.watched ? 'good' : late ? 'bad' : 'accent'}`}>Due {fmtShort(tp.dueDate)}</span>}
            {!ts.watched && finish && <span className={`chip ${late ? 'bad' : 'good'}`}>{late ? `Planned ${fmtShort(finish)} · ${late}d late` : `On time · planned ${fmtShort(finish)}`}</span>}
          </div>
        </div>
      </div>
      {open && (
        <div style={{ background: 'var(--card-2)' }}>
          <div className="topic-items">
            {items.map((it) => {
              const is = d.items.get(it.id)!;
              return (
                <div className="row" key={it.id}>
                  <button
                    className={`check ${is.done ? 'on' : ''}`}
                    aria-label={is.done ? 'Done' : `Mark ${it.title} done today`}
                    disabled={is.done}
                    onClick={async () => {
                      const { ids } = await logItemProgress(it, is.remaining, is.remaining);
                      toast(`Done: ${it.title}`, { label: 'Undo', run: () => void undoLogs(ids) });
                    }}
                  >
                    <Icon name="check" size={14} stroke={2.6} />
                  </button>
                  <div className="row-main">
                    <div className="row-title" style={{ fontWeight: 500 }}>{it.title}</div>
                    <div className="row-sub">
                      Task · {is.done ? `done ${is.completedOn ? fmtShort(is.completedOn) : ''}` : is.doneMin ? `${fmtMinutes(is.doneMin)} of ${fmtMinutes(it.durationMin)}` : fmtMinutes(it.durationMin)}
                    </div>
                  </div>
                  <div className="row-actions">
                    <input
                      className="input"
                      type="number"
                      min={1}
                      max={600}
                      aria-label="Minutes"
                      style={{ width: 64, minHeight: 30, padding: '4px 8px' }}
                      defaultValue={it.durationMin}
                      onBlur={(e) => {
                        const v = Math.round(Number(e.target.value));
                        if (v > 0 && v <= 600 && v !== it.durationMin) void updateItem(it.id, { durationMin: v });
                      }}
                    />
                    <button className="icon-btn" aria-label="Delete task" onClick={() => confirm(`Delete "${it.title}"?`) && void deleteItem(it.id)}>
                      <Icon name="trash" size={14} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
          <div className="form-grid" style={{ padding: '12px 16px 16px' }}>
            <label className="field">
              <span>Not before (optional)</span>
              <input className="input" type="date" value={tp.startDate ?? ''} onChange={(e) => void updateTopic(tp.id, { startDate: e.target.value || null })} />
            </label>
            <label className="field">
              <span>Due by</span>
              <input className="input" type="date" value={tp.dueDate ?? ''} onChange={(e) => void updateTopic(tp.id, { dueDate: e.target.value || null })} />
            </label>
          </div>
        </div>
      )}
    </div>
  );
}

function CourseTopicBlock({ ts, track }: { ts: TopicState; track: Track }) {
  const { d } = useApp();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [practice, setPractice] = useState(false);
  const items = (d.itemsByTrack.get(track.id) ?? []).filter((i) => i.topicId === ts.topic.id);
  const tp = ts.topic;
  return (
    <div>
      <div className="row task" onClick={() => setOpen(!open)}>
        <span className="faint" style={{ transform: open ? 'rotate(90deg)' : 'none', transition: 'transform .2s', display: 'grid' }}>
          <Icon name="chevron" size={16} />
        </span>
        <div className="row-main">
          <div className="row-title">{tp.title}</div>
          <div className="chips" style={{ marginTop: 5 }}>
            <span className={`chip ${ts.watched ? 'good' : ''}`}>
              {ts.itemsDone}/{ts.itemsTotal} watched
            </span>
            {REVISION_STAGES.map((s) => (
              <span key={s} className={`chip ${ts.revisionsDone[s] ? 'good' : ts.next?.stage === s ? 'accent' : ''}`} title={`${STAGE_LABEL[s]} revision`}>
                {s}
              </span>
            ))}
            {ts.understood ? <span className="chip">Understood {ts.understood}/5</span> : null}
            {track.mastery.implement && <span className={`chip ${ts.implemented ? 'good' : ''}`}>{ts.implemented ? 'Implemented' : 'Not implemented'}</span>}
            {track.mastery.practice && tp.problemsTarget > 0 && (
              <span className={`chip ${ts.solvedUnaided >= tp.problemsTarget ? 'good' : ''}`}>
                {ts.solvedUnaided}/{tp.problemsTarget} solved
              </span>
            )}
            {ts.mastered && <span className="chip good">★ Mastered</span>}
          </div>
        </div>
      </div>
      {open && (
        <div style={{ background: 'var(--card-2)' }}>
          <div className="topic-items">
            {items.map((it) => {
              const is = d.items.get(it.id)!;
              return (
                <div className="row" key={it.id}>
                  <button
                    className={`check ${is.done ? 'on' : ''}`}
                    aria-label={is.done ? 'Done' : `Mark ${it.title} done today`}
                    disabled={is.done}
                    onClick={async () => {
                      const { ids } = await logItemProgress(it, is.remaining, is.remaining);
                      toast(`Done: ${it.title}`, { label: 'Undo', run: () => void undoLogs(ids) });
                    }}
                  >
                    <Icon name="check" size={14} stroke={2.6} />
                  </button>
                  <div className="row-main">
                    <div className="row-title" style={{ fontWeight: 500 }}>{it.title}</div>
                    <div className="row-sub">
                      {it.kind === 'problem' ? 'Problem' : 'Lecture'} · {is.done ? (is.backfilled ? 'done before StudyFlow' : `done ${is.completedOn ? fmtShort(is.completedOn) : ''}`) : is.doneMin ? `${fmtMinutes(is.doneMin)} of ${fmtMinutes(it.durationMin)}` : fmtMinutes(it.durationMin)}
                    </div>
                  </div>
                  <div className="row-actions">
                    {!is.done && (
                      <button
                        className="btn sm"
                        title="Mark this and everything before it in the course as already done"
                        onClick={async () => {
                          const n = await markDoneUpTo(it);
                          toast(`${n} item${n === 1 ? '' : 's'} marked as done before StudyFlow`);
                        }}
                      >
                        Done up to here
                      </button>
                    )}
                    <input
                      className="input"
                      type="number"
                      min={1}
                      max={600}
                      aria-label="Minutes"
                      style={{ width: 64, minHeight: 30, padding: '4px 8px' }}
                      defaultValue={it.durationMin}
                      onBlur={(e) => {
                        const v = Math.round(Number(e.target.value));
                        if (v > 0 && v <= 600 && v !== it.durationMin) void updateItem(it.id, { durationMin: v });
                      }}
                    />
                    <button className="icon-btn" aria-label="Delete item" onClick={() => confirm(`Delete "${it.title}"?`) && void deleteItem(it.id)}>
                      <Icon name="trash" size={14} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
          <div style={{ padding: '12px 16px 16px', display: 'grid', gap: 12 }}>
            <div className="field">
              <span>How well do you understand {tp.title}?</span>
              <Rating value={ts.understood} onChange={(v) => v && void logReflection(tp, { understood: v })} labels={['Lost', 'Could teach it']} />
            </div>
            <div className="row-actions" style={{ flexWrap: 'wrap' }}>
              {track.mastery.implement && !ts.implemented && (
                <button className="btn sm" onClick={async () => {
                  const ids = await logImplement(tp, true, 0);
                  toast('Marked implemented without help', { label: 'Undo', run: () => void undoLogs(ids) });
                }}>
                  <Icon name="code" size={15} /> Implemented without help
                </button>
              )}
              <button className="btn sm" onClick={() => setPractice(true)}>
                Log problems
              </button>
              <label className="small muted" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                Problems target
                <Stepper value={tp.problemsTarget} max={50} onChange={(v) => void updateTopic(tp.id, { problemsTarget: v })} />
              </label>
              <button className="btn sm danger" onClick={() => confirm(`Delete topic "${tp.title}" and its ${items.length} items?`) && void deleteTopic(tp.id)}>
                Delete topic
              </button>
            </div>
          </div>
        </div>
      )}
      {practice && <PracticeSheet topic={tp} minutes={0} onClose={() => setPractice(false)} />}
    </div>
  );
}

function AddTopicSheet({ track, onClose }: { track: Track; onClose: () => void }) {
  const { d } = useApp();
  const toast = useToast();
  const lastModule = (d.topicsByTrack.get(track.id) ?? []).at(-1)?.module ?? '';
  const [module, setModule] = useState(lastModule);
  const [title, setTitle] = useState('');
  const [count, setCount] = useState(1);
  const [duration, setDuration] = useState(30);
  const [kind, setKind] = useState<ItemKind>(track.goal ? 'task' : track.id === 'dsa-practice' ? 'problem' : 'lecture');
  const [problemsTarget, setProblemsTarget] = useState(track.mastery.practice ? 3 : 0);
  const [titles, setTitles] = useState('');
  const lines = titles.split('\n').map((s) => s.trim()).filter(Boolean);
  const n = lines.length || count;
  return (
    <Sheet title={`Add to ${track.short}`} onClose={onClose}>
      <div className="form-grid">
        <label className="field">
          <span>Module / section</span>
          <input className="input" value={module} onChange={(e) => setModule(e.target.value)} placeholder="e.g. Sorting" />
        </label>
        <label className="field">
          <span>Topic</span>
          <input className="input" autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Merge Sort" />
        </label>
      </div>
      <div className="spacer" />
      <div className="form-grid">
        <label className="field">
          <span>Type</span>
          <select className="input" value={kind} onChange={(e) => setKind(e.target.value as ItemKind)}>
            {track.goal && <option value="task">Tasks</option>}
            <option value="lecture">Lectures</option>
            <option value="problem">Problems</option>
          </select>
        </label>
        <label className="field">
          <span>How many</span>
          <Stepper value={n} min={1} max={200} onChange={setCount} />
        </label>
        <label className="field">
          <span>Minutes each</span>
          <Stepper value={duration} min={5} max={600} step={5} onChange={setDuration} format={fmtMinutes} />
        </label>
        {track.mastery.practice && (
          <label className="field">
            <span>Problems to solve unaided</span>
            <Stepper value={problemsTarget} max={50} onChange={setProblemsTarget} />
          </label>
        )}
      </div>
      <div className="spacer" />
      <label className="field">
        <span>Titles, one per line (optional, overrides "how many")</span>
        <textarea className="input" rows={4} value={titles} onChange={(e) => setTitles(e.target.value)} placeholder={'Merge Sort – intuition\nMerge Sort – code'} />
      </label>
      <div className="spacer" />
      <button
        className="btn primary block"
        disabled={!title.trim()}
        onClick={async () => {
          await addTopicWithItems({ trackId: track.id, module, title, count: n, duration, kind, problemsTarget, itemTitles: lines.length ? lines : undefined });
          toast(`Added ${title} (${n} ${kind === 'problem' ? 'problems' : kind === 'task' ? 'tasks' : 'lectures'})`);
          onClose();
        }}
      >
        Add {n} {kind === 'problem' ? 'problem' : kind === 'task' ? 'task' : 'lecture'}
        {n > 1 ? 's' : ''} · {fmtMinutes(n * duration)}
      </button>
    </Sheet>
  );
}
