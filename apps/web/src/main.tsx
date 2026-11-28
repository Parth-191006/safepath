import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { ShareView } from './components/ShareView';
import { API_BASE } from './api';
import { deviceToken } from './sosClient';

const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('Root element missing from index.html');

// /share/<token> is the page a trusted contact opens; everything else is the app.
const shareMatch = /^\/share\/([A-Za-z0-9]{16,128})\/?$/.exec(window.location.pathname);

createRoot(rootElement).render(
  <StrictMode>{shareMatch ? <ShareView token={shareMatch[1]!} /> : <App />}</StrictMode>,
);

/**
 * Production builds always register the shell worker. Development registers it only
 * when the server has push configured, because a dev worker is otherwise pure cost:
 * it would sit in front of Vite's module graph for no benefit.
 */
async function registerWorker(): Promise<void> {
  if (!('serviceWorker' in navigator)) return;
  if (!import.meta.env.PROD) {
    try {
      const response = await fetch(`${API_BASE}/api/push/config`, {
        headers: { 'x-safepath-device': deviceToken() },
        cache: 'no-store',
      });
      const config = (await response.json()) as { enabled?: boolean };
      if (!config.enabled) return;
    } catch {
      return;
    }
  }
  await navigator.serviceWorker.register('/sw.js');
}

window.addEventListener('load', () => {
  void registerWorker().catch(() => undefined);
});
