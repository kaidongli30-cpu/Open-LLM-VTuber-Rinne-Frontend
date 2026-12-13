import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeJson } from './first-run/storage';
import type { SmartAppControlState } from '../shared/smart-app-control';

export function createSmartAppControlStartupNotice(
  startupState: Promise<SmartAppControlState>,
  userData: string,
) {
  const settings = join(userData, 'rinne-smart-app-control.json');
  let dismissedThisRun = false;

  function evaluationDismissed(): boolean {
    try {
      return JSON.parse(readFileSync(settings, 'utf8'))?.evaluationDismissed === true;
    } catch {
      return false;
    }
  }

  return {
    async state(): Promise<SmartAppControlState> {
      const state = await startupState;
      if (dismissedThisRun || (state === 2 && evaluationDismissed())) return 0;
      return state;
    },
    async dismiss(): Promise<void> {
      if (dismissedThisRun) return;
      dismissedThisRun = true;
      if (await startupState !== 2) return;
      mkdirSync(userData, { recursive: true });
      writeJson(settings, { evaluationDismissed: true });
    },
  };
}
