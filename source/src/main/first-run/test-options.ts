import { isAbsolute, win32 } from 'node:path';
import type { RuntimeManifest } from './manifest';

export interface FirstRunTestOptions {
  runtimeManifest?: string;
  appSource?: string;
  defaultRoot?: string;
  pickFolder?: string;
  deepseekBaseUrl?: string;
  stallTimeoutMs?: number;
  slowWindowMs?: number;
}

/** MON-151 protected services, including the two proxies counted as external access. */
const FORBIDDEN_PORTS = new Set([
  12393, 12394, 12395, 9880, 6099, 6185, 26199, 22394, 22395, 26099, 26185, 7897, 40000,
]);

/** Check the literal URL before normalization can hide a hostname/port alias. */
export function assertTestUrl(value: string, where = 'test URL'): void {
  const match = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})(?:[/?][^\s\\#]*)?$/u.exec(value);
  const port = match ? Number(match[1]) : 0;
  if (!match || port > 65535 || FORBIDDEN_PORTS.has(port)
      || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new Error(`${where} must use http://127.0.0.1:<allowed port>`);
  }
}

/** Call after parseManifest and before requests. Only an explicit manifest override
 * enables this restriction; packaged production manifests keep real sources.
 * This does not read files or enable itself from unrelated test options.
 */
export function validateTestManifestSources(
  manifest: RuntimeManifest,
  options: Pick<FirstRunTestOptions, 'runtimeManifest'>,
): void {
  if (options.runtimeManifest === undefined) return;
  manifest.pieces.forEach((piece) => piece.files.forEach((file) => file.sources.forEach((source) => {
    if (source.url !== null) assertTestUrl(source.url, 'test manifest source');
  })));
}

function absolutePath(value: string, name: string): string {
  // A Windows drive-relative (C:foo) or current-drive-rooted (\foo) path is not absolute enough.
  const windowsAbsolute = /^[a-z]:[\\/]/iu.test(value)
    || /^\\\\[^\\/]+[\\/][^\\/]+/u.test(value);
  const nativeAbsolute = isAbsolute(value) && !win32.isAbsolute(value);
  const posixAbsolute = process.platform !== 'win32' && value.startsWith('/');
  if ((!windowsAbsolute && !nativeAbsolute && !posixAbsolute)
      || value !== value.trim() || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new Error(`${name} must be an absolute path`);
  }
  return value;
}

function loopbackBaseUrl(value: string, name: string): string {
  assertTestUrl(value, name);
  if (!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/?$/u.test(value)) {
    throw new Error(`${name} must be http://127.0.0.1:<allowed port>`);
  }
  return value.replace(/\/$/u, '');
}

function shortenedTimeout(value: string, name: string, maximum: number): number {
  const result = Number(value);
  if (!/^[1-9][0-9]*$/u.test(value) || !Number.isSafeInteger(result) || result > maximum) {
    throw new Error(`${name} must be an integer between 1 and ${maximum} ms`);
  }
  return result;
}

/** Pure validation, including in packaged builds. Log only names, never environment values.
 * The caller supplies its client-log callback. Invalid input throws before logging anything.
 */
export function readTestOptions(
  env: Record<string, string | undefined> = process.env,
  log: (line: string) => void = () => {},
): FirstRunTestOptions {
  const result: FirstRunTestOptions = {};
  const active: string[] = [];
  const paths = [
    ['RINNE_TEST_RUNTIME_MANIFEST', 'runtimeManifest'],
    ['RINNE_TEST_APP_SOURCE', 'appSource'],
    ['RINNE_TEST_DEFAULT_ROOT', 'defaultRoot'],
    ['RINNE_TEST_PICK_FOLDER', 'pickFolder'],
  ] as const;
  paths.forEach(([name, key]) => {
    const value = env[name];
    if (value === undefined) return;
    result[key] = absolutePath(value, name);
    active.push(name);
  });
  const baseName = 'RINNE_TEST_DEEPSEEK_BASE_URL';
  if (env[baseName] !== undefined) {
    result.deepseekBaseUrl = loopbackBaseUrl(env[baseName]!, baseName);
    active.push(baseName);
  }
  const timeouts = [
    ['RINNE_TEST_STALL_TIMEOUT_MS', 'stallTimeoutMs', 30_000],
    ['RINNE_TEST_SLOW_WINDOW_MS', 'slowWindowMs', 120_000],
  ] as const;
  timeouts.forEach(([name, key, maximum]) => {
    const value = env[name];
    if (value === undefined) return;
    result[key] = shortenedTimeout(value, name, maximum);
    active.push(name);
  });
  if (active.length) log(`[first-run] Test options active: ${active.join(', ')}`);
  return result;
}
