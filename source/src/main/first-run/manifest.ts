/** The runtime manifest is data only: parsing never reads files or contacts a source. */
export interface RuntimeSource {
  host: string;
  url: string | null;
  form?: 'tar.bz2';
  archive_size?: number;
  member?: string;
}

export interface RuntimeFile {
  /** Archive downloads have name; loose files have path, relative to target. */
  name?: string;
  path?: string;
  size: number;
  sha256: string;
  sources: RuntimeSource[];
}

export interface RuntimePiece {
  id: string;
  version: string;
  kind: 'archive' | 'files';
  stage: 'first' | 'background';
  /** Relative to <root>/runtime. All manifest paths use forward slashes. */
  target: string;
  /** Relative to target; archive readiness falls back to the r1 convention if absent. */
  ready_file?: string;
  max_relative_path: number;
  files: RuntimeFile[];
  extracted?: { files: number; bytes: number };
  /** path is relative to runtime, rather than to target. */
  hub_ref?: { path: string; value: string };
}

/** Where a packaged public client looks for the newest release notice. Private builds carry it and never use it. */
export interface UpdateFeed {
  sources: RuntimeSource[];
}

export interface RuntimeManifest {
  schema_version: 1;
  runtime_release: string;
  pieces: RuntimePiece[];
  update_feed?: UpdateFeed;
}

type JsonObject = Record<string, unknown>;

function object(value: unknown, where: string): JsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${where} must be an object`);
  }
  return value as JsonObject;
}

function string(value: unknown, where: string): string {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim()
      || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new Error(`${where} must be a non-empty string without surrounding whitespace or controls`);
  }
  return value;
}

function integer(value: unknown, where: string, minimum = 1): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) {
    throw new Error(`${where} must be a safe integer >= ${minimum}`);
  }
  return value;
}

function list(value: unknown, where: string, allowEmpty = false): unknown[] {
  if (!Array.isArray(value) || (!allowEmpty && !value.length)) {
    throw new Error(`${where} must be ${allowEmpty ? 'an' : 'a non-empty'} array`);
  }
  return value;
}

/** Reject Windows aliases as well as traversal, absolute paths and alternate streams. */
function relativePath(value: unknown, where: string): string {
  const result = string(value, where);
  const parts = result.split('/');
  if (/[\\<>:"|?*%]/u.test(result) || parts.some((part) => (
    !part || part === '.' || part === '..' || /[. ]$/u.test(part)
    || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(part)
  ))) {
    throw new Error(`${where} must be a safe relative path`);
  }
  return result;
}

function unique(values: string[], where: string): void {
  if (new Set(values.map((value) => value.toLowerCase())).size !== values.length) {
    throw new Error(`${where} contains duplicate paths or ids`);
  }
}

function source(value: unknown, where: string): RuntimeSource {
  const input = object(value, where);
  const host = string(input.host, `${where}.host`);
  const url = input.url === null ? null : string(input.url, `${where}.url`);
  if (url !== null) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new Error(`${where}.url must be an absolute HTTP(S) URL or null`);
    }
    if (!/^https?:\/\//u.test(url) || !['http:', 'https:'].includes(parsed.protocol)
        || !parsed.hostname || parsed.username || parsed.password || parsed.hash
        || /\s|\\/u.test(url)) {
      throw new Error(`${where}.url must be an absolute HTTP(S) URL without credentials or fragment`);
    }
  }
  const result: RuntimeSource = { host, url };
  if (input.form !== undefined) {
    if (input.form !== 'tar.bz2') throw new Error(`${where}.form must be tar.bz2`);
    result.form = input.form;
    result.archive_size = integer(input.archive_size, `${where}.archive_size`);
    result.member = relativePath(input.member, `${where}.member`);
  } else if (input.archive_size !== undefined || input.member !== undefined) {
    throw new Error(`${where}.archive_size/member require form: tar.bz2`);
  }
  return result;
}

function piece(value: unknown, where: string): RuntimePiece {
  const input = object(value, where);
  const id = string(input.id, `${where}.id`);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(id)) throw new Error(`${where}.id is invalid`);
  const { kind } = input;
  const stage = input.stage ?? (id.startsWith('bge-') ? 'background' : 'first');
  if (kind !== 'archive' && kind !== 'files') throw new Error(`${where}.kind is invalid`);
  if (stage !== 'first' && stage !== 'background') throw new Error(`${where}.stage is invalid`);
  const files = list(input.files, `${where}.files`).map((entry, index): RuntimeFile => {
    const at = `${where}.files[${index}]`;
    const file = object(entry, at);
    const key = kind === 'archive' ? 'name' : 'path';
    const filename = relativePath(file[key], `${at}.${key}`);
    if (kind === 'archive' && filename.includes('/')) throw new Error(`${at}.name must be a filename`);
    if (file[kind === 'archive' ? 'path' : 'name'] !== undefined) {
      throw new Error(`${at} must use ${key} for kind ${kind}`);
    }
    const sha256 = string(file.sha256, `${at}.sha256`);
    if (!/^[a-f0-9]{64}$/iu.test(sha256)) throw new Error(`${at}.sha256 is invalid`);
    const sources = list(file.sources, `${at}.sources`, true)
      .map((entrySource, i) => source(entrySource, `${at}.sources[${i}]`));
    if (kind === 'archive' && sources.some((item) => item.form !== undefined)) {
      throw new Error(`${at} archive volumes must use direct sources`);
    }
    return { [key]: filename, size: integer(file.size, `${at}.size`, 0), sha256, sources };
  });
  unique(files.map((file) => (file.name ?? file.path)!), `${where}.files`);
  const result: RuntimePiece = {
    id, version: string(input.version, `${where}.version`), kind, stage,
    target: relativePath(input.target, `${where}.target`),
    max_relative_path: integer(input.max_relative_path, `${where}.max_relative_path`), files,
  };
  if (input.ready_file !== undefined) result.ready_file = relativePath(input.ready_file, `${where}.ready_file`);
  if (kind === 'archive' || input.extracted !== undefined) {
    const extracted = object(input.extracted, `${where}.extracted`);
    result.extracted = {
      files: integer(extracted.files, `${where}.extracted.files`),
      bytes: integer(extracted.bytes, `${where}.extracted.bytes`, 0),
    };
  }
  if (input.hub_ref !== undefined) {
    const ref = object(input.hub_ref, `${where}.hub_ref`);
    const refPath = relativePath(ref.path, `${where}.hub_ref.path`);
    if (kind !== 'files' || !refPath.startsWith(`${result.target}/`)) {
      throw new Error(`${where}.hub_ref.path must be inside its files target`);
    }
    if (files.some((file) => `${result.target}/${file.path}`.toLowerCase() === refPath.toLowerCase())) {
      throw new Error(`${where}.hub_ref.path conflicts with a downloaded file`);
    }
    result.hub_ref = { path: refPath, value: string(ref.value, `${where}.hub_ref.value`) };
  }
  return result;
}

/** Release-notice addresses: the same checks as a runtime source, https only, and no archive fields. */
function updateFeed(value: unknown, where: string): UpdateFeed {
  const input = object(value, where);
  const sources = list(input.sources, `${where}.sources`, true).map((entry, index) => {
    const at = `${where}.sources[${index}]`;
    const checked = source(entry, at);
    if (checked.form !== undefined) throw new Error(`${at} must only have host and url`);
    if (checked.url !== null && !checked.url.startsWith('https://')) throw new Error(`${at}.url must be an https URL or null`);
    return checked;
  });
  return { sources };
}

/** Accept parsed JSON or JSON text; return validated copies, leaving the input untouched. */
export function parseManifest(value: unknown): RuntimeManifest {
  const input = object(typeof value === 'string' ? JSON.parse(value) : value, 'manifest');
  if (input.schema_version !== 1) throw new Error('manifest.schema_version must be 1');
  const pieces = list(input.pieces, 'manifest.pieces').map((entry, index) => piece(entry, `pieces[${index}]`));
  unique(pieces.map((item) => item.id), 'manifest.pieces');
  unique(pieces.map((item) => item.target), 'manifest.targets');
  // Two members can share one tarball, but its advertised size must agree.
  const archiveSizes = new Map<string, number>();
  pieces.forEach((item) => item.files.forEach((file) => file.sources.forEach((itemSource) => {
    if (itemSource.url === null || itemSource.form !== 'tar.bz2') return;
    const previous = archiveSizes.get(itemSource.url);
    if (previous !== undefined && previous !== itemSource.archive_size) {
      throw new Error('manifest has conflicting archive_size for a shared tar.bz2 URL');
    }
    archiveSizes.set(itemSource.url, itemSource.archive_size!);
  })));
  const result: RuntimeManifest = { schema_version: 1, runtime_release: string(input.runtime_release, 'manifest.runtime_release'), pieces };
  if (input.update_feed !== undefined) result.update_feed = updateFeed(input.update_feed, 'manifest.update_feed');
  return result;
}

/** Either UI language or any preferred system language starting with zh keeps r1 order. */
export function orderedSources(
  sources: readonly RuntimeSource[],
  languages: string | readonly string[] = [],
): (RuntimeSource & { url: string })[] {
  const usable = sources.filter((item): item is RuntimeSource & { url: string } => item.url !== null);
  const preferred = typeof languages === 'string' ? [languages] : languages;
  if (preferred.some((language) => language.toLowerCase().startsWith('zh'))) return usable;
  return [
    ...usable.filter((item) => item.host.toLowerCase() !== 'modelscope'),
    ...usable.filter((item) => item.host.toLowerCase() === 'modelscope'),
  ];
}

/** The release-notice addresses to try, in order: the runtime download language rule, unuploaded (null) skipped. */
export function orderedUpdateSources(
  manifest: Pick<RuntimeManifest, 'update_feed'>,
  languages: string | readonly string[] = [],
): (RuntimeSource & { url: string })[] {
  return orderedSources(manifest.update_feed?.sources ?? [], languages);
}
