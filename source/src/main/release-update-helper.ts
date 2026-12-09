import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { open, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/*
 * The helper that installs an update after the client has exited, how the client starts it, and how the client
 * makes sure it is really running before it closes itself. Nothing in this file imports Electron.
 */

/**
 * The file the client writes (in updates\) when the helper did not prove that it runs. A helper that is only late
 * looks for it first thing in every round and stands down instead of installing behind the user's back.
 */
export const CANCEL_NAME = 'rinne-update.cancel';

/**
 * The helper that runs after the client has exited. Only ASCII goes into the script (cmd reads it in the system
 * code page); every path arrives through RINNE_UPDATE_* environment variables, which may hold any characters.
 * It waits for the client, runs the installer silently, and always reopens the client. The one exception is the
 * stand-down file: when the client asks for it, nothing is installed and nothing is reopened, because the client
 * never closed.
 * No --force-run: the installer only starts the app itself with it, from a shell that has none of our environment.
 * The system tools are called by their full path: a PATH that lists another find.exe first (a Git shell does) would
 * make the wait think the client is gone while it is still running. A missing installer file is checked first,
 * because `start` on a missing file waits on a message box nobody can see.
 * The log lines "helper started" and "the client is running" are what the client waits for before it closes: the
 * second one is written only after the first look at the client's process, so it shows that the wait works.
 */
export function buildUpdateScript(): string {
  return [
    '@echo off',
    'setlocal EnableExtensions EnableDelayedExpansion',
    'rem Rinne self-update helper. Every path comes from RINNE_UPDATE_* environment variables.',
    'set "WAITED=0"',
    'call :log "helper started, waiting for the client to exit"',
    ':wait',
    'if exist "!RINNE_UPDATE_CANCEL!" goto cancelled',
    '"%SystemRoot%\\System32\\tasklist.exe" /FI "PID eq %RINNE_UPDATE_PID%" /FO CSV /NH 2>nul | "%SystemRoot%\\System32\\find.exe" """%RINNE_UPDATE_PID%""" >nul',
    'if errorlevel 1 goto exited',
    'if !WAITED! EQU 0 call :log "the client is running, watching it"',
    'if !WAITED! GEQ 60 goto gaveup',
    '"%SystemRoot%\\System32\\ping.exe" -n 2 127.0.0.1 >nul',
    'set /a WAITED+=1',
    'goto wait',
    ':gaveup',
    'call :log "the client is still running after 60 seconds, installing anyway"',
    'goto install',
    ':exited',
    'call :log "the client has exited"',
    ':install',
    'if exist "!RINNE_UPDATE_CANCEL!" goto cancelled',
    'if exist "!RINNE_UPDATE_INSTALLER!" goto run',
    'call :log "the installer file is missing, nothing was installed"',
    'goto reopen',
    ':run',
    'call :log "running the installer"',
    'start "" /wait "!RINNE_UPDATE_INSTALLER!" /S --updated /D=!RINNE_UPDATE_APPDIR!',
    'set "CODE=!ERRORLEVEL!"',
    'call :log "installer exit code !CODE!"',
    ':reopen',
    'set "RINNE_UPDATE_INSTALLER="',
    'set "RINNE_UPDATE_APPDIR="',
    'set "RINNE_UPDATE_PID="',
    'call :log "reopening the client"',
    'start "" "!RINNE_UPDATE_EXE!" !RINNE_UPDATE_ARGS!',
    'call :log "helper finished"',
    'exit /b 0',
    '',
    ':cancelled',
    'call :log "the client asked the helper to stand down, nothing was installed"',
    'exit /b 0',
    '',
    ':log',
    '>>"!RINNE_UPDATE_LOG!" echo %TIME% helper version=!RINNE_UPDATE_VERSION! %~1',
    'exit /b 0',
    '',
  ].join('\r\n');
}

export interface HelperLaunch {
  command: string;
  args: string[];
  options: Pick<SpawnOptions, 'stdio' | 'windowsHide' | 'windowsVerbatimArguments' | 'argv0'>;
}

/**
 * How the helper is started. The outer cmd only runs `start /b` and exits at once; the helper is its grandchild.
 * That matters twice. A child made with `detached: true` has no console, and every console tool the script then runs
 * opens a console of its own, so `tasklist | find` never finishes. And a child that is not detached is closed together
 * with the client by the job Node puts it in; the grandchild shares the outer cmd's hidden console and is not in that job.
 * The script path is never part of a command line (spaces, & ( ) ^ % ! and non-Latin letters are all safe): it
 * travels in RINNE_UPDATE_SCRIPT and the inner cmd expands it (/v:on) after the line has been parsed.
 */
export function helperLaunch(systemRoot?: string): HelperLaunch {
  const cmd = systemRoot ? join(systemRoot, 'System32', 'cmd.exe') : 'cmd.exe';
  return {
    command: cmd,
    args: ['/d', '/v:off', '/s', '/c', `"start "" /b "${cmd}" /d /v:on /s /c ""!RINNE_UPDATE_SCRIPT!"""`],
    options: { stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true, argv0: `"${cmd}"` },
  };
}

export interface HelperLimits {
  /** How long the outer cmd may take to exit. */
  exitMs: number;
  /** How long, counted from the start, the helper may take to write both of its lines. */
  proofMs: number;
  /** How often the log is looked at. */
  pollMs: number;
}

/** Measured on a normal machine: the outer cmd exits in under 60 ms and both helper lines are there within 260 ms. */
export const HELPER_LIMITS: HelperLimits = { exitMs: 10_000, proofMs: 15_000, pollMs: 100 };

export interface HelperProof {
  ok: boolean;
  /** `ok`, or why the helper is not known to be running. */
  reason: string;
  exitMs?: number;
  startedMs?: number;
  watchingMs?: number;
}

const wait = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

function messageOf(error: unknown): string {
  return typeof error === 'object' && error !== null && 'message' in error ? String((error as { message: unknown }).message) : String(error);
}

/** What the helper has appended to update.log since `offset` (at most 64 KB are read). */
async function logTail(logPath: string, offset: number): Promise<string> {
  let handle;
  try {
    handle = await open(logPath, 'r');
    const { size } = await handle.stat();
    if (size <= offset) return '';
    const length = Math.min(size - offset, 65_536);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, offset);
    return buffer.toString('latin1');
  } catch {
    return '';
  } finally {
    await handle?.close();
  }
}

/**
 * After the launcher is spawned: it must exit with code 0, and the helper itself must write two lines to update.log
 * after `offset` (the size of the log before the spawn). The first proves that the script started; the second is
 * written after the first look at the client's process, so it proves that the wait loop works.
 */
export async function waitForHelper(
  child: Pick<ChildProcess, 'once'>,
  logPath: string,
  offset: number,
  version: string,
  limits: HelperLimits = HELPER_LIMITS,
): Promise<HelperProof> {
  const began = Date.now();
  let exit: { code: number | null; ms: number } | undefined;
  let failure: string | undefined;
  child.once('exit', (code: number | null) => { exit = { code, ms: Date.now() - began }; });
  child.once('error', (error: Error) => { failure = `spawn failed: ${messageOf(error)}`; });
  const prefix = `helper version=${version} `;
  let startedMs: number | undefined;
  let watchingMs: number | undefined;
  for (;;) {
    if (failure) return { ok: false, reason: failure };
    const tail = await logTail(logPath, offset);
    const elapsed = Date.now() - began;
    if (startedMs === undefined && tail.includes(`${prefix}helper started`)) startedMs = elapsed;
    if (watchingMs === undefined && tail.includes(`${prefix}the client is running`)) watchingMs = elapsed;
    if (exit && exit.code !== 0) return { ok: false, reason: `the launcher exited with code ${exit.code}` };
    if (exit && startedMs !== undefined && watchingMs !== undefined) {
      return { ok: true, reason: 'ok', exitMs: exit.ms, startedMs, watchingMs };
    }
    if (!exit && elapsed > limits.exitMs) return { ok: false, reason: `the launcher did not finish within ${limits.exitMs / 1000} s` };
    if (elapsed > limits.proofMs) {
      return {
        ok: false,
        reason: startedMs === undefined
          ? `the helper did not write its first line within ${limits.proofMs / 1000} s`
          : `the helper did not show that it can see the client within ${limits.proofMs / 1000} s`,
      };
    }
    await wait(limits.pollMs);
  }
}

export interface StartDeps {
  spawn: (command: string, args: string[], options: SpawnOptions) => ChildProcess;
  systemRoot?: string;
  limits?: HelperLimits;
}

export interface StartInput {
  script: string;
  logPath: string;
  cancelPath: string;
  version: string;
  /** The RINNE_UPDATE_* values the script reads, already built; RINNE_UPDATE_SCRIPT and RINNE_UPDATE_CANCEL are added here. */
  env: Record<string, string | undefined>;
}

/**
 * Starts the helper and says whether it is really running. On failure the client stays open, and the stand-down
 * file tells a helper that is only late not to install anything.
 */
export async function startHelper(deps: StartDeps, input: StartInput): Promise<HelperProof> {
  try {
    // An old stand-down file would make the new helper stand down at once.
    await rm(input.cancelPath, { force: true });
  } catch (error) {
    return { ok: false, reason: `could not remove the old stand-down file: ${messageOf(error)}` };
  }
  let offset = 0;
  try { offset = (await stat(input.logPath)).size; } catch { /* no log yet */ }
  const launch = helperLaunch(deps.systemRoot);
  const env = { ...input.env, RINNE_UPDATE_SCRIPT: input.script, RINNE_UPDATE_CANCEL: input.cancelPath };
  let proof: HelperProof;
  try {
    const child = deps.spawn(launch.command, launch.args, { ...launch.options, env });
    child.unref();
    proof = await waitForHelper(child, input.logPath, offset, input.version, deps.limits);
  } catch (error) {
    proof = { ok: false, reason: `spawn failed: ${messageOf(error)}` };
  }
  if (!proof.ok) await writeFile(input.cancelPath, 'stand down\r\n', 'ascii').catch(() => undefined);
  return proof;
}
