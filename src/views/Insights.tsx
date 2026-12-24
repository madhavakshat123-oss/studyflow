import { useState } from 'react';
import { backlogSeries, consistency, dailySeries, minutesByTrackInRange, monthlySeries, revisionStats, weeklySeries } from '../engine/analytics';
import { addDays, diffDays, fmtMinutes, fmtShort } from '../engine/dates';
import { useApp } from '../state';
import { BarChart, LineChart } from '../ui/charts';
import { Bar, Segmented, Stat } from '../ui/components';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const hours = (v: number) => (v >= 60 ? `${Math.round((v / 60) * 10) / 10}h` : `${Math.round(v)}m`);

export function Insights() {
  const { ds, d, plan, todayDate } = useApp();
  const [period, setPeriod] = useState<'week' | 'month'>('week');
  const daily = dailySeries(ds, todayDate, 14);
  const trend = period === 'week' ? weeklySeries(ds, todayDate, 12) : monthlySeries(ds, todayDate, 6);
  const backlog = backlogSeries(ds, d, todayDate, 30);
  const rev = revisionStats(d, todayDate);
  const cons = consistency(ds, todayDate);
  const last30 = minutesByTrackInRange(ds, addDays(todayDate, -29), todayDate);
  const total30 = [...last30.values()].reduce((a, b) => a + b, 0);
  const tot14 = daily.reduce((s, x) => s + x.actual, 0);
  const tgt14 = daily.reduce((s, x) => s + x.target, 0);
  const b0 = backlog[0]?.remaining ?? 0;
  const b1 = backlog.at(-1)?.remaining ?? 0;
  const maxHeat = Math.max(30, ...cons.heat.map((h) => h.minutes));

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">Analytics</div>
          <h1>Insights</h1>
        </div>
      </div>

      <div className="grid grid-4">
        <Stat label="Last 14 days" value={hours(tot14)} sub={`${tgt14 ? Math.round((tot14 / tgt14) * 100) : 0}% of ${hours(tgt14)} planned`} />
        <Stat label="Revisions done" value={`${Math.round(rev.rate * 100)}%`} sub={`${rev.done}/${rev.due} due · ${Math.round(rev.onTimeRate * 100)}% on time`} />
        <Stat label="Streak" value={`${cons.streak}d`} sub={`${cons.activeDays30}/30 active days`} />
        <Stat label="Backlog, 30 days" value={b0 - b1 >= 0 ? `−${hours(b0 - b1)}` : `+${hours(b1 - b0)}`} sub={`${hours(b1)} of course left`} />
      </div>

      <div className="cols" style={{ marginTop: 12 }}>
        <div>
          <div className="card">
            <div className="card-head">
              <h3>Planned vs actual, last 14 days</h3>
            </div>
            <div className="legend">
              <span>
                <i style={{ background: '#338ced' }} /> Actual
              </span>
              <span>
                <i style={{ background: '#f5f5f7', height: 2, width: 12, borderRadius: 1 }} /> Planned
              </span>
            </div>
            <BarChart
              fmt={hours}
              data={daily.map((x) => ({
                label: String(Number(x.date.slice(8))),
                value: x.actual,
                target: x.target,
                tip: (
                  <>
                    <b>{fmtShort(x.date)}</b> · {fmtMinutes(x.actual)} of {fmtMinutes(x.target)}
                  </>
                ),
              }))}
            />
          </div>

          <div className="card">
            <div className="card-head">
              <h3>{period === 'week' ? 'Weekly' : 'Monthly'} study time</h3>
              <Segmented value={period} onChange={setPeriod} options={[{ value: 'week', label: 'Weeks' }, { value: 'month', label: 'Months' }]} />
            </div>
            <BarChart
              fmt={hours}
              data={trend.map((p) => ({
                label: period === 'week' ? fmtShort(p.start).replace(' ', ' ') : MONTHS[Number(p.start.slice(5, 7)) - 1],
                value: p.actual,
                target: p.target,
                tip: (
                  <>
                    <b>{period === 'week' ? `Week of ${fmtShort(p.start)}` : `${MONTHS[Number(p.start.slice(5, 7)) - 1]} ${p.start.slice(0, 4)}`}</b> · {hours(p.actual)} of {hours(p.target)}
                  </>
                ),
              }))}
            />
          </div>

          <div className="card">
            <div className="card-head">
              <h3>Backlog: course time left</h3>
              <span className="small muted">last 30 days</span>
            </div>
            <LineChart
              fmt={hours}
              points={backlog.map((b) => ({ label: fmtShort(b.date), value: b.remaining }))}
              tip={(i) => (
                <>
                  <b>{fmtShort(backlog[i].date)}</b> · {hours(backlog[i].remaining)} left
                </>
              )}
            />
            <p className="tiny faint" style={{ marginBottom: 0 }}>Remaining lecture time across active courses, using today's course list.</p>
          </div>
        </div>

        <div>
          <div className="card">
            <h3 style={{ marginBottom: 12 }}>Courses</h3>
            {d.activeTracks.map((t, i) => {
              const st = d.tracks.get(t.id)!;
              const eta = plan.eta.get(t.id);
              const mins = last30.get(t.id) ?? 0;
              const share = total30 ? Math.round((mins / total30) * 100) : 0;
              return (
                <div key={t.id} style={{ marginTop: i ? 18 : 0 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginBottom: 6 }}>
                    <span style={{ fontWeight: 600, display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span className="dot" style={{ background: t.color }} />
                      {t.short}
                    </span>
                    <span className="num small">{Math.round(st.pct)}%</span>
                  </div>
                  <Bar value={st.pct} color={t.color} />
                  <div className="tiny muted" style={{ marginTop: 6, display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                    <span>
                      {hours(mins)} in 30 days · {share}% of time ({t.goal && t.weight <= 0 ? 'paced by milestones' : `target ${t.weight}%`})
                    </span>
                    <span>{eta ? `ETA ${fmtShort(eta)}` : st.itemsTotal ? 'No ETA' : 'No lectures'}</span>
                  </div>
                  {t.targetDate && eta && (
                    <div className="tiny" style={{ color: diffDays(eta, t.targetDate) > 0 ? '#ff6961' : '#30d158' }}>
                      {diffDays(eta, t.targetDate) > 0 ? `${diffDays(eta, t.targetDate)} days after your target` : 'On track for your target'}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="card">
            <div className="card-head">
              <h3>Consistency</h3>
              <span className="small muted">last 30 days</span>
            </div>
            <div className="heat" role="img" aria-label="Minutes studied per day, last 30 days">
              {cons.heat.map((h) => (
                <i key={h.date} title={`${fmtShort(h.date)}: ${fmtMinutes(h.minutes)}`} style={{ background: h.minutes ? `rgba(51,140,237,${0.25 + 0.75 * Math.min(1, h.minutes / maxHeat)})` : undefined }} />
              ))}
            </div>
            <div className="tiny muted" style={{ marginTop: 10 }}>
              Average {fmtMinutes(cons.avgPerDay7)} a day this week · {cons.activeDays30} of 30 days with study
            </div>
          </div>

          <div className="card">
            <h3 style={{ marginBottom: 10 }}>Revision</h3>
            <div className="small muted">Done when due</div>
            <Bar value={rev.rate * 100} color="#00a888" />
            <div className="small muted" style={{ marginTop: 10 }}>Done within a day of due</div>
            <Bar value={rev.onTimeRate * 100} color="#00a888" />
            <p className="tiny faint" style={{ marginBottom: 0 }}>
              {rev.due ? `${rev.done} of ${rev.due} revisions that have fallen due are done; ${plan.backlog.overdueRevisions} are overdue and scheduled.` : 'Revision stats start once you finish a topic.'}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
