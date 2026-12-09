import { net, session, type ClientRequest, type Session } from 'electron';
import type { IncomingMessage } from 'node:http';
import { PassThrough } from 'node:stream';
import type { RequestFile } from './downloader';
import { assertTestUrl } from './test-options';

export interface RequestFileOptions {
  /** Explicitly enable for the loopback test manifest. Production keeps OS proxy settings. */
  testMode?: boolean;
  /** The first address and every redirect hop must be https (self-update downloads). Test mode keeps its loopback rule. */
  httpsOnly?: boolean;
}

let nextTestSession = 0;

function validateUrl(url: string, testMode: boolean, httpsOnly = false): void {
  if (testMode) { assertTestUrl(url, 'test request URL'); return; }
  const parsed = new URL(url);
  if (!/^https?:\/\//u.test(url) || !['http:', 'https:'].includes(parsed.protocol)
      || parsed.username || parsed.password || parsed.hash || /\s|\\/u.test(url)) {
    throw new Error('invalid download URL');
  }
  if (httpsOnly && parsed.protocol !== 'https:') throw new Error('download URL must be https');
}

/** Main-process Electron net transport. Creating a factory does not touch Electron
 * sessions or issue requests; call the returned function after app.whenReady().
 */
export function createRequestFile(options: RequestFileOptions = {}): RequestFile {
  const testMode = options.testMode === true;
  const httpsOnly = options.httpsOnly === true;
  let directSession: Promise<Session> | undefined;
  const getTestSession = (): Promise<Session> => {
    if (!directSession) {
      nextTestSession += 1;
      const isolated = session.fromPartition(`rinne-first-run-loopback-${nextTestSession}`, { cache: false });
      // Only this private, in-memory session bypasses proxies/PAC. Never alter defaultSession.
      directSession = isolated.setProxy({ mode: 'direct' }).then(() => isolated);
    }
    return directSession;
  };

  return (url, headers, signal) => new Promise((resolve, reject) => {
    let request: ClientRequest | undefined;
    let response: PassThrough | undefined;
    let source: (Electron.IncomingMessage & { destroy?: () => void; pause?: () => void; resume?: () => void }) | undefined;
    let terminal = false;
    let redirects = 0;
    const cleanup = (): void => signal.removeEventListener('abort', abort);
    const stop = (error: Error): void => {
      if (terminal) return;
      terminal = true;
      cleanup();
      reject(error);
      // abort() alone only emits Electron's `aborted`; also destroy the consumer stream.
      response?.destroy(error);
      source?.destroy?.();
      request?.abort();
    };
    const abort = (): void => stop(new Error('cancelled'));
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) { abort(); return; }

    const start = async (): Promise<void> => {
      validateUrl(url, testMode, httpsOnly);
      const testSession = testMode ? await getTestSession() : undefined;
      if (terminal || signal.aborted) return;
      request = net.request({ url, redirect: 'manual', ...(testSession ? { session: testSession } : {}) });
      request.on('error', stop);
      request.on('abort', () => stop(new Error('request aborted')));
      // Do not infer failure from ClientRequest.close ordering. Headers are bounded
      // by the caller's AbortSignal; incoming end/error/aborted own the response lifecycle.
      request.on('redirect', (_status, _method, target) => {
        if (terminal) return;
        try {
          validateUrl(target, testMode, httpsOnly);
          redirects += 1;
          if (redirects > 10) throw new Error('too many redirects');
          // Electron requires this synchronously, including for 308.
          request!.followRedirect();
        } catch (error) { stop(error as Error); }
      });
      request.on('response', (incoming) => {
        source = incoming;
        if (terminal) { source.destroy?.(); return; }
        // Electron 31 exposes response events. Bridge them to the Node stream
        // interface used by the downloader, including async iteration and destroy.
        response = new PassThrough();
        Object.assign(response, {
          statusCode: incoming.statusCode, statusMessage: incoming.statusMessage,
          headers: incoming.headers, rawHeaders: incoming.rawHeaders,
          httpVersion: incoming.httpVersion,
        });
        const output = response;
        output.on('error', stop);
        output.once('end', () => { terminal = true; cleanup(); });
        output.once('close', () => {
          cleanup();
          if (!terminal) {
            terminal = true;
            source?.destroy?.();
            request?.abort();
          }
        });
        incoming.on('error', stop);
        incoming.on('aborted', () => stop(new Error('response aborted')));
        incoming.on('end', () => output.end());
        incoming.on('data', (chunk) => { if (!output.destroyed && !output.write(chunk)) source?.pause?.(); });
        output.on('drain', () => source?.resume?.());
        resolve(output as unknown as IncomingMessage);
      });
      Object.entries(headers).forEach(([name, value]) => request!.setHeader(name, value));
      if (signal.aborted) abort(); else request.end();
    };
    start().catch((error: Error) => stop(error));
  });
}

/** Backward-compatible production transport; tests should explicitly use the factory. */
export const requestFile: RequestFile = createRequestFile();
