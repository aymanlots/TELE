import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary';
import './index.css';

// Register Service Worker cleanly across dev and production
if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  try {
    registerSW({
      immediate: true,
      onRegisterError(error) {
        console.warn('[PWA] Service Worker registration warning:', error);
      },
    });
  } catch {
    // Fallback below handles registration if virtual:pwa-register throws
  }

  // Ensure SW registration even when Vite HMR is disabled in dev preview
  window.addEventListener('load', async () => {
    try {
      const existingRegs = await navigator.serviceWorker.getRegistrations();
      if (existingRegs.length === 0) {
        const swUrl = import.meta.env.DEV ? '/dev-sw.js?dev-sw' : '/sw.js';
        await navigator.serviceWorker.register(swUrl, {
          type: import.meta.env.DEV ? 'module' : 'classic',
          scope: '/',
        });
      }
    } catch (err) {
      console.warn('[PWA] Fallback SW registration skipped:', err);
    }
  });
}

// Auto-recover once if a stale lazy chunk fails to preload after an app update/refresh
if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', (event) => {
    event.preventDefault();
    try {
      const lastRetry = Number(sessionStorage.getItem('golden_chunk_retry') || '0');
      if (Date.now() - lastRetry > 15000) {
        sessionStorage.setItem('golden_chunk_retry', String(Date.now()));
        window.location.reload();
      }
    } catch {
      window.location.reload();
    }
  });
}

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>
);
