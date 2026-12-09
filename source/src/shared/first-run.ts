/** Renderer-safe first-run IPC contract. Never include a full API key here. */
export type FirstRunPhase = 'preparing' | 'awaiting-key' | 'initializing' | 'launching' | 'ready' | 'error';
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
  /** Safe, user-facing reason only; never pass raw errors containing secrets. */
  reason?: string;
  /** Bytes needed / available, for a space error. */
  need?: number;
  free?: number;
}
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
  error: FirstRunError | null;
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
  /** Main clears first-run mode and reloads only after the backend is ready. */
  meet: () => Promise<FirstRunActionResult>;
}
