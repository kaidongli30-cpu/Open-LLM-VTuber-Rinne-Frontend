/** Port checks for the voice and backend the desktop client starts. */
import { get as httpRequestGet } from 'node:http';
import { connect, createServer } from 'node:net';

export const LOCAL_HOST = '127.0.0.1';

/** True when something on this computer already accepts connections on the port. */
export function isPortInUse(port: number, timeoutMs = 800): Promise<boolean> {
  return new Promise((resolvePromise) => {
    const socket = connect({ port, host: LOCAL_HOST });
    let settled = false;
    const finish = (inUse: boolean): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolvePromise(inUse);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

/** True when this process could open the port itself (also catches reserved ranges). */
export function canListen(port: number): Promise<boolean> {
  return new Promise((resolvePromise) => {
    const server = createServer();
    server.unref();
    server.once('error', () => resolvePromise(false));
    server.listen({ port, host: LOCAL_HOST, exclusive: true }, () => {
      server.close(() => resolvePromise(true));
    });
  });
}

export async function isPortFree(port: number): Promise<boolean> {
  if (await isPortInUse(port)) return false;
  return canListen(port);
}

export interface PickPortOptions {
  reserved: Iterable<number>;
  isFree: (port: number) => Promise<boolean>;
  /** Ports already chosen for another service in this start. */
  avoid?: Iterable<number>;
  attempts?: number;
}

/** The first free port after `preferred`, skipping reserved ones; `null` if none. */
export async function pickFreePort(preferred: number, options: PickPortOptions): Promise<number | null> {
  const reserved = new Set(options.reserved);
  const avoid = new Set(options.avoid ?? []);
  const attempts = options.attempts ?? 200;
  for (let offset = 1; offset <= attempts; offset += 1) {
    const port = preferred + offset;
    if (port > 65535) break;
    if (reserved.has(port) || avoid.has(port)) continue;
    if (await options.isFree(port)) return port;
  }
  return null;
}

export interface HttpResult {
  status: number;
  body: string;
}

const MAX_BODY_BYTES = 64 * 1024;

/** A small GET without proxies or keep-alive; `null` when nothing answers. */
export function httpGet(url: string, timeoutMs = 1500): Promise<HttpResult | null> {
  return new Promise((resolvePromise) => {
    let settled = false;
    const finish = (result: HttpResult | null): void => {
      if (settled) return;
      settled = true;
      resolvePromise(result);
    };
    const request = httpRequestGet(url, { timeout: timeoutMs, agent: false }, (response) => {
      const chunks: Buffer[] = [];
      let size = 0;
      response.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size <= MAX_BODY_BYTES) chunks.push(chunk);
      });
      response.on('end', () => finish({
        status: response.statusCode ?? 0,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
      response.on('error', () => finish(null));
    });
    request.on('timeout', () => request.destroy());
    request.on('error', () => finish(null));
  });
}

export function backendProbeUrl(port: number): string {
  return `http://${LOCAL_HOST}:${port}/library/folders`;
}

/**
 * Asks the voice server for speech without a reference audio: GPT-SoVITS
 * api_v2 checks the parameters before any work and answers 400
 * `ref_audio_path is required` once it is ready. Both language parameters are
 * needed: its GET handler lowercases them first and answers a bare `/tts`
 * with 500.
 */
export function voiceProbeUrl(port: number): string {
  return `http://${LOCAL_HOST}:${port}/tts?text_lang=zh&prompt_lang=zh`;
}

export function voiceApiUrl(port: number): string {
  return `http://${LOCAL_HOST}:${port}/tts`;
}

/** Rinne's backend answers `/library/folders` with a folder list. */
export function isRinneBackendResponse(result: HttpResult | null): boolean {
  if (!result || result.status !== 200) return false;
  try {
    const value = JSON.parse(result.body) as { folders?: unknown };
    return Array.isArray(value?.folders);
  } catch {
    return false;
  }
}

/** The answer of a ready GPT-SoVITS api_v2 to {@link voiceProbeUrl}. */
export function isVoiceReadyResponse(result: HttpResult | null): boolean {
  return !!result && result.status === 400 && result.body.includes('ref_audio_path is required');
}
