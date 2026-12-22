import { useLiveQuery } from 'dexie-react-hooks';
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { db } from './db';
import { addDays, today as todayFn } from './engine/dates';
import { derive, type Derived } from './engine/derive';
import { schedule, type ScheduleResult } from './engine/scheduler';
import { groupDayTasks } from './engine/group';
import type { DayPlan } from './engine/types';
import type { Dataset } from './engine/types';
import { recordPlanHistory } from './store';
import { publishWidget } from './sync';
import { consistency, minutesByTrackInRange, totalMinutes } from './engine/analytics';

export interface AppState {
  ds: Dataset;
  d: Derived;
  plan: ScheduleResult;
  /** plan.days with short lectures of one topic grouped, for display */
  days: DayPlan[];
  todayDate: string;
}

const Ctx = createContext<AppState | null>(null);

export function useApp(): AppState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useApp outside provider');
  return v;
}

function useToday() {
  const [t, setT] = useState(todayFn());
  useEffect(() => {
    const id = setInterval(() => setT(todayFn()), 30_000);
    const vis = () => setT(todayFn());
    document.addEventListener('visibilitychange', vis);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', vis);
    };
  }, []);
  return t;
}

export function AppProvider({ children, fallback }: { children: ReactNode; fallback: ReactNode }) {
  const todayDate = useToday();
  const ds = useLiveQuery(async () => {
    const [tracks, topics, items, logs, commitments, pins, settings, planHistory] = await Promise.all([
      db.tracks.toArray(),
      db.topics.toArray(),
      db.items.toArray(),
      db.logs.toArray(),
      db.commitments.toArray(),
      db.pins.toArray(),
      db.settings.get('settings'),
      db.planHistory.toArray(),
    ]);
    if (!settings) return null;
    return { tracks, topics, items, logs, commitments, pins, settings, planHistory: planHistory.filter((p) => !p.deleted) } as Dataset;
  }, []);

  const value = useMemo(() => {
    if (!ds) return null;
    const d = derive(ds);
    const plan = schedule(ds, d, todayDate);
    const prio = new Map(ds.tracks.map((t) => [t.id, t.priority]));
    const days = plan.days.map((day) => ({
      ...day,
      tasks: groupDayTasks(day.tasks, (id) => prio.get(id) ?? 9, (id) => d.topics.get(id)?.topic.title ?? ''),
    }));
    return { ds, d, plan, days, todayDate };
  }, [ds, todayDate]);

  // Remember what was planned for today the first time we plan it, so
  // unfinished work can later be labelled "carried over" instead of vanishing.
  useEffect(() => {
    if (!value) return;
    const t = value.plan.days[0];
    if (t && t.tasks.length && !value.ds.planHistory.some((h) => h.date === value.todayDate && h.planned)) {
      const planned: Record<string, number> = {};
      for (const x of t.tasks) planned[x.key] = (planned[x.key] ?? 0) + x.minutes;
      void recordPlanHistory(value.todayDate, t.tasks.map((x) => x.key), planned);
    }
  }, [value]);

  // Keep the widget feed fresh (no-op unless sync and the widget are set up).
  useEffect(() => {
    if (!value) return;
    const id = setTimeout(() => void publishWidget(widgetPayload(value)), 2000);
    return () => clearTimeout(id);
  }, [value]);

  if (!value) return <>{fallback}</>;
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function widgetPayload(s: AppState) {
  const { ds, d, plan, days, todayDate } = s;
  const trackName = new Map(ds.tracks.map((t) => [t.id, t.short]));
  const trackColor = new Map(ds.tracks.map((t) => [t.id, t.color]));
  const day0 = days[0];
  const weekStart = addDays(todayDate, -6);
  const week = [...minutesByTrackInRange(ds, weekStart, todayDate).values()].reduce((a, b) => a + b, 0);
  return {
    v: 1,
    date: todayDate,
    doneMin: plan.loggedToday,
    targetMin: plan.capacityToday,
    remainingMin: day0?.planned ?? 0,
    streak: consistency(ds, todayDate).streak,
    last7Min: week,
    totalMin: totalMinutes(ds),
    backlog: plan.backlog,
    reminderTime: ds.settings.reminderTime,
    tasks: (day0?.tasks ?? []).slice(0, 8).map((t) => ({
      title: t.title,
      track: trackName.get(t.trackId) ?? '',
      color: trackColor.get(t.trackId) ?? '#888',
      minutes: t.minutes,
      type: t.type,
    })),
    days: plan.days.slice(0, 7).map((day) => ({
      date: day.date,
      minutes: day.planned,
      revisions: day.tasks.filter((t) => t.type === 'revision').length,
      first: day.tasks[0]?.title ?? null,
    })),
    courses: d.activeTracks.map((t) => ({
      name: t.short,
      color: t.color,
      pct: Math.round(d.tracks.get(t.id)?.pct ?? 0),
      eta: plan.eta.get(t.id) ?? null,
    })),
  };
}
