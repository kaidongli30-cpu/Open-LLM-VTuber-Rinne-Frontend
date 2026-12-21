import { execFile, spawn } from 'node:child_process';
import { dirname } from 'node:path';

/**
 * Restarting as administrator (Windows only).
 *
 * A game that runs as administrator is out of reach of a program that does not: Windows keeps an ordinary
 * program from reading the keys typed into it (User Interface Privilege Isolation), so neither the global F8
 * shortcut nor the key-state check sees F8 while such a game is in front. The tray offers to start the client
 * again as administrator for those games. Nothing here touches the game; this only asks Windows about the
 * client's own process and, when the person picks the tray item, starts a new copy of the client through the
 * usual administrator prompt.
 */

/** Given to the copy started as administrator; it waits for the copy that started it to close. */
export const ELEVATED_RESTART_FLAG = '--rinne-elevated-restart';

/** Windows' labels for the high and system integrity levels; an elevated process carries one of them. */
const ELEVATED_LEVELS = ['S-1-16-12288', 'S-1-16-16384'];

/** Windows' code for "the operation was canceled by the user" (No on the administrator prompt). */
const ERROR_CANCELLED = 1223;

type ExecFile = (
  file: string,
  args: string[],
  options: { windowsHide: boolean; timeout: number },
  callback: (error: Error | null, stdout: string) => void,
) => unknown;

/**
 * true when this process runs as administrator, false when it does not, null when Windows could not say.
 * Reads the process's own groups with whoami, so no native library is needed.
 */
export function detectElevation(
  platform: NodeJS.Platform = process.platform,
  run: ExecFile = execFile as unknown as ExecFile,
): Promise<boolean | null> {
  if (platform !== 'win32') return Promise.resolve(false);
  return new Promise((resolve) => {
    try {
      run('whoami.exe', ['/groups', '/fo', 'csv', '/nh'], { windowsHide: true, timeout: 10_000 }, (error, stdout) => {
        if (error || typeof stdout !== 'string' || !stdout.includes('S-1-16-')) {
          resolve(null);
          return;
        }
        resolve(ELEVATED_LEVELS.some((sid) => stdout.includes(sid)));
      });
    } catch {
      resolve(null);
    }
  });
}

/** started: the new copy is starting; declined: No on the administrator prompt; failed: anything else. */
export type ElevatedRestartResult = 'started' | 'declined' | 'failed';

const RESTART_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  'try {',
  '  Start-Process -FilePath $env:RINNE_ELEVATE_EXE -ArgumentList $env:RINNE_ELEVATE_ARGS'
    + ' -WorkingDirectory $env:RINNE_ELEVATE_DIR -Verb RunAs | Out-Null',
  '  exit 0',
  '} catch {',
  '  $e = $_.Exception',
  '  while ($e) {',
  `    if ($e -is [System.ComponentModel.Win32Exception] -and $e.NativeErrorCode -eq ${ERROR_CANCELLED}) { exit 2 }`,
  '    $e = $e.InnerException',
  '  }',
  '  exit 1',
  '}',
].join('\r\n');

type Spawn = (
  command: string,
  args: string[],
  options: { windowsHide: boolean; stdio: 'ignore'; env: NodeJS.ProcessEnv },
) => {
  once(event: 'exit', listener: (code: number | null) => void): unknown;
  once(event: 'error', listener: (error: Error) => void): unknown;
};

/**
 * Starts a new copy of the client (`executable`) as administrator. Windows shows its administrator prompt;
 * this copy keeps running until the answer is known and the caller decides to close it.
 * The paths travel in the environment, so no quoting of the install folder can break the command.
 */
export function startElevatedCopy(
  executable: string,
  spawnProcess: Spawn = spawn as unknown as Spawn,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ElevatedRestartResult> {
  const encoded = Buffer.from(RESTART_SCRIPT, 'utf16le').toString('base64');
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: ElevatedRestartResult): void => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    try {
      const child = spawnProcess(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
        {
          windowsHide: true,
          stdio: 'ignore',
          env: {
            ...env,
            RINNE_ELEVATE_EXE: executable,
            RINNE_ELEVATE_ARGS: ELEVATED_RESTART_FLAG,
            RINNE_ELEVATE_DIR: dirname(executable),
          },
        },
      );
      child.once('error', () => finish('failed'));
      child.once('exit', (code) => finish(code === 0 ? 'started' : code === 2 ? 'declined' : 'failed'));
    } catch {
      finish('failed');
    }
  });
}

/**
 * The copy started as administrator: the copy that started it still holds the single-instance lock while it
 * stops Rinne's backend. Ask again until the lock is free, for at most `timeoutMs`.
 */
export async function waitForSingleInstanceLock(
  tryLock: () => boolean,
  { intervalMs = 300, timeoutMs = 60_000, sleep = defaultSleep, now = Date.now } = {},
): Promise<boolean> {
  const deadline = now() + timeoutMs;
  for (;;) {
    if (tryLock()) return true;
    if (now() >= deadline) return false;
    await sleep(intervalMs);
  }
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, ms); });
}
