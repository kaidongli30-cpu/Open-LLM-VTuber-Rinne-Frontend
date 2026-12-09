/**
 * The launch file (`rinne-launch.json`) tells the desktop client how to start
 * Rinne's voice and backend by itself. Without this file the client behaves
 * exactly as before: it only connects to a backend that is already running.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';

export const LAUNCH_CONFIG_FILENAME = 'rinne-launch.json';
export const LAUNCH_CONFIG_ENV = 'RINNE_LAUNCH_CONFIG';
export const LAUNCH_SCHEMA_VERSION = 1;

/** Ports Rinne's other services use on this computer; never picked as a fallback. */
export const DEFAULT_RESERVED_PORTS = [12393, 12394, 12395, 9880, 6099, 6185, 26199];

export interface ProcessSpec {
  /** Absolute working directory. */
  cwd: string;
  /** Absolute path, or a bare program name looked up on PATH. */
  executable: string;
  args: string[];
  env: Record<string, string>;
  /** Preferred port; another free one is used when it is taken. */
  port: number;
}

export interface ExtraTaskSpec {
  name: string;
  cwd: string;
  executable: string;
  args: string[];
  env: Record<string, string>;
  /** `start`: together with the voice and backend; `ready`: once Rinne is online. */
  when: 'start' | 'ready';
}

export interface LaunchConfig {
  /** Absolute path of the launch file. */
  path: string;
  /** Folder of the launch file; relative paths start here. */
  baseDir: string;
  backend: ProcessSpec;
  /** `null` when this setup has no local voice. */
  voice: ProcessSpec | null;
  logsDir: string;
  reservedPorts: number[];
  extraTasks: ExtraTaskSpec[];
}

export class LaunchConfigError extends Error {
  constructor(public readonly detail: string) {
    super(detail);
    this.name = 'LaunchConfigError';
  }
}

export interface FindLaunchConfigOptions {
  env: Record<string, string | undefined>;
  executablePath: string;
  userDataDir: string;
  exists?: (path: string) => boolean;
}

/**
 * Where the launch file may live, in order: the `RINNE_LAUNCH_CONFIG`
 * environment variable, the folder of the client's exe, the client's
 * settings folder (userData).
 */
export function launchConfigCandidates(options: FindLaunchConfigOptions): string[] {
  const candidates: string[] = [];
  const fromEnv = options.env[LAUNCH_CONFIG_ENV]?.trim();
  if (fromEnv) candidates.push(resolve(fromEnv));
  candidates.push(join(dirname(options.executablePath), LAUNCH_CONFIG_FILENAME));
  candidates.push(join(options.userDataDir, LAUNCH_CONFIG_FILENAME));
  return candidates;
}

export function findLaunchConfig(options: FindLaunchConfigOptions): string | null {
  const exists = options.exists ?? existsSync;
  for (const candidate of launchConfigCandidates(options)) {
    if (exists(candidate)) return candidate;
  }
  return null;
}

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireString(source: JsonObject, key: string, where: string): string {
  const value = source[key];
  if (typeof value !== 'string' || !value.trim()) {
    throw new LaunchConfigError(`${where}.${key} must be a non-empty string`);
  }
  return value.trim();
}

function optionalStringArray(source: JsonObject, key: string, where: string): string[] {
  const value = source[key];
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new LaunchConfigError(`${where}.${key} must be a list of strings`);
  }
  return [...value] as string[];
}

function optionalEnv(source: JsonObject, where: string): Record<string, string> {
  const value = source.env;
  if (value === undefined) return {};
  if (!isObject(value)) throw new LaunchConfigError(`${where}.env must be an object`);
  const env: Record<string, string> = {};
  for (const [name, item] of Object.entries(value)) {
    if (typeof item !== 'string') {
      throw new LaunchConfigError(`${where}.env.${name} must be a string`);
    }
    env[name] = item;
  }
  return env;
}

function requirePort(source: JsonObject, key: string, where: string, fallback?: number): number {
  const value = source[key] ?? fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 65535) {
    throw new LaunchConfigError(`${where}.${key} must be a port between 1 and 65535`);
  }
  return value;
}

function absoluteFrom(base: string, value: string): string {
  return isAbsolute(value) ? resolve(value) : resolve(base, value);
}

/** Paths with a folder part are relative to `cwd`; a bare name stays for PATH lookup. */
function resolveExecutable(cwd: string, value: string): string {
  if (isAbsolute(value)) return resolve(value);
  if (/[\\/]/.test(value)) return resolve(cwd, value);
  return value;
}

function parseProcess(
  value: unknown, where: string, baseDir: string, defaultPort: number,
): ProcessSpec {
  if (!isObject(value)) throw new LaunchConfigError(`${where} must be an object`);
  const cwd = absoluteFrom(baseDir, requireString(value, 'cwd', where));
  return {
    cwd,
    executable: resolveExecutable(cwd, requireString(value, 'executable', where)),
    args: optionalStringArray(value, 'args', where),
    env: optionalEnv(value, where),
    port: requirePort(value, 'port', where, defaultPort),
  };
}

function parseExtraTasks(value: unknown, baseDir: string): ExtraTaskSpec[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new LaunchConfigError('after_start must be a list');
  return value.map((item, index) => {
    const where = `after_start[${index}]`;
    if (!isObject(item)) throw new LaunchConfigError(`${where} must be an object`);
    const cwd = item.cwd === undefined
      ? baseDir
      : absoluteFrom(baseDir, requireString(item, 'cwd', where));
    const when = item.when ?? 'ready';
    if (when !== 'start' && when !== 'ready') {
      throw new LaunchConfigError(`${where}.when must be "start" or "ready"`);
    }
    return {
      name: requireString(item, 'name', where),
      cwd,
      executable: resolveExecutable(cwd, requireString(item, 'executable', where)),
      args: optionalStringArray(item, 'args', where),
      env: optionalEnv(item, where),
      when,
    };
  });
}

export function parseLaunchConfig(text: string, path: string): LaunchConfig {
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new LaunchConfigError(`not valid JSON (${(error as Error).message})`);
  }
  if (!isObject(data)) throw new LaunchConfigError('the file must hold one JSON object');
  if (data.schema_version !== LAUNCH_SCHEMA_VERSION) {
    throw new LaunchConfigError(`schema_version must be ${LAUNCH_SCHEMA_VERSION}`);
  }
  const absolutePath = resolve(path);
  const baseDir = dirname(absolutePath);
  const backend = parseProcess(data.backend, 'backend', baseDir, 12393);
  const voice = data.voice === undefined || data.voice === null
    ? null
    : parseProcess(data.voice, 'voice', baseDir, 9880);
  let reservedPorts = DEFAULT_RESERVED_PORTS;
  if (data.reserved_ports !== undefined) {
    const value = data.reserved_ports;
    if (!Array.isArray(value) || value.some((port) => !Number.isInteger(port))) {
      throw new LaunchConfigError('reserved_ports must be a list of port numbers');
    }
    reservedPorts = value as number[];
  }
  const logsDir = data.logs_dir === undefined
    ? join(backend.cwd, 'logs', 'client')
    : absoluteFrom(baseDir, requireString(data, 'logs_dir', 'launch file'));
  return {
    path: absolutePath,
    baseDir,
    backend,
    voice,
    logsDir,
    reservedPorts,
    extraTasks: parseExtraTasks(data.after_start, baseDir),
  };
}

export function readLaunchConfig(path: string): LaunchConfig {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    throw new LaunchConfigError(`cannot read ${path} (${(error as Error).message})`);
  }
  return parseLaunchConfig(text, path);
}
