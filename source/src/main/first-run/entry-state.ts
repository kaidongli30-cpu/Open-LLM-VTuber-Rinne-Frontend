export interface EntryStateInput {
  /** Result of the existing three-location launch-config lookup. */
  configPath: string | null;
  /** Raw RINNE_SKIP_FIRST_RUN; only the literal value '1' enables the bypass. */
  skipFirstRun?: string;
  hasInstallState?: boolean;
  /** Caller verified launch config's data root against the saved installation root. */
  ownsLaunch?: boolean;
  /** Caller checked first-stage markers and required files, not background bge. */
  missingFirstPieces?: boolean;
}

export type EntryDecision =
  | { mode: 'setup'; reason: 'first' | 'resume' | 'repair' }
  | { mode: 'launcher'; resumeBackground: boolean }
  | { mode: 'direct' };

/** Choose the entry route without file reads, Electron, or starting any work.
 * Existing unowned launch configs always retain their normal launcher path.
 * The skip switch affects the no-launch-config branch, as in the current main.
 */
export function selectEntryState(input: EntryStateInput): EntryDecision {
  if (!input.configPath) {
    if (input.skipFirstRun === '1') return { mode: 'direct' };
    return { mode: 'setup', reason: input.hasInstallState ? 'resume' : 'first' };
  }
  const owned = input.hasInstallState === true && input.ownsLaunch === true;
  if (owned && input.missingFirstPieces === true) return { mode: 'setup', reason: 'repair' };
  return { mode: 'launcher', resumeBackground: owned };
}
