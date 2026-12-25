import { useState } from 'react';
import { addDays, diffDays, fmtLong, fmtMinutes, fmtShort, relativeDay, startOfWeek } from '../engine/dates';
import { STAGE_LABEL, live } from '../engine/derive';
import { capacityFor } from '../engine/scheduler';
import { consistency, minutesByTrackInRange, totalMinutes } from '../engine/analytics';
import type { Log, Topic } from '../engine/types';
import { useApp } from '../state';
import { dismissGsocNotice, keepOldGsocHours, toggleRestDate, undoLogs } from '../store';
import { GSOC_APPLY_CLOSES, GSOC_APPLY_OPENS, GSOC_ORG, GSOC_READY_BY, GSOC_TRACK_ID, daysToApply } from '../engine/gsoc';
import { Bar, Icon, Ring, Stat } from '../ui/components';
import { ReflectionSheet, TaskRow } from './TaskRow';
import type { Route } from '../App';
import { SyncBadge } from './SyncBadge';

export function Today({ go }: { go: (r: Route) => void }) {
  const { ds, d, plan, todayDate } = useApp();
  const [reflect, setReflect] = useState<{ topic: Topic; prompt: string } | null>(null);
  const day = plan.days[0];
  const target = plan.capacityToday;
  const done = plan.loggedToday;
  const pct = target ? Math.min(1, done / target) : done > 0 ? 1 : 0;
  const cons = consistency(ds, todayDate);
  const ws = startOfWeek(todayDate, ds.settings.weekStartsOn);
  let weekTarget = 0;
  for (let i = 0; i < 7; i++) weekTarget += capacityFor(ds, addDays(ws, i));
  const weekActual = [...minutesByTrackInRange(ds, ws, todayDate).values()].reduce((a, b) => a + b, 0);
  const courseStates = [...d.tracks.values()].filter((t) => !t.track.goal);
  const mastered = courseStates.reduce((s, t) => s + t.topicsMastered, 0);
  const topicsTotal = courseStates.reduce((s, t) => s + t.topicsTotal, 0);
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

      <GsocNotice />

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

          <GsocCard go={go} />

          <div className="section-title">
            <h2>Courses</h2>
            <button className="btn ghost sm" onClick={() => go('courses')}>
              All <Icon name="chevron" size={15} />
            </button>
          </div>
          <div className="card">
            {d.activeTracks.filter((t) => !t.goal).map((t, i) => {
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
                    {st.itemsTotal === 0
                      ? 'No lectures added yet'
                      : t.syllabusFirst && plan.syllabusDone.get(t.id)
                        ? `Syllabus done ${fmtShort(addDays(plan.syllabusDone.get(t.id)!, -1))}, then full revision`
                        : eta
                          ? `Finishes ${fmtShort(eta)}`
                          : plan.etaReason.get(t.id)}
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

function hoursLabel(m: number) {
  return fmtMinutes(m);
}

function GsocNotice() {
  const { ds, d } = useApp();
  const s = ds.settings;
  const track = ds.tracks.find((t) => t.id === GSOC_TRACK_ID && !t.deleted);
  if (!track || !s.gsocVersion || s.gsocNoticeSeen) return null;
  const tasks = (d.itemsByTrack.get(GSOC_TRACK_ID) ?? []).length;
  const milestones = (d.topicsByTrack.get(GSOC_TRACK_ID) ?? []).length;
  const done = d.tracks.get(GSOC_TRACK_ID)?.itemsDone ?? 0;
  const prev = s.gsocPrevWeekdayMinutes;
  const wk = (xs: number[]) => xs[1] || xs.find((x) => x > 0) || 0;
  const we = (xs: number[]) => xs[6] || xs[0] || 0;
  return (
    <div className="card" style={{ marginBottom: 12, borderLeft: `4px solid ${track.color}` }}>
      <h3 style={{ marginTop: 0 }}>GSoC 2027: your {GSOC_ORG} plan</h3>
      <p className="small muted" style={{ marginTop: 4 }}>
        {tasks} tasks in {milestones} milestones, in the order of the SigmaX GSoC session (each must-watch part sits right before the step it explains): Gradle and JUnit with your SigmaX DSA code this week, {GSOC_ORG} running on your Mac by {fmtShort('2027-01-10')}, first pull requests (plus one small fix in OpenMRS as a safety net) by {fmtShort('2027-02-17')}, proposal ready by {fmtShort(GSOC_READY_BY)} (applications open {fmtShort(GSOC_APPLY_OPENS)}).
        {done > 0 ? ` ${done} task${done === 1 ? '' : 's'} already done are ticked.` : ''} SigmaX stays first: your courses and progress are unchanged.
      </p>
      {prev && (
        <p className="small" style={{ marginTop: 4 }}>
          To keep your courses on pace, daily time is now <b>{hoursLabel(wk(s.weekdayMinutes))}</b> on weekdays (was {hoursLabel(wk(prev))}) and <b>{hoursLabel(we(s.weekdayMinutes))}</b> on weekends (was {hoursLabel(we(prev))}).
        </p>
      )}
      <div className="row-actions" style={{ flexWrap: 'wrap' }}>
        <button className="btn primary sm" onClick={() => void dismissGsocNotice()}>
          OK
        </button>
        {prev && (
          <button className="btn sm" onClick={() => void keepOldGsocHours()}>
            Keep my old hours
          </button>
        )}
      </div>
      {prev && <p className="tiny faint" style={{ marginBottom: 0 }}>With your old hours GSoC still keeps its dates; your courses finish about 1–2 weeks later.</p>}
    </div>
  );
}

function GsocCard({ go }: { go: (r: Route) => void }) {
  const { d, plan, todayDate } = useApp();
  const track = d.activeTracks.find((t) => t.id === GSOC_TRACK_ID);
  if (!track) return null;
  const st = d.tracks.get(track.id)!;
  const topics = d.topicsByTrack.get(track.id) ?? [];
  const next = topics.find((tp) => !d.topics.get(tp.id)?.watched);
  const ns = next ? d.topics.get(next.id)! : undefined;
  const finish = next ? plan.milestones.get(next.id) : undefined;
  const late = next?.dueDate && finish ? diffDays(finish, next.dueDate) : 0;
  const days = daysToApply(todayDate);
  const doneTopics = topics.filter((tp) => d.topics.get(tp.id)?.watched).length;
  return (
    <>
      <div className="section-title">
        <h2>GSoC 2027</h2>
        <button className="btn ghost sm" onClick={() => go('courses')}>
          Milestones <Icon name="chevron" size={15} />
        </button>
      </div>
      <div className="card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, marginBottom: 6 }}>
          <span style={{ fontWeight: 600, display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className="dot" style={{ background: track.color }} />
            {days > 0 ? `Applications open in ${days} day${days === 1 ? '' : 's'}` : todayDate <= GSOC_APPLY_CLOSES ? 'Applications are open' : 'Applications closed'}
          </span>
          <span className="num small">
            {Math.round(st.pct)}% <span className="faint">· {st.itemsDone}/{st.itemsTotal} tasks</span>
          </span>
        </div>
        <Bar value={st.pct} color={track.color} />
        {next && ns ? (
          <div style={{ marginTop: 10 }}>
            <div className="small" style={{ fontWeight: 600 }}>
              Next milestone · {doneTopics + 1} of {topics.length}
            </div>
            <div className="small">{next.title}</div>
            <div className="tiny muted" style={{ marginTop: 3 }}>
              {ns.itemsDone}/{ns.itemsTotal} done
              {next.startDate && next.startDate > todayDate ? ` · starts ${fmtShort(next.startDate)}` : ''}
              {next.dueDate ? ` · due ${fmtShort(next.dueDate)}` : ''}
              {next.dueDate &&
                (finish ? (
                  late > 0 ? (
                    <span style={{ color: '#ff6961' }}> · planned {fmtShort(finish)}, {late}d late: add time or move a date</span>
                  ) : (
                    <span style={{ color: '#30d158' }}> · on time (planned {fmtShort(finish)})</span>
                  )
                ) : null)}
            </div>
          </div>
        ) : (
          <div className="tiny muted" style={{ marginTop: 8 }}>All milestones done.</div>
        )}
      </div>
    </>
  );
}
