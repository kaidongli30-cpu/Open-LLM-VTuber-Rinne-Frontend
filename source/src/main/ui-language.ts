import { app, ipcMain } from 'electron';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { writeJson } from './first-run/storage';
import { normalizeUiLanguage, pickUiLanguage, uiLanguageFromLcid, type UiLanguage } from '../shared/ui-language';

/**
 * The window language for text the main process shows itself (update dialogs, menus, error boxes).
 *
 * Order: the language picked in the app (kept in userData once the windows report it), then the language picked
 * on the installer's first page, then the system's. The renderer keeps its own copy in localStorage, which stays
 * first there, so people who already use the client see no change.
 */
const STORE_FILE = 'rinne-ui-language.json';
/** Written by the installer next to the program (see resources/installer.nsh): the LCID picked on its first page. */
const INSTALLER_FILE = 'installer-language.txt';

let chosen: UiLanguage | null | undefined;

function storePath(): string {
  return join(app.getPath('userData'), STORE_FILE);
}

function storedUiLanguage(): UiLanguage | null {
  if (chosen !== undefined) return chosen;
  try {
    chosen = normalizeUiLanguage(JSON.parse(readFileSync(storePath(), 'utf8'))?.language);
  } catch {
    chosen = null;
  }
  return chosen;
}

/** Only a first default: it never replaces a language picked in the app. */
export function installerUiLanguage(): UiLanguage | null {
  if (!app.isPackaged) return null;
  try {
    return uiLanguageFromLcid(readFileSync(join(dirname(process.execPath), INSTALLER_FILE), 'utf8'));
  } catch {
    return null;
  }
}

export function currentUiLanguage(): UiLanguage {
  return storedUiLanguage() ?? installerUiLanguage()
    ?? pickUiLanguage([app.getLocale(), ...app.getPreferredSystemLanguages()]);
}

export function initialReplyLanguage(): UiLanguage {
  return storedUiLanguage() ?? installerUiLanguage() ?? 'zh';
}

/** Call before any window opens: the preload asks for the first default synchronously. */
export function registerUiLanguageIpc(): void {
  ipcMain.on('ui-language:initial-sync', (event) => {
    // Electron's synchronous IPC sends its response via this property.
    // eslint-disable-next-line no-param-reassign
    event.returnValue = storedUiLanguage() ?? installerUiLanguage();
  });
  ipcMain.on('ui-language:set', (_event, value: unknown) => {
    const language = normalizeUiLanguage(value);
    if (!language || language === storedUiLanguage()) return;
    chosen = language;
    try {
      mkdirSync(dirname(storePath()), { recursive: true });
      writeJson(storePath(), { language });
    } catch {
      console.warn('Unable to save the window language; the windows keep their own copy');
    }
  });
}
