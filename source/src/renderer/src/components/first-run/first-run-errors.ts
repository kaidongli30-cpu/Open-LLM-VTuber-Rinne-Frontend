/**
 * The sentence the setup page shows for a failure: the main process sends a short reason code (see
 * main/first-run/failure.ts), never the raw error, and every code has a sentence of its own in both languages.
 */

/** Codes with a sentence under `firstRun.reasons`; the rest are found below or fall back to the general sentence. */
const REASONS = [
  'not_found', 'disk_full', 'extract_busy', 'extract_bad', 'extract_memory', 'extract_unavailable', 'extract_failed',
  'incomplete', 'init_not_started', 'init_failed',
  'path_too_long', 'drive_root', 'path_characters', 'path_name', 'system_folder', 'no_disk', 'path_link', 'not_writable',
];

/** The translation key for a reason code. An unknown code gets the general sentence, never its raw text. */
export function firstRunReasonKey(reason: string | undefined, file?: string): string {
  if (reason === 'network') return 'firstRun.downloadNetworkError';
  if (reason === 'file_in_use') return 'firstRun.fileInUse';
  if (reason === 'source_unavailable') return 'firstRun.sourceUnavailable';
  if (reason === 'size or sha256 mismatch') return 'firstRun.reasons.mismatch';
  if (reason === 'extract_busy' && !file) return 'firstRun.reasons.extract_busy_nofile';
  return reason && REASONS.includes(reason) ? `firstRun.reasons.${reason}` : 'firstRun.unknownReason';
}
