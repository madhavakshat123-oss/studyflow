import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { startUpdates } from './lib/updates';
import { AppProvider } from './state';
import { ensureGsocGoal, ensureSeed, ensureSyllabusFirst } from './store';
import { startSync } from './sync';
import { ToastHost } from './ui/components';
import './styles.css';

async function boot() {
  startUpdates();
  // Ask the browser to keep our data even under storage pressure.
  void navigator.storage?.persist?.();
  await ensureSeed();
  await ensureGsocGoal().catch(() => false);
  await ensureSyllabusFirst().catch(() => false);
  void startSync();
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ToastHost>
        <AppProvider fallback={<div style={{ padding: 40, color: '#888' }}>Loading StudyFlow…</div>}>
          <App />
        </AppProvider>
      </ToastHost>
    </StrictMode>,
  );
}

void boot();
