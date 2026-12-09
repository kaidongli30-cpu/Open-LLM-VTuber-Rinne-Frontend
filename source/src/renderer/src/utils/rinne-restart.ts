/**
 * 「重启凛祢」 (MON-135). Remembers whether saved settings wait for a restart,
 * whether this client can restart the backend itself, and whether a restart
 * is under way. A finished restart reloads the page, which starts all of this
 * afresh.
 */
import { useSyncExternalStore } from 'react';
import { requestSettings, type SettingsTransport } from '@/utils/settings-api-state';

export interface RinneRestartState {
  /** The backend says saved settings wait for a restart. */
  needed: boolean;
  /** The desktop client started this backend itself and can restart it. */
  available: boolean;
  restarting: boolean;
}

/** 'busy': a restart is already under way; 'failed': the client could not start one. */
export type RestartStart = 'started' | 'busy' | 'failed';

type LauncherApi = Pick<RinneLauncherApi, 'info' | 'restart' | 'getState'>;

const WATCH_MS = 2000;
/** After the launcher says Rinne is back, how long the reload may take before the label steps aside. */
const RELOAD_GRACE_MS = 5000;

let state: RinneRestartState = { needed: false, available: false, restarting: false };
const listeners = new Set<() => void>();
let checks = 0;
let watchTimer: ReturnType<typeof setTimeout> | undefined;

function launcher(): LauncherApi | undefined {
  return typeof window === 'undefined' ? undefined : window.api?.rinneLauncher;
}

function patch(next: Partial<RinneRestartState>): void {
  const merged = { ...state, ...next };
  if (merged.needed === state.needed && merged.available === state.available
    && merged.restarting === state.restarting) return;
  state = merged;
  listeners.forEach((listener) => listener());
}

export function getRestartState(): RinneRestartState {
  return state;
}

export function subscribeRestart(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useRinneRestart(): RinneRestartState {
  return useSyncExternalStore(subscribeRestart, getRestartState);
}

async function launcherCanRestart(): Promise<boolean> {
  try {
    const info = await launcher()?.info();
    return info?.active === true && info.canRestart === true;
  } catch {
    return false;
  }
}

/** What the backend answered (a settings snapshot or a save); anything but true or false changes nothing. */
export async function noteRestartNeeded(needed: unknown): Promise<void> {
  if (typeof needed !== 'boolean') return;
  const check = ++checks;
  const available = needed ? await launcherCanRestart() : state.available;
  if (check === checks) patch({ needed, available });
}

export async function restartRinne(): Promise<RestartStart> {
  if (state.restarting) return 'busy';
  const api = launcher();
  if (!api) return 'failed';
  patch({ restarting: true });
  let started = false;
  try {
    started = (await api.restart())?.ok === true;
  } catch {
    started = false;
  }
  if (!started) {
    patch({ restarting: false });
    return 'failed';
  }
  watchRestart(api);
  return 'started';
}

/**
 * Normally the page reloads once the backend is back. If the launcher shows
 * an error instead (its own window says why, with 「重试」) or cannot be
 * asked, the label steps aside and the button stays away.
 */
function watchRestart(api: LauncherApi): void {
  clearTimeout(watchTimer);
  const tick = async (): Promise<void> => {
    let phase: string | null = null;
    try {
      phase = (await api.getState())?.phase ?? null;
    } catch {
      phase = null;
    }
    if (phase === 'starting' || phase === 'diary') {
      watchTimer = setTimeout(tick, WATCH_MS);
    } else if (phase === 'ready') {
      watchTimer = setTimeout(() => patch({ restarting: false, needed: false, available: false }), RELOAD_GRACE_MS);
    } else {
      patch({ restarting: false, available: false });
    }
  };
  watchTimer = setTimeout(tick, WATCH_MS);
}

/**
 * Each time the connection opens, asks the backend once whether saved
 * settings wait for a restart, so the button survives a page reload. Only
 * where this client can restart the backend; elsewhere nothing is asked.
 */
export function watchRestartNeeded(transport: SettingsTransport): () => void {
  let cancel: (() => void) | null = null;
  let closed = false;
  const ask = async (): Promise<void> => {
    if (!(await launcherCanRestart()) || closed) return;
    cancel?.();
    cancel = requestSettings(transport, { type: 'settings-read' }, 'settings-snapshot', 3000, (message) => {
      cancel = null;
      if (message?.type === 'settings-snapshot') void noteRestartNeeded(message.pending_restart === true);
    });
  };
  let asked = false;
  const subscription = transport.onStateChange((current) => {
    if (current !== 'OPEN') return;
    asked = true;
    void ask();
  });
  if (!asked && transport.getCurrentState() === 'OPEN') void ask();
  return () => {
    closed = true;
    subscription.unsubscribe();
    cancel?.();
  };
}
