import { app, dialog, shell } from 'electron';
import { readSmartAppControlState } from './smart-app-control';
import { smartAppControlNotice, type SmartAppControlState } from '../shared/smart-app-control';
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { appendFile, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pickUiLanguage, type UiLanguage } from '../shared/ui-language';
import { downloadFile, fileMatches, type RequestFile } from './first-run/downloader';
import { orderedSources, orderedUpdateSources, parseManifest } from './first-run/manifest';
import { loadState } from './first-run/storage';
import { assertTestUrl, readTestOptions } from './first-run/test-options';
import { createRequestFile, type RequestFileOptions } from './first-run/transport';
import { buildUpdateScript, CANCEL_NAME, startHelper, type HelperLimits } from './release-update-helper';

/*
 * Self-update for the public desktop client (installed build, Windows only).
 *
 * A small `rinne-update.json` is fetched from the addresses in the bundled runtime manifest. When it names a
 * newer version, the user is asked twice: before downloading the installer and before closing Rinne to install.
 * The installer is run silently by a short helper script after the client has exited, and the helper always
 * reopens the client. The client closes only after the helper has shown that it is running (see
 * release-update-helper.ts); if it does not, Rinne stays open, says so, and asks again at the next check.
 * Nothing here touches the backend: a new installer brings its own runtime manifest, and the
 * first start of the new version re-downloads only the runtime pieces that changed.
 */

export { buildUpdateScript };

export const FEED_TIMEOUT_MS = 10_000;
export const FEED_MAX_BYTES = 64 * 1024;
export const FIRST_CHECK_DELAY_MS = 60_000;
export const CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000;
export const SCRIPT_NAME = 'rinne-update.cmd';
export const LOG_NAME = 'update.log';

const INSTALLER_HOSTS = new Set(['modelscope.cn', 'www.modelscope.cn', 'github.com']);
const PAGE_PREFIXES = [
  'https://github.com/kaidongli30-cpu/',
  'https://modelscope.cn/',
  'https://www.modelscope.cn/',
];
const MAX_NOTE_LENGTH = 200;
const MAX_URL_LENGTH = 2048;
const VERSION_PATTERN = /^(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})\.(0|[1-9][0-9]{0,5})$/u;
const INSTALLER_FILE_PATTERN = /^[A-Za-z0-9._-]+-([0-9]+\.[0-9]+\.[0-9]+)-setup\.exe(?:\.part)?$/u;

export interface UpdateSource { host: string; url: string }
export interface UpdateFeed {
  version: string;
  releasePage: string;
  installer: { name: string; size: number; sha256: string; sources: UpdateSource[] };
  notes: { zh?: string; en?: string; ja?: string };
}

type JsonObject = Record<string, unknown>;

function record(value: unknown, what: string): JsonObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${what} must be an object`);
  return value as JsonObject;
}

function plainUrl(value: unknown, what: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_URL_LENGTH
      || /[\s\\\u0000-\u001f\u007f]/u.test(value)) throw new Error(`${what} must be a plain address`);
  return value;
}

function installerUrl(value: unknown, testMode: boolean): string {
  const text = plainUrl(value, 'installer source url');
  if (testMode) {
    assertTestUrl(text, 'installer source url');
    return text;
  }
  let url: URL;
  try { url = new URL(text); } catch { throw new Error('installer source url is not an address'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) {
    throw new Error('installer source url must be a plain https address');
  }
  if (!INSTALLER_HOSTS.has(url.host)) throw new Error('installer source url host is not allowed');
  return text;
}

function releasePage(value: unknown): string {
  const text = plainUrl(value, 'release_page');
  if (!PAGE_PREFIXES.some((prefix) => text.startsWith(prefix))) throw new Error('release_page is not an allowed page');
  try { new URL(text); } catch { throw new Error('release_page is not an address'); }
  return text;
}

function note(value: unknown, language: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new Error(`notes.${language} must be text`);
  const text = value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/gu, '').trim();
  if ([...text].length > MAX_NOTE_LENGTH) throw new Error(`notes.${language} is longer than ${MAX_NOTE_LENGTH} characters`);
  return text === '' ? undefined : text;
}

/**
 * Validate a release notice. Any problem throws an Error whose message names the rule and never repeats a value,
 * so the caller can log it as it is. In test mode installer addresses follow the loopback test rule instead of
 * the https and host list rules.
 */
export function parseUpdateFeed(value: unknown, testMode = false): UpdateFeed {
  const input = record(value, 'update feed');
  if (input.schema_version !== 1) throw new Error('schema_version must be 1');
  if (typeof input.version !== 'string' || !VERSION_PATTERN.test(input.version)) throw new Error('version must be x.y.z');
  const version = input.version;
  const installer = record(input.installer, 'installer');
  const { name, size, sha256 } = installer;
  if (typeof name !== 'string' || !/^[A-Za-z0-9._-]{1,120}$/u.test(name) || !name.endsWith(`-${version}-setup.exe`)) {
    throw new Error('installer.name must end with -<version>-setup.exe and use only letters, digits, dot, dash and underscore');
  }
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0) throw new Error('installer.size must be a positive integer');
  if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/iu.test(sha256)) throw new Error('installer.sha256 must be 64 hex characters');
  if (!Array.isArray(installer.sources) || installer.sources.length === 0 || installer.sources.length > 8) {
    throw new Error('installer.sources must list one to eight addresses');
  }
  const sources = installer.sources.map((entry): UpdateSource => {
    const source = record(entry, 'installer source');
    if (typeof source.host !== 'string' || source.host.trim() === '' || source.host.length > 64) {
      throw new Error('installer source host must be a short text');
    }
    return { host: source.host, url: installerUrl(source.url, testMode) };
  });
  const rawNotes = input.notes === undefined ? {} : record(input.notes, 'notes');
  const notes: UpdateFeed['notes'] = {};
  const zh = note(rawNotes.zh, 'zh');
  const en = note(rawNotes.en, 'en');
  const ja = note(rawNotes.ja, 'ja');
  if (zh !== undefined) notes.zh = zh;
  if (en !== undefined) notes.en = en;
  if (ja !== undefined) notes.ja = ja;
  return {
    version,
    releasePage: releasePage(input.release_page),
    installer: { name, size, sha256: sha256.toLowerCase(), sources },
    notes,
  };
}

/** x.y.z as numbers, or null. A trailing suffix (such as -beta) is ignored only when `lenient` is set. */
export function parseVersion(text: string, lenient = false): [number, number, number] | null {
  const match = (lenient ? /^([0-9]+)\.([0-9]+)\.([0-9]+)/u : /^([0-9]+)\.([0-9]+)\.([0-9]+)$/u).exec(text);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/** Positive when `a` is newer than `b`, negative when older, 0 when equal; null when either is not x.y.z. */
export function compareVersions(a: string, b: string): number | null {
  const left = parseVersion(a, true);
  const right = parseVersion(b, true);
  if (!left || !right) return null;
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
}

/** found, ready: the two questions; failed, mismatch, notstarted: the three ways an update can end without installing. */
export type DialogKind = 'found' | 'ready' | 'failed' | 'mismatch' | 'notstarted' | 'smart-app-control';
export interface DialogText { title: string; message: string; buttons: [string] | [string, string] }

/**
 * `language` is the dialog language; notes are used only in their own language. English notes are followed by a
 * space; Chinese and Japanese notes are not (they end with their own full stop).
 */
export function dialogText(
  kind: DialogKind,
  language: UiLanguage,
  values: { version: string; sizeMb: number; notes?: string },
): DialogText {
  if (kind === 'smart-app-control') return {
    title: { zh: '智能应用控制', en: 'Smart App Control', ja: 'スマート アプリ コントロール' }[language],
    message: smartAppControlNotice[language],
    buttons: [language === 'zh' ? '确定' : 'OK'],
  };
  const notes = values.notes ? (language === 'en' ? `${values.notes} ` : values.notes) : '';
  if (language === 'ja') {
    switch (kind) {
      case 'found': return {
        title: '凜祢の新しいバージョンがあります',
        message: `バージョン ${values.version} が公開されました。${notes}更新するには、まずインストーラー（約 ${values.sizeMb} MB）をダウンロードします。インストール後は凜祢が自動でもう一度開きます。会話、日記、記憶はそのまま残ります。`,
        buttons: ['あとで', '更新する'],
      };
      case 'ready': return {
        title: '新しいバージョンのダウンロードが終わりました',
        message: '今すぐ更新しますか？凜祢はいったん終了し、インストール後に自動でもう一度開きます。通常は1〜2分です。',
        buttons: ['あとで', '今すぐ更新'],
      };
      case 'failed': return {
        title: '更新をダウンロードできませんでした',
        message: 'ネットワークがつながっていないか、プロキシがオフになっているため、ダウンロードが終わりませんでした。ダウンロード済みの部分は残り、次回は続きからダウンロードします。ダウンロードページを開いて、自分でダウンロードすることもできます。',
        buttons: ['OK', 'ダウンロードページを開く'],
      };
      case 'mismatch': return {
        title: '今回の更新はインストールしませんでした',
        message: 'ダウンロードしたインストーラーが公開されたものと一致しなかったため、破棄しました。インストールはしていません。あとでもう一度試すか、ダウンロードページを開いて自分でダウンロードしてください。',
        buttons: ['OK', 'ダウンロードページを開く'],
      };
      case 'notstarted': return {
        title: '今回は更新できませんでした',
        message: 'インストーラーを起動できなかったため、今回は更新していません。凜祢はこのまま動きます。次回またお知らせします。ダウンロードページを開いて、自分でインストールすることもできます。',
        buttons: ['OK', 'ダウンロードページを開く'],
      };
      default: break;
    }
  }
  if (language === 'zh') {
    switch (kind) {
      case 'found': return {
        title: '凛祢有新版本',
        message: `${values.version} 版发布了。${notes}更新要先下载安装包（约 ${values.sizeMb} MB），装好后会自己重新打开，聊天、日记和记忆都不受影响。`,
        buttons: ['稍后', '更新'],
      };
      case 'ready': return {
        title: '新版本下载好了',
        message: '现在更新吗？凛祢会先退出，装好后自己重新打开，一般一两分钟。',
        buttons: ['稍后', '现在更新'],
      };
      case 'failed': return {
        title: '更新没下载下来',
        message: '网络不通或代理没开，这次没下载完。已经下好的部分会留着，下次接着下；也可以打开下载页自己下载。',
        buttons: ['知道了', '打开下载页'],
      };
      case 'mismatch': return {
        title: '这次更新没有安装',
        message: '下载的安装包和发布的不一致，已经丢掉了，没有安装。可以稍后再试，或者打开下载页自己下载。',
        buttons: ['知道了', '打开下载页'],
      };
      case 'notstarted': return {
        title: '这次没能更新',
        message: '安装程序没能启动，这次没有更新，凛祢照常运行。下次会再提醒；也可以打开下载页自己下载安装。',
        buttons: ['知道了', '打开下载页'],
      };
    }
  }
  switch (kind) {
    case 'found': return {
      title: 'Rinne has a new version',
      message: `Version ${values.version} is out. ${notes}The update downloads an installer first (about ${values.sizeMb} MB), then installs and reopens Rinne by itself. Your chats, diary and memories are not affected.`,
      buttons: ['Later', 'Update'],
    };
    case 'ready': return {
      title: 'The new version is downloaded',
      message: 'Update now? Rinne will close first, then reopen by itself after installing. This usually takes a minute or two.',
      buttons: ['Later', 'Update now'],
    };
    case 'failed': return {
      title: 'The update could not be downloaded',
      message: 'The network or proxy may be down, so the download did not finish. What was already downloaded is kept and will continue next time. You can also open the download page and download it yourself.',
      buttons: ['OK', 'Open download page'],
    };
    case 'mismatch': return {
      title: 'The update was not installed',
      message: 'The downloaded installer does not match the published one, so it was discarded and nothing was installed. You can try again later, or open the download page and download it yourself.',
      buttons: ['OK', 'Open download page'],
    };
    case 'notstarted': return {
      title: 'The update did not start',
      message: 'The installer could not be started, so nothing was updated and Rinne keeps running. You will be reminded next time, or you can open the download page and install it yourself.',
      buttons: ['OK', 'Open download page'],
    };
  }
}

const TRAY_TEXT = {
  zh: (percent: number) => `凛祢 - 更新下载中 ${percent}%`,
  en: (percent: number) => `Rinne - downloading update ${percent}%`,
  ja: (percent: number) => `凜祢 - 更新をダウンロード中 ${percent}%`,
};

type SpawnFunction = (command: string, args: string[], options: SpawnOptions) => ChildProcess;
type TimerFunction = (callback: () => unknown, delayMs: number) => () => void;

export interface ReleaseCheckOptions {
  /** True while the setup wizard or a repair is running: no check starts then. */
  isBusy?: () => boolean;
  /** Shows download progress in the tray icon's tooltip; null puts the usual text back. */
  setTrayTooltip?: (text: string | null) => void;
}

/** Everything outside this file that a check touches, so tests can replace it. */
export interface ReleaseCheckDeps {
  platform: string;
  isPackaged: boolean;
  version: string;
  languages: string[];
  /** The window language for dialogs; without it, the first system language decides. Downloads still go by `languages`. */
  uiLanguage?: () => UiLanguage;
  userDataDir: string;
  manifestPath: string;
  execPath: string;
  pid: number;
  argv: string[];
  env: Record<string, string | undefined>;
  systemRoot: string | undefined;
  feedTimeoutMs: number;
  now: () => Date;
  schedule: TimerFunction;
  installRoot: (userDataDir: string) => string | null;
  createRequest: (options: RequestFileOptions) => RequestFile;
  download: typeof downloadFile;
  /** The pause before a download that got nothing is tried once more; tests shorten it. */
  downloadRetryWaitMs?: number;
  fileMatches: typeof fileMatches;
  readSmartAppControl?: () => Promise<SmartAppControlState>;
  showMessage: (options: Electron.MessageBoxOptions) => Promise<number>;
  openExternal: (url: string) => Promise<void>;
  spawn: SpawnFunction;
  /** How long the helper may take to show that it runs; tests shorten it, the client uses the default. */
  helperLimits?: HelperLimits;
  quit: () => void;
}

function defaultDeps(): ReleaseCheckDeps {
  return {
    platform: process.platform,
    isPackaged: app.isPackaged,
    version: app.getVersion(),
    languages: [app.getLocale(), ...app.getPreferredSystemLanguages()],
    userDataDir: app.getPath('userData'),
    manifestPath: join(process.resourcesPath, 'rinne-runtime-manifest.json'),
    execPath: process.execPath,
    pid: process.pid,
    argv: process.argv,
    env: process.env,
    systemRoot: process.env.SystemRoot,
    feedTimeoutMs: FEED_TIMEOUT_MS,
    now: () => new Date(),
    schedule: (callback, delayMs) => {
      const timer = setTimeout(() => { void callback(); }, delayMs);
      timer.unref?.();
      return () => clearTimeout(timer);
    },
    installRoot: (userDataDir) => loadState(userDataDir)?.root ?? null,
    createRequest: createRequestFile,
    download: downloadFile,
    fileMatches,
    readSmartAppControl: readSmartAppControlState,
    showMessage: async (options) => (await dialog.showMessageBox(options)).response,
    openExternal: (url) => shell.openExternal(url),
    spawn: spawn as SpawnFunction,
    quit: () => app.quit(),
  };
}

const TEST_ANSWERS = new Set(['update', 'later', 'install', 'ok', 'page']);
/** Answers that press the second button of a dialog. */
const SECOND_BUTTON_ANSWERS = new Set(['update', 'install', 'page']);

interface UpdateTestOptions { feed: string; answers: string[]; delayMs?: number }

/**
 * RINNE_TEST_UPDATE_FEED switches the check to a loopback test feed; the other two switches only count with it.
 * Without it every RINNE_TEST_UPDATE_* value is ignored, so a stray variable cannot change a real client.
 */
export function readUpdateTestOptions(env: Record<string, string | undefined>): UpdateTestOptions | null {
  const feed = env.RINNE_TEST_UPDATE_FEED;
  if (feed === undefined) return null;
  assertTestUrl(feed, 'RINNE_TEST_UPDATE_FEED');
  const answers = (env.RINNE_TEST_UPDATE_ANSWERS ?? '').split(',').map((item) => item.trim()).filter(Boolean);
  if (answers.some((answer) => !TEST_ANSWERS.has(answer))) {
    throw new Error('RINNE_TEST_UPDATE_ANSWERS may only list update, later, install, ok and page');
  }
  const result: UpdateTestOptions = { feed, answers };
  const delay = env.RINNE_TEST_UPDATE_DELAY_MS;
  if (delay !== undefined) {
    const value = Number(delay);
    if (!/^[1-9][0-9]*$/u.test(delay) || !Number.isSafeInteger(value) || value > CHECK_INTERVAL_MS) {
      throw new Error(`RINNE_TEST_UPDATE_DELAY_MS must be an integer between 1 and ${CHECK_INTERVAL_MS} ms`);
    }
    result.delayMs = value;
  }
  return result;
}

/** Log text: no addresses (they can carry query strings) and plain ASCII only. */
export function safeLogText(text: string): string {
  return text.replace(/[a-z][a-z0-9+.-]*:\/\/\S*/giu, '<address>').replace(/[^\x20-\x7e]/gu, '?').slice(0, 200);
}

function hostOf(url: string): string {
  try { return new URL(url).hostname; } catch { return 'unknown'; }
}

function describe(error: unknown): string {
  const message = typeof error === 'object' && error !== null && 'message' in error
    ? String((error as { message: unknown }).message) : String(error);
  return safeLogText(message);
}

async function fetchFeedText(request: RequestFile, url: string, signal: AbortSignal, timeoutMs: number): Promise<string> {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), timeoutMs);
  try {
    const response = await request(url, { Accept: 'application/json' }, AbortSignal.any([signal, timeout.signal]));
    try {
      if (response.statusCode !== 200) throw new Error(`HTTP ${response.statusCode ?? 'unknown'}`);
      const declared = Number(response.headers['content-length']);
      if (Number.isFinite(declared) && declared > FEED_MAX_BYTES) throw new Error('the feed is larger than 64 KB');
      const chunks: Buffer[] = [];
      let total = 0;
      for await (const chunk of response) {
        const part = Buffer.from(chunk as Uint8Array);
        total += part.length;
        if (total > FEED_MAX_BYTES) throw new Error('the feed is larger than 64 KB');
        chunks.push(part);
      }
      return Buffer.concat(chunks).toString('utf8');
    } finally {
      response.destroy();
    }
  } catch (error) {
    if (timeout.signal.aborted && !signal.aborted) throw new Error('timed out');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export class ReleaseUpdater {
  private readonly stopController = new AbortController();
  private stopped = false;
  private cancelTimer: (() => void) | null = null;
  private readonly snoozed = new Set<string>();
  private readonly deps: ReleaseCheckDeps;
  private test: UpdateTestOptions | null = null;
  private sources: { host: string; url: string }[] = [];
  private root: string | null = null;
  private logQueue: Promise<void> = Promise.resolve();
  private firstDelayMs = FIRST_CHECK_DELAY_MS;
  private intervalMs = CHECK_INTERVAL_MS;

  constructor(private readonly options: ReleaseCheckOptions, deps: ReleaseCheckDeps) { this.deps = deps; }

  private get language(): UiLanguage {
    return this.deps.uiLanguage?.() ?? pickUiLanguage(this.deps.languages.slice(0, 1));
  }

  private get updatesDir(): string | null { return this.root === null ? null : join(this.root, 'updates'); }

  /** One line per event in <install root>\updates\update.log: time, running version, event, details. */
  private log(event: string, detail = ''): void {
    const line = `${this.deps.now().toISOString()} version=${safeLogText(this.deps.version)} ${event}${detail ? ` ${detail}` : ''}\r\n`;
    const dir = this.updatesDir;
    if (dir === null) return;
    this.logQueue = this.logQueue
      .then(async () => { await mkdir(dir, { recursive: true }); await appendFile(join(dir, LOG_NAME), line, 'utf8'); })
      .catch(() => undefined);
  }

  private async flushLog(): Promise<void> { await this.logQueue; }

  /** The install location the first setup saved; null while it is not known (or cannot be read). */
  private readRoot(): string | null {
    try { return this.deps.installRoot(this.deps.userDataDir); } catch { return null; }
  }

  private testNote(): string {
    const test = this.test;
    return `test feed active (RINNE_TEST_UPDATE_FEED${test?.answers.length ? ', RINNE_TEST_UPDATE_ANSWERS' : ''}${test?.delayMs !== undefined ? ', RINNE_TEST_UPDATE_DELAY_MS' : ''})`;
  }

  /** Returns false when no check should be scheduled at all. */
  start(): boolean {
    const { deps } = this;
    if (deps.platform !== 'win32' || !deps.isPackaged) return false;
    this.root = this.readRoot();
    try {
      this.test = readUpdateTestOptions(deps.env);
      if (this.test) {
        this.sources = [{ host: 'test', url: this.test.feed }];
        if (this.test.delayMs !== undefined) { this.firstDelayMs = this.test.delayMs; this.intervalMs = this.test.delayMs; }
        this.log('start', this.testNote());
      } else if (readTestOptions(deps.env).runtimeManifest !== undefined) {
        // A test runtime manifest never reaches the real addresses; only a test feed turns the check on.
        this.log('skip', 'test runtime manifest without a test update feed');
        return false;
      } else {
        const manifest = parseManifest(readFileSync(deps.manifestPath, 'utf8'));
        this.sources = orderedUpdateSources(manifest, deps.languages);
      }
    } catch (error) {
      this.log('skip', `could not set up the update check: ${describe(error)}`);
      return false;
    }
    if (this.sources.length === 0) {
      this.log('skip', 'no update address in the manifest');
      return false;
    }
    if (this.root === null) {
      // The first setup has not saved the install location yet, so there is nowhere to keep a log or an installer.
      // Look again soon, like while the setup runs; the first check happens once the location is known.
      this.schedule(this.firstDelayMs);
      return true;
    }
    this.log('start', `sources=${this.sources.map((source) => source.host).join(',')}`);
    this.schedule(this.firstDelayMs);
    return true;
  }

  /** Called while the install location was unknown at the start. True once it is known. */
  private findRoot(): boolean {
    this.root = this.readRoot();
    if (this.root === null) return false;
    if (this.test) this.log('start', this.testNote());
    this.log('start', `sources=${this.sources.map((source) => source.host).join(',')} (the install location became known after the start)`);
    return true;
  }

  stop(): void {
    this.stopped = true;
    this.cancelTimer?.();
    this.cancelTimer = null;
    this.stopController.abort();
  }

  private schedule(delayMs: number): void {
    if (this.stopped) return;
    this.cancelTimer?.();
    this.cancelTimer = this.deps.schedule(() => this.check(), delayMs);
  }

  /** One scheduled check. It never throws, and the next one is scheduled only when this one is over. */
  async check(): Promise<void> {
    if (this.stopped) return;
    if (this.options.isBusy?.()) {
      this.log('skip', 'the setup or a repair is running, will look again soon');
      this.schedule(this.firstDelayMs);
      await this.flushLog();
      return;
    }
    if (this.root === null && !this.findRoot()) {
      this.schedule(this.firstDelayMs);
      return;
    }
    try {
      await this.checkOnce();
    } catch (error) {
      this.log('error', describe(error));
    } finally {
      this.schedule(this.intervalMs);
      await this.flushLog();
    }
  }

  private async checkOnce(): Promise<void> {
    const dir = this.updatesDir!;
    await this.cleanup(dir);
    const feed = await this.fetchFeed();
    if (!feed || this.stopped) return;
    const order = compareVersions(feed.version, this.deps.version);
    if (order === null) { this.log('check', 'the running version is not x.y.z, nothing to compare'); return; }
    if (order <= 0) { this.log('check', `up to date (latest ${feed.version})`); return; }
    this.log('check', `newer version ${feed.version} is available`);
    if (this.snoozed.has(feed.version)) { this.log('check', `later was chosen for ${feed.version} in this run`); return; }

    const installer = join(dir, feed.installer.name);
    let downloaded = await this.deps.fileMatches(installer, feed.installer.size, feed.installer.sha256);
    if (!downloaded) {
      const pressed = await this.ask('found', feed);
      if (pressed === 0 || this.stopped) { this.snoozed.add(feed.version); this.log('dialog', `found: later (${feed.version})`); return; }
      if (await this.blockForSmartAppControl(feed, 'download') || this.stopped) return;
      this.log('dialog', `found: update (${feed.version})`);
      downloaded = await this.download(feed, installer);
      if (!downloaded) return;
    } else {
      this.log('download', 'already downloaded and verified, not downloading again');
    }
    const pressed = await this.ask('ready', feed);
    if (pressed === 0 || this.stopped) { this.snoozed.add(feed.version); this.log('dialog', `ready: later (${feed.version})`); return; }
    if (await this.blockForSmartAppControl(feed, 'install') || this.stopped) return;
    this.log('dialog', `ready: install now (${feed.version})`);
    await this.install(feed, installer, dir);
  }

  private async blockForSmartAppControl(feed: UpdateFeed, action: 'download' | 'install'): Promise<boolean> {
    const state = await this.deps.readSmartAppControl?.();
    if (state !== 1) return false;
    this.log('policy', 'Smart App Control state=' + state + '; blocked ' + action + ' (' + feed.version + ')');
    if (!this.stopped) await this.ask('smart-app-control', feed);
    return true;
  }

  /** The first source that answers with a valid notice wins. Anything wrong is a log line, never a dialog. */
  private async fetchFeed(): Promise<UpdateFeed | null> {
    const request = this.deps.createRequest(this.transportOptions());
    for (const source of this.sources) {
      if (this.stopped) return null;
      const host = hostOf(source.url);
      try {
        const text = await fetchFeedText(request, source.url, this.stopController.signal, this.deps.feedTimeoutMs);
        const feed = parseUpdateFeed(JSON.parse(text), this.test !== null);
        this.log('feed', `host=${host} result=valid version=${feed.version}`);
        return feed;
      } catch (error) {
        this.log('feed', `host=${host} result=${describe(error)}`);
      }
    }
    return null;
  }

  private transportOptions(): RequestFileOptions {
    return this.test ? { testMode: true } : { httpsOnly: true };
  }

  private async download(feed: UpdateFeed, destination: string): Promise<boolean> {
    const request = this.deps.createRequest(this.transportOptions());
    const sources = orderedSources(feed.installer.sources, this.deps.languages);
    let host = 'none';
    let shown = -1;
    let logged = 0;
    const tooltip = this.options.setTrayTooltip;
    this.log('download', `start ${feed.installer.name} size=${feed.installer.size} hosts=${sources.map((source) => hostOf(source.url)).join(',')}`);
    try {
      await this.deps.download({
        request: (url, headers, signal) => { host = hostOf(url); return request(url, headers, signal); },
        signal: this.stopController.signal,
        size: feed.installer.size,
        sha256: feed.installer.sha256,
        sources: sources.map((source) => ({ url: source.url })),
        destination,
        retryWaitMs: this.deps.downloadRetryWaitMs,
        onProgress: ({ done, total }) => {
          const percent = Math.min(100, Math.floor((done * 100) / total));
          if (percent !== shown) { shown = percent; tooltip?.(TRAY_TEXT[this.language](percent)); }
          if (percent >= logged + 25) { logged = percent - (percent % 25); this.log('download', `${percent}%`); }
        },
      });
    } catch (error) {
      if (this.stopped) { this.log('download', 'stopped because the client is closing; the partial file is kept'); return false; }
      const reason = describe(error);
      // downloadFile drops a file whose size or sha256 is wrong; what is left is a partial that resumes next time.
      const mismatch = /size or sha256 mismatch|larger than manifest/u.test(reason);
      this.log('download', `${mismatch ? 'mismatch' : 'failed'} host=${host} reason=${reason}`);
      this.options.setTrayTooltip?.(null);
      await this.ask(mismatch ? 'mismatch' : 'failed', feed, true);
      return false;
    }
    this.options.setTrayTooltip?.(null);
    this.log('download', `finished host=${host}`);
    return true;
  }

  /**
   * Returns the pressed button (0 = first). With a test feed the scripted answers replace the real dialog.
   * The failure dialogs offer the download page as their second button.
   */
  private async ask(kind: DialogKind, feed: UpdateFeed, openPageOnSecond = false): Promise<number> {
    const language = this.language;
    const text = dialogText(kind, language, {
      version: feed.version,
      sizeMb: Math.round(feed.installer.size / (1024 * 1024)),
      notes: feed.notes[language],
    });
    let pressed: number;
    if (this.test) {
      const answer = this.test.answers.shift();
      pressed = text.buttons.length === 2 && answer !== undefined && SECOND_BUTTON_ANSWERS.has(answer) ? 1 : 0;
      this.log('dialog', `${kind}: test answer ${answer ?? 'none (first button)'}`);
    } else {
      pressed = await this.deps.showMessage({
        type: kind === 'found' || kind === 'ready' ? 'question' : 'warning',
        title: text.title,
        message: text.message,
        buttons: text.buttons,
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
    }
    if (openPageOnSecond && pressed === 1) {
      if (this.test) this.log('dialog', 'download page requested (not opened in a test run)');
      else await this.deps.openExternal(feed.releasePage).catch(() => this.log('dialog', 'could not open the download page'));
    }
    return pressed;
  }

  private async install(feed: UpdateFeed, installer: string, dir: string): Promise<void> {
    const { deps } = this;
    const script = join(dir, SCRIPT_NAME);
    await writeFile(script, buildUpdateScript(), 'ascii');
    const port = this.test ? deps.argv.map((arg) => /^--remote-debugging-port=([0-9]{1,5})$/u.exec(arg)).find(Boolean) : undefined;
    const env: Record<string, string | undefined> = {
      ...deps.env,
      RINNE_UPDATE_PID: String(deps.pid),
      RINNE_UPDATE_INSTALLER: installer,
      RINNE_UPDATE_EXE: deps.execPath,
      RINNE_UPDATE_APPDIR: dirname(deps.execPath),
      RINNE_UPDATE_LOG: join(dir, LOG_NAME),
      RINNE_UPDATE_VERSION: feed.version,
      RINNE_UPDATE_ARGS: port ? `--remote-debugging-port=${port[1]}` : '',
    };
    this.log('install', `starting the helper for ${feed.version}`);
    await this.flushLog();
    // The client closes only when the helper has shown that it runs. The log is flushed first because the proof is
    // read from it: only lines written after this point count.
    const proof = await startHelper(
      { spawn: deps.spawn, systemRoot: deps.systemRoot, limits: deps.helperLimits },
      { script, logPath: join(dir, LOG_NAME), cancelPath: join(dir, CANCEL_NAME), version: feed.version, env },
    );
    if (!proof.ok) {
      this.log('install', `the helper did not start: ${describe(proof.reason)}; will ask again next time`);
      await this.ask('notstarted', feed, true);
      return;
    }
    this.log('install', `helper started, closing the client (launcher exited after ${proof.exitMs} ms; helper lines after ${proof.startedMs} and ${proof.watchingMs} ms)`);
    await this.flushLog();
    deps.quit();
  }

  /** Installers of this version or older, left in updates\ by earlier updates, the finished helper script and a stand-down file. */
  private async cleanup(dir: string): Promise<void> {
    let names: string[];
    try { names = await readdir(dir); } catch { return; }
    for (const name of names) {
      const match = INSTALLER_FILE_PATTERN.exec(name);
      const old = match !== null && (compareVersions(match[1], this.deps.version) ?? 1) <= 0;
      if (!old && name !== SCRIPT_NAME && name !== CANCEL_NAME) continue;
      const what = old ? 'an old installer' : name === SCRIPT_NAME ? 'the helper script' : 'the stand-down marker';
      try {
        await rm(join(dir, name), { force: true });
        this.log('cleanup', old ? `removed the installer of version ${match![1]}` : name === SCRIPT_NAME ? 'removed the finished helper script' : 'removed the stand-down marker');
      } catch (error) {
        this.log('cleanup', `could not remove ${what}: ${describe(error)}`);
      }
    }
  }
}

/**
 * Start the periodic check; returns the function that stops it. Only an installed Windows build checks:
 * not when there are no update addresses, no install root, or while the setup or a repair is running.
 * `overrides` exists for tests.
 */
export function startReleaseChecks(
  options: ReleaseCheckOptions = {},
  overrides: Partial<ReleaseCheckDeps> = {},
): () => void {
  try {
    const updater = new ReleaseUpdater(options, { ...defaultDeps(), ...overrides });
    return updater.start() ? () => updater.stop() : () => undefined;
  } catch {
    // The update check must never get in the way of starting Rinne.
    return () => undefined;
  }
}
