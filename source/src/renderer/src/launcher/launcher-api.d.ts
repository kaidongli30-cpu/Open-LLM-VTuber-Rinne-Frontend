/**
 * What the preload exposes as `window.api.rinneLauncher`. Only present in the
 * desktop client; its answers say `active: false` when the client did not
 * start Rinne itself (no `rinne-launch.json`).
 */
type RinneLauncherPhase = 'starting' | 'diary' | 'error' | 'ready';

type RinneLauncherServiceStatus = 'pending' | 'starting' | 'ready' | 'attached' | 'failed' | 'absent';

interface RinneLauncherDiary {
  memoryDay: string;
  kind: string;
  text: string;
  characters: number;
  /** "deepseek_fallback" when DeepSeek wrote the diary (MON-134); missing from older clients. */
  writer?: string | null;
  /** "2 of 5" among the diaries this start asks about; missing from older clients. */
  position?: { index: number; total: number } | null;
  revision: number;
}

interface RinneLauncherError {
  code: string;
  params: Record<string, string | number>;
  service: 'voice' | 'backend' | 'config';
  logTail: string[];
}

interface RinneLauncherState {
  phase: RinneLauncherPhase;
  stage: string;
  stageDay: string | null;
  stageSince: number;
  startedAt: number;
  voice: RinneLauncherServiceStatus;
  backend: RinneLauncherServiceStatus;
  diary: RinneLauncherDiary | null;
  error: RinneLauncherError | null;
  logsDir: string | null;
}

interface RinneLauncherDiaryResult {
  ok: boolean;
  changed?: boolean;
  error?: string;
}

interface RinneLauncherInfo {
  active: boolean;
  logsDir?: string | null;
  backendUrl?: string | null;
  voiceUrl?: string | null;
  backend?: RinneLauncherServiceStatus;
  voice?: RinneLauncherServiceStatus;
  /** The client started this backend itself and Rinne is online (MON-135). */
  canRestart?: boolean;
}

interface RinneLauncherApi {
  getState: () => Promise<RinneLauncherState | null>;
  onState: (callback: (state: RinneLauncherState) => void) => () => void;
  saveDiary: (memoryDay: string, text: string) => Promise<RinneLauncherDiaryResult>;
  approveDiary: (memoryDay: string, text: string) => Promise<RinneLauncherDiaryResult>;
  retry: () => Promise<void>;
  /** Main window only: restarts the backend so saved settings take effect (MON-135). */
  restart: () => Promise<{ ok: boolean; error?: string }>;
  openLogs: () => Promise<boolean>;
  info: () => Promise<RinneLauncherInfo>;
  openDevConsole: () => Promise<{ ok: boolean; error?: string }>;
  /** Closes the launcher window; before Rinne is online that ends this start. */
  close: () => void;
  quit: () => void;
  minimize: () => void;
}
