/**
 * Starts Rinne's voice and backend in the background, without command
 * windows, shows a small "Rinne is waking up" window meanwhile, lets the user
 * check yesterday's diary there, and opens the main window once Rinne is
 * online. Used only when a launch file (`rinne-launch.json`) exists.
 */
import {
  app, BrowserWindow, ipcMain, shell, type WebContents,
} from 'electron';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import {
  existsSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import {
  basename, isAbsolute, join, resolve,
} from 'node:path';
import type { Readable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { is } from '@electron-toolkit/utils';
import {
  LaunchConfigError, readLaunchConfig, type LaunchConfig, type ProcessSpec,
} from './launch-config';
import { ClientLogs, pruneLogs } from './log-files';
import { resolveRendererSettingsPath } from '../renderer-settings-path';
import {
  CLIENT_EVENT_PREFIX, CLIENT_PROTOCOL_VERSION, LineSplitter, describeEventForLog, diaryPosition,
  diaryWriter, encodeCommand, parseEventLine, type BackendEvent, type DiaryCommand,
} from './protocol';
import {
  LOCAL_HOST, backendProbeUrl, httpGet, isPortFree, isRinneBackendResponse,
  isVoiceReadyResponse, pickFreePort, voiceApiUrl, voiceProbeUrl,
} from './ports';
import {
  killProcessTree, killProcesses, planShutdownKills, snapshotProcesses, type ShutdownRoot,
} from './process-tree';
import { ensureRuntimeLibraries, type RuntimeLibraryProblem } from './runtime-libs';

const VOICE_READY_TIMEOUT_MS = 5 * 60_000;
const BACKEND_HTTP_TIMEOUT_MS = 2 * 60_000;
const DIARY_SAVE_TIMEOUT_MS = 30_000;
const DIARY_APPROVE_TIMEOUT_MS = 60_000;
/** How long a restart waits for the old backend to close (MON-135). */
const RESTART_STOP_TIMEOUT_MS = 20_000;
/** Then how long it waits for the old backend's port to come free before choosing another. */
const RESTART_PORT_WAIT_MS = 5_000;
const PID_FILE = 'launcher-pids.json';
const DEV_CONSOLE_SCRIPT = 'rinne-dev-console.ps1';

export type LauncherPhase = 'starting' | 'diary' | 'error' | 'ready';
export type ServiceStatus = 'pending' | 'starting' | 'ready' | 'attached' | 'failed' | 'absent';
type ServiceRole = 'voice' | 'backend';

export interface LauncherErrorInfo {
  code: string;
  params: Record<string, string | number>;
  service: ServiceRole | 'config';
  logTail: string[];
}

export interface LauncherDiary {
  memoryDay: string;
  kind: string;
  text: string;
  characters: number;
  /** "deepseek_fallback" when DeepSeek wrote it after the chosen model failed. */
  writer: 'deepseek_fallback' | null;
  /** "2 of 5" among the diaries this start asks about. */
  position: { index: number; total: number } | null;
  /** Changes for every new diary the backend asks about. */
  revision: number;
}

export interface LauncherState {
  phase: LauncherPhase;
  stage: string;
  stageDay: string | null;
  stageSince: number;
  startedAt: number;
  voice: ServiceStatus;
  backend: ServiceStatus;
  diary: LauncherDiary | null;
  error: LauncherErrorInfo | null;
  logsDir: string | null;
}

export interface DiaryResult {
  ok: boolean;
  changed?: boolean;
  error?: string;
}

export interface BackendUrls {
  wsUrl: string;
  baseUrl: string;
}

interface ServiceHandle {
  role: ServiceRole;
  child: ChildProcessWithoutNullStreams;
  startedAt: number;
  executable: string;
  exited: boolean;
  stopRequested: boolean;
}

interface PendingDiary {
  kind: 'save' | 'approve';
  text: string;
  resolve: (result: DiaryResult) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface PidEntry {
  role: ServiceRole;
  pid: number;
  startedAt: number;
  executable: string;
}

export interface RinneLauncherOptions {
  configPath: string;
  userDataDir: string;
  devConsoleText: () => { title: string; intro: string };
  /** Opens the main window once Rinne is online and returns it. */
  openMainWindow: () => BrowserWindow | null;
  existingMainWindow?: BrowserWindow;
  embeddedStartup?: boolean;
  onState?: (state: LauncherState) => void;
  onMissingPiece?: (piece: string) => void;
  /** Folder with the Microsoft C++ runtime files that come with the client; none is added without it. */
  runtimeLibraries?: string;
}

const DEV_CONSOLE_PS1 = [
  'param([Parameter(Mandatory = $true)][string]$LogDir, [Parameter(Mandatory = $true)][int]$ParentPid)',
  '$parent = Get-Process -Id $ParentPid -ErrorAction SilentlyContinue',
  'if (!$parent) { [Environment]::Exit(0) }',
  '$parentStarted = $parent.StartTime.ToUniversalTime().Ticks',
  "$ErrorActionPreference = 'Continue'",
  'try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch {}',
  // The backend file keeps the backend's colour codes. Windows Terminal shows them as they are; the
  // classic console needs virtual-terminal processing switched on (ENABLE_VIRTUAL_TERMINAL_PROCESSING = 4).
  "try { Add-Type -Namespace RinneDevConsole -Name Native -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern IntPtr GetStdHandle(int n); [DllImport(\"kernel32.dll\")] public static extern bool GetConsoleMode(IntPtr h, out uint m); [DllImport(\"kernel32.dll\")] public static extern bool SetConsoleMode(IntPtr h, uint m);'; $out = [RinneDevConsole.Native]::GetStdHandle(-11); $mode = [uint32]0; if ([RinneDevConsole.Native]::GetConsoleMode($out, [ref]$mode)) { [void][RinneDevConsole.Native]::SetConsoleMode($out, ($mode -bor 4)) } } catch {}",
  "$Host.UI.RawUI.WindowTitle = '__RINNE_CONSOLE_TITLE__'",
  '__RINNE_CONSOLE_INTRO__',
  '$current = $null',
  '$reader = $null',
  'while ($true) {',
  '  $parent = Get-Process -Id $ParentPid -ErrorAction SilentlyContinue',
  '  if (!$parent -or $parent.StartTime.ToUniversalTime().Ticks -ne $parentStarted) { [Environment]::Exit(0) }',
  "  $wanted = Join-Path $LogDir ('backend_' + (Get-Date -Format 'yyyy-MM-dd') + '.log')",
  '  if ($wanted -ne $current -and (Test-Path -LiteralPath $wanted)) {',
  '    if ($reader) { $reader.Dispose() }',
  "    $stream = [System.IO.File]::Open($wanted, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]'ReadWrite, Delete')",
  '    $fromMiddle = $false',
  '    if ($null -eq $current -and $stream.Length -gt 65536) { [void]$stream.Seek(-65536, [System.IO.SeekOrigin]::End); $fromMiddle = $true }',
  '    $reader = New-Object System.IO.StreamReader($stream, (New-Object System.Text.UTF8Encoding $false))',
  '    if ($fromMiddle) { [void]$reader.ReadLine() }',
  '    $current = $wanted',
  '  }',
  '  if ($reader) {',
  '    $text = $reader.ReadToEnd()',
  '    if ($text) { [Console]::Write($text) }',
  '  }',
  '  Start-Sleep -Milliseconds 300',
  '}',
  '',
].join('\r\n');

/**
 * The part of the backend that a failure names; the window turns it into words.  These are the names the backend
 * reports (the speech engines, its tools, chat model, memory and translator); any other name reads as "a component".
 */
const BACKEND_PARTS = ['asr', 'tts', 'vad', 'live2d', 'mcp', 'agent', 'recall', 'translate'];
function backendPart(piece: string): string {
  return BACKEND_PARTS.includes(piece) ? piece : 'unknown';
}

function delay(ms: number): Promise<void> {
  return new Promise((resolvePromise) => { setTimeout(resolvePromise, ms); });
}

/**
 * Data brought over from an older version keeps its album inside the new data.
 * An album location left over from that version would send new photos back
 * into the old folder (MON-276), so such a setting is not passed on.  Other
 * settings, and installations that imported nothing, keep theirs.
 */
export function inheritedEnvironment(
  service: Record<string, string>, source: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env = { ...source };
  if (!service.RINNE_RUNTIME_ROOT || !service.RINNE_DATA_ROOT) return env;
  let imported: { old_folder?: unknown; library?: unknown } | null;
  try {
    // The importer leaves this record of where the data came from.
    imported = JSON.parse(readFileSync(join(service.RINNE_DATA_ROOT, 'imported_from.json'), 'utf8'));
  } catch {
    return env;
  }
  const within = (value: string, folder: unknown): boolean => {
    if (typeof folder !== 'string' || !folder) return false;
    const path = resolve(value).toLowerCase();
    const base = resolve(folder).toLowerCase();
    return path === base || path.startsWith(base.endsWith('\\') ? base : `${base}\\`);
  };
  for (const name of Object.keys(env)) {
    const value = env[name];
    if (name.toUpperCase() === 'RINNE_LIBRARY_ROOT' && value && imported
      // A relative setting meant a folder inside the older version.
      && (!isAbsolute(value) || within(value, imported.old_folder) || within(value, imported.library))) delete env[name];
  }
  return env;
}

export class RinneLauncher {
  private config: LaunchConfig | null = null;

  private logs: ClientLogs | null = null;

  private window: BrowserWindow | null = null;

  private windowReady = false;

  private closingWindow = false;

  private mainWindow: BrowserWindow | null = null;

  private voice: ServiceHandle | null = null;

  private backend: ServiceHandle | null = null;

  private readonly ports = { backend: 0, voice: 0 };

  private pending: PendingDiary | null = null;

  private readyTasksStarted = false;

  private stopped = false;

  /** A restart from the main window is under way (MON-135). */
  private restarting = false;

  private diaryRevision = 0;

  /** A voice failure while the diary is being checked; shown once it is approved. */
  private deferredFailure: {
    service: ServiceRole; code: string; params: Record<string, string | number>;
  } | null = null;

  /** A runtime file that could not be put beside the backend's python.exe the last time it started. */
  private backendRuntimeProblem: RuntimeLibraryProblem | null = null;

  private state: LauncherState;

  constructor(private readonly options: RinneLauncherOptions) {
    this.mainWindow = options.existingMainWindow ?? null;
    const now = Date.now();
    this.state = {
      phase: 'starting',
      stage: 'preparing',
      stageDay: null,
      stageSince: now,
      startedAt: now,
      voice: 'pending',
      backend: 'pending',
      diary: null,
      error: null,
      logsDir: null,
    };
  }

  start(): void {
    if (!this.options.embeddedStartup) this.ensureWindow();
    void this.boot();
  }
  releaseEmbeddedStartup(): void { this.options.embeddedStartup = false; }
  async stopForRepair(): Promise<void> {
    this.shutdownSync();
    const deadline = Date.now() + 20_000;
    while ([this.backend, this.voice].some((handle) => handle && !handle.exited)) {
      if (Date.now() > deadline) throw new Error('repair waiting for service exit timed out');
      await delay(100);
    }
  }

  getState(): LauncherState {
    return this.state;
  }

  isLauncherSender(sender: WebContents): boolean {
    return !!this.window && !this.window.isDestroyed() && this.window.webContents === sender;
  }

  /** The main window: the only page that may restart the backend. */
  isMainSender(sender: WebContents): boolean {
    return !!this.mainWindow && !this.mainWindow.isDestroyed() && this.mainWindow.webContents === sender;
  }

  /**
   * Brings the launcher window forward while it is open, and reopens it when
   * Rinne stopped (so "retry" is always reachable) or a restart waits for the
   * diary check. False when there is nothing to show and the main window
   * should come forward instead.
   */
  focusWindow(): boolean {
    const open = !!this.window && !this.window.isDestroyed();
    const waiting = this.state.phase === 'error' || this.state.phase === 'diary';
    if (!open && (this.stopped || !waiting)) return false;
    this.showWindow(true);
    return true;
  }

  getBackendUrls(): BackendUrls | null {
    if (this.state.phase !== 'ready' || !this.ports.backend) return null;
    return {
      wsUrl: `ws://${LOCAL_HOST}:${this.ports.backend}/client-ws`,
      baseUrl: `http://${LOCAL_HOST}:${this.ports.backend}`,
    };
  }

  getInfo(): Record<string, unknown> {
    return {
      active: true,
      logsDir: this.logs?.dir ?? this.config?.logsDir ?? null,
      backendUrl: this.ports.backend ? `http://${LOCAL_HOST}:${this.ports.backend}` : null,
      voiceUrl: this.ports.voice ? voiceApiUrl(this.ports.voice) : null,
      backend: this.state.backend,
      voice: this.state.voice,
      canRestart: this.canRestart(),
    };
  }

  /** Only a backend this client started itself, once Rinne is online. */
  private canRestart(): boolean {
    const handle = this.backend;
    return !this.stopped && !this.restarting && !!this.config
      && this.state.phase === 'ready' && this.state.backend === 'ready'
      && !!handle && !handle.exited;
  }

  /**
   * Restarts the backend this client started, so saved settings take effect
   * (MON-135). The voice and the memory workers keep running, the launcher
   * window stays closed unless the diary needs checking, and the main window
   * reloads once the backend is back, as after a stop. Answers at once; a
   * later failure shows in the launcher window like any other.
   */
  restartBackend(): { ok: boolean; error?: string } {
    if (this.restarting) return { ok: false, error: 'busy' };
    if (!this.canRestart()) return { ok: false, error: 'not_ready' };
    const old = this.backend!;
    this.restarting = true;
    this.log('client', 'restart requested from the main window');
    this.deferredFailure = null;
    this.update({
      phase: 'starting',
      stage: 'preparing',
      stageDay: null,
      startedAt: Date.now(),
      backend: 'pending',
      diary: null,
      error: null,
    });
    void this.finishRestart(old)
      .catch((error: Error) => this.fail('backend', 'backendSpawn', { detail: error.message }))
      .finally(() => { this.restarting = false; });
    return { ok: true };
  }

  private async finishRestart(old: ServiceHandle): Promise<void> {
    const port = this.ports.backend;
    this.stopService(old);
    // Asking the port before the old backend is gone could find it still answering and attach to it.
    const deadline = Date.now() + RESTART_STOP_TIMEOUT_MS;
    while (!old.exited) {
      if (this.stopped) return;
      if (Date.now() > deadline) {
        this.fail('backend', 'restartStuck', { seconds: RESTART_STOP_TIMEOUT_MS / 1000 });
        return;
      }
      await delay(200);
    }
    const portDeadline = Date.now() + RESTART_PORT_WAIT_MS;
    while (!this.stopped && Date.now() < portDeadline && !(await isPortFree(port))) await delay(200);
    if (this.stopped) return;
    if (!(await this.resolveBackendPort(port)) || this.stopped) return;
    if (this.state.backend !== 'attached') this.startBackend();
    this.checkAllReady();
  }

  async openLogs(): Promise<boolean> {
    const dir = this.logs?.dir ?? this.config?.logsDir;
    if (!dir) return false;
    return (await shell.openPath(dir)) === '';
  }

  // ---------------------------------------------------------------- startup

  private async boot(): Promise<void> {
    this.deferredFailure = null;
    this.update({
      phase: 'starting',
      stage: 'preparing',
      stageDay: null,
      startedAt: Date.now(),
      voice: 'pending',
      backend: 'pending',
      diary: null,
      error: null,
    });
    try {
      this.config = readLaunchConfig(this.options.configPath);
    } catch (error) {
      const detail = error instanceof LaunchConfigError ? error.detail : String(error);
      this.fail('config', 'config', { detail, path: this.options.configPath });
      return;
    }
    const { config } = this;
    if (!this.logs || this.logs.dir !== config.logsDir) {
      void this.logs?.close();
      try {
        this.logs = new ClientLogs(config.logsDir);
      } catch (error) {
        this.fail('config', 'logs', { detail: (error as Error).message, path: config.logsDir });
        return;
      }
    }
    this.update({ logsDir: config.logsDir });
    const removed = pruneLogs(config.logsDir, new Date());
    this.log('client', `launch file: ${config.path}`);
    if (removed.length) this.log('client', `removed ${removed.length} log file(s) older than 30 days`);
    this.stopLeftovers();
    if (this.stopped) return;

    if (!(await this.resolveBackendPort(config.backend.port))) return;
    if (config.voice && !(await this.resolveVoicePort(config.voice.port))) return;
    if (!config.voice) this.update({ voice: 'absent' });
    if (this.stopped) return;

    this.startExtraTasks('start');
    if (config.voice && this.state.voice !== 'attached') this.startVoice();
    if (this.state.backend !== 'attached') this.startBackend();
    this.checkAllReady();
  }

  /** Retries the part that failed; the other part keeps running. */
  async retry(): Promise<void> {
    if (this.stopped || this.state.phase !== 'error') return;
    const { config } = this;
    if (!config || this.state.error?.service === 'config') {
      await this.boot();
      return;
    }
    const restartVoice = this.state.voice === 'failed';
    let restartBackend = this.state.backend === 'failed';
    this.log('client', `retry requested (voice: ${restartVoice}, backend: ${restartBackend})`);
    this.deferredFailure = null;
    this.update({ phase: 'starting', error: null, diary: null, startedAt: Date.now() });
    if (restartVoice && config.voice) {
      const previousPort = this.ports.voice;
      this.update({ voice: 'pending' });
      if (!(await this.resolveVoicePort(previousPort || config.voice.port))) return;
      const running = this.backend;
      if (!restartBackend && previousPort && this.ports.voice !== previousPort && running && !running.exited) {
        // The running backend still sends speech to the old voice address.
        this.log('client', 'the voice moved to another port; restarting the backend as well');
        this.stopService(running);
        restartBackend = true;
        await delay(1000);
      }
      if (this.state.voice !== 'attached') this.startVoice();
    }
    if (restartBackend) {
      this.update({ backend: 'pending' });
      if (!(await this.resolveBackendPort(this.ports.backend || config.backend.port))) return;
      if (this.state.backend !== 'attached') this.startBackend();
    }
    this.checkAllReady();
  }

  private async resolveBackendPort(preferred: number): Promise<boolean> {
    const config = this.config!;
    if (await isPortFree(preferred)) {
      this.ports.backend = preferred;
      return true;
    }
    if (isRinneBackendResponse(await httpGet(backendProbeUrl(preferred)))) {
      // Two backends must never write the same chat history at once.
      this.ports.backend = preferred;
      this.log('client', `a Rinne backend already runs on port ${preferred}; using it`);
      this.update({ backend: 'attached' });
      return true;
    }
    const port = await pickFreePort(preferred, {
      reserved: config.reservedPorts,
      isFree: isPortFree,
      avoid: this.ports.voice ? [this.ports.voice] : [],
    });
    if (port === null) {
      this.fail('backend', 'noPort', { port: preferred });
      return false;
    }
    this.log('client', `port ${preferred} is used by another program; the backend uses ${port}`);
    this.ports.backend = port;
    return true;
  }

  private async resolveVoicePort(preferred: number): Promise<boolean> {
    const config = this.config!;
    if (preferred !== this.ports.backend) {
      if (await isPortFree(preferred)) {
        this.ports.voice = preferred;
        return true;
      }
      if (isVoiceReadyResponse(await httpGet(voiceProbeUrl(preferred)))) {
        this.ports.voice = preferred;
        this.log('client', `a voice server already runs on port ${preferred}; using it`);
        this.update({ voice: 'attached' });
        return true;
      }
    }
    const port = await pickFreePort(preferred, {
      reserved: config.reservedPorts,
      isFree: isPortFree,
      avoid: [this.ports.backend],
    });
    if (port === null) {
      this.fail('voice', 'noPort', { port: preferred });
      return false;
    }
    this.log('client', `port ${preferred} is used by another program; the voice uses ${port}`);
    this.ports.voice = port;
    return true;
  }

  private checkExecutable(role: ServiceRole, spec: ProcessSpec): boolean {
    const missing = !existsSync(spec.cwd)
      ? spec.cwd
      : isAbsolute(spec.executable) && !existsSync(spec.executable) ? spec.executable : null;
    if (missing) {
      this.fail(role, role === 'voice' ? 'voiceMissing' : 'backendMissing', { path: missing });
      return false;
    }
    return true;
  }

  private startVoice(): void {
    const spec = this.config!.voice!;
    if (!this.checkExecutable('voice', spec)) return;
    this.addRuntimeLibraries(spec);
    const args = [...spec.args, '-a', LOCAL_HOST, '-p', String(this.ports.voice)];
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...spec.env,
      PYTHONUNBUFFERED: '1',
      PYTHONIOENCODING: 'utf-8',
    };
    this.logs?.clearTail('voice');
    this.log('client', `starting the voice on port ${this.ports.voice}`);
    const handle = this.spawnService('voice', spec, args, env);
    if (!handle) return;
    this.voice = handle;
    this.update({ voice: 'starting' });
    void this.waitForVoice(handle);
  }

  private startBackend(): void {
    const config = this.config!;
    const spec = config.backend;
    if (!this.checkExecutable('backend', spec)) return;
    this.backendRuntimeProblem = this.addRuntimeLibraries(spec)[0] ?? null;
    const env: NodeJS.ProcessEnv = {
      ...inheritedEnvironment(spec.env),
      ...spec.env,
      RINNE_CLIENT_LAUNCH: '1',
      RINNE_RENDERER_SETTINGS_PATH: resolveRendererSettingsPath(() => this.options.userDataDir),
      RINNE_SERVER_PORT: String(this.ports.backend),
      PYTHONUNBUFFERED: '1',
      PYTHONIOENCODING: 'utf-8',
    };
    if (config.voice && this.ports.voice) env.RINNE_TTS_API_URL = voiceApiUrl(this.ports.voice);
    this.logs?.clearTail('backend');
    this.log('client', `starting the backend on port ${this.ports.backend}`);
    const handle = this.spawnService('backend', spec, spec.args, env);
    if (!handle) return;
    this.backend = handle;
    this.update({ backend: 'starting', stage: 'backend', stageDay: null });
  }

  /**
   * The Microsoft C++ runtime files a bundled python.exe may be missing go beside it before it starts (MON-293).
   * A file that cannot be copied is logged and the start goes on: if the computer's own runtime is too old the
   * backend says so, and the message then mentions the file.
   */
  private addRuntimeLibraries(spec: ProcessSpec): RuntimeLibraryProblem[] {
    if (!this.options.runtimeLibraries) return [];
    return ensureRuntimeLibraries(this.options.runtimeLibraries, [spec.executable], (line) => this.log('client', line)).problems;
  }

  /** Where the logs are, for the sentences that send the reader there. */
  private logsDirText(): string {
    return this.logs?.dir ?? this.config?.logsDir ?? '';
  }

  private spawnService(
    role: ServiceRole, spec: ProcessSpec, args: string[], env: NodeJS.ProcessEnv,
  ): ServiceHandle | null {
    let child: ChildProcessWithoutNullStreams;
    try {
      // Hidden: no command window, for this process and the ones it starts.
      child = spawn(spec.executable, args, {
        cwd: spec.cwd,
        env,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      this.fail(role, role === 'voice' ? 'voiceSpawn' : 'backendSpawn', { detail: (error as Error).message });
      return null;
    }
    const handle: ServiceHandle = {
      role,
      child,
      startedAt: Date.now(),
      executable: spec.executable,
      exited: false,
      stopRequested: false,
    };
    child.stdin.on('error', () => undefined);
    this.pipeLines(child.stdout, role, role === 'backend' ? handle : null);
    this.pipeLines(child.stderr, role, null);
    child.on('error', (error) => {
      if (handle.exited) return;
      handle.exited = true;
      this.log('client', `${role} could not start: ${error.message}`);
      this.onServiceExit(handle, null, null, error.message);
    });
    child.on('exit', (code, signal) => {
      if (handle.exited) return;
      handle.exited = true;
      this.onServiceExit(handle, code, signal, null);
    });
    this.savePidFile([handle]);
    return handle;
  }

  /** Output goes to the log files; protocol lines from the backend become events. */
  private pipeLines(stream: Readable, source: string, eventsFrom: ServiceHandle | null): void {
    const decoder = new StringDecoder('utf8');
    const splitter = new LineSplitter();
    const handleLines = (lines: string[]): void => {
      for (const line of lines) {
        if (eventsFrom && line.startsWith(CLIENT_EVENT_PREFIX)) {
          const event = parseEventLine(line);
          if (!event) {
            this.log(source, `[client-event] unreadable message (${line.length} characters)`);
            continue;
          }
          this.log(source, `[client-event] ${describeEventForLog(event)}`);
          // The reason for quitting can arrive after the process has been seen to exit.
          const heard = !eventsFrom.exited || (event.event === 'fatal' && !eventsFrom.stopRequested);
          if (eventsFrom === this.backend && heard && !this.stopped) this.onBackendEvent(event);
          continue;
        }
        this.log(source, line);
      }
    };
    stream.on('data', (chunk: Buffer) => handleLines(splitter.push(decoder.write(chunk))));
    stream.on('end', () => handleLines([...splitter.push(decoder.end()), ...splitter.flush()]));
    stream.on('error', () => undefined);
  }

  private onBackendEvent(event: BackendEvent): void {
    switch (event.event) {
      case 'fatal':
        if (event.reason === 'runtime_piece_missing' && this.options.onMissingPiece) {
          this.options.onMissingPiece(event.piece);
        } else if (event.reason === 'config_invalid') {
          this.fail('backend', 'configInvalid', { section: event.piece });
        } else if (event.reason === 'config_syntax') {
          // Some mistakes, such as a pasted control character, have no line to name.
          if (event.piece) this.fail('backend', 'configSyntax', { line: event.piece });
          else this.fail('backend', 'configSyntaxNoLine');
        } else if (event.reason === 'runtime_dll_failed') {
          // The program needs a newer Microsoft C++ runtime than the one on the computer (MON-293).
          const part = backendPart(event.piece);
          if (this.backendRuntimeProblem) this.fail('backend', 'runtimeDllCopyFailed', { part, file: this.backendRuntimeProblem.file });
          else this.fail('backend', 'runtimeDllFailed', { part });
        } else if (event.reason === 'context_init_failed') {
          this.fail('backend', 'contextInitFailed', { part: backendPart(event.piece), logs: this.logsDirText() });
        } else this.fail('backend', 'backendExited', { code: 3, logs: this.logsDirText() });
        break;
      case 'hello':
        if ((event.protocol ?? 0) > CLIENT_PROTOCOL_VERSION) {
          this.log('client', `the backend speaks protocol ${event.protocol}; this client knows ${CLIENT_PROTOCOL_VERSION}`);
        }
        break;
      case 'stage':
        if (this.state.phase !== 'diary') this.update({ stage: event.stage, stageDay: event.memory_day ?? null });
        break;
      case 'diary_review':
        if (this.state.phase === 'error' && this.state.error?.service === 'voice') {
          // The voice failed first: check the diary now, show the voice error right after.
          const { code, params } = this.state.error;
          this.deferredFailure = { service: 'voice', code, params };
        }
        this.diaryRevision += 1;
        this.update({
          phase: 'diary',
          error: null,
          stage: 'diary',
          stageDay: event.memory_day,
          diary: {
            memoryDay: event.memory_day,
            kind: event.kind ?? 'latest',
            text: event.text,
            characters: event.characters ?? event.text.length,
            writer: diaryWriter(event.writer),
            position: diaryPosition(event),
            revision: this.diaryRevision,
          },
        });
        this.showWindow(true);
        break;
      case 'diary_saved':
        this.settlePending('saved', event);
        break;
      case 'diary_error':
        this.settlePending('error', event);
        break;
      case 'diary_approved':
        this.settlePending('approved', event);
        if (this.state.phase === 'diary') {
          this.update({ phase: 'starting', diary: null, stage: 'memories', stageDay: null });
          const deferred = this.deferredFailure;
          this.deferredFailure = null;
          if (deferred) this.fail(deferred.service, deferred.code, deferred.params);
        }
        break;
      case 'listening':
        this.ports.backend = event.port;
        this.update({ stage: 'listening', stageDay: null });
        if (this.backend) void this.waitForBackendHttp(this.backend);
        break;
      default:
        break;
    }
  }

  private async waitForVoice(handle: ServiceHandle): Promise<void> {
    const deadline = Date.now() + VOICE_READY_TIMEOUT_MS;
    while (handle === this.voice && !handle.exited && !this.stopped) {
      const ready = isVoiceReadyResponse(await httpGet(voiceProbeUrl(this.ports.voice)));
      if (handle !== this.voice || handle.exited || this.stopped) return;
      if (ready) {
        this.log('client', `voice ready on port ${this.ports.voice}`);
        this.update({ voice: 'ready' });
        this.checkAllReady();
        return;
      }
      if (Date.now() > deadline) {
        this.stopService(handle);
        this.fail('voice', 'voiceTimeout', { seconds: VOICE_READY_TIMEOUT_MS / 1000 });
        return;
      }
      await delay(1000);
    }
  }

  private async waitForBackendHttp(handle: ServiceHandle): Promise<void> {
    const deadline = Date.now() + BACKEND_HTTP_TIMEOUT_MS;
    while (handle === this.backend && !handle.exited && !this.stopped) {
      const ready = isRinneBackendResponse(await httpGet(backendProbeUrl(this.ports.backend)));
      if (handle !== this.backend || handle.exited || this.stopped) return;
      if (ready) {
        this.log('client', `backend ready on port ${this.ports.backend}`);
        this.update({ backend: 'ready' });
        this.checkAllReady();
        return;
      }
      if (Date.now() > deadline) {
        this.stopService(handle);
        this.fail('backend', 'backendTimeout', { seconds: BACKEND_HTTP_TIMEOUT_MS / 1000 });
        return;
      }
      await delay(500);
    }
  }

  private onServiceExit(
    handle: ServiceHandle, code: number | null, signal: string | null, spawnError: string | null,
  ): void {
    if (spawnError === null) {
      this.log('client', `${handle.role} exited (code ${code ?? '-'}${signal ? `, ${signal}` : ''})`);
    }
    this.savePidFile([]);
    if (handle.role === 'backend' && handle === this.backend) this.settlePending('exited');
    if (this.stopped || handle.stopRequested) return;
    const current = (): ServiceHandle | null => (handle.role === 'voice' ? this.voice : this.backend);
    if (handle !== current()) return;
    // Give the last output lines a moment to reach the log first.
    setTimeout(() => {
      if (this.stopped || handle !== current()) return;
      if (spawnError !== null) {
        this.fail(handle.role, handle.role === 'voice' ? 'voiceSpawn' : 'backendSpawn', { detail: spawnError });
        return;
      }
      let errorCode = `${handle.role}${this.mainWindow ? 'Stopped' : 'Exited'}`;
      if (handle.role === 'backend') {
        const text = this.logs?.tail('backend', 60).join('\n') ?? '';
        if (text.includes('diary_review_aborted_by_user')) errorCode = 'diaryAborted';
        else if (text.includes('diary_review_input_unavailable')) errorCode = 'diaryInputClosed';
      }
      this.fail(handle.role, errorCode, { code: code ?? signal ?? '-', logs: this.logsDirText() });
    }, 400);
  }

  private checkAllReady(): void {
    if (this.stopped || this.state.phase === 'error' || this.state.phase === 'ready') return;
    const backendReady = this.state.backend === 'ready' || this.state.backend === 'attached';
    const voiceReady = ['ready', 'attached', 'absent'].includes(this.state.voice);
    if (!backendReady || !voiceReady) return;
    this.update({ phase: 'ready', stage: 'connecting', stageDay: null });
    this.log('client', 'Rinne is online');
    if (!this.readyTasksStarted) {
      this.readyTasksStarted = true;
      this.startExtraTasks('ready');
    }
    const existing = this.mainWindow;
    if (existing && !existing.isDestroyed()) {
      if (this.options.embeddedStartup) { this.closeWindowSoon(); return; }
      // Back after a stop: reload so the page reads the backend address again.
      existing.webContents.reload();
      existing.show();
      this.closeWindowSoon();
      return;
    }
    let main: BrowserWindow | null = null;
    try {
      main = this.options.openMainWindow();
    } catch (error) {
      this.fail('backend', 'mainWindow', { detail: (error as Error).message });
      return;
    }
    this.mainWindow = main;
    if (!main) {
      this.closeWindowSoon();
      return;
    }
    this.log('client', 'main window opened');
    let closed = false;
    const closeLauncher = (): void => {
      if (closed) return;
      closed = true;
      this.closeWindowSoon();
    };
    main.once('ready-to-show', closeLauncher);
    setTimeout(closeLauncher, 20_000);
  }

  private fail(
    service: ServiceRole | 'config', code: string, params: Record<string, string | number> = {},
  ): void {
    if (this.stopped) return;
    if (service !== 'config' && this.state.phase === 'error') {
      // Keep the first reason on screen; "retry" restarts every part that failed.
      const failed: Partial<LauncherState> = {};
      failed[service] = 'failed';
      this.update(failed);
      this.log('client', `also failed: ${code} ${JSON.stringify(params)}`);
      return;
    }
    if (service === 'voice' && this.state.phase === 'diary') {
      // Let the diary check finish undisturbed; the voice error shows right after it.
      this.deferredFailure = { service, code, params };
      this.update({ voice: 'failed' });
      this.log('client', `voice failed during the diary check: ${code} ${JSON.stringify(params)}`);
      return;
    }
    const patch: Partial<LauncherState> = {
      phase: 'error',
      error: {
        code,
        params,
        service,
        logTail: service === 'config' ? [] : (this.logs?.tail(service, 40) ?? []),
      },
    };
    if (service !== 'config') patch[service] = 'failed';
    this.update(patch);
    this.log('client', `start failed: ${code} ${JSON.stringify(params)}`);
    this.showWindow(true);
  }

  // ------------------------------------------------------------------ diary

  saveDiary(memoryDay: string, text: string): Promise<DiaryResult> {
    const invalid = this.checkDiaryRequest(memoryDay);
    if (invalid) return Promise.resolve(invalid);
    return this.sendDiaryCommand(
      'save', text, { command: 'diary_save', memory_day: memoryDay, text }, DIARY_SAVE_TIMEOUT_MS,
    );
  }

  approveDiary(memoryDay: string, text: string): Promise<DiaryResult> {
    const invalid = this.checkDiaryRequest(memoryDay);
    if (invalid) return Promise.resolve(invalid);
    return this.sendDiaryCommand(
      'approve', text, { command: 'diary_approve', memory_day: memoryDay, text }, DIARY_APPROVE_TIMEOUT_MS,
    );
  }

  private checkDiaryRequest(memoryDay: string): DiaryResult | null {
    if (this.state.phase !== 'diary' || !this.state.diary) return { ok: false, error: 'no_diary' };
    if (this.state.diary.memoryDay !== memoryDay) return { ok: false, error: 'memory_day_mismatch' };
    if (this.pending) return { ok: false, error: 'busy' };
    return null;
  }

  private sendDiaryCommand(
    kind: PendingDiary['kind'], text: string, command: DiaryCommand, timeoutMs: number,
  ): Promise<DiaryResult> {
    const backend = this.backend;
    if (!backend || backend.exited) return Promise.resolve({ ok: false, error: 'backend_exited' });
    return new Promise((resolvePromise) => {
      const timer = setTimeout(() => {
        if (this.pending?.timer !== timer) return;
        this.pending = null;
        resolvePromise({ ok: false, error: 'timeout' });
      }, timeoutMs);
      this.pending = { kind, text, resolve: resolvePromise, timer };
      this.log('client', `diary ${kind} sent for ${this.state.diary?.memoryDay}`);
      backend.child.stdin.write(encodeCommand(command), 'utf8', (error) => {
        if (!error || this.pending?.timer !== timer) return;
        clearTimeout(timer);
        this.pending = null;
        resolvePromise({ ok: false, error: 'write_failed' });
      });
    });
  }

  private settlePending(outcome: 'saved' | 'error' | 'approved' | 'exited', event?: BackendEvent): void {
    const { pending } = this;
    if (!pending) return;
    let result: DiaryResult;
    if (outcome === 'saved') {
      if (pending.kind === 'approve') return; // keep waiting for the approval itself
      result = { ok: true, changed: event?.event === 'diary_saved' ? event.changed : false };
      if (this.state.diary) this.update({ diary: { ...this.state.diary, text: pending.text } });
    } else if (outcome === 'error') {
      result = { ok: false, error: event?.event === 'diary_error' ? event.error : 'unknown' };
    } else if (outcome === 'approved') {
      if (pending.kind !== 'approve') return;
      result = { ok: true };
    } else {
      result = { ok: false, error: 'backend_exited' };
    }
    clearTimeout(pending.timer);
    this.pending = null;
    pending.resolve(result);
  }

  // ------------------------------------------------------------ extra tasks

  private startExtraTasks(when: 'start' | 'ready'): void {
    for (const task of this.config?.extraTasks ?? []) {
      if (task.when !== when) continue;
      try {
        const child = spawn(task.executable, task.args, {
          cwd: task.cwd,
          env: { ...process.env, ...task.env },
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        this.log('client', `started ${task.name}`);
        this.pipeLines(child.stdout, task.name, null);
        this.pipeLines(child.stderr, task.name, null);
        child.on('error', (error) => this.log('client', `${task.name} could not start: ${error.message}`));
        child.on('exit', (code) => this.log('client', `${task.name} finished (code ${code ?? '-'})`));
      } catch (error) {
        this.log('client', `${task.name} could not start: ${(error as Error).message}`);
      }
    }
  }

  // --------------------------------------------------------------- stopping

  private stopService(handle: ServiceHandle): void {
    handle.stopRequested = true;
    const { pid } = handle.child;
    if (handle.exited || !pid) return;
    if (handle.role === 'voice') {
      killProcessTree(pid);
      return;
    }
    killProcesses(planShutdownKills(snapshotProcesses(), [{ pid, keepMemoryWorkers: true }]));
  }

  /** Stops what this client started; the backend's memory workers keep running. */
  shutdownSync(): void {
    if (this.stopped) return;
    this.stopped = true;
    if (this.pending) {
      clearTimeout(this.pending.timer);
      this.pending.resolve({ ok: false, error: 'stopped' });
      this.pending = null;
    }
    const { voice, backend } = this;
    if (voice && !voice.exited && voice.child.pid) {
      voice.stopRequested = true;
      this.log('client', 'stopping the voice');
      killProcessTree(voice.child.pid);
    }
    if (backend && !backend.exited && backend.child.pid) {
      backend.stopRequested = true;
      this.log('client', 'stopping the backend; memory workers keep running');
      const pids = planShutdownKills(snapshotProcesses(), [{ pid: backend.child.pid, keepMemoryWorkers: true }]);
      killProcesses(pids);
    }
    try { rmSync(this.pidFilePath(), { force: true }); } catch { /* nothing to clean */ }
    this.log('client', 'client closed');
    void this.logs?.close();
  }

  private pidFilePath(): string {
    return join(this.options.userDataDir, PID_FILE);
  }

  private savePidFile(starting: ServiceHandle[]): void {
    const handles = [this.voice, this.backend, ...starting]
      .filter((handle): handle is ServiceHandle => !!handle && !handle.exited && !!handle.child.pid);
    const entries: PidEntry[] = [...new Set(handles)].map((handle) => ({
      role: handle.role,
      pid: handle.child.pid!,
      startedAt: handle.startedAt,
      executable: handle.executable,
    }));
    try {
      if (entries.length) {
        writeFileSync(this.pidFilePath(), `${JSON.stringify({ version: 1, entries }, null, 2)}\n`, 'utf8');
      } else {
        rmSync(this.pidFilePath(), { force: true });
      }
    } catch {
      // Only used to clean up after a crash.
    }
  }

  /** After a crash, stops what the last run left behind (checked by start time and name). */
  private stopLeftovers(): void {
    const path = this.pidFilePath();
    if (!existsSync(path)) return;
    let entries: PidEntry[] = [];
    try {
      const value = JSON.parse(readFileSync(path, 'utf8')) as { entries?: PidEntry[] };
      entries = Array.isArray(value.entries) ? value.entries : [];
    } catch {
      entries = [];
    }
    if (entries.length) {
      const snapshot = snapshotProcesses();
      const roots: ShutdownRoot[] = [];
      for (const entry of entries) {
        const info = snapshot.find((item) => item.pid === entry.pid);
        if (!info || info.createdMs === null) continue;
        const sameStart = Math.abs(info.createdMs - entry.startedAt) < 15_000;
        const programName = (name: string): string => basename(name).toLowerCase().replace(/\.exe$/, '');
        const sameProgram = programName(info.name) === programName(String(entry.executable));
        if (sameStart && sameProgram) roots.push({ pid: entry.pid, keepMemoryWorkers: entry.role === 'backend' });
      }
      if (roots.length) {
        const pids = planShutdownKills(snapshot, roots);
        killProcesses(pids);
        this.log('client', `stopped ${pids.length} process(es) left over from the last run`);
      }
    }
    try { rmSync(path, { force: true }); } catch { /* checked again next time */ }
  }

  // ---------------------------------------------------------------- windows

  private ensureWindow(): BrowserWindow {
    if (this.window && !this.window.isDestroyed()) return this.window;
    const window = new BrowserWindow({
      width: 760,
      height: 640,
      minWidth: 560,
      minHeight: 460,
      show: false,
      frame: false,
      resizable: true,
      backgroundColor: '#FFF8F4',
      autoHideMenuBar: true,
      title: "Rinne's Eden",
      icon: process.platform === 'win32'
        ? join(__dirname, '../../resources/icon.ico')
        : join(__dirname, '../../resources/icon.png'),
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        sandbox: false,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    this.window = window;
    this.windowReady = false;
    window.once('ready-to-show', () => {
      this.windowReady = true;
      if (!window.isDestroyed()) window.show();
    });
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('did-finish-load', () => this.broadcast());
    window.on('close', () => {
      // Closing the waking window before Rinne is online ends this start.
      if (!this.closingWindow && !this.mainWindow && !this.stopped) app.quit();
    });
    window.on('closed', () => {
      if (this.window === window) this.window = null;
    });
    if (is.dev && process.env.ELECTRON_RENDERER_URL) {
      void window.loadURL(`${process.env.ELECTRON_RENDERER_URL}/launcher.html`);
    } else {
      void window.loadFile(join(__dirname, '../renderer/launcher.html'));
    }
    return window;
  }

  private showWindow(focus: boolean): void {
    const window = this.ensureWindow();
    if (!this.windowReady) return; // shown on ready-to-show
    if (window.isMinimized()) window.restore();
    if (!window.isVisible()) window.show();
    if (focus) {
      window.focus();
      if (!window.isFocused()) window.flashFrame(true);
    }
  }

  private closeWindowSoon(): void {
    setTimeout(() => {
      const { window } = this;
      if (!window || window.isDestroyed()) return;
      this.closingWindow = true;
      window.close();
      this.closingWindow = false;
    }, 400);
  }

  minimizeWindow(): void {
    this.window?.minimize();
  }

  /** Before Rinne is online this ends the start (see the window's close handler). */
  closeWindow(): void {
    this.window?.close();
  }

  // ------------------------------------------------------------- developers

  openDevConsole(): { ok: boolean; error?: string } {
    const dir = this.logs?.dir;
    if (!dir) return { ok: false, error: 'no_logs' };
    if (process.platform !== 'win32') return { ok: false, error: 'unsupported' };
    const scriptPath = join(this.options.userDataDir, DEV_CONSOLE_SCRIPT);
    try {
      const { title, intro } = this.options.devConsoleText();
      const quote = (line: string): string => line.replace(/'/g, "''");
      const script = DEV_CONSOLE_PS1.replace('__RINNE_CONSOLE_TITLE__', () => quote(title))
        .replace('__RINNE_CONSOLE_INTRO__', () => intro.split('\n').map((line) => `Write-Host '${quote(line)}' -ForegroundColor DarkGray`).join('\r\n'));
      writeFileSync(scriptPath, `\uFEFF${script}`, 'utf8');
      // `start` opens a new, visible console window for PowerShell.
      const command = `start "" powershell.exe -NoLogo -NoExit -NoProfile -ExecutionPolicy Bypass -File "${scriptPath}" -LogDir "${dir}" -ParentPid ${process.pid}`;
      const child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${command}"`], {
        windowsHide: true,
        windowsVerbatimArguments: true,
        stdio: 'ignore',
      });
      child.on('error', (error) => this.log('client', `developer console failed: ${error.message}`));
      child.unref();
      this.log('client', 'developer console opened');
      return { ok: true };
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
  }

  // ------------------------------------------------------------------ misc

  private log(source: string, line: string): void {
    this.logs?.write(source, line);
  }

  private update(patch: Partial<LauncherState>): void {
    const stageChanged = patch.stage !== undefined
      && (patch.stage !== this.state.stage || (patch.stageDay ?? null) !== this.state.stageDay);
    this.state = { ...this.state, ...patch, ...(stageChanged ? { stageSince: Date.now() } : {}) };
    this.broadcast();
  }

  private broadcast(): void {
    this.options.onState?.(this.state);
    const { window } = this;
    if (window && !window.isDestroyed()) window.webContents.send('rinne-launcher:state', this.state);
  }
}

/**
 * IPC for the launcher window and the developer card in the settings. Always
 * registered: without a launch file the answers say the launcher is off.
 */
export function registerLauncherIpc(getLauncher: () => RinneLauncher | null): void {
  ipcMain.on('rinne-launcher:backend-urls-sync', (event) => {
    event.returnValue = getLauncher()?.getBackendUrls() ?? null;
  });
  ipcMain.handle('rinne-launcher:get-state', () => getLauncher()?.getState() ?? null);
  ipcMain.handle('rinne-launcher:diary-save', (event, memoryDay: unknown, text: unknown) => {
    const launcher = getLauncher();
    if (!launcher || !launcher.isLauncherSender(event.sender)) return { ok: false, error: 'inactive' };
    if (typeof memoryDay !== 'string' || typeof text !== 'string') return { ok: false, error: 'invalid' };
    return launcher.saveDiary(memoryDay, text);
  });
  ipcMain.handle('rinne-launcher:diary-approve', (event, memoryDay: unknown, text: unknown) => {
    const launcher = getLauncher();
    if (!launcher || !launcher.isLauncherSender(event.sender)) return { ok: false, error: 'inactive' };
    if (typeof memoryDay !== 'string' || typeof text !== 'string') return { ok: false, error: 'invalid' };
    return launcher.approveDiary(memoryDay, text);
  });
  ipcMain.handle('rinne-launcher:retry', async (event) => {
    const launcher = getLauncher();
    if (launcher && launcher.isLauncherSender(event.sender)) await launcher.retry();
  });
  ipcMain.handle('rinne-launcher:restart', (event) => {
    const launcher = getLauncher();
    if (!launcher || !launcher.isMainSender(event.sender)) return { ok: false, error: 'inactive' };
    return launcher.restartBackend();
  });
  ipcMain.handle('rinne-launcher:open-logs', async () => (await getLauncher()?.openLogs()) ?? false);
  ipcMain.handle('rinne-launcher:info', () => getLauncher()?.getInfo() ?? { active: false });
  ipcMain.handle('rinne-launcher:open-dev-console', () => (
    getLauncher()?.openDevConsole() ?? { ok: false, error: 'inactive' }
  ));
  ipcMain.on('rinne-launcher:quit', (event) => {
    if (getLauncher()?.isLauncherSender(event.sender)) app.quit();
  });
  ipcMain.on('rinne-launcher:close', (event) => {
    const launcher = getLauncher();
    if (launcher?.isLauncherSender(event.sender)) launcher.closeWindow();
  });
  ipcMain.on('rinne-launcher:minimize', (event) => {
    const launcher = getLauncher();
    if (launcher?.isLauncherSender(event.sender)) launcher.minimizeWindow();
  });
}
