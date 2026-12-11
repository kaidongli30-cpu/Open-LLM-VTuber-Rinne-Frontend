/**
 * Moving an older installation into this one (MON-276).  The backend's
 * `legacy_import` reads the old folder and writes the new data; this file only
 * runs it and, when replacing, moves the current data folder aside.  The old
 * folder is never written, and nothing that has content is ever removed.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { rename, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { CLIENT_EVENT_PREFIX, LineSplitter } from '../launcher/protocol';
import { writeJson } from './storage';
import type { LegacyError, LegacySummary } from '../../shared/first-run';

const REQUEST_FILE = 'rinne-legacy-import.json';
/** The importer holds this in the installation root while it works. */
const IMPORT_LOCK = 'legacy-import.lock';
const BUSY_CODES = ['EPERM', 'EACCES', 'EBUSY'];

export interface ImporterRun {
  /** Installation root: holds `runtime` and `data`. */
  root: string;
  command: 'inspect' | 'import';
  source: string;
  currentConfig?: string;
  recentOnly?: boolean;
  /** A DeepSeek key typed in the client; sent on stdin only. */
  key?: string;
  onProgress?: (done: number, total: number) => void;
  onChild?: (child: ChildProcess | null) => void;
  /** Stop the importer after this long (reading an old folder on a slow drive). */
  timeoutMs?: number;
  log: (line: string) => void;
}
export type ImporterResult =
  | { ok: true; event: Record<string, unknown> }
  | { ok: false; reason: string };

const environment = (app: string): NodeJS.ProcessEnv => ({ ...process.env, PYTHONPATH: join(app, 'src'), PYTHONNOUSERSITE: '1' });
const python = (root: string): string => join(root, 'runtime', 'python', 'python.exe');

/** Run an importer command that reports only through its exit code. */
function runQuietly(root: string, command: string, input?: string): Promise<number | null> {
  const app = join(root, 'runtime', 'app');
  return new Promise((resolve) => {
    const child = spawn(python(root), ['-X', 'utf8', '-m', 'open_llm_vtuber.legacy_import', command, '--data-root', join(root, 'data')],
      { cwd: app, env: environment(app), windowsHide: true, stdio: [input === undefined ? 'ignore' : 'pipe', 'ignore', 'ignore'] });
    child.once('error', () => resolve(null));
    child.once('close', (code) => resolve(code));
    if (input !== undefined) {
      child.stdin!.on('error', () => {});
      child.stdin!.end(input);
    }
  });
}

/**
 * An import that was killed leaves its temporary copy inside `data`, and one
 * whose client was killed may still be running.  The importer stops it and
 * removes the copy, since it knows its own layout.
 */
export function cleanupImport(root: string, log: (line: string) => void): Promise<void> {
  const copying = (): boolean => {
    try { return readdirSync(join(root, 'data')).some((name) => name.startsWith('.importing-')); } catch { return false; }
  };
  if (!existsSync(join(root, IMPORT_LOCK)) && !copying()) return Promise.resolve();
  return runQuietly(root, 'cleanup').then((code) => {
    if (code !== 0) log(`could not remove an unfinished import (${code ?? 'not started'})`);
  });
}

/** Write a key typed in the client into this installation's own settings (sent on stdin only). */
export async function setKey(root: string, key: string, log: (line: string) => void): Promise<boolean> {
  const code = await runQuietly(root, 'set-key', `${key}\n`);
  if (code !== 0) log(`could not keep the typed key (${code ?? 'not started'})`);
  return code === 0;
}

export function runImporter(run: ImporterRun): Promise<ImporterResult> {
  const app = join(run.root, 'runtime', 'app');
  const args = ['-X', 'utf8', '-m', 'open_llm_vtuber.legacy_import', run.command,
    '--source', run.source, '--data-root', join(run.root, 'data'), '--program-root', app];
  if (run.currentConfig) args.push('--current-config', run.currentConfig);
  if (run.command === 'import' && run.recentOnly) args.push('--recent-only');
  const key = run.command === 'import' ? run.key ?? '' : '';
  if (key) args.push('--key-from-stdin');
  const wanted = run.command === 'inspect' ? 'import_summary' : 'import_done';
  return new Promise((resolve) => {
    const child = spawn(python(run.root), args, {
      cwd: app, env: environment(app),
      windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    run.onChild?.(child);
    const output = new LineSplitter();
    const messages: string[] = [];
    let found: Record<string, unknown> | null = null;
    let reason = 'unknown';
    const read = (lines: string[]): void => {
      for (const line of lines) {
        if (!line.startsWith(CLIENT_EVENT_PREFIX)) continue;
        let event: Record<string, unknown>;
        try { event = JSON.parse(line.slice(CLIENT_EVENT_PREFIX.length)); } catch { continue; }
        if (event?.event === 'import_progress') {
          if (typeof event.copied_bytes === 'number' && typeof event.total_bytes === 'number') run.onProgress?.(event.copied_bytes, event.total_bytes);
        } else if (event?.event === wanted) found = event;
        else if (event?.event === 'import_error' && typeof event.reason === 'string') reason = event.reason;
      }
    };
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => read(output.push(chunk)));
    child.stderr.on('data', (chunk: string) => messages.push(chunk));
    let finished = false;
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (code: number | null): void => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      run.onChild?.(null);
      read(output.flush());
      if (timedOut) reason = 'timeout';
      const ok = !timedOut && code === 0 && found;
      const text = messages.join('').trim();
      if (text) run.log(key ? text.split(key).join('[redacted]') : text);
      run.log(`old version ${run.command} finished: ${ok ? 'ok' : reason} (exit ${code})`);
      resolve(ok ? { ok: true, event: ok } : { ok: false, reason });
    };
    if (run.timeoutMs) {
      // A drive that stopped answering can keep the process from ending: do not wait for that.
      timer = setTimeout(() => { timedOut = true; child.kill(); finish(null); }, run.timeoutMs);
      timer.unref?.();
    }
    child.once('error', () => finish(null));
    child.once('close', (code) => finish(code));
    child.stdin.on('error', () => {});
    child.stdin.end(key ? `${key}\n` : '');
  });
}

export function toLegacyError(reason: string): LegacyError {
  if (reason === 'no_space' || reason === 'file_in_use') return reason;
  if (reason === 'import_running') return 'file_in_use';
  if (reason === 'timeout') return 'slow_folder';
  if (['not_found', 'not_old_folder', 'packaged_app', 'overlaps_new_install'].includes(reason)) return 'not_old_folder';
  return 'failed';
}

export function toSummary(event: Record<string, unknown>): LegacySummary {
  const count = (name: string): number => {
    const value = event[name];
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
  };
  const notes: unknown[] = Array.isArray(event.notes) ? event.notes : [];
  const assets = event.custom_assets;
  const key = event.deepseek_key;
  return {
    chatDays: count('chat_days'), diaries: count('diaries'), albumFiles: count('album_files'),
    totalBytes: count('total_bytes'), pendingDiaryDays: count('pending_diary_days'), estimatedYuan: count('estimated_yuan'),
    offerRecentOnly: event.offer_recent_only === true,
    deepseekKey: key === 'required' || key === 'optional' ? key : 'none',
    oldBackendRunning: event.old_backend_running === true,
    noChatHistory: notes.includes('no_chat_history'),
    officialKeyOnlyInScript: notes.includes('official_key_only_in_launch_script'),
    hasCustomAssets: typeof assets === 'object' && assets !== null && Object.keys(assets).length > 0,
    usedQQ: notes.includes('qq_connected'),
  };
}

/** The folder an earlier desktop client was pointed at, if it still looks like one. */
export function rememberedFolder(userData: string): string | null {
  try {
    const saved = JSON.parse(readFileSync(join(userData, 'rinne-backend-location.json'), 'utf8'));
    return typeof saved.path === 'string' && existsSync(join(saved.path, 'conf.yaml')) ? saved.path : null;
  } catch { return null; }
}

/** Written by Settings before restarting: replace this installation's data. */
export interface ImportRequest {
  root: string;
  /** Where the current data went, once moved. */
  movedTo: string | null;
}
export function writeImportRequest(userData: string, request: ImportRequest): void {
  writeJson(join(userData, REQUEST_FILE), request);
}
export function readImportRequest(userData: string): ImportRequest | null {
  try {
    const value = JSON.parse(readFileSync(join(userData, REQUEST_FILE), 'utf8'));
    if (typeof value.root !== 'string') return null;
    return { root: value.root, movedTo: typeof value.movedTo === 'string' ? value.movedTo : null };
  } catch { return null; }
}
export function clearImportRequest(userData: string): void {
  rmSync(join(userData, REQUEST_FILE), { force: true });
}

function stamp(now: Date): string {
  const two = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
}
export function asideName(root: string, now = new Date()): string {
  return join(root, `data-搬家前-${stamp(now)}`);
}

/** A background helper may still hold a file for a while: wait up to two minutes. */
export async function moveDataAside(root: string, target: string, signal?: AbortSignal, waitMs = 120000, pauseMs = 2000): Promise<void> {
  const until = Date.now() + waitMs;
  for (;;) {
    signal?.throwIfAborted();
    try { await rename(join(root, 'data'), target); return; }
    catch (error) {
      if (!BUSY_CODES.includes((error as NodeJS.ErrnoException).code ?? '') || Date.now() >= until) throw error;
      await new Promise((resolve) => setTimeout(resolve, pauseMs));
    }
  }
}

/** Put the moved data back after an import that did not finish. */
export async function restoreData(root: string, movedTo: string): Promise<void> {
  const data = join(root, 'data');
  if (existsSync(data)) {
    // A failed import leaves an empty folder; anything else is kept aside, not removed.
    try { await rmdir(data); }
    catch { await rename(data, join(root, `data-导入没完成-${stamp(new Date())}`)); }
  }
  await rename(movedTo, data);
}
