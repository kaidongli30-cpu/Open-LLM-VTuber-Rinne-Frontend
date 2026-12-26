import * as fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { assertNoLinks, ensureOwnedDirectory, exists, insideRoot, recordOwned, removeOwnedPath } from './location';
import type { Ownership, PersistOwnership } from './location';

export const PIECE_MARKER = '.rinne-piece.json';
export type PieceFile = { path?: string; name?: string; size: number; sha256: string };
export type InstallPiece = {
  id: string; version: string; kind?: string; target: string; files: readonly PieceFile[];
  extracted?: { files: number; bytes: number };
  hub_ref?: { path: string; value: string };
};
export type InstallProgress = { phase: 'extracting' | 'verifying' | 'copying'; percent?: number; item?: string };
export type InstallResult = { target: string; skipped: boolean };
type Common = { root: string; ownership: Ownership; persist?: PersistOwnership; signal?: AbortSignal };
type PieceOptions = Common & { piece: InstallPiece; manifestRelease: string };
export type ExtractOptions = {
  sevenZipPath: string; archive: string; output: string; members?: string[];
  signal?: AbortSignal; onProgress?: (progress: InstallProgress) => void;
  /** Receives at most the last 50 stdout/stderr lines when this extractor closes. */
  log?: (line: string) => void;
};
export type Extractor = (options: ExtractOptions) => Promise<void>;

/** What went wrong in 7-Zip, as far as it can tell from the lines it printed; the screen words each of them. */
export type SevenZipProblem = 'busy' | 'full' | 'bad' | 'memory' | 'unavailable' | 'other';
export interface SevenZipDiagnosis { problem: SevenZipProblem; /** Name of the file the message was about, without its folders. */ file?: string }

export class SevenZipError extends Error {
  readonly problem: SevenZipProblem;
  readonly file?: string;
  constructor(public readonly exitCode: number | null, public readonly stderrLastLine: string,
    public readonly outputTail: readonly string[], fallback = '', diagnosis: SevenZipDiagnosis = { problem: 'other' }) {
    super(`7z 解压失败（退出码 ${exitCode ?? '未取得'}）：${stderrLastLine || fallback || '没有错误输出'}`);
    this.name = 'SevenZipError';
    this.problem = diagnosis.problem;
    if (diagnosis.file) this.file = diagnosis.file;
  }
}

// 7-Zip's own wording, which stays English whatever the language of Windows is; only the part after the second
// colon of a line (what Windows says about the file) and the path follow the system language.
const SEVEN_ZIP_FULL = /not enough space on the disk|disk is full|disk full|磁盘空间不足|磁盘已满|磁盘空间不够/i;
const SEVEN_ZIP_BUSY = /Cannot (?:open|delete|create) output (?:file|folder|directory)|Cannot rename existing file|Cannot create (?:hard|symbolic) link|Access is denied|being used by another process|拒绝访问|正在使用/i;
const SEVEN_ZIP_BAD = /CRC Failed|Data Error|Headers Error|Unexpected end of|Is not archive|Cannot open the file as archive|Unsupported Method|data after the end of the payload/i;
const SEVEN_ZIP_MEMORY = /Can't allocate required memory|Not enough memory|ERROR_NOT_ENOUGH_MEMORY/i;

/** The file a 7-Zip error line is about: `ERROR: Cannot open output file : <what Windows says> : <path>`. */
function fileOfSevenZipLine(line: string): string | undefined {
  const parts = line.replace(/^\s*ERROR:\s*/i, '').split(' : ').map((part) => part.trim().replace(/^["']|["']$/g, ''));
  const where = parts.reverse().find((part) => /[\\/]/.test(part));
  const name = where?.split(/[\\/]/).filter(Boolean).pop();
  return name && name.length <= 120 ? name : undefined;
}

/** Reads what 7-Zip printed (errors first) and its exit code. Pure: the same lines always give the same answer. */
export function diagnoseSevenZip(exitCode: number | null, errorLines: readonly string[], spawnFailed = false): SevenZipDiagnosis {
  if (spawnFailed) return { problem: 'unavailable' };
  const find = (pattern: RegExp): string | undefined => errorLines.find((line) => pattern.test(line));
  if (find(SEVEN_ZIP_FULL)) return { problem: 'full' };
  const busy = find(SEVEN_ZIP_BUSY);
  if (busy) return { problem: 'busy', file: fileOfSevenZipLine(busy) };
  if (exitCode === 8 || find(SEVEN_ZIP_MEMORY)) return { problem: 'memory' };
  if (find(SEVEN_ZIP_BAD)) return { problem: 'bad' };
  return { problem: 'other' };
}

function aborted(signal?: AbortSignal): void {
  if (signal?.aborted) { const error = new Error('安装已取消'); error.name = 'AbortError'; throw error; }
}
function safeRelative(value: string): string {
  if (!value || path.win32.isAbsolute(value) || /[:\0]/.test(value)
    || value.split(/[\\/]/).some((part) => !part || part === '.' || part === '..')) throw new Error('无效的相对路径');
  return value.replace(/[\\/]/g, path.sep);
}
function runtimePath(root: string, relative: string): string {
  return insideRoot(root, path.join(root, 'runtime', safeRelative(relative)));
}
function checkRoot(options: Common): void {
  if (path.resolve(options.root).toLowerCase() !== path.resolve(options.ownership.root).toLowerCase()) throw new Error('ownership 根目录不匹配');
  aborted(options.signal);
}
async function verify(file: string, expected: { size: number; sha256: string }, signal?: AbortSignal): Promise<void> {
  aborted(signal);
  await assertNoLinks(file);
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.size !== expected.size) throw new Error(`文件大小不符：${path.basename(file)}`);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file, { signal })) { aborted(signal); hash.update(chunk); }
  if (hash.digest('hex') !== expected.sha256.toLowerCase()) throw new Error(`SHA256 不符：${path.basename(file)}`);
}

/** Resolves only after 7z closes, including when cancelled. No shell or inherited console. */
export const extract7z: Extractor = async (options) => {
  aborted(options.signal);
  await assertNoLinks(options.output);
  await new Promise<void>((resolve, reject) => {
    // -sccUTF-8: without it 7-Zip prints in the system's code page (GBK on Chinese Windows), which the UTF-8
    // decoder below turns into garbage in the messages about files.
    const args = ['x', '-y', '-bsp1', '-sccUTF-8', `-o${options.output}`, options.archive, ...(options.members || [])];
    const child = spawn(options.sevenZipPath, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let spawnError: Error | undefined;
    let tail = '';
    const outputTail: string[] = [];
    let stderrLastLine = '';
    let lastOutputLine = '';
    // Every error line, kept apart from the 50-line tail: the progress lines that follow would push it out.
    const errorLines: string[] = [];
    const decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') };
    const pending = { stdout: '', stderr: '' };
    const remember = (stream: 'stdout' | 'stderr', raw: string): void => {
      const line = raw.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').trim();
      if (!line) return;
      lastOutputLine = line;
      if (stream === 'stderr') { stderrLastLine = line; if (errorLines.length < 40) errorLines.push(line); }
      outputTail.push(`[7z ${stream}] ${line}`);
      if (outputTail.length > 50) outputTail.shift();
    };
    const collect = (stream: 'stdout' | 'stderr', text: string, final = false): void => {
      const lines = (pending[stream] + text).split(/[\r\n]+/);
      pending[stream] = (lines.pop() || '').slice(-8192);
      for (const line of lines) remember(stream, line);
      if (final) { remember(stream, pending[stream]); pending[stream] = ''; }
    };
    const cancel = (): void => { child.kill(); };
    child.on('error', (error) => { spawnError = error; });
    child.stdout.on('data', (chunk: Buffer) => {
      const text = decoders.stdout.write(chunk);
      collect('stdout', text);
      tail = (tail + text).slice(-256);
      const matches = [...tail.matchAll(/(\d{1,3})%/g)];
      if (matches.length) options.onProgress?.({ phase: 'extracting', percent: Math.min(100, Number(matches[matches.length - 1][1])) });
    });
    child.stderr.on('data', (chunk: Buffer) => collect('stderr', decoders.stderr.write(chunk)));
    child.once('close', (code) => {
      options.signal?.removeEventListener('abort', cancel);
      collect('stdout', decoders.stdout.end(), true);
      collect('stderr', decoders.stderr.end(), true);
      try { for (const line of outputTail) options.log?.(line); } catch (error) { reject(error); return; }
      try { aborted(options.signal); } catch (error) { reject(error); return; }
      if (!spawnError && code === 0) { resolve(); return; }
      const failure = (diagnosis: SevenZipDiagnosis): void => reject(new SevenZipError(code, stderrLastLine, outputTail, spawnError?.message || lastOutputLine, diagnosis));
      const diagnosis = diagnoseSevenZip(code, errorLines, Boolean(spawnError));
      if (diagnosis.problem !== 'other') { failure(diagnosis); return; }
      // Nothing recognised in what it printed: an almost full drive is the one cause worth naming from here.
      fs.statfs(options.output).then((stat) => failure(stat.bavail * stat.bsize < 200 * 1024 * 1024 ? { problem: 'full' } : diagnosis), () => failure(diagnosis));
    });
    options.signal?.addEventListener('abort', cancel, { once: true });
    if (options.signal?.aborted) cancel();
  });
};

export async function countTree(directory: string, signal?: AbortSignal): Promise<{ files: number; bytes: number }> {
  await assertNoLinks(directory);
  let files = 0;
  let bytes = 0;
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    aborted(signal);
    const file = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) throw new Error('解压结果含符号链接');
    if (entry.isDirectory()) {
      const child = await countTree(file, signal); files += child.files; bytes += child.bytes;
    } else if (entry.isFile()) { files += 1; bytes += (await fs.lstat(file)).size; }
    else throw new Error('解压结果包含特殊文件');
  }
  return { files, bytes };
}

export async function markerMatches(root: string, piece: Pick<InstallPiece, 'id' | 'version' | 'target'>, release: string): Promise<boolean> {
  const target = runtimePath(root, piece.target);
  await assertNoLinks(target);
  const marker = path.join(target, PIECE_MARKER);
  await assertNoLinks(marker);
  try {
    const value = JSON.parse(await fs.readFile(marker, 'utf8'));
    return value.id === piece.id && value.version === piece.version;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError) return false;
    throw error;
  }
}
export const isPieceInstalled = markerMatches;

async function preparePartial(options: Common, target: string): Promise<string> {
  const partial = `${target}.partial`;
  await assertNoLinks(partial);
  if (await exists(partial)) await removeOwnedPath(options.ownership, partial, options.persist);
  await ensureOwnedDirectory(options.ownership, partial, options.persist, 'tree');
  return partial;
}
async function writeMarker(directory: string, id: string, version: string, release: string): Promise<void> {
  await fs.writeFile(path.join(directory, PIECE_MARKER), JSON.stringify({ id, version, runtime_release: release }), { flag: 'wx' });
}

/** A pre-existing target is replaced transactionally, but never becomes owned by this session. */
async function commitPartial(options: Common, partial: string, target: string): Promise<void> {
  aborted(options.signal);
  await assertNoLinks(target);
  const hadTarget = await exists(target);
  const backup = `${target}.previous`;
  if (await exists(backup)) throw new Error('上次替换尚未收尾，请保留 previous 目录供恢复');
  if (hadTarget) {
    await fs.rename(target, backup);
    // The backup is not registered as disposable session data: it contains the old installation.
  }
  try { await fs.rename(partial, target); } catch (error) {
    if (hadTarget) await fs.rename(backup, target);
    throw error;
  }
  options.ownership.createdPaths = options.ownership.createdPaths.filter((entry) => entry.path !== partial);
  if (!hadTarget) await recordOwned(options.ownership, target, 'tree', options.persist);
  else await options.persist?.(options.ownership);
  if (hadTarget) {
    // Validate this exact root-contained backup before recursive removal, after the successful rename.
    insideRoot(options.root, backup);
    await countTree(backup);
    await fs.rm(backup, { recursive: true });
  }
}

async function consumeDownload(options: Common, file: string): Promise<void> {
  const absolute = insideRoot(options.root, file);
  const relative = path.relative(path.join(options.root, 'downloads'), absolute);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return;
  const owned = options.ownership.createdPaths.some((entry) => {
    if (path.resolve(entry.path) === absolute) return true;
    const rel = path.relative(entry.path, absolute);
    return entry.kind === 'tree' && rel && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
  });
  if (owned) { await assertNoLinks(absolute); await fs.unlink(absolute); }
}

export async function installArchive(options: PieceOptions & {
  archives: string[]; sevenZip: string; onProgress?: (progress: InstallProgress) => void; extract?: Extractor;
  log?: (line: string) => void;
}): Promise<InstallResult> {
  checkRoot(options);
  const { piece } = options;
  const target = runtimePath(options.root, piece.target);
  if (await markerMatches(options.root, piece, options.manifestRelease)) return { target, skipped: true };
  if (!piece.extracted || options.archives.length !== piece.files.length || !options.archives.length) throw new Error('压缩包清单不完整');
  const archiveDir = path.dirname(path.resolve(options.archives[0]));
  for (let index = 0; index < piece.files.length; index += 1) {
    const file = options.archives[index];
    if (path.dirname(path.resolve(file)) !== archiveDir || path.basename(file) !== piece.files[index].name) throw new Error('分卷必须同目录且文件名与清单一致');
    await verify(file, piece.files[index], options.signal);
  }
  const partial = await preparePartial(options, target);
  await (options.extract || extract7z)({ sevenZipPath: options.sevenZip, archive: options.archives[0], output: partial,
    signal: options.signal, onProgress: options.onProgress, log: options.log });
  aborted(options.signal);
  options.onProgress?.({ phase: 'verifying', item: piece.id });
  const actual = await countTree(partial, options.signal);
  if (actual.files !== piece.extracted.files || actual.bytes !== piece.extracted.bytes) throw new Error('解压后的文件数或总字节不符');
  await writeMarker(partial, piece.id, piece.version, options.manifestRelease);
  await commitPartial(options, partial, target);
  for (const file of options.archives) await consumeDownload(options, file);
  return { target, skipped: false };
}

export async function installFiles(options: PieceOptions & { files: Record<string, string> }): Promise<InstallResult> {
  checkRoot(options);
  const { piece } = options;
  const target = runtimePath(options.root, piece.target);
  if (await markerMatches(options.root, piece, options.manifestRelease)) return { target, skipped: true };
  const partial = await preparePartial(options, target);
  for (const entry of piece.files) {
    if (!entry.path || !options.files[entry.path]) throw new Error('文件清单不完整');
    const destination = insideRoot(partial, path.join(partial, safeRelative(entry.path)));
    await verify(options.files[entry.path], entry, options.signal);
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.copyFile(options.files[entry.path], destination);
    await verify(destination, entry, options.signal);
  }
  if (piece.hub_ref) {
    if (!/^[a-f0-9]{40}$/.test(piece.hub_ref.value) || piece.hub_ref.value !== piece.version) throw new Error('hub 提交号无效');
    const refTarget = runtimePath(options.root, piece.hub_ref.path);
    const relative = path.relative(target, refTarget);
    const ref = insideRoot(partial, path.join(partial, relative));
    await fs.mkdir(path.dirname(ref), { recursive: true });
    aborted(options.signal);
    await fs.writeFile(ref, piece.hub_ref.value, { encoding: 'utf8', flag: 'wx' });
  }
  aborted(options.signal);
  await writeMarker(partial, piece.id, piece.version, options.manifestRelease);
  await commitPartial(options, partial, target);
  for (const file of new Set(Object.values(options.files))) await consumeDownload(options, file);
  return { target, skipped: false };
}

async function copyTree(source: string, destination: string, signal?: AbortSignal): Promise<void> {
  await assertNoLinks(source);
  for (const entry of await fs.readdir(source, { withFileTypes: true })) {
    aborted(signal);
    if (entry.isSymbolicLink()) throw new Error('后台程序来源含符号链接');
    const from = path.join(source, entry.name);
    const to = path.join(destination, entry.name);
    if (entry.name === PIECE_MARKER) continue;
    if (entry.isDirectory()) { await fs.mkdir(to); await copyTree(from, to, signal); }
    else if (entry.isFile()) await fs.copyFile(from, to);
    else throw new Error('后台程序来源含特殊文件');
  }
}
export async function installApp(options: Common & { source: string; beforeReplace?: () => Promise<void> }): Promise<InstallResult> {
  checkRoot(options);
  if (!path.isAbsolute(options.source)) throw new Error('后台程序来源必须是绝对路径');
  await assertNoLinks(options.source);
  const metadata = JSON.parse(await fs.readFile(path.join(options.source, 'rinne-app.json'), 'utf8'));
  if (typeof metadata.version !== 'string' || !metadata.version.trim()) throw new Error('rinne-app.json 缺少版本');
  const target = runtimePath(options.root, 'app');
  await assertNoLinks(target);
  try {
    const current = JSON.parse(await fs.readFile(path.join(target, 'rinne-app.json'), 'utf8'));
    if (current.version === metadata.version) return { target, skipped: true };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }
  const partial = await preparePartial(options, target);
  await copyTree(options.source, partial, options.signal);
  aborted(options.signal);
  await writeMarker(partial, 'app', metadata.version, metadata.version);
  if (await exists(target)) await options.beforeReplace?.();
  await commitPartial(options, partial, target);
  return { target, skipped: false };
}

export async function extractTarMembers(options: Common & {
  archive: string; archiveSize: number; sevenZipPath: string;
  members: { member: string; path: string; size: number; sha256: string }[];
  onProgress?: (progress: InstallProgress) => void; extract?: Extractor;
  log?: (line: string) => void;
}): Promise<Record<string, string>> {
  checkRoot(options);
  await assertNoLinks(options.archive);
  const stat = await fs.lstat(options.archive);
  if (!stat.isFile() || stat.size !== options.archiveSize) throw new Error('tar.bz2 大小不符');
  const names = options.members.map((member) => safeRelative(member.member));
  if (!names.length || names.some((name) => /[*?\[\]]/.test(name))) throw new Error('tar member 无效');
  const staging = runtimePath(options.root, 'asr-tar.partial');
  const partial = await preparePartial(options, staging.slice(0, -'.partial'.length));
  const extract = options.extract || extract7z;
  await extract({ sevenZipPath: options.sevenZipPath, archive: options.archive, output: partial,
    signal: options.signal, onProgress: options.onProgress, log: options.log });
  aborted(options.signal);
  const entries = await fs.readdir(partial);
  if (entries.length !== 1 || !entries[0].endsWith('.tar')) throw new Error('bz2 内不是单个 tar');
  const tar = path.join(partial, entries[0]);
  await assertNoLinks(tar);
  const output = path.join(partial, 'members');
  await fs.mkdir(output);
  await extract({ sevenZipPath: options.sevenZipPath, archive: tar, output, members: names,
    signal: options.signal, onProgress: options.onProgress, log: options.log });
  const result: Record<string, string> = {};
  for (const member of options.members) {
    safeRelative(member.path);
    const file = insideRoot(output, path.join(output, safeRelative(member.member)));
    await verify(file, member, options.signal);
    result[member.path] = file;
  }
  // Keep this registered staging tree until installFiles has copied the verified members.
  return result;
}
