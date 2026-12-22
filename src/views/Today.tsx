import { useState } from 'react';
import { addDays, diffDays, fmtLong, fmtMinutes, fmtShort, relativeDay, startOfWeek } from '../engine/dates';
import { STAGE_LABEL, live } from '../engine/derive';
import { capacityFor } from '../engine/scheduler';
import { consistency, minutesByTrackInRange, totalMinutes } from '../engine/analytics';
import type { Log, Topic } from '../engine/types';
import { useApp } from '../state';
import { toggleRestDate, undoLogs } from '../store';
import { Bar, Icon, Ring, Stat } from '../ui/components';
import { ReflectionSheet, TaskRow } from './TaskRow';
import type { Route } from '../App';
import { SyncBadge } from './SyncBadge';

export function Today({ go }: { go: (r: Route) => void }) {
  const { ds, d, plan, days, todayDate } = useApp();
  const [reflect, setReflect] = useState<{ topic: Topic; prompt: string } | null>(null);
  const day = days[0];
  const target = plan.capacityToday;
  const done = plan.loggedToday;
  const pct = target ? Math.min(1, done / target) : done > 0 ? 1 : 0;
  const cons = consistency(ds, todayDate);
  const ws = startOfWeek(todayDate, ds.settings.weekStartsOn);
  let weekTarget = 0;
  for (let i = 0; i < 7; i++) weekTarget += capacityFor(ds, addDays(ws, i));
  const weekActual = [...minutesByTrackInRange(ds, ws, todayDate).values()].reduce((a, b) => a + b, 0);
  const mastered = [...d.tracks.values()].reduce((s, t) => s + t.topicsMastered, 0);
  const topicsTotal = [...d.tracks.values()].reduce((s, t) => s + t.topicsTotal, 0);
  const hasContent = ds.items.some((i) => !i.deleted);
  const todaysLogs = live(ds.logs)
    .filter((l) => l.date === todayDate && !l.backfill)
    .sort((a, b) => b.createdAt - a.createdAt);
  const revisions = plan.days
    .slice(0, 7)
    .flatMap((x) => x.tasks.filter((t) => t.type === 'revision'))
    .slice(0, 6);
  const isRest = day?.rest;
  const backlogCount = plan.backlog.carriedTasks + plan.backlog.overdueRevisions;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">{fmtLong(todayDate)}</div>
          <h1>Today</h1>
        </div>
        <SyncBadge onClick={() => go('settings')} />
      </div>

      {!hasContent && (
        <div className="card" style={{ marginBottom: 12 }}>
          <h3>Add your course lectures to get a plan</h3>
          <p className="muted small">
            StudyFlow never guesses lecture counts. In Courses, tap <b>Update from Apna College</b> to bring in your SigmaX lectures and progress in one go (or add them by hand).
          </p>
          <button className="btn primary" onClick={() => go('courses')}>
            <Icon name="courses" size={18} /> Add lectures
          </button>
        </div>
      )}

      <div className="card hero">
        <Ring value={pct} color={pct >= 1 ? 'var(--good)' : 'var(--accent)'}>
          <div>
            <div style={{ fontSize: 24, fontWeight: 700 }} className="num">
              {Math.round(pct * 100)}%
            </div>
            <div className="tiny muted">of today</div>
          </div>
        </Ring>
        <div className="hero-stats">
          <div className="hero-big num">
            {fmtMinutes(done)} <span className="muted" style={{ fontSize: 17, fontWeight: 500 }}>/ {fmtMinutes(target)}</span>
          </div>
          <div className="muted small">
            {isRest ? 'Rest day' : day && day.tasks.length ? `${day.tasks.length} task${day.tasks.length > 1 ? 's' : ''} left · ${fmtMinutes(day.planned)}` : done > 0 ? 'Plan finished for today' : 'Nothing planned'}
          </div>
          <div className="small" style={{ display: 'flex', alignItems: 'center', gap: 6, color: cons.streak ? '#ff9f0a' : 'var(--text-3)' }}>
            <Icon name="flame" size={16} /> {cons.streak} day streak
          </div>
        </div>
      </div>

      <div className="grid grid-4" style={{ marginTop: 12 }}>
        <Stat
          icon="layers"
          label="Backlog"
          value={backlogCount}
          sub={backlogCount ? `${plan.backlog.carriedTasks} carried · ${plan.backlog.overdueRevisions} overdue revisions` : 'Nothing missed'}
        />
        <Stat icon="calendar" label="This week" value={`${weekTarget ? Math.round((weekActual / weekTarget) * 100) : 0}%`} sub={`${fmtMinutes(weekActual)} of ${fmtMinutes(weekTarget)}`} />
        <Stat icon="clock" label="Learning time" value={fmtMinutes(totalMinutes(ds))} sub="All time, logged" />
        <Stat icon="trophy" label="Mastered" value={`${mastered}/${topicsTotal}`} sub="Topics" />
      </div>

      <div className="cols" style={{ marginTop: 6 }}>
        <div>
          <div className="section-title">
            <h2>Plan</h2>
            <button className="btn ghost sm" onClick={() => go('plan')}>
              Next 14 days <Icon name="chevron" size={15} />
            </button>
          </div>
          {isRest ? (
            <div className="card empty">
              <h3>Rest day</h3>
              <p>Nothing is scheduled today. Missed work isn't moved here.</p>
              {ds.settings.restDates.includes(todayDate) && (
                <button className="btn" onClick={() => void toggleRestDate(todayDate)}>
                  Study today after all
                </button>
              )}
            </div>
          ) : day && day.tasks.length ? (
            <div className="card flush">
              {day.tasks.map((t) => (
                <TaskRow key={t.key + t.date} task={t} onAfterDone={(topic, prompt) => setReflect({ topic, prompt })} />
              ))}
            </div>
          ) : (
            <div className="card empty">
              <h3>{done > 0 ? 'All done for today' : 'Nothing to schedule'}</h3>
              <p className="small">{done > 0 ? 'Anything else you log still counts toward your courses.' : hasContent ? 'All available time is used or your courses are complete.' : 'Add lectures to your courses first.'}</p>
            </div>
          )}

          {todaysLogs.length > 0 && (
            <>
              <div className="section-title">
                <h2>Done today</h2>
                <span className="muted small num">{fmtMinutes(done)}</span>
              </div>
              <div className="card flush">
                {todaysLogs.map((l) => (
                  <DoneRow key={l.id} log={l} />
                ))}
              </div>
            </>
          )}
        </div>

        <div>
          <div className="section-title">
            <h2>Revisions</h2>
            {plan.backlog.overdueRevisions > 0 && <span className="chip bad">{plan.backlog.overdueRevisions} overdue</span>}
          </div>
          <div className="card flush">
            {revisions.length ? (
              revisions.map((t) => (
                <div className="row" key={t.key}>
                  <span className="track-bar" style={{ background: ds.tracks.find((x) => x.id === t.trackId)?.color, minHeight: 30 }} />
                  <div className="row-main">
                    <div className="row-title">{t.title.replace(/^Revise /, '')}</div>
                    <div className="row-sub">{STAGE_LABEL[t.stage!]} revision</div>
                  </div>
                  <span className={`chip ${t.overdueDays ? 'bad' : t.date === todayDate ? 'accent' : ''}`}>
                    {relativeDay(t.date, todayDate)}
                    {t.overdueDays ? ` · ${t.overdueDays}d late` : ''}
                  </span>
                </div>
              ))
            ) : (
              <div className="empty small">Revisions appear here once you finish a topic.</div>
            )}
          </div>

          <div className="section-title">
            <h2>Courses</h2>
            <button className="btn ghost sm" onClick={() => go('courses')}>
              All <Icon name="chevron" size={15} />
            </button>
          </div>
          <div className="card">
            {d.activeTracks.map((t, i) => {
              const st = d.tracks.get(t.id)!;
              const eta = plan.eta.get(t.id);
              const late = eta && t.targetDate ? diffDays(eta, t.targetDate) : 0;
              return (
                <div key={t.id} style={{ marginTop: i ? 16 : 0 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, marginBottom: 6 }}>
                    <span style={{ fontWeight: 600, display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span className="dot" style={{ background: t.color }} />
                      {t.short}
                    </span>
                    <span className="num small">
                      {Math.round(st.pct)}% <span className="faint">· {st.itemsDone}/{st.itemsTotal}</span>
                    </span>
                  </div>
                  <Bar value={st.pct} color={t.color} />
                  <div className="tiny muted" style={{ marginTop: 5 }}>
                    {st.itemsTotal === 0 ? 'No lectures added yet' : eta ? `Finishes ${fmtShort(eta)}` : plan.etaReason.get(t.id)}
                    {t.targetDate && eta && (late > 0 ? <span style={{ color: '#ff6961' }}> · {late}d after target</span> : <span style={{ color: '#30d158' }}> · on track for {fmtShort(t.targetDate)}</span>)}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
      {reflect && <ReflectionSheet topic={reflect.topic} prompt={reflect.prompt} onClose={() => setReflect(null)} />}
    </div>
  );
}

function DoneRow({ log }: { log: Log }) {
  const { ds, d } = useApp();
  const track = ds.tracks.find((t) => t.id === log.trackId);
  const topic = log.topicId ? d.topics.get(log.topicId)?.topic : undefined;
  const item = log.itemId ? d.items.get(log.itemId)?.item : undefined;
  let title = '';
  if (log.kind === 'item') title = item ? `${log.complete ? '' : 'Part of '}${item.title}` : 'Lecture';
  else if (log.kind === 'revision') title = `${log.stage ? STAGE_LABEL[log.stage] : ''} revision · ${topic?.title ?? ''}`;
  else if (log.kind === 'implement') title = `${log.implemented ? 'Implemented' : 'Tried implementing'} ${topic?.title ?? ''}`;
  else if (log.kind === 'practice') title = `${log.solvedUnaided ?? 0}/${log.attempted ?? 0} solved without help · ${topic?.title ?? ''}`;
  else title = `Note on ${topic?.title ?? ''}${log.understood ? ` · understanding ${log.understood}/5` : ''}`;
  return (
    <div className="row">
      <span className="dot" style={{ background: track?.color }} />
      <div className="row-main">
        <div className="row-title" style={{ fontWeight: 500 }}>{title}</div>
        {log.notes && <div className="row-sub">{log.notes}</div>}
      </div>
      {log.minutesSpent > 0 && <span className="faint small num">{fmtMinutes(log.minutesSpent)}</span>}
      <button className="icon-btn" aria-label="Undo" title="Undo" onClick={() => void undoLogs([log.id])}>
        <Icon name="undo" size={15} />
      </button>
    </div>
  );
}
