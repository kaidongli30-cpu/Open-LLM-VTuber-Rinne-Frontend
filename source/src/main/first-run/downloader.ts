import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { IncomingMessage } from 'node:http';

export interface DownloadSource { url: string }
export interface DownloadProgress { done: number; total: number; speed: number; eta: number }
export type RequestFile = (url: string, headers: Record<string, string>, signal: AbortSignal) => Promise<IncomingMessage>;
export interface DownloadOptions {
  request: RequestFile; signal: AbortSignal; size: number; sha256?: string;
  sources: DownloadSource[]; destination: string;
  onProgress?: (progress: DownloadProgress) => void;
  idleMs?: number; slowWindowMs?: number; minimumSpeed?: number;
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

/** The caller supplies Electron net in production and a loopback transport in tests. */
export async function downloadFile(options: DownloadOptions): Promise<void> {
  const { destination, size, sha256, signal } = options;
  const partial = `${destination}.part`;
  await mkdir(dirname(destination), { recursive: true });
  if (await fileMatches(destination, size, sha256)) {
    options.onProgress?.({ done: size, total: size, speed: 0, eta: 0 });
    return;
  }
  let reason = 'no available source';
  for (const source of options.sources) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      signal.throwIfAborted();
      try {
        let offset = await stat(partial).then((s) => s.size, () => 0);
        if (offset > size) { await rm(partial, { force: true }); offset = 0; }
        if (offset !== size) {
          const headersAbort = new AbortController();
          const headersTimer = setTimeout(() => headersAbort.abort(), options.idleMs ?? 30_000);
          let response: IncomingMessage;
          try { response = await options.request(source.url, offset ? { Range: `bytes=${offset}-` } : {}, AbortSignal.any([signal, headersAbort.signal])); }
          catch (error) { if (headersAbort.signal.aborted && !signal.aborted) throw new Error('source idle'); throw error; }
          finally { clearTimeout(headersTimer); }
          if (![200, 206].includes(response.statusCode ?? 0)) {
            response.destroy(); throw new Error(`HTTP ${response.statusCode}`);
          }
          if (response.statusCode === 200) offset = 0;
          else if (!String(response.headers['content-range']).startsWith(`bytes ${offset}-`)) {
            response.destroy(); throw new Error('invalid Content-Range');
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
            if (now - lastData > (options.idleMs ?? 30_000)) response.destroy(new Error('source idle'));
            if (now - windowStart >= (options.slowWindowMs ?? 120_000)) {
              if ((bytes - windowBytes) * 1000 / (now - windowStart) < (options.minimumSpeed ?? 102400)) response.destroy(new Error('source too slow'));
              windowStart = now; windowBytes = bytes;
            }
          }, 100);
          output.on('error', (error) => { failure = error; response.destroy(error); });
          try {
            for await (const chunk of response) {
              signal.throwIfAborted();
              bytes += chunk.length; lastData = Date.now();
              if (bytes > size) throw new Error('file larger than manifest');
              if (!output.write(chunk)) await new Promise<void>((resolve, reject) => {
                const failed = (error: Error) => { output.off('drain', drained); reject(error); };
                const drained = () => { output.off('error', failed); resolve(); };
                output.once('error', failed); output.once('drain', drained);
              });
              if (lastData - lastProgress >= 250) {
                const speed = (bytes - windowBytes) * 1000 / Math.max(1, lastData - windowStart);
                options.onProgress?.({ done: bytes, total: size, speed, eta: speed ? (size - bytes) / speed : 0 });
                lastProgress = lastData;
              }
            }
            if (failure) throw failure;
          } finally {
            clearInterval(timer); signal.removeEventListener('abort', abort);
            response.destroy();
            await new Promise<void>((resolve) => { if (output.closed) resolve(); else { output.once('close', resolve); output.end(); } });
          }
        }
        if (!(await fileMatches(partial, size, sha256))) {
          await rm(partial, { force: true }); reason = 'size or sha256 mismatch'; break;
        }
        await rename(partial, destination);
        options.onProgress?.({ done: size, total: size, speed: 0, eta: 0 });
        return;
      } catch (error) {
        signal.throwIfAborted();
        reason = (error as Error).message;
        if (/idle|slow/.test(reason)) break;
      }
    }
  }
  throw new Error(reason);
}
