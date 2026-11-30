import { useEffect, useState, useCallback } from 'react';

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

declare global {
  interface Window {
    __pwaDeferredPrompt?: BeforeInstallPromptEvent | null;
    __pwaInstalled?: boolean;
  }
}

export type InstallOutcome = 'accepted' | 'dismissed' | 'ios' | 'unavailable';

interface PWAState {
  deferredPrompt: BeforeInstallPromptEvent | null;
  isInstalled: boolean;
  isIOS: boolean;
  isAndroid: boolean;
}

function detectStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(
    window.matchMedia?.('(display-mode: standalone)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true ||
      window.__pwaInstalled === true
  );
}

function detectIOS(): boolean {
  if (typeof window === 'undefined') return false;
  const ua = window.navigator.userAgent.toLowerCase();
  const isAppleMobile = /iphone|ipad|ipod/.test(ua);
  const isIPadOS =
    window.navigator.platform === 'MacIntel' && (window.navigator.maxTouchPoints || 0) > 1;
  return isAppleMobile || isIPadOS;
}

function detectAndroid(): boolean {
  if (typeof window === 'undefined') return false;
  return /android/.test(window.navigator.userAgent.toLowerCase());
}

let sharedState: PWAState = {
  deferredPrompt:
    typeof window !== 'undefined' ? window.__pwaDeferredPrompt || null : null,
  isInstalled: detectStandalone(),
  isIOS: detectIOS(),
  isAndroid: detectAndroid(),
};

const subscribers = new Set<(next: PWAState) => void>();

function notifySubscribers() {
  for (const cb of subscribers) {
    cb(sharedState);
  }
}

function updateSharedState(patch: Partial<PWAState>) {
  sharedState = { ...sharedState, ...patch };
  notifySubscribers();
}

let listenersAttached = false;

function ensureGlobalPWAListeners() {
  if (typeof window === 'undefined' || listenersAttached) return;
  listenersAttached = true;

  // Sync any event captured early in <head>
  if (window.__pwaDeferredPrompt && !sharedState.deferredPrompt) {
    sharedState = { ...sharedState, deferredPrompt: window.__pwaDeferredPrompt };
  }
  if (detectStandalone() && !sharedState.isInstalled) {
    sharedState = { ...sharedState, isInstalled: true, deferredPrompt: null };
  }

  const handleBeforeInstallPrompt = (e: Event) => {
    e.preventDefault();
    const promptEv = e as BeforeInstallPromptEvent;
    window.__pwaDeferredPrompt = promptEv;
    updateSharedState({ deferredPrompt: promptEv });
  };

  const handleEarlyPromptSync = () => {
    if (window.__pwaDeferredPrompt) {
      updateSharedState({ deferredPrompt: window.__pwaDeferredPrompt });
    }
  };

  const handleAppInstalled = () => {
    window.__pwaDeferredPrompt = null;
    window.__pwaInstalled = true;
    updateSharedState({ isInstalled: true, deferredPrompt: null });
  };

  window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
  window.addEventListener('pwa-prompt-available', handleEarlyPromptSync);
  window.addEventListener('appinstalled', handleAppInstalled);
  window.addEventListener('pwa-app-installed', handleAppInstalled);

  const mq = window.matchMedia?.('(display-mode: standalone)');
  if (mq?.addEventListener) {
    mq.addEventListener('change', (ev) => {
      if (ev.matches) {
        handleAppInstalled();
      }
    });
  }
}

ensureGlobalPWAListeners();

export async function handleInstallClick(callbacks?: {
  onIOS?: () => void;
  onUnavailable?: () => void;
  onAccepted?: () => void;
  onDismissed?: () => void;
}): Promise<InstallOutcome> {
  if (sharedState.isInstalled) {
    callbacks?.onAccepted?.();
    return 'accepted';
  }

  // iPhone / iPad Safari does not support beforeinstallprompt
  if (sharedState.isIOS) {
    callbacks?.onIOS?.();
    return 'ios';
  }

  // Android Chrome / PC Chrome / Edge: trigger native browser prompt directly
  const promptEvent =
    sharedState.deferredPrompt ||
    (typeof window !== 'undefined' ? window.__pwaDeferredPrompt : null) ||
    null;

  if (promptEvent) {
    try {
      await promptEvent.prompt();
      const { outcome } = await promptEvent.userChoice;
      if (typeof window !== 'undefined') {
        window.__pwaDeferredPrompt = null;
      }
      if (outcome === 'accepted') {
        if (typeof window !== 'undefined') {
          window.__pwaInstalled = true;
        }
        updateSharedState({ isInstalled: true, deferredPrompt: null });
        callbacks?.onAccepted?.();
        return 'accepted';
      }
      updateSharedState({ deferredPrompt: null });
      callbacks?.onDismissed?.();
      return 'dismissed';
    } catch (err) {
      console.warn('[PWA] Browser prompt error:', err);
      if (typeof window !== 'undefined') {
        window.__pwaDeferredPrompt = null;
      }
      updateSharedState({ deferredPrompt: null });
    }
  }

  // Fallback when deferredPrompt is unavailable
  callbacks?.onUnavailable?.();
  return 'unavailable';
}

export function usePWAInstall() {
  const [state, setState] = useState<PWAState>(() => {
    ensureGlobalPWAListeners();
    return sharedState;
  });

  useEffect(() => {
    ensureGlobalPWAListeners();
    setState(sharedState);
    const listener = (next: PWAState) => setState(next);
    subscribers.add(listener);
    return () => {
      subscribers.delete(listener);
    };
  }, []);

  const install = useCallback(async () => {
    const outcome = await handleInstallClick();
    return outcome === 'accepted';
  }, []);

  return {
    deferredPrompt: state.deferredPrompt,
    isInstallable: Boolean(state.deferredPrompt),
    isInstalled: state.isInstalled,
    isIOS: state.isIOS,
    isAndroid: state.isAndroid,
    handleInstallClick,
    install,
  };
}

export function useOnlineStatus() {
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  return isOnline;
}
