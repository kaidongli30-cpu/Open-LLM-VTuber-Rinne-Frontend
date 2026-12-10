import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';

/**
 * Free space asked of a new installation or a newly chosen location, for the 3.0.0 runtime: everything installed
 * (runtime pieces 12.58 GiB, the bundled program 0.31 GiB), plus the largest download that is still on disk while it
 * is unpacked (both voice volumes, 2.16 GiB), plus 1 GiB of margin: 16.05 GiB, rounded up.
 * Continuing at the same location asks only for what is still missing (see space.ts).
 */
export const MIN_FREE_BYTES = 17 * 1024 ** 3;
const DEFAULT_ROOT_FOLDER = 'RinneEden';
export class LocationSpaceError extends Error {
  constructor(public readonly need: number, public readonly free: number) {
    super(`空间不足：需要 ${need}，现在剩 ${free}`);
    this.name = 'LocationSpaceError';
  }
}
export type Drive = { root: string; driveType: number | string; freeBytes: number };
export type OwnedPath = { path: string; kind: 'directory' | 'tree' | 'file' };
/** Persist this structure in rinne-first-run.json; it never contains credentials. */
export type Ownership = { root: string; createdPaths: OwnedPath[] };
export type PersistOwnership = (ownership: Ownership) => void | Promise<void>;

function fail(reason: string): never { throw new Error(reason); }
function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}
export async function exists(file: string): Promise<boolean> {
  try { await fs.lstat(file); return true; } catch (error) {
    if (missing(error)) return false;
    throw error;
  }
}

function isDriveRoot(input: string): boolean {
  return /^[a-z]:[\\/]?$/i.test(input);
}

function withInstallFolder(input: string): string {
  return isDriveRoot(input) ? path.win32.resolve(input.slice(0, 2) + '\\', DEFAULT_ROOT_FOLDER) : input;
}

/** No normalization before validation: dot traversal and trailing dots must not disappear. */
export function validateRootPath(input: string): string {
  const root = input.replace(/[\\/]+$/, '').replace(/\//g, '\\');
  if (root.length > 63) fail('路径太长');
  if (isDriveRoot(root)) fail('不能使用整个磁盘作为安装目录');
  if (!/^[A-Za-z]:\\[A-Za-z0-9_.\\-]+$/.test(root)) fail('有中文或空格，或不是本地绝对路径');
  const parts = root.slice(3).split('\\');
  if (parts.some((part) => !part || part === '.' || part === '..' || /[.]$/.test(part)
    || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) fail('路径包含无效目录名');
  const normalized = path.win32.normalize(root);
  const systemRoots = ['C:\\Windows', 'C:\\Program Files', 'C:\\Program Files (x86)',
    process.env.SystemRoot, process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean);
  if (systemRoots.some((base) => {
    const relative = path.win32.relative(base!, normalized);
    return relative === '' || (!relative.startsWith('..') && !path.win32.isAbsolute(relative));
  })) fail('是系统文件夹');
  // Program Files contains a space; recognize it explicitly even though ASCII rules reject it too.
  if (/^[a-z]:\\(?:windows|program files(?: \(x86\))?)(?:\\|$)/i.test(root)) fail('是系统文件夹');
  return normalized;
}

export function selectDefaultRoot(drives: readonly Drive[], testRoot?: string): string {
  if (testRoot !== undefined) return validateRootPath(withInstallFolder(testRoot));
  const fixed = drives.filter((drive) => (drive.driveType === 3 || drive.driveType === 'fixed')
    && isDriveRoot(drive.root) && Number.isFinite(drive.freeBytes));
  fixed.sort((a, b) => b.freeBytes - a.freeBytes);
  if (!fixed.length) fail('没有可用的本地固定磁盘');
  return validateRootPath(withInstallFolder(fixed[0].root));
}

/** Read-only Windows inventory; callers can inject a Drive[] for unit tests. */
export function listDrives(): Promise<Drive[]> {
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      'Get-CimInstance Win32_LogicalDisk | Select-Object DeviceID,DriveType,FreeSpace | ConvertTo-Json -Compress'],
    { windowsHide: true, encoding: 'utf8' }, (error, stdout) => {
      if (error) { reject(error); return; }
      try {
        const parsed = JSON.parse(stdout || '[]');
        const rows = Array.isArray(parsed) ? parsed : [parsed];
        resolve(rows.map((row) => ({ root: `${row.DeviceID}\\`, driveType: row.DriveType, freeBytes: Number(row.FreeSpace) })));
      } catch (parseError) { reject(parseError); }
    });
  });
}

export function insideRoot(root: string, candidate: string, allowRoot = false): string {
  const absolute = path.resolve(candidate);
  const relative = path.relative(path.resolve(root), absolute);
  if ((!relative && !allowRoot) || relative === '..' || relative.startsWith(`..${path.sep}`)
    || path.isAbsolute(relative)) fail('路径不在安装根目录内');
  return absolute;
}

/** Reject junctions/symlinks in every existing ancestor, including the root itself. */
export async function assertNoLinks(candidate: string): Promise<void> {
  const absolute = path.resolve(candidate);
  const { root } = path.parse(absolute);
  let current = root;
  for (const part of absolute.slice(root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    try {
      const stat = await fs.lstat(current);
      if (stat.isSymbolicLink()) fail('位置包含符号链接或目录联接');
    } catch (error) {
      if (missing(error)) return;
      throw error;
    }
  }
}

async function existingAncestor(candidate: string): Promise<string> {
  let current = candidate;
  while (!(await exists(current))) {
    const parent = path.dirname(current);
    if (parent === current) fail('不能写入');
    current = parent;
  }
  return current;
}

export type LocationInfo = { root: string; freeBytes: number; existingConfig: boolean };
export async function inspectLocation(input: string, options: {
  freeBytes?: (ancestor: string) => Promise<number>;
  resume?: boolean;
  /** Space the checked root still needs; undefined means a new installation (MIN_FREE_BYTES). */
  needBytes?: (root: string) => Promise<number | undefined>;
} = {}): Promise<LocationInfo> {
  // Validate the final child as well: appending RinneEden can cross the 63-character limit.
  const selectedDrive = isDriveRoot(input);
  let root = validateRootPath(withInstallFolder(input));
  await assertNoLinks(root);
  if (!selectedDrive && !options.resume && await exists(root)) {
    const entries = await fs.readdir(root);
    if (entries.length && !(await exists(path.join(root, 'runtime'))) && !(await exists(path.join(root, 'data')))) {
      root = validateRootPath(path.join(root, DEFAULT_ROOT_FOLDER));
    }
  }
  await assertNoLinks(root);
  const ancestor = await existingAncestor(root);
  const freeBytes = options.freeBytes ? await options.freeBytes(ancestor) : await fs.statfs(ancestor).then((s) => s.bavail * s.bsize);
  const need = (await options.needBytes?.(root)) ?? MIN_FREE_BYTES;
  if (freeBytes < need) throw new LocationSpaceError(need, freeBytes);
  const probe = path.join(ancestor, `.rinne-write-${randomUUID()}`);
  try {
    const handle = await fs.open(probe, 'wx');
    await handle.close();
  } catch { fail('不能写入'); } finally { await fs.unlink(probe).catch((error) => { if (!missing(error)) throw error; }); }
  return { root, freeBytes, existingConfig: await exists(path.join(root, 'data', 'conf.yaml')) };
}

export async function recordOwned(ownership: Ownership, candidate: string, kind: OwnedPath['kind'], persist?: PersistOwnership): Promise<void> {
  const absolute = insideRoot(ownership.root, candidate, kind === 'directory');
  if (!ownership.createdPaths.some((entry) => path.resolve(entry.path) === absolute)) {
    ownership.createdPaths.push({ path: absolute, kind });
    await persist?.(ownership);
  }
}

/** Parent scaffolding is removed only when empty; only the explicitly created leaf owns a tree. */
export async function ensureOwnedDirectory(ownership: Ownership, candidate: string, persist?: PersistOwnership,
  kind: 'directory' | 'tree' = 'directory'): Promise<void> {
  const absolute = insideRoot(ownership.root, candidate, true);
  await assertNoLinks(absolute);
  if (await exists(absolute)) return;
  if (absolute !== path.resolve(ownership.root)) await ensureOwnedDirectory(ownership, path.dirname(absolute), persist);
  try { await fs.mkdir(absolute); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return;
    throw error;
  }
  await recordOwned(ownership, absolute, absolute === path.resolve(ownership.root) ? 'directory' : kind, persist);
}

async function assertTreeNoLinks(candidate: string): Promise<void> {
  await assertNoLinks(candidate);
  if (!(await exists(candidate))) return;
  const stat = await fs.lstat(candidate);
  if (stat.isDirectory()) {
    for (const entry of await fs.readdir(candidate)) await assertTreeNoLinks(path.join(candidate, entry));
  }
}

/** Only registered descendants can be removed recursively. Root/runtime are empty-only scaffolds. */
export async function removeOwnedPath(ownership: Ownership, candidate: string, persist?: PersistOwnership): Promise<void> {
  const absolute = insideRoot(ownership.root, candidate, true);
  const entry = ownership.createdPaths.find((item) => path.resolve(item.path) === absolute);
  if (!entry) fail('路径未登记为本次创建');
  const relative = path.relative(ownership.root, absolute).replace(/\\/g, '/');
  if (/^data(?:\/|$)/i.test(relative)) fail('禁止清理已有用户数据');
  if ((relative === '' || relative === 'runtime') && entry.kind !== 'directory') fail('根目录只能在空时删除');
  await assertTreeNoLinks(absolute);
  if (await exists(absolute)) {
    if (entry.kind === 'directory') {
      try { await fs.rmdir(absolute); } catch (error) {
        if (['ENOTEMPTY', 'EEXIST'].includes((error as NodeJS.ErrnoException).code || '')) return;
        throw error;
      }
    } else await fs.rm(absolute, { recursive: entry.kind === 'tree', force: true });
  }
  ownership.createdPaths = ownership.createdPaths.filter((item) => {
    const rel = path.relative(absolute, path.resolve(item.path));
    return !(rel === '' || (entry.kind === 'tree' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)));
  });
  await persist?.(ownership);
}

export async function cleanupOwnedPaths(ownership: Ownership, persist?: PersistOwnership): Promise<void> {
  // Validate all entries first so one corrupt/outside entry cannot cause partial cleanup.
  for (const entry of ownership.createdPaths) {
    insideRoot(ownership.root, entry.path, entry.kind === 'directory');
    await assertTreeNoLinks(entry.path);
    const relative = path.relative(ownership.root, entry.path).replace(/\\/g, '/');
    if (/^data(?:\/|$)/i.test(relative) || ((!relative || relative === 'runtime') && entry.kind !== 'directory')) fail('清理登记无效');
  }
  const entries = [...ownership.createdPaths].sort((a, b) => b.path.length - a.path.length);
  for (const entry of entries) {
    if (ownership.createdPaths.some((item) => item.path === entry.path)) await removeOwnedPath(ownership, entry.path, persist);
  }
}

/** cancelAndWait must settle downloads AND extractor close events before resolving. */
export async function changeLocation(options: {
  ownership: Ownership;
  nextRoot: string;
  initStarted: boolean;
  cancelAndWait: () => Promise<void>;
  persist?: PersistOwnership;
  inspect?: (root: string) => Promise<LocationInfo>;
}): Promise<Ownership> {
  if (options.initStarted) fail('init 已开始，不能换位置');
  const info = await (options.inspect || inspectLocation)(options.nextRoot);
  if (path.resolve(info.root).toLowerCase() === path.resolve(options.ownership.root).toLowerCase()) return options.ownership;
  await options.cancelAndWait(); // A rejected cancellation never authorizes deletion.
  await cleanupOwnedPaths(options.ownership, options.persist);
  const next: Ownership = { root: info.root, createdPaths: [] };
  await options.persist?.(next);
  return next;
}
