import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import { App } from './App';
import { AppProvider } from './state';
import { ensureGsocGoal, ensureSeed, ensureSyllabusFirst } from './store';
import { startSync } from './sync';
import { ToastHost } from './ui/components';
import './styles.css';

registerSW({ immediate: true });

async function boot() {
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
