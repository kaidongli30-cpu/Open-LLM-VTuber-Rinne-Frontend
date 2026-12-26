import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadState, writeJson } from './first-run/storage';
import { WHATS_NEW, type WhatsNew } from '../shared/whats-new';

/** `seen`: the newest version whose notes are dealt with, by the user or by being a new installation. */
const STORE_FILE = 'rinne-whats-new.json';

/**
 * Whether this start shows the notes of the running version.  Create it before anything of this start writes
 * into userData: what is there then tells a new installation from an update, also from versions that kept no
 * record (3.1.2 and earlier).
 */
export function createWhatsNew(userData: string, version: string, notes: WhatsNew | null = WHATS_NEW) {
  const store = join(userData, STORE_FILE);
  const save = (): void => {
    try {
      mkdirSync(userData, { recursive: true });
      writeJson(store, { seen: version });
    } catch {
      console.warn('Unable to save which update notes were shown');
    }
  };
  let seen: string | null = null;
  try {
    const value = JSON.parse(readFileSync(store, 'utf8'))?.seen;
    if (typeof value === 'string') seen = value;
  } catch { /* no record */ }
  // Set up before: the setup got as far as writing the settings, or a launch file is there.  A setup that was
  // only begun is still a new installation.
  const usedBefore = seen !== null || existsSync(join(userData, 'rinne-launch.json'))
    || (loadState(userData) as { initStarted?: boolean } | null)?.initStarted === true;
  if (!usedBefore) save();
  let pending = usedBefore && seen !== version && notes?.version === version;

  return {
    pending: (): WhatsNew | null => (pending ? notes : null),
    dismiss(): void {
      if (!pending) return;
      pending = false;
      save();
    },
  };
}

/** `allowed`: the main window, with no setup, update or move on screen. */
export function registerWhatsNewIpc(
  ipc: Pick<Electron.IpcMain, 'handle' | 'on'>,
  whatsNew: ReturnType<typeof createWhatsNew>,
  allowed: (sender: Electron.WebContents) => boolean,
): void {
  ipc.handle('rinne-whats-new:get', (event) => (allowed(event.sender) ? whatsNew.pending() : null));
  ipc.on('rinne-whats-new:dismiss', (event) => { if (allowed(event.sender)) whatsNew.dismiss(); });
}
