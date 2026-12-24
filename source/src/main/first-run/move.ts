/**
 * Moving the whole installation to another folder (MON-283).
 *
 * The order never changes: copy everything, check it, point the client at the new place, and only then
 * clean up the old one.  The one line that decides where Rinne lives is the write of `rinne-first-run.json`
 * with the new root (`commit`).  Until it is written, the old place is untouched and a start after a kill
 * or a power cut removes what was copied; once it is written, the new place is used and the old one is
 * cleaned up on the next start if this run did not get that far.
 *
 * Only files that were copied and checked this time are deleted from the old place.  Nothing that is not
 * Rinne's (`runtime`, `data`, `downloads`) is ever touched there.
 */
import * as fs from 'node:fs/promises';
import { createReadStream, createWriteStream, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import * as path from 'node:path';
import { parse, parseDocument } from 'yaml';
import { LocationSpaceError, assertNoLinks, exists, inspectLocation, validateRootPath, type OwnedPath } from './location';
import type { MoveFailure } from '../../shared/first-run';

/** What a move copies: the programs, the user's data, and the files already downloaded. */
export const MOVE_TREES = ['runtime', 'data', 'downloads'] as const;
type Tree = (typeof MOVE_TREES)[number];
const GIB = 1024 ** 3;
/** Free space asked on top of what the installation uses now. */
export const MOVE_MARGIN_BYTES = GIB;
/** Files from this size on are copied in pieces, so the progress moves and giving up is quick. */
const STREAM_FROM_BYTES = 32 * 1024 ** 2;
const NOTE_FILE = 'rinne-move.json';
const BUSY_CODES = ['EPERM', 'EACCES', 'EBUSY'];

export class MoveError extends Error {
  constructor(public readonly reason: MoveFailure, public readonly detail: { need?: number; free?: number } = {}, message?: string) {
    super(message ?? reason);
    this.name = 'MoveError';
  }
}

/** The request Settings leaves for the next start (`requested`), and how far the move got after that. */
export interface MoveNote {
  from: string;
  to: string;
  stage: 'requested' | 'copying' | 'switched';
  /** The new folder did not exist and the move made it. */
  toCreated: boolean;
  /** The old folder was made by the installation, so it goes when nothing is left in it. */
  fromOwned: boolean;
  /** Where the old data was put aside, once decided. */
  keptAt: string | null;
}

export function readMoveNote(userData: string): MoveNote | null {
  try {
    const value = JSON.parse(readFileSync(path.join(userData, NOTE_FILE), 'utf8'));
    if (typeof value.from !== 'string' || typeof value.to !== 'string') return null;
    if (!['requested', 'copying', 'switched'].includes(value.stage)) return null;
    return { from: value.from, to: value.to, stage: value.stage, toCreated: value.toCreated === true,
      fromOwned: value.fromOwned === true, keptAt: typeof value.keptAt === 'string' ? value.keptAt : null };
  } catch { return null; }
}
export function writeMoveNote(userData: string, note: MoveNote): void {
  const file = path.join(userData, NOTE_FILE);
  writeFileSync(`${file}.tmp`, JSON.stringify(note, null, 2), 'utf8');
  renameSync(`${file}.tmp`, file);
}
const LAST_FILE = 'rinne-move-last.json';
/** Where the old data was left by the most recent move; kept after the note is gone, for the settings card. */
export function writeLastMove(userData: string, keptAt: string | null): void {
  try {
    const file = path.join(userData, LAST_FILE);
    if (keptAt === null) { rmSync(file, { force: true }); return; }
    writeFileSync(`${file}.tmp`, JSON.stringify({ keptAt }), 'utf8');
    renameSync(`${file}.tmp`, file);
  } catch { /* only a hint for the settings card */ }
}
/** The folder, if it is still there. */
export function readLastMove(userData: string): string | null {
  try {
    const value = JSON.parse(readFileSync(path.join(userData, LAST_FILE), 'utf8'));
    return typeof value.keptAt === 'string' && statSync(value.keptAt).isDirectory() ? value.keptAt : null;
  } catch { return null; }
}
export function clearMoveNote(userData: string): void {
  rmSync(path.join(userData, NOTE_FILE), { force: true });
}

const lower = (value: string): string => path.resolve(value).toLowerCase();
export const samePlace = (a: string, b: string): boolean => lower(a) === lower(b);
/** `child` is somewhere below `parent`, and not the same folder. */
function below(parent: string, child: string): boolean {
  const relative = path.relative(lower(parent), lower(child));
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/** Every failure comes out as a `MoveError`, with the code the page words in plain language. */
export function asMoveError(error: unknown): MoveError {
  if (error instanceof MoveError) return error;
  if (error instanceof LocationSpaceError) return new MoveError('no_space', { need: error.need, free: error.free });
  const code = (error as NodeJS.ErrnoException | undefined)?.code ?? '';
  if (code === 'ENOSPC') return new MoveError('no_space');
  if (BUSY_CODES.includes(code)) return new MoveError(code === 'EBUSY' ? 'busy' : 'not_writable');
  const message = (error as { message?: unknown } | undefined)?.message;
  const text = typeof message === 'string' ? message : '';
  if (text === '不能写入') return new MoveError('not_writable');
  if (['路径太长', '不能使用整个磁盘作为安装目录', '有中文或空格，或不是本地绝对路径', '路径包含无效目录名', '是系统文件夹',
    '位置包含符号链接或目录联接'].includes(text)) return new MoveError('bad_location');
  return new MoveError('copy_failed');
}

// ---------------------------------------------------------------- scanning

export interface Entry { rel: string; dir: boolean; size: number; mtimeMs: number }
type Manifest = Partial<Record<Tree, Entry[]>>;

/** Everything below `base`, folders before what is in them.  Links and special files are refused. */
export async function scan(base: string, signal?: AbortSignal): Promise<Entry[]> {
  const found: Entry[] = [];
  const walk = async (rel: string): Promise<void> => {
    const items = await fs.readdir(path.join(base, rel), { withFileTypes: true });
    items.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const item of items) {
      signal?.throwIfAborted();
      const child = rel ? path.join(rel, item.name) : item.name;
      if (item.isSymbolicLink()) throw new MoveError('links');
      if (item.isDirectory()) {
        found.push({ rel: child, dir: true, size: 0, mtimeMs: 0 });
        await walk(child);
      } else if (item.isFile()) {
        const stat = await fs.lstat(path.join(base, child));
        found.push({ rel: child, dir: false, size: stat.size, mtimeMs: stat.mtimeMs });
      } else throw new MoveError('links');
    }
  };
  await walk('');
  return found;
}
async function scanAll(root: string, signal?: AbortSignal): Promise<Manifest> {
  const manifest: Manifest = {};
  for (const tree of MOVE_TREES) {
    const base = path.join(root, tree);
    if (!(await exists(base))) continue;
    await assertNoLinks(base);
    manifest[tree] = await scan(base, signal);
  }
  return manifest;
}
const bytesOf = (manifest: Manifest): number => MOVE_TREES.reduce((sum, tree) => sum + (manifest[tree] ?? []).reduce((n, e) => n + e.size, 0), 0);

/** What the installation holds now, as far as a move cares. */
export async function measure(root: string, signal?: AbortSignal): Promise<number> {
  return bytesOf(await scanAll(root, signal));
}

// ---------------------------------------------------------------- the check before anything moves

export interface MovePlan { from: string; to: string; bytes: number; toCreated: boolean }
export interface PlanOptions {
  /** Free bytes at an existing folder; for tests. */
  freeBytes?: (ancestor: string) => Promise<number>;
  /** What the installation holds, when it is known already. */
  bytes?: number;
  /** The folder is exactly where Rinne is to go: nothing is added to its name. */
  exact?: boolean;
  signal?: AbortSignal;
}

/**
 * Checks a chosen folder.  Throws a `MoveError` that says why not; touches nothing (a file is written into the
 * folder and removed again to see that it can be written to).
 */
export async function planMove(fromInput: string, input: string, options: PlanOptions = {}): Promise<MovePlan> {
  const from = path.resolve(fromInput);
  try {
    if (!(await exists(path.join(from, 'runtime'))) && !(await exists(path.join(from, 'data')))) throw new MoveError('not_found');
    const where = await inspectLocation(input, { freeBytes: options.freeBytes, resume: options.exact, needBytes: async () => 0 });
    const to = where.root;
    if (samePlace(to, from)) throw new MoveError('same_place');
    if (below(from, to)) throw new MoveError('inside_old');
    if (below(to, from)) throw new MoveError('old_inside_new');
    for (const tree of MOVE_TREES) if (await exists(path.join(to, tree))) throw new MoveError('target_has_rinne');
    await checkConfigCanMove(from, to);
    const bytes = options.bytes ?? await measure(from, options.signal);
    await inspectLocation(input, { freeBytes: options.freeBytes, resume: options.exact, needBytes: async () => bytes + MOVE_MARGIN_BYTES });
    return { from, to, bytes, toCreated: !(await exists(to)) };
  } catch (error) { throw asMoveError(error); }
}

// ---------------------------------------------------------------- programs still running from the old place

/** Paths of the programs running now.  A listing that fails counts as nothing running (the copy is checked anyway). */
export function listRunningPrograms(): Promise<string[]> {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      'Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath } | ForEach-Object { $_.ExecutablePath } | ConvertTo-Json -Compress'],
    { windowsHide: true, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }, (error, stdout) => {
      if (error) { resolve([]); return; }
      try {
        const parsed = JSON.parse(stdout || '[]');
        resolve((Array.isArray(parsed) ? parsed : [parsed]).filter((item): item is string => typeof item === 'string'));
      } catch { resolve([]); }
    });
  });
}

/** Waits for programs started from `root` to end; never stops one. */
export async function waitUntilQuiet(root: string, options: {
  list: () => Promise<string[]>; signal?: AbortSignal; waitMs: number; pauseMs: number;
}): Promise<void> {
  const prefix = `${lower(root)}${path.sep}`;
  const until = Date.now() + options.waitMs;
  for (;;) {
    options.signal?.throwIfAborted();
    const running = (await options.list()).filter((program) => program.toLowerCase().startsWith(prefix));
    if (!running.length) return;
    if (Date.now() >= until) throw new MoveError('busy');
    await new Promise((resolve) => setTimeout(resolve, options.pauseMs));
  }
}

// ---------------------------------------------------------------- copying

interface Copier {
  signal: AbortSignal;
  progress: { done: number; total: number };
  report: () => void;
}

/** Copy one file; the SHA-256 of what was read is returned when asked for. */
async function copyOne(source: string, target: string, entry: Entry, copier: Copier, hashed: boolean): Promise<string | null> {
  copier.signal.throwIfAborted();
  let digest: string | null = null;
  if (hashed || entry.size >= STREAM_FROM_BYTES) {
    const hash = createHash('sha256');
    await pipeline(createReadStream(source, { highWaterMark: 1024 * 1024 }),
      async function* (chunks: AsyncIterable<Buffer>) {
        for await (const chunk of chunks) {
          copier.signal.throwIfAborted();
          if (hashed) hash.update(chunk);
          copier.progress.done += chunk.length;
          copier.report();
          yield chunk;
        }
      }, createWriteStream(target, { flags: 'wx' }));
    digest = hashed ? hash.digest('hex') : null;
  } else {
    await fs.copyFile(source, target, fs.constants.COPYFILE_EXCL);
    copier.progress.done += entry.size;
    copier.report();
  }
  const seconds = entry.mtimeMs / 1000;
  await fs.utimes(target, seconds, seconds);
  return digest;
}

async function hashFile(file: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file, { highWaterMark: 1024 * 1024 })) {
    signal?.throwIfAborted();
    hash.update(chunk as Buffer);
  }
  return hash.digest('hex');
}

const key = (tree: Tree, rel: string): string => `${tree}\u0000${rel}`;

async function copyTrees(from: string, to: string, manifest: Manifest, hashes: Map<string, string>, copier: Copier): Promise<void> {
  for (const tree of MOVE_TREES) {
    const entries = manifest[tree];
    if (!entries) continue;
    await fs.mkdir(path.join(to, tree), { recursive: true });
    for (const entry of entries) {
      copier.signal.throwIfAborted();
      const target = path.join(to, tree, entry.rel);
      if (entry.dir) { await fs.mkdir(target, { recursive: true }); continue; }
      const digest = await copyOne(path.join(from, tree, entry.rel), target, entry, copier, tree === 'data');
      if (digest) hashes.set(key(tree, entry.rel), digest);
    }
  }
}

interface Difference { copy: { tree: Tree; entry: Entry }[]; remove: { tree: Tree; rel: string }[]; folders: { tree: Tree; rel: string }[] }
function compare(before: Manifest, now: Manifest): Difference {
  const difference: Difference = { copy: [], remove: [], folders: [] };
  for (const tree of MOVE_TREES) {
    const old = new Map((before[tree] ?? []).map((entry) => [entry.rel, entry]));
    const current = new Map((now[tree] ?? []).map((entry) => [entry.rel, entry]));
    for (const [rel, entry] of current) {
      const previous = old.get(rel);
      if (entry.dir) { if (!previous) difference.folders.push({ tree, rel }); continue; }
      if (!previous || previous.dir || previous.size !== entry.size || previous.mtimeMs !== entry.mtimeMs) difference.copy.push({ tree, entry });
    }
    for (const rel of old.keys()) if (!current.has(rel)) difference.remove.push({ tree, rel });
  }
  return difference;
}
const unchanged = (difference: Difference): boolean => !difference.copy.length && !difference.remove.length && !difference.folders.length;

/** Anything written in the old place while it was being copied is copied again, until nothing changes. */
async function settle(from: string, to: string, manifest: Manifest, hashes: Map<string, string>, copier: Copier): Promise<Manifest> {
  for (let pass = 0; ; pass += 1) {
    const now = await scanAll(from, copier.signal);
    const difference = compare(manifest, now);
    if (unchanged(difference)) return now;
    if (pass >= 3) throw new MoveError('busy');
    for (const { tree, rel } of difference.remove) { await fs.rm(path.join(to, tree, rel), { recursive: true, force: true }); hashes.delete(key(tree, rel)); }
    for (const { tree, rel } of difference.folders) await fs.mkdir(path.join(to, tree, rel), { recursive: true });
    for (const { tree, entry } of difference.copy) {
      const target = path.join(to, tree, entry.rel);
      await fs.rm(target, { force: true });
      await fs.mkdir(path.dirname(target), { recursive: true });
      const digest = await copyOne(path.join(from, tree, entry.rel), target, entry, copier, tree === 'data');
      if (digest) hashes.set(key(tree, entry.rel), digest); else hashes.delete(key(tree, entry.rel));
    }
    copier.progress.total = Math.max(copier.progress.total, copier.progress.done);
    manifest = now;
  }
}

/** The new copy holds the same files with the same sizes, and every data file the same SHA-256. */
async function verify(to: string, manifest: Manifest, hashes: Map<string, string>, signal: AbortSignal): Promise<void> {
  for (const tree of MOVE_TREES) {
    const expected = manifest[tree];
    if (!expected) continue;
    const base = path.join(to, tree);
    let actual: Entry[];
    try { actual = await scan(base, signal); } catch (error) {
      if (error instanceof MoveError || signal.aborted) throw error;
      throw new MoveError('verify_failed');
    }
    const want = new Map(expected.map((entry) => [entry.rel, entry]));
    if (actual.length !== expected.length) throw new MoveError('verify_failed');
    for (const entry of actual) {
      const old = want.get(entry.rel);
      if (!old || old.dir !== entry.dir || old.size !== entry.size) throw new MoveError('verify_failed');
    }
    if (tree !== 'data') continue;
    for (const entry of expected) {
      if (entry.dir) continue;
      if (await hashFile(path.join(base, entry.rel), signal) !== hashes.get(key(tree, entry.rel))) throw new MoveError('verify_failed');
    }
  }
}

// ---------------------------------------------------------------- the settings file

const asBackslashes = (text: string): string => text.replace(/\//g, '\\').toLowerCase();
const moveValue = (value: string, from: string, to: string): string | null => {
  const head = value.slice(0, from.length);
  if (asBackslashes(head) !== asBackslashes(from)) return null;
  const rest = value.slice(from.length);
  if (rest && !/^[\\/]/.test(rest)) return null;
  return `${head.includes('/') ? to.replace(/\\/g, '/') : to}${rest}`;
};
const mapStrings = (value: unknown, from: string, to: string): unknown => {
  if (typeof value === 'string') return moveValue(value, from, to) ?? value;
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, from, to));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, mapStrings(item, from, to)]));
  return value;
};

interface ScalarNode { type?: string; value?: unknown; range?: [number, number] | null }
function scalars(node: unknown, found: ScalarNode[] = []): ScalarNode[] {
  if (!node || typeof node !== 'object') return found;
  const item = node as { items?: unknown[]; key?: unknown; value?: unknown };
  if (Array.isArray(item.items)) { item.items.forEach((child) => scalars(child, found)); return found; }
  if ('key' in item && 'value' in item && (item.key === null || typeof item.key === 'object')) { scalars(item.value, found); return found; }
  if ('type' in item && 'value' in item && typeof (item as ScalarNode).value === 'string') found.push(item as ScalarNode);
  return found;
}

/**
 * The settings text with every value that starts with the old folder starting with the new one instead.
 * Nothing else changes, not even a comment: the text is cut at the value and put back together.  The result
 * must read back as the same settings with only those values different, or this throws.
 */
export function rewriteConfigPaths(text: string, from: string, to: string): string {
  // Settings that never mention the old place are not parsed at all: nothing has to change in them.
  if (!mentionsPlace(text, from)) return text;
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  const raw = text.slice(bom.length);
  // The parser counts a line break as one character, so Windows line breaks are worked on as plain ones and
  // put back.  A file that mixes the two is not touched.
  const crlf = raw.includes('\r\n');
  if (/\r(?!\n)/.test(raw) || (crlf && /(^|[^\r])\n/.test(raw))) throw new MoveError('config_failed');
  const body = crlf ? raw.replace(/\r\n/g, '\n') : raw;
  const document = parseDocument(body);
  if (document.errors.length) throw new MoveError('config_failed');
  const edits: { start: number; end: number; text: string }[] = [];
  for (const node of scalars(document.contents)) {
    if (typeof node.value !== 'string') continue;
    const moved = moveValue(node.value, from, to);
    if (moved === null) continue;
    if (!node.range) throw new MoveError('config_failed');
    const [start, end] = node.range;
    // A value written over several lines is not cut apart: the move stops instead.
    if (/[\r\n]/.test(body.slice(start, end).split(' #')[0].trimEnd())) throw new MoveError('config_failed');
    if (node.type === 'PLAIN') {
      edits.push({ start, end: start + from.length, text: moved.slice(0, moved.length - (node.value.length - from.length)) });
    } else if (node.type === 'QUOTE_SINGLE') {
      edits.push({ start: start + 1, end: start + 1 + from.length, text: moved.slice(0, moved.length - (node.value.length - from.length)) });
    } else if (node.type === 'QUOTE_DOUBLE') {
      edits.push({ start, end, text: JSON.stringify(moved) });
    } else throw new MoveError('config_failed');
  }
  let result = body;
  for (const edit of edits.sort((a, b) => b.start - a.start)) result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
  if (JSON.stringify(parse(result)) !== JSON.stringify(mapStrings(parse(body), from, to))) throw new MoveError('config_failed');
  return bom + (crlf ? result.replace(/\n/g, '\r\n') : result);
}

/** The old place written as a path, with forward slashes, or inside double quotes (backslashes doubled); any case. */
export function mentionsPlace(text: string, from: string): boolean {
  const backslashes = path.resolve(from).toLowerCase();
  const haystack = text.toLowerCase();
  return [backslashes, backslashes.replace(/\\/g, '/'), backslashes.replace(/\\/g, '\\\\')].some((form) => haystack.includes(form));
}

/** Read the settings of the old place and try the change on them, so that a refusal comes before any copying. */
async function checkConfigCanMove(from: string, to: string): Promise<void> {
  const file = path.join(from, 'data', 'conf.yaml');
  let text: string;
  try { text = await fs.readFile(file, 'utf8'); } catch { return; }
  rewriteConfigPaths(text, from, to);
}

async function rewriteConfig(to: string, from: string, log: (line: string) => void): Promise<void> {
  const file = path.join(to, 'data', 'conf.yaml');
  if (!(await exists(file))) return;
  const text = await fs.readFile(file, 'utf8');
  const next = rewriteConfigPaths(text, from, to);
  if (next !== text) {
    await fs.writeFile(`${file}.tmp`, next, 'utf8');
    await fs.rename(`${file}.tmp`, file);
  }
  if (next.toLowerCase().includes(from.toLowerCase().replace(/\\/g, '\\\\')) || next.toLowerCase().includes(from.toLowerCase())) {
    log('the settings still mention the old folder somewhere that is not the start of a value');
  }
}

// ---------------------------------------------------------------- switching over

export interface MovableState { root: string; createdPaths: OwnedPath[] }

/** The installation state as it reads once Rinne lives in `to`. */
export function movedState<T extends MovableState>(previous: T, from: string, to: string, toCreated: boolean): T {
  const rebase = (file: string): string | null => {
    const relative = path.relative(path.resolve(from), path.resolve(file));
    if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return null;
    return relative ? path.join(to, relative) : to;
  };
  const created: OwnedPath[] = [];
  for (const entry of previous.createdPaths) {
    const moved = rebase(entry.path);
    if (moved === null || (moved === to && !toCreated)) continue;
    created.push({ ...entry, path: moved });
  }
  if (toCreated && !created.some((entry) => samePlace(entry.path, to))) created.unshift({ path: to, kind: 'directory' });
  return { ...previous, root: to, createdPaths: created };
}

// ---------------------------------------------------------------- tidying the old place

async function removeFile(file: string): Promise<void> {
  await fs.rm(file, { force: true, maxRetries: 4, retryDelay: 500 });
}

/** Delete from `oldDir` the files that are in `newDir` with the same size, then the folders left empty. */
async function removeCopied(oldDir: string, newDir: string, log: (line: string) => void): Promise<void> {
  if (!(await exists(oldDir))) return;
  let entries: Entry[];
  try { entries = await scan(oldDir); } catch (error) { log(`left ${path.basename(oldDir)} in the old place: ${(error as Error).name}`); return; }
  let left = 0;
  for (const entry of entries) {
    if (entry.dir) continue;
    let copy;
    try { copy = await fs.lstat(path.join(newDir, entry.rel)); } catch { copy = null; }
    if (!copy?.isFile() || copy.size !== entry.size) { left += 1; continue; }
    try { await removeFile(path.join(oldDir, entry.rel)); } catch (error) { left += 1; log(`could not delete an old file: ${(error as NodeJS.ErrnoException).code ?? 'error'}`); }
  }
  for (const entry of [...entries].reverse()) {
    if (entry.dir) await fs.rmdir(path.join(oldDir, entry.rel)).catch(() => {});
  }
  await fs.rmdir(oldDir).catch(() => {});
  if (left) log(`${left} file(s) of ${path.basename(oldDir)} stay in the old place`);
}

function stamp(now: Date): string {
  const two = (value: number): string => String(value).padStart(2, '0');
  return `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
}
export function asideNameFor(root: string, now = new Date()): string {
  return path.join(root, `data-搬家前-${stamp(now)}`);
}

/**
 * Old data is not deleted: its folder is renamed and the user is told where it is.  Kept as one function of
 * its own, so that deleting it instead later changes nothing else.  Returns where the old data is now.
 */
export async function keepOldData(note: MoveNote, options: {
  save: (note: MoveNote) => void; log: (line: string) => void; now?: Date; waitMs?: number; pauseMs?: number;
}): Promise<string | null> {
  const data = path.join(note.from, 'data');
  if (note.keptAt && await exists(note.keptAt)) return note.keptAt;
  if (!(await exists(data))) return note.keptAt;
  const target = note.keptAt ?? asideNameFor(note.from, options.now);
  // Written before the rename, so a start after a power cut knows where the data went.
  note.keptAt = target;
  options.save(note);
  const until = Date.now() + (options.waitMs ?? 120000);
  for (;;) {
    try { await fs.rename(data, target); return target; } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (!BUSY_CODES.includes(code) || Date.now() >= until) {
        options.log(`could not put the old data aside: ${code || 'error'}; it stays where it was`);
        note.keptAt = null;
        options.save(note);
        return data;
      }
      await new Promise((resolve) => setTimeout(resolve, options.pauseMs ?? 2000));
    }
  }
}

// The files the client's own update check writes into <root>\updates (release-update.ts); nothing else is touched.
const UPDATE_FILE = /^(?:[A-Za-z0-9._-]+-[0-9]+\.[0-9]+\.[0-9]+-setup\.exe(?:\.part)?|rinne-update\.cmd|rinne-update\.cancel|update\.log)$/u;

/** Installers and logs the client downloaded or wrote itself into the old place's updates folder.  Failures are only logged. */
export async function removeOwnUpdateFiles(from: string, log: (line: string) => void): Promise<void> {
  const folder = path.join(from, 'updates');
  let names: string[];
  try { names = await fs.readdir(folder); } catch { return; }
  for (const name of names) {
    if (!UPDATE_FILE.test(name)) continue;
    try { await fs.rm(path.join(folder, name), { force: true }); } catch (error) { log(`could not remove ${name} from the old updates folder: ${(error as NodeJS.ErrnoException).code ?? 'error'}`); }
  }
  await fs.rmdir(folder).catch(() => {});
}

export interface FinishOptions {
  userData: string; log: (line: string) => void;
  now?: Date; waitMs?: number; pauseMs?: number;
  checkpoint?: (name: string) => Promise<void> | void;
}

/**
 * After the switch: delete what was copied from the old place, put the old data aside, remove the old folder
 * if it is empty and the installation made it, and clear the note.  Safe to run again after a kill.
 * What cannot be deleted stays, is logged, and does not stop Rinne from waking.
 */
export async function finishMove(note: MoveNote, options: FinishOptions): Promise<{ keptAt: string | null }> {
  const save = (next: MoveNote): void => { try { writeMoveNote(options.userData, next); } catch { /* the folders say enough */ } };
  let keptAt: string | null = note.keptAt;
  try {
    for (const tree of ['runtime', 'downloads'] as const) {
      await removeCopied(path.join(note.from, tree), path.join(note.to, tree), options.log);
      await options.checkpoint?.(`cleaned-${tree}`);
    }
    keptAt = await keepOldData(note, { save, log: options.log, now: options.now, waitMs: options.waitMs, pauseMs: options.pauseMs });
    await options.checkpoint?.('data-kept');
    await removeOwnUpdateFiles(note.from, options.log);
    if (note.fromOwned) await fs.rmdir(note.from).catch(() => {});
  } catch (error) { options.log(`tidying the old place stopped: ${(error as Error).name}`); }
  writeLastMove(options.userData, keptAt === null || keptAt === path.join(note.from, 'data') ? null : keptAt);
  clearMoveNote(options.userData);
  return { keptAt };
}

/** A copy that was not switched to is removed: only the three folders a move makes, and the new folder if it made it. */
export async function discardCopy(note: MoveNote, log: (line: string) => void): Promise<void> {
  let to: string;
  try { to = validateRootPath(note.to); } catch { log('the new place of an unfinished move is not valid, nothing deleted'); return; }
  if (samePlace(to, note.from) || below(to, note.from) || below(note.from, to)) { log('the new place of an unfinished move overlaps the old one, nothing deleted'); return; }
  for (const tree of MOVE_TREES) {
    const folder = path.join(to, tree);
    try {
      if (!(await exists(folder))) continue;
      await fs.rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    } catch (error) { log(`could not remove the unfinished copy of ${tree}: ${(error as NodeJS.ErrnoException).code ?? 'error'}`); }
  }
  if (note.toCreated) await fs.rmdir(to).catch(() => {});
}

// ---------------------------------------------------------------- the move

export interface MoveRun {
  userData: string;
  from: string;
  to: string;
  /** The installation state as it is now; the switch writes it back with the new root. */
  previous: MovableState;
  signal: AbortSignal;
  /** Writes the installation state: the line that decides where Rinne lives. */
  commit: (state: MovableState) => void;
  onStage: (step: 'checking' | 'copying' | 'finishing') => void;
  onProgress: (done: number, total: number) => void;
  log: (line: string) => void;
  listPrograms?: () => Promise<string[]>;
  freeBytes?: (ancestor: string) => Promise<number>;
  waitMs?: number;
  pauseMs?: number;
  now?: Date;
  /** Called at each step where a power cut is possible; tests stop here. */
  checkpoint?: (name: string) => Promise<void> | void;
}
export type MoveResult =
  | { ok: true; to: string; keptAt: string | null }
  | { ok: false; cancelled: boolean; reason: MoveFailure; need?: number; free?: number };

/**
 * Moves the installation.  Never throws: it ends with the move done, or with the old place as it was (and
 * the copy removed), and says which.
 */
export async function runMove(run: MoveRun): Promise<MoveResult> {
  const from = path.resolve(run.from);
  const stop = async (name: string): Promise<void> => { await run.checkpoint?.(name); };
  const note: MoveNote = { from, to: path.resolve(run.to), stage: 'requested', toCreated: false,
    fromOwned: run.previous.createdPaths.some((entry) => samePlace(entry.path, from)), keptAt: null };
  let copyStarted = false;
  try {
    run.onStage('checking');
    const plan = await planMove(from, run.to, { freeBytes: run.freeBytes, exact: true, signal: run.signal });
    note.to = plan.to;
    note.toCreated = plan.toCreated;
    await waitUntilQuiet(from, { list: run.listPrograms ?? listRunningPrograms, signal: run.signal, waitMs: run.waitMs ?? 120000, pauseMs: run.pauseMs ?? 2000 });
    let manifest = await scanAll(from, run.signal);
    const progress = { done: 0, total: bytesOf(manifest) };
    const copier: Copier = { signal: run.signal, progress, report: () => run.onProgress(progress.done, progress.total) };
    run.signal.throwIfAborted();
    // From here on a start that finds this note knows a copy may be lying in the new place.
    note.stage = 'copying';
    writeMoveNote(run.userData, note);
    copyStarted = true;
    await stop('note-copying');
    run.onStage('copying');
    run.onProgress(0, progress.total);
    if (plan.toCreated) await fs.mkdir(plan.to, { recursive: true });
    const hashes = new Map<string, string>();
    await copyTrees(from, plan.to, manifest, hashes, copier);
    await stop('copied');
    manifest = await settle(from, plan.to, manifest, hashes, copier);
    await verify(plan.to, manifest, hashes, run.signal);
    await stop('verified');
    await rewriteConfig(plan.to, from, run.log);
    await stop('config');
    run.signal.throwIfAborted();
    await stop('before-commit');
    run.commit(movedState(run.previous, from, plan.to, plan.toCreated));
  } catch (caught) {
    const cancelled = run.signal.aborted;
    const error = asMoveError(cancelled ? new MoveError('interrupted') : caught);
    run.log(`move stopped: ${cancelled ? 'cancelled' : error.reason}${caught instanceof MoveError ? '' : ` (${(caught as NodeJS.ErrnoException | undefined)?.code ?? (caught as Error | undefined)?.name ?? 'error'})`}`);
    if (copyStarted) await discardCopy(note, run.log);
    clearMoveNote(run.userData);
    return { ok: false, cancelled, reason: error.reason, ...error.detail };
  }
  // The new place is in use from here: nothing below rolls anything back.
  await stop('committed');
  note.stage = 'switched';
  try { writeMoveNote(run.userData, note); } catch { /* the state file says where Rinne is */ }
  run.onStage('finishing');
  await stop('switched');
  const { keptAt } = await finishMove(note, { userData: run.userData, log: run.log, now: run.now, waitMs: run.waitMs, pauseMs: run.pauseMs, checkpoint: run.checkpoint });
  return { ok: true, to: note.to, keptAt };
}

// ---------------------------------------------------------------- a start that finds a note

export type Recovery =
  /** Nothing to do, or a note that no longer matches anything (it is cleared). */
  | { kind: 'none' }
  /** The request Settings left: the move is still to be run. */
  | { kind: 'requested'; note: MoveNote }
  /** A move that was cut short before the switch: the copy is removed, the old place is in use. */
  | { kind: 'rolled-back'; note: MoveNote }
  /** A move that had switched: the old place is tidied up now. */
  | { kind: 'finished'; note: MoveNote; keptAt: string | null };

/**
 * What a start does with a move note, from the installation state on disk (the one thing that says where Rinne
 * lives).  A note is never trusted over the state: it only says what to clean up.
 */
export async function recoverMove(userData: string, state: MovableState | null, options: {
  log: (line: string) => void; onFinishing?: (note: MoveNote) => void; now?: Date; waitMs?: number; pauseMs?: number;
  checkpoint?: (name: string) => Promise<void> | void;
}): Promise<Recovery> {
  const note = readMoveNote(userData);
  if (!note) return { kind: 'none' };
  if (!state || (!samePlace(state.root, note.from) && !samePlace(state.root, note.to))) {
    options.log('a move note that matches no installation was removed');
    clearMoveNote(userData);
    return { kind: 'none' };
  }
  if (samePlace(state.root, note.to)) {
    options.onFinishing?.(note);
    const { keptAt } = await finishMove(note, { userData, log: options.log, now: options.now, waitMs: options.waitMs, pauseMs: options.pauseMs, checkpoint: options.checkpoint });
    return { kind: 'finished', note, keptAt };
  }
  if (note.stage === 'requested') return { kind: 'requested', note };
  options.log('an unfinished move was found: the copy is removed and the old place stays in use');
  await discardCopy(note, options.log);
  clearMoveNote(userData);
  return { kind: 'rolled-back', note };
}
