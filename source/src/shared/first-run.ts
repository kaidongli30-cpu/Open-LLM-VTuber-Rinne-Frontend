/** Renderer-safe first-run IPC contract. Never include a full API key here. */
export type FirstRunPhase = 'preparing' | 'legacy' | 'awaiting-key' | 'initializing' | 'launching' | 'ready' | 'error';
/** What the importer found in an older installation (backend `legacy_import inspect`). */
export interface LegacySummary {
  chatDays: number;
  diaries: number;
  albumFiles: number;
  totalBytes: number;
  pendingDiaryDays: number;
  estimatedYuan: number;
  /** More unreviewed days than a user would want to confirm one by one. */
  offerRecentOnly: boolean;
  /** Whether a DeepSeek key still has to be typed: chat needs it, or only memory does. */
  deepseekKey: 'none' | 'required' | 'optional';
  oldBackendRunning: boolean;
  noChatHistory: boolean;
  officialKeyOnlyInScript: boolean;
  /** Backgrounds, avatars, characters, models or plugins the user added stay behind. */
  hasCustomAssets: boolean;
  /** QQ was set up with the old version, which keeps using the old folder. */
  usedQQ: boolean;
}
export type LegacyError = 'no_space' | 'file_in_use' | 'not_old_folder' | 'data_busy' | 'slow_folder'
  | 'restore_failed' | 'failed';
/** The "have you used an older version?" step (MON-276). */
export interface FirstRunLegacy {
  /** Started from Settings: the current data is moved aside before importing. */
  replacing: boolean;
  /** An update asks before restarting into the regular replacement flow. */
  updatePrompt?: boolean;
  step: 'choose' | 'checking' | 'found' | 'copying' | 'done';
  folder: string | null;
  summary: LegacySummary | null;
  /** Bytes, while step is 'copying'; null while the current data is still being moved aside. */
  copied: { done: number; total: number } | null;
  error: LegacyError | null;
  /** Where the current data is when it could not be moved back (error 'restore_failed'). */
  keptAt?: string | null;
}
export type LegacyAction = 'choose' | 'check' | 'import' | 'import-recent' | 'restart-import' | 'skip';
/** Why moving the installation to another folder was refused or stopped (MON-283). */
export type MoveFailure = 'same_place' | 'inside_old' | 'old_inside_new' | 'target_has_rinne' | 'no_space'
  | 'not_writable' | 'bad_location' | 'busy' | 'not_found' | 'links' | 'copy_failed' | 'verify_failed'
  | 'config_failed' | 'interrupted';
/** The "move Rinne to another folder" step shown on the preparation page. */
export interface FirstRunMove {
  step: 'checking' | 'copying' | 'finishing' | 'failed' | 'done';
  from: string;
  to: string;
  /** Bytes, while step is 'copying'. */
  copied: { done: number; total: number } | null;
  reason?: MoveFailure;
  /** Bytes needed / available, for reason 'no_space'. */
  need?: number;
  free?: number;
  /** Where the old data was kept after a finished move. */
  keptAt?: string | null;
  /** The copy can still be given up; false once the new place is in use. */
  canCancel: boolean;
}
/** Settings → "Move to another folder": what a chosen folder came to. */
export type MoveChoice =
  | { ok: true; from: string; to: string; bytes: number }
  | { ok: false; cancelled?: boolean; reason?: MoveFailure; need?: number; free?: number };
/** Rinne waits until a diary is checked in the small window (MON-276). */
export interface FirstRunDiary { index: number | null; total: number | null }
/** Piece ids come from the validated manifest; app/bge also name grouped activities. */
export type FirstRunItem = string;
export interface FirstRunProgress {
  /** Bytes downloaded / total bytes; speed is bytes/second, eta is seconds. */
  done: number;
  total: number;
  speed: number;
  eta: number | null;
}
export interface FirstRunError {
  kind: 'download' | 'location' | 'space' | 'operation' | 'repairLimit';
  /** A code the page words in plain language (see main/first-run/failure.ts); never a raw error text. */
  reason?: string;
  /** The name of the file the reason is about, without its folders. */
  file?: string;
  /** Bytes needed / available, for a space error. */
  need?: number;
  free?: number;
}
/** Settings the first-run page shows but does not edit, from the settings file the installation will use. */
export interface FirstRunShownSettings { useMcpp: boolean; webSearch: boolean; cnyLine: number | null }
export interface FirstRunState {
  /** Monotonically increasing per controller; prevents stale getState replies. */
  revision: number;
  phase: FirstRunPhase;
  root: string;
  existingConfig: boolean;
  /** Sticky once init begins, including on failure and at ready. */
  initStarted: boolean;
  key: { filled: boolean; last4?: string };
  /** From the public app source conf.yaml; null until available. */
  model: string | null;
  progress: FirstRunProgress;
  item: FirstRunItem | null;
  activity: 'downloading' | 'verifying' | 'extracting' | 'copying' | null;
  extractionPercent?: number | null;
  background: { done: number; total: number } | null;
  repairing: boolean;
  /** This preparation puts a new version in place of the installed one; nothing had gone missing. */
  updating?: boolean;
  error: FirstRunError | null;
  legacy: FirstRunLegacy | null;
  diary: FirstRunDiary | null;
  /** Settings asked to import: the data is replaced where it is, so the location stays. */
  importRequested: boolean;
  /** Moving the installation to another folder (MON-283); null when no move is going on. */
  move?: FirstRunMove | null;
  /** A key typed during an import that was given up could not be written into the settings. */
  keyNotSaved?: boolean;
  /** Absent while no settings file can be read. */
  shown?: FirstRunShownSettings;
}
export interface FirstRunActionResult {
  ok: boolean;
  /** A safe code, not a raw exception or key. UI displays a generic message. */
  error?: string;
}
export interface FirstRunKeyTestResult {
  status: 'ok' | 'invalid_key' | 'unreachable' | 'timeout' | 'error';
}
export interface RinneFirstRunApi {
  /** Read synchronously in preload, before applying any launcher URLs. */
  initialMode: boolean;
  getState: () => Promise<FirstRunState>;
  onState: (callback: (state: FirstRunState) => void) => () => void;
  saveKey: (key: string) => Promise<FirstRunActionResult>;
  /** Empty string means use the main process's encrypted saved key. */
  testKey: (key: string) => Promise<FirstRunKeyTestResult>;
  pickFolder: () => Promise<FirstRunActionResult>;
  retry: () => Promise<FirstRunActionResult>;
  /** Choose, check or import an older installation, or skip that step. */
  legacy: (action: LegacyAction) => Promise<FirstRunActionResult>;
  /** Bring the diary window forward, opening it again if it was closed. */
  showDiary: () => Promise<FirstRunActionResult>;
  /** Give up a move that is being copied; the old place stays in use. */
  moveCancel: () => Promise<FirstRunActionResult>;
  /** Carry on after a move that did not work out. */
  moveContinue: () => Promise<FirstRunActionResult>;
  /** Main clears first-run mode and reloads only after the backend is ready. */
  meet: () => Promise<FirstRunActionResult>;
}
