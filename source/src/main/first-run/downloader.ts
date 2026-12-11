import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { IncomingMessage } from 'node:http';

export interface DownloadSource { url: string }
export interface DownloadProgress { done: number; total: number; speed: number; eta: number }
export type RequestFile = (url: string, headers: Record<string, string>, signal: AbortSignal) => Promise<IncomingMessage>;
/** One address and the file it fills. Targets with the same destination are the same file and share what is downloaded. */
export interface DownloadTarget { url: string; destination: string; size: number; sha256?: string }
interface TransferOptions {
  request: RequestFile; signal: AbortSignal;
  idleMs?: number; slowWindowMs?: number; minimumSpeed?: number;
  /** The pause before going round once more after a round that added nothing (default: as long as idleMs). */
  retryWaitMs?: number;
}
export interface RotationOptions<T extends DownloadTarget> extends TransferOptions {
  targets: T[];
  onProgress?: (progress: DownloadProgress, target: T) => void;
}
export interface DownloadOptions extends TransferOptions {
  size: number; sha256?: string; sources: DownloadSource[]; destination: string;
  onProgress?: (progress: DownloadProgress) => void;
}

/**
 * What a failed attempt says about trying again: the network may recover; a source answering 4xx or wrong bytes will
 * not; a source that cannot resume is set aside while others can; a local (disk) failure is the same for all of them.
 */
class Failure extends Error {
  constructor(message: string, readonly from: 'network' | 'source' | 'content' | 'range' | 'local') { super(message); }
}

export async function fileMatches(path: string, size: number, sha256?: string): Promise<boolean> {
  try {
    if ((await stat(path)).size !== size) return false;
    if (!sha256) return true;
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    return hash.digest('hex') === sha256;
  } catch { return false; }
}

const sizeOf = (path: string): Promise<number> => stat(path).then((s) => s.size, () => 0);

/** One request, appended to the partial file. Returns with the whole file there, or throws a Failure. */
async function transfer(options: TransferOptions, target: DownloadTarget, mayRestart: boolean,
  slowWindowMs: number, onProgress: (progress: DownloadProgress) => void, onStartOver: () => void): Promise<void> {
  const { signal } = options;
  const { size } = target;
  const partial = `${target.destination}.part`;
  const idleMs = options.idleMs ?? 30_000;
  let offset = await sizeOf(partial);
  if (offset > size) { await rm(partial, { force: true }); offset = 0; }
  if (offset === size) return;
  const headersAbort = new AbortController();
  const headersTimer = setTimeout(() => headersAbort.abort(), idleMs);
  let response: IncomingMessage;
  try { response = await options.request(target.url, offset ? { Range: `bytes=${offset}-` } : {}, AbortSignal.any([signal, headersAbort.signal])); }
  catch (error) { throw new Failure(headersAbort.signal.aborted && !signal.aborted ? 'source idle' : (error as Error).message, 'network'); }
  finally { clearTimeout(headersTimer); }
  const status = response.statusCode ?? 0;
  if (![200, 206].includes(status)) {
    response.destroy(); throw new Failure(`HTTP ${status}`, status >= 500 || status === 408 || status === 429 ? 'network' : 'source');
  }
  // The whole file's size as this source tells it, when it does.
  let declared: string | undefined;
  if (status === 200) {
    if (offset) {
      if (!mayRestart) { response.destroy(); throw new Failure('source ignores Range', 'range'); }
      onStartOver();
    }
    offset = 0;
    if (!response.headers['content-encoding']) declared = response.headers['content-length'];
  } else {
    const range = String(response.headers['content-range']);
    if (!range.startsWith(`bytes ${offset}-`)) { response.destroy(); throw new Failure('invalid Content-Range', 'source'); }
    declared = range.split('/')[1];
  }
  const output = createWriteStream(partial, { flags: offset ? 'a' : 'w' });
  let bytes = offset;
  let lastData = Date.now();
  let lastProgress = 0;
  let windowStart = lastData;
  let windowBytes = bytes;
  let failure: Error | null = null;
  const abort = () => response.destroy(new Error('cancelled'));
  signal.addEventListener('abort', abort, { once: true });
  const timer = setInterval(() => {
    const now = Date.now();
    if (now - lastData > idleMs) response.destroy(new Error('source idle'));
    if (now - windowStart >= slowWindowMs) {
      if ((bytes - windowBytes) * 1000 / (now - windowStart) < (options.minimumSpeed ?? 102400)) response.destroy(new Error('source too slow'));
      windowStart = now; windowBytes = bytes;
    }
  }, 100);
  output.on('error', (error) => { failure = error; response.destroy(error); });
  try {
    for await (const chunk of response) {
      signal.throwIfAborted();
      bytes += chunk.length; lastData = Date.now();
      if (bytes > size) throw new Failure('file larger than manifest', 'content');
      if (!output.write(chunk)) await new Promise<void>((resolve, reject) => {
        const failed = (error: Error) => { output.off('drain', drained); reject(error); };
        const drained = () => { output.off('error', failed); resolve(); };
        output.once('error', failed); output.once('drain', drained);
      });
      if (lastData - lastProgress >= 250) {
        const speed = (bytes - windowBytes) * 1000 / Math.max(1, lastData - windowStart);
        onProgress({ done: bytes, total: size, speed, eta: speed ? (size - bytes) / speed : 0 });
        lastProgress = lastData;
      }
    }
    if (failure) throw failure;
  } catch (error) {
    if (failure) throw new Failure((failure as Error).message, 'local');
    throw error instanceof Failure ? error : new Failure((error as Error).message, 'network');
  } finally {
    clearInterval(timer); signal.removeEventListener('abort', abort);
    response.destroy();
    await new Promise<void>((resolve) => { if (output.closed) resolve(); else { output.once('close', resolve); output.end(); } });
  }
  if (bytes < size) {
    // A source that says its file has another size has another file. Otherwise the connection merely ended early,
    // and what arrived is kept to carry on from.
    if (declared && /^\d+$/.test(declared) && Number(declared) !== size) throw new Failure('size or sha256 mismatch', 'content');
    throw new Failure('connection ended early', 'network');
  }
}

const pause = (ms: number, signal: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
  const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); if (signal.aborted) reject(signal.reason); else resolve(); };
  const timer = setTimeout(done, ms);
  signal.addEventListener('abort', done, { once: true });
});

/**
 * Tries the targets in order of preference and resolves to the one that delivered its file. A slow or silent source
 * hands over to the next; after the last one it starts again at the first, with a longer time to judge slowness, for
 * as long as a round adds something. A round that adds nothing is tried once more after a pause. When every source
 * answers with an error or wrong bytes there is no second round.
 */
export async function downloadAny<T extends DownloadTarget>(options: RotationOptions<T>): Promise<T> {
  const { targets, signal } = options;
  if (!targets.length) throw new Error('no available source');
  for (const target of targets) {
    await mkdir(dirname(target.destination), { recursive: true });
    if (await fileMatches(target.destination, target.size, target.sha256)) {
      options.onProgress?.({ done: target.size, total: target.size, speed: 0, eta: 0 }, target);
      return target;
    }
  }
  const dropped = new Set<T>();
  const cannotResume = new Set<T>();
  // Sources that have had to begin a part again from nothing.
  const startedOver = new Set<T>();
  const longest = new Map<string, number>();
  for (const target of targets) longest.set(target.destination, await sizeOf(`${target.destination}.part`));
  let mismatches = 0;
  let emptyRounds = 0;
  let last = new Error('no available source');
  for (let round = 0; ; round += 1) {
    const slowWindowMs = (options.slowWindowMs ?? 120_000) * Math.min(2 ** round, 5);
    let grew = false;
    let network: Error | null = null;
    let mayRecover = false;
    for (const target of targets) {
      if (dropped.has(target)) continue;
      const partial = `${target.destination}.part`;
      let fromNothing = (await sizeOf(partial)) === 0;
      const startOver = () => {
        fromNothing = true;
        // What was there is gone, so progress is counted from nothing again. Only once for each source: one
        // that keeps breaking off at the same place is still given up on.
        if (!startedOver.has(target)) { startedOver.add(target); longest.set(target.destination, 0); }
      };
      // Restarting from nothing is for when no other source can carry on, or when the others brought nothing.
      const mayRestart = emptyRounds > 0 || targets.every((other) => other === target
        || other.destination !== target.destination || dropped.has(other) || cannotResume.has(other));
      let from: Failure['from'] = 'local';
      for (let attempt = 0; attempt < 3; attempt += 1) {
        signal.throwIfAborted();
        try {
          await transfer(options, target, mayRestart, slowWindowMs, (progress) => options.onProgress?.(progress, target), startOver);
          if (!(await fileMatches(partial, target.size, target.sha256))) throw new Failure('size or sha256 mismatch', 'content');
          await rename(partial, target.destination);
          options.onProgress?.({ done: target.size, total: target.size, speed: 0, eta: 0 }, target);
          return target;
        } catch (error) {
          signal.throwIfAborted();
          last = error as Error;
          from = error instanceof Failure ? error.from : 'local';
          if (from === 'content' || from === 'range' || /idle|slow/.test(last.message)) break;
        }
      }
      if (from === 'local') throw last;
      if (from === 'content') {
        await rm(partial, { force: true });
        longest.set(target.destination, 0);
        mismatches += 1;
        if (mismatches >= 3) throw last;
        // Wrong bytes from nothing are this source's own; otherwise the part it carried on from may be at fault,
        // and the next round fetches the whole file, without a pause.
        if (fromNothing) dropped.add(target);
        else mayRecover = grew = true;
        continue;
      }
      if (from === 'source') dropped.add(target);
      else mayRecover = true;
      if (from === 'range') cannotResume.add(target);
      if (from === 'network') network = last;
      const length = await sizeOf(partial);
      if (length > (longest.get(target.destination) ?? 0)) { grew = true; longest.set(target.destination, length); }
    }
    if (!mayRecover) throw last;
    emptyRounds = grew ? 0 : emptyRounds + 1;
    if (emptyRounds >= 2) throw network ?? last;
    if (emptyRounds) await pause(options.retryWaitMs ?? options.idleMs ?? 30_000, signal);
  }
}

/** The caller supplies Electron net in production and a loopback transport in tests. */
export async function downloadFile(options: DownloadOptions): Promise<void> {
  const { destination, size, sha256, onProgress } = options;
  await downloadAny({ ...options, onProgress, targets: options.sources.map(({ url }) => ({ url, destination, size, sha256 })) });
}
