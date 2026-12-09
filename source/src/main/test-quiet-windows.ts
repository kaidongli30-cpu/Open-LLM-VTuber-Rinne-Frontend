import { app, shell, type BrowserWindow } from 'electron';
import { isAllowedExternalUrl } from './external-url';

export function quietWindowsEnabled(): boolean {
  return process.env.RINNE_TEST_QUIET_WINDOWS === '1';
}

export function openExternal(url: string): Promise<void> {
  if (!isAllowedExternalUrl(url)) {
    let protocol = 'invalid';
    try { protocol = new URL(url).protocol; } catch { /* No address in logs. */ }
    console.warn(`External URL blocked: ${protocol}`);
    return Promise.resolve();
  }
  if (quietWindowsEnabled()) {
    console.info(`[RINNE_TEST_QUIET_WINDOWS] ${new Date().toISOString()} external blocked ${url}`);
    return Promise.resolve();
  }
  return shell.openExternal(url);
}

export function makeWindowQuiet(window: BrowserWindow): void {
  if (!quietWindowsEnabled()) return;
  const showInactive = window.showInactive.bind(window);
  const setFocusable = window.setFocusable.bind(window);
  const setIgnoreMouseEvents = window.setIgnoreMouseEvents.bind(window);
  setFocusable(false);
  setIgnoreMouseEvents(true, { forward: true });
  // Keep later mode changes, launcher prompts and tray actions quiet too.
  window.show = showInactive;
  window.focus = () => {};
  window.setFocusable = () => setFocusable(false);
  window.setIgnoreMouseEvents = () => setIgnoreMouseEvents(true, { forward: true });
}

export function installQuietWindows(): void {
  if (!quietWindowsEnabled()) return;
  console.info('[RINNE_TEST_QUIET_WINDOWS] enabled');
  app.on('browser-window-created', (_event, window) => makeWindowQuiet(window));
}
