import { useEffect, useState } from 'react';
import { useApp } from './state';
import { updateNow, useUpdateStatus } from './lib/updates';
import { Icon } from './ui/components';
import { Courses } from './views/Courses';
import { Insights } from './views/Insights';
import { Onboarding } from './views/Onboarding';
import { Plan } from './views/Plan';
import { QuickLog } from './views/QuickLog';
import { Settings } from './views/Settings';
import { Today } from './views/Today';

export type Route = 'today' | 'plan' | 'courses' | 'insights' | 'settings';
const ROUTES: { id: Route; label: string; icon: string }[] = [
  { id: 'today', label: 'Today', icon: 'today' },
  { id: 'plan', label: 'Plan', icon: 'plan' },
  { id: 'courses', label: 'Courses', icon: 'courses' },
  { id: 'insights', label: 'Insights', icon: 'insights' },
  { id: 'settings', label: 'Settings', icon: 'settings' },
];

const fromHash = (): Route => {
  const h = location.hash.replace('#/', '') as Route;
  return ROUTES.some((r) => r.id === h) ? h : 'today';
};

export function App() {
  const { ds } = useApp();
  const [route, setRoute] = useState<Route>(fromHash);
  const [logging, setLogging] = useState(false);
  useEffect(() => {
    const on = () => setRoute(fromHash());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'l' && !e.metaKey && !e.ctrlKey) setLogging(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const go = (r: Route) => {
    location.hash = `#/${r}`;
    setRoute(r);
    window.scrollTo({ top: 0 });
  };

  if (!ds.settings.onboarded) return <Onboarding />;

  return (
    <div className="shell">
      <nav className="sidebar" aria-label="Main">
        <div className="brand">
          <div className="brand-mark">
            <Icon name="repeat" size={17} stroke={2.2} />
          </div>
          StudyFlow
        </div>
        {ROUTES.map((r) => (
          <button key={r.id} className={`nav-item ${route === r.id ? 'active' : ''}`} onClick={() => go(r.id)}>
            <Icon name={r.icon} size={20} />
            {r.label}
          </button>
        ))}
        <div className="sidebar-foot">
          Press <span className="kbd">L</span> to log progress
        </div>
      </nav>
      <main className="main">
        <UpdateBanner />
        {route === 'today' && <Today go={go} />}
        {route === 'plan' && <Plan />}
        {route === 'courses' && <Courses />}
        {route === 'insights' && <Insights />}
        {route === 'settings' && <Settings />}
      </main>
      {route !== 'settings' && (
        <button className="fab" onClick={() => setLogging(true)}>
          <Icon name="plus" size={20} stroke={2.4} /> Log
        </button>
      )}
      <nav className="tabbar" aria-label="Main">
        {ROUTES.map((r) => (
          <button key={r.id} className={`tab ${route === r.id ? 'active' : ''}`} onClick={() => go(r.id)}>
            <Icon name={r.icon} size={24} stroke={route === r.id ? 2 : 1.7} />
            {r.label}
          </button>
        ))}
      </nav>
      {logging && <QuickLog onClose={() => setLogging(false)} />}
    </div>
  );
}

function UpdateBanner() {
  const { status } = useUpdateStatus();
  if (status !== 'ready' && status !== 'updating') return null;
  return (
    <div className="update-banner" role="status">
      <span>New version ready</span>
      <button className="btn primary sm" disabled={status === 'updating'} onClick={() => void updateNow()}>
        {status === 'updating' ? 'Updating…' : 'Update now'}
      </button>
    </div>
  );
}
