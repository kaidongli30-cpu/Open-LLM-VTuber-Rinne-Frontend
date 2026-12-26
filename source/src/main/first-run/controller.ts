import { app, dialog, ipcMain, type BrowserWindow } from 'electron';
import { existsSync, readFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { parse } from 'yaml';
import type { FirstRunDiary, FirstRunLegacy, FirstRunState } from '../../shared/first-run';
import * as legacy from './legacy';
import { parseManifest, orderedSources, type RuntimePiece } from './manifest';
import { readTestOptions, validateTestManifestSources } from './test-options';
import { downloadAny, type RequestFile } from './downloader';
import { createRequestFile } from './transport';
import { KeyStore, loadState, writeJson } from './storage';
import { generateLaunchConfig } from './launch-file';
import { readLaunchConfig } from '../launcher/launch-config';
import { ensureRuntimeLibraries } from '../launcher/runtime-libs';
import { describeFailure } from './failure';
import { selectDefaultRoot, listDrives, inspectLocation, ensureOwnedDirectory, cleanupOwnedPaths, removeOwnedPath, LocationSpaceError, type Ownership } from './location';
import { pieceSpace, remainingSpaceNeed, type PendingSpace } from './space';
import * as installer from './installer';
import * as move from './move';
import { quitListenRecorder } from './listen-recorder';
import { currentUiLanguage } from '../ui-language';
import { withReplyLanguageTemplate } from './reply-language';

const gib = (value: number): string => `${(value / 1024 ** 3).toFixed(2)} GiB`;
const samePath = (a: string, b: string): boolean => resolve(a).toLowerCase() === resolve(b).toLowerCase();
/** Reading an old folder on a slow drive is stopped after this long. */
const INSPECT_TIMEOUT_MS = 5 * 60 * 1000;

export class FirstRunController {
  active = true;
  private state: FirstRunState = { revision: 0, phase: 'preparing', root: '', existingConfig: false, initStarted: false, key: { filled: false }, model: null, progress: { done: 0, total: 0, speed: 0, eta: null }, item: null, activity: null, background: null, repairing: false, error: null, legacy: null, diary: null, importRequested: false, move: null };
  private ownership: Ownership = { root: '', createdPaths: [] };
  /** Settings asked to replace this installation's data with an older one's. */
  private legacyReplacing = false;
  /** The older-version step was answered; kept in the state file. */
  private legacySettled = false;
  private legacyBusy = false;
  private legacyTask: Promise<unknown> = Promise.resolve();
  private legacyChild: ChildProcess | null = null;
  private abandonCheck: (() => void) | null = null;
  /** A typed key that could not be written into the settings is not thrown away. */
  private keepStoredKey = false;
  /** What the settings held when a typed key could not be written into them. */
  private keyAtFailedSave: string | null = null;
  private abort = new AbortController();
  /** A move was part of this start: Rinne opens the chat by herself once she is awake, as after an update. */
  private wakeAfterMove = false;
  /** Set while the installation is being copied to another folder (MON-283). */
  private moveAbort: AbortController | null = null;
  private job: Promise<void> | null = null;
  private changingLocation = false;
  private meeting = false;
  private backgroundOnly = false;
  private repairRequested = false;
  private initChild: ReturnType<typeof spawn> | null = null;
  private keys: KeyStore;
  private options: ReturnType<typeof readTestOptions>;
  private manifest: ReturnType<typeof parseManifest>;
  private installed: Record<string, boolean> = {};
  private readonly repairAttempts = new Map<string, number>();
  private readonly startedAt = Date.now();
  private readonly source: string;
  private readonly sevenZip: string;
  /** The Microsoft C++ runtime files that come with the client. */
  private readonly runtimeLibraries: string;
  private readonly request: RequestFile;
  constructor(private readonly userData: string, private readonly window: () => BrowserWindow | null,
    private readonly wake: (config: string, ready: () => void, missing: (piece: string) => void,
      diary: (waiting: FirstRunDiary | null) => void) => void,
    private readonly meet: () => void, private readonly prepareMeet: () => Promise<void>,
    private readonly showDiary: () => boolean = () => false,
    private readonly restartForImport: (root: string) => void = () => { throw new Error('import unavailable'); }) {
    this.keys = new KeyStore(userData);
    this.options = readTestOptions(process.env, (line) => this.log(line));
    this.manifest = parseManifest(readFileSync(this.options.runtimeManifest ?? (app.isPackaged ? join(process.resourcesPath, 'rinne-runtime-manifest.json') : join(app.getAppPath(), 'resources', 'rinne-runtime-manifest.json')), 'utf8'));
    validateTestManifestSources(this.manifest, this.options);
    this.request = createRequestFile({ testMode: this.options.runtimeManifest !== undefined });
    this.source = this.options.appSource ?? join(process.resourcesPath, 'rinne-app');
    this.sevenZip = app.isPackaged ? join(process.resourcesPath, '7zip', '7z.exe') : join(app.getAppPath(), 'resources', '7zip', '7z.exe');
    this.runtimeLibraries = app.isPackaged ? join(process.resourcesPath, 'vc-runtime') : join(app.getAppPath(), 'resources', 'vc-runtime');
    try { this.state.model = parse(readFileSync(join(this.source, 'conf.yaml'), 'utf8'))?.character_config?.agent_config?.llm_configs?.deepseek_llm?.model ?? null; } catch { /* 4c supplies the public program. */ }
    this.registerIpc();
  }
  private log(line: string): void {
    mkdirSync(join(this.userData, 'logs'), { recursive: true });
    appendFileSync(join(this.userData, 'logs', 'first-run.log'), `${new Date().toISOString()} ${line}\n`);
  }
  /** 陪听's recording helper gets out of the way of anything that replaces or moves what it runs from. */
  private quitRecorder(root: string): Promise<void> {
    return quitListenRecorder(root, (line) => this.log(line));
  }
  private update(patch: Partial<FirstRunState>): void {
    // Every change of the settings file in use comes with existingConfig, so the values shown follow it.
    if (patch.existingConfig !== undefined) patch = { ...patch, shown: this.shownSettings(patch.root ?? this.ownership.root, patch.existingConfig) };
    this.state ={ ...this.state, ...patch, importRequested: this.legacyReplacing, revision: this.state.revision + 1 };
    const win = this.window();
    if (win && !win.isDestroyed()) win.webContents.send('rinne-first-run:state', this.state);
  }
  private persist = (): void => writeJson(join(this.userData, 'rinne-first-run.json'), {
    root: this.ownership.root, createdPaths: this.ownership.createdPaths, pieces: this.installed, progress: this.state.progress,
    startedAt: this.startedAt, completedAt: this.state.phase === 'ready' ? Date.now() : undefined, initStarted: this.state.initStarted,
    legacySettled: this.legacySettled,
    updatePending: this.state.updating || undefined,
  });
  static ownsLaunch(userData: string, launch: string): boolean {
    const state = loadState(userData);
    if (!state) return false;
    try { return resolve(readLaunchConfig(launch).backend.env.RINNE_DATA_ROOT ?? '') === resolve(state.root, 'data'); } catch { return false; }
  }
  async needsRepair(): Promise<boolean> {
    const previous = loadState(this.userData);
    if (!previous) return false;
    if (previous.updatePending === true || !this.appCurrent(previous.root)) return true;
    for (const piece of this.manifest.pieces.filter((p) => p.stage === 'first')) {
      if (!(await this.pieceReady(previous.root, piece))) return true;
    }
    return false;
  }
  private async pieceReady(root: string, piece: RuntimePiece): Promise<boolean> {
    if (!(await installer.markerMatches(root, piece, this.manifest.runtime_release))) return false;
    return this.pieceFiles(root, piece);
  }
  private pieceFiles(root: string, piece: RuntimePiece): boolean {
    const required = piece.kind === 'files' ? piece.files.map((file) => file.path!) : [piece.ready_file ?? (piece.id === 'python' ? 'python.exe' : 'runtime/python.exe')];
    return required.every((file) => existsSync(join(root, 'runtime', piece.target, file)));
  }
  /**
   * An update rather than a repair of lost files: the program here reads as another version, and
   * every part needed to start still has its files, whichever version they are from.
   */
  private isUpdate(root: string): boolean {
    const version = (folder: string): unknown => {
      try { return JSON.parse(readFileSync(join(folder, 'rinne-app.json'), 'utf8')).version; } catch { return undefined; }
    };
    const installed = version(join(root, 'runtime', 'app'));
    return typeof installed === 'string' && installed !== version(this.source)
      && this.manifest.pieces.filter((p) => p.stage === 'first')
        .every((p) => existsSync(join(root, 'runtime', p.target, installer.PIECE_MARKER)) && this.pieceFiles(root, p));
  }
  private appCurrent(root: string): boolean {
    try {
      const sourceVersion = JSON.parse(readFileSync(join(this.source, 'rinne-app.json'), 'utf8')).version;
      return sourceVersion === JSON.parse(readFileSync(join(root, 'runtime', 'app', 'rinne-app.json'), 'utf8')).version;
    } catch { return false; }
  }
  private async bytesAt(folder: string): Promise<number> {
    // A folder that cannot be measured counts as empty, which only makes the requirement larger.
    try { return (await installer.countTree(folder)).bytes; } catch { return 0; }
  }
  /**
   * Free space needed to finish what is still missing in a location this installation already uses.
   * An import asked for in Settings does not wait for the background downloads, which can run later;
   * the importer checks the space for its own copy.
   */
  private async spaceStillNeeded(root: string, importing = false): Promise<number> {
    const pending: PendingSpace[] = [];
    let present = 0;
    if (!this.backgroundOnly && !this.appCurrent(root)) {
      pending.push({ installed: await this.bytesAt(this.source), temporary: 0 });
      present += await this.bytesAt(join(root, 'runtime', 'app.partial'));
    }
    for (const piece of this.manifest.pieces) {
      if (this.backgroundOnly && piece.stage !== 'background') continue;
      if (importing && piece.stage === 'background') continue;
      if (await this.pieceReady(root, piece)) continue;
      pending.push(pieceSpace(piece));
      present += await this.bytesAt(join(root, 'downloads', piece.id));
      present += await this.bytesAt(join(root, 'runtime', `${piece.target}.partial`));
      if (piece.id === 'asr') present += await this.bytesAt(join(root, 'runtime', 'asr-tar.partial'));
    }
    const need = remainingSpaceNeed(pending, present);
    if (need) this.log(`continuing at the same location: ${pending.length} item(s) left, ${gib(present)} already written, ${gib(need)} free space needed`);
    return need;
  }
  async startBackground(): Promise<void> {
    this.active = false; this.backgroundOnly = true;
    await this.start();
  }
  async start(repairing = false): Promise<void> {
    this.repairRequested = repairing;
    try {
      // A move to another folder comes first: nothing runs, downloads or asks questions while it goes on.
      if (!this.backgroundOnly && await this.handleMove()) return;
      await this.begin(repairing);
    } catch (error) { this.fail(error, 'location'); }
  }
  /**
   * What a start does with a move note (MON-283).  True: a move that did not work out is on screen, and the
   * page waits for "continue".
   */
  private async handleMove(): Promise<boolean> {
    const previous = loadState(this.userData);
    const log = (line: string): void => this.log(line);
    const recovery = await move.recoverMove(this.userData, previous, { log,
      onFinishing: (note) => this.update({ phase: 'preparing', root: note.to, move: { step: 'finishing', from: note.from, to: note.to, copied: null, canCancel: false } }) });
    if (recovery.kind === 'none') return false;
    const { note } = recovery;
    const shown = { from: note.from, to: note.to, copied: null, canCancel: false } as const;
    if (recovery.kind === 'finished') {
      this.update({ move: { ...shown, step: 'done', keptAt: recovery.keptAt } });
      this.wakeAfterMove = true;
      return false;
    }
    if (recovery.kind === 'rolled-back') {
      this.update({ phase: 'preparing', root: note.from, move: { ...shown, step: 'failed', reason: 'interrupted' } });
      return true;
    }
    this.moveAbort = new AbortController();
    const running = { ...shown, canCancel: true };
    this.update({ phase: 'preparing', root: note.from, move: { ...running, step: 'checking' } });
    let lastShown = 0;
    await this.quitRecorder(note.from);
    const result = await move.runMove({ userData: this.userData, from: note.from, to: note.to, previous: previous!,
      signal: this.moveAbort.signal, log, commit: (next) => writeJson(join(this.userData, 'rinne-first-run.json'), next),
      onStage: (step) => this.update({ move: { ...running, step, canCancel: step !== 'finishing' } }),
      onProgress: (done, total) => {
        // Bytes arrive by the megabyte: the page is told a few times a second.
        const now = Date.now();
        if (done < total && now - lastShown < 250) return;
        lastShown = now;
        this.update({ move: { ...running, step: 'copying', copied: { done, total } } });
      } });
    this.moveAbort = null;
    if (result.ok) {
      this.update({ move: { ...shown, step: 'done', keptAt: result.keptAt } });
      this.wakeAfterMove = true;
      return false;
    }
    // Giving it up is not a failure: the old place carries on as if nothing had been asked.
    const stopped = result as Extract<move.MoveResult, { ok: false }>;
    if (stopped.cancelled) { this.update({ move: null }); this.wakeAfterMove = true; return false; }
    this.update({ move: { ...shown, step: 'failed', reason: stopped.reason, need: stopped.need, free: stopped.free } });
    return true;
  }
  private async begin(repairing: boolean): Promise<void> {
    const previous = loadState(this.userData);
    const root = previous?.root ?? selectDefaultRoot(this.options.defaultRoot ? [] : await listDrives(), this.options.defaultRoot);
    const request = legacy.readImportRequest(this.userData);
    const importing = !this.backgroundOnly && previous !== null && request !== null && samePath(request.root, root);
    // Said before the check can fail: the location stays, and giving up is offered.
    if (importing) { this.legacyReplacing = true; this.update({ root }); }
    // An import left running by a client that was killed is stopped before anything else.
    if (previous) await legacy.cleanupImport(root, (line) => this.log(line));
    const info = await inspectLocation(root, { resume: Boolean(previous), needBytes: previous ? (checked) => this.spaceStillNeeded(checked, importing) : undefined });
    const sameRoot = previous && samePath(previous.root, info.root);
    this.ownership = { root: info.root, createdPaths: sameRoot ? previous.createdPaths : [] };
    this.installed = sameRoot ? previous.pieces : {};
    if (sameRoot && previous.legacySettled === true) this.legacySettled = true;
    this.readImportRequest(info.root, info.existingConfig);
    // The setup got as far as starting the settings once, but their file is gone and no key is waiting to be
    // used: the data folder was deleted, as before a reinstall. The mark no longer matches anything, and
    // keeping it would lock the key box. A key that is still stored means a setup cut short, which carries on.
    const staleInit = previous?.initStarted === true && !info.existingConfig && !this.keys.summary().filled && !this.legacyReplacing;
    if (staleInit) this.log('the settings file is gone and no key is waiting: the setup asks for the key again');
    this.update({ root: info.root, existingConfig: info.existingConfig, initStarted: previous?.initStarted === true && !staleInit, repairing, updating: Boolean(sameRoot && previous.updatePending === true) || (repairing && info.existingConfig && this.isUpdate(info.root)), progress: previous?.progress ?? this.state.progress, key: this.keySummary(info.root, info.existingConfig) });
    this.persist(); this.run();
  }
  /** Read only. What is missing counts as the backend's default; search counts under its current and its old name. */
  private shownSettings(root: string, existingConfig: boolean): FirstRunState['shown'] {
    try {
      const file = existingConfig ? join(root, 'data', 'conf.yaml') : join(this.source, 'conf.yaml');
      const agent = parse(readFileSync(file, 'utf8'))?.character_config?.agent_config?.agent_settings?.basic_memory_agent;
      if (!agent) return undefined;
      const servers: unknown = agent.mcp_enabled_servers;
      const line: unknown = agent.usage_today?.cny_reminder_line;
      return {
        useMcpp: agent.use_mcpp === true,
        webSearch: Array.isArray(servers) && servers.some((name) => name === 'deepseek-search' || name === 'ddg-search'),
        cnyLine: typeof line === 'number' && line > 0 ? line : null,
      };
    } catch { return undefined; }
  }
  private keySummary(root: string, existingConfig: boolean): FirstRunState['key'] {
    if (!existingConfig) return this.keys.summary();
    return { filled: Boolean(this.settingsKey(root)?.trim()) };
  }
  /** The DeepSeek key written in the settings; null when they cannot be read. */
  private settingsKey(root: string): string | null {
    try {
      const config = parse(readFileSync(join(root, 'data', 'conf.yaml'), 'utf8'));
      const key = config?.character_config?.agent_config?.llm_configs?.deepseek_llm?.llm_api_key;
      return typeof key === 'string' ? key : '';
    } catch {
      return null;
    }
  }
  /** A key is in the settings: the stored copy goes, and so does the request to type it again. */
  private keyIsSaved(): void {
    this.keys.clear();
    this.keepStoredKey = false;
    if (this.state.keyNotSaved) this.update({ keyNotSaved: false });
  }
  backendReady(): void {
    this.repairAttempts.clear();
  }
  private fail(error: unknown, kind: 'location' | 'download' | 'operation' = 'download'): void {
    // Background downloads show nothing on screen, so the log is where their reason can be found.
    if (error instanceof LocationSpaceError) {
      this.log(`not enough free space${this.backgroundOnly ? ' for the background downloads' : ''}: ${gib(error.need)} needed, ${gib(error.free)} free`);
      this.update({ phase: 'error', error: { kind: 'space', need: error.need, free: error.free } }); return;
    }
    // Never return raw init/net output or authentication details to renderer/logs.
    const original = error instanceof installer.SevenZipError ? error.message.slice(-240)
      : error instanceof Error && !/key|token|secret|bearer|sk-/i.test(error.message) ? error.message.slice(0, 240) : 'operation failed';
    const background = this.state.phase === 'ready' || this.state.phase === 'launching' || this.backgroundOnly;
    // The screen gets a short code that the page words in plain language; the log keeps what really happened.
    const shown = describeFailure(error, kind);
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    this.log(`${background ? 'background downloads stopped' : shown.reason === 'network' || shown.reason === 'file_in_use' ? 'download stopped' : 'setup stopped'}: ${original}${code ? ` (${code})` : ''} -> ${shown.reason}`);
    const failure = { kind, reason: shown.reason, ...(shown.file ? { file: shown.file } : {}) };
    if (background) this.update({ error: failure });
    else this.update({ phase: 'error', error: failure });
  }
  private run(): void {
    // Without a checked location (the check failed) there is nowhere to install to.
    if (this.job || !this.ownership.root) return;
    this.abort = new AbortController();
    this.job = this.prepare().catch((error) => { if (!this.abort.signal.aborted) this.fail(error); }).finally(() => {
      this.job = null;
      if (!this.changingLocation && !this.abort.signal.aborted && this.state.phase === 'awaiting-key' && this.keys.summary().filled) this.run();
    });
  }
  private async prepare(): Promise<void> {
    const root = this.ownership.root;
    const signal = this.abort.signal;
    await ensureOwnedDirectory(this.ownership, root, this.persist);
    await ensureOwnedDirectory(this.ownership, join(root, 'downloads'), this.persist, 'tree');
    if (this.backgroundOnly) {
      for (const piece of this.manifest.pieces.filter((p) => p.stage === 'background')) await this.installPiece(piece);
      return;
    }
    this.update({ phase: 'preparing', error: null, diary: null });
    this.update({ item: 'app', activity: 'copying' });
    await installer.installApp({ root, source: this.source, ownership: this.ownership, persist: this.persist, signal,
      beforeReplace: () => this.quitRecorder(root) });
    for (const piece of this.manifest.pieces.filter((p) => p.stage === 'first')) await this.installPiece(piece);
    this.addRuntimeLibraries();
    const firstBytes = this.manifest.pieces.filter((p) => p.stage === 'first')
      .reduce((sum, piece) => sum + piece.files.reduce((n, file) => n + file.size, 0), 0);
    this.update({ progress: { done: firstBytes, total: firstBytes, speed: 0, eta: 0 }, extractionPercent: null });
    if (this.asksAboutOldVersion()) { await this.enterLegacy(); return; }
    if (!this.state.existingConfig && !this.keys.summary().filled) { this.update({ phase: 'awaiting-key', activity: null }); return; }
    this.update({ phase: 'initializing', initStarted: true, activity: null, item: null });
    this.persist();
    await this.initialize();
    signal.throwIfAborted();
    const launch = join(this.userData, 'rinne-launch.json');
    writeJson(launch, generateLaunchConfig(root, this.options.runtimeManifest ? { backendPort: 23451, voicePort: 23452 } : {}));
    this.update({ phase: 'launching' });
    this.wake(launch, () => {
      if (this.state.phase !== 'launching') return;
      this.backendReady();
      this.update({ phase: 'ready', repairing: false, diary: null });
      this.persist();
      if (this.state.updating || this.wakeAfterMove) { this.wakeAfterMove = false; void this.finishMeeting(); }
    }, (piece) => { void this.repair(piece); }, (waiting) => {
      if (JSON.stringify(waiting) !== JSON.stringify(this.state.diary)) this.update({ diary: waiting });
    });
    for (const piece of this.manifest.pieces.filter((p) => p.stage === 'background')) await this.installPiece(piece);
  }
  /**
   * Puts the Microsoft C++ runtime files that are missing beside each bundled python.exe. A file that cannot be
   * copied is logged and does not stop the setup: the computer's own runtime may be recent enough, and the
   * launcher says so in plain words if it is not.
   */
  private addRuntimeLibraries(): void {
    const { backend, voice } = generateLaunchConfig(this.ownership.root);
    ensureRuntimeLibraries(this.runtimeLibraries, [backend.executable, voice.executable], (line) => this.log(line));
  }
  private readImportRequest(root: string, existingConfig: boolean): void {
    const request = legacy.readImportRequest(this.userData);
    if (!request || !samePath(request.root, root)) { this.legacyReplacing = false; return; }
    if (request.movedTo && existsSync(request.movedTo)) {
      // The importer writes conf.yaml last: with it in place the import had finished.
      if (existingConfig) {
        legacy.clearImportRequest(this.userData);
        this.legacyReplacing = false;
        this.legacySettled = true;
        return;
      }
    } else if (request.movedTo) legacy.writeImportRequest(this.userData, { root: request.root, movedTo: null });
    this.legacyReplacing = true;
    // The first start answered the question once; Settings asks it again.
    this.legacySettled = false;
  }
  /** Asked once on a new installation or update, and on request from Settings. */
  private asksAboutOldVersion(): boolean {
    if (this.legacySettled) return false;
    return this.legacyReplacing || this.state.updating === true || (!this.state.existingConfig && !this.state.initStarted && !this.state.repairing);
  }
  private updateLegacy(patch: Partial<FirstRunLegacy>): void {
    if (this.state.legacy) this.update({ legacy: { ...this.state.legacy, ...patch } });
  }
  private async enterLegacy(): Promise<void> {
    if (this.state.legacy) { this.update({ phase: 'legacy', activity: null, item: null }); return; }
    const updatePrompt = this.state.updating === true && !this.legacyReplacing;
    const folder = updatePrompt ? null : legacy.rememberedFolder(this.userData);
    this.update({ phase: 'legacy', activity: null, item: null,
      legacy: { replacing: this.legacyReplacing, updatePrompt, step: 'choose', folder, summary: null, copied: null, error: null } });
    if (folder) await this.checkLegacy(folder);
  }
  /** The keys already filled in here travel along when the data is replaced. */
  private currentConfig(): string | undefined {
    if (!this.legacyReplacing) return undefined;
    const movedTo = legacy.readImportRequest(this.userData)?.movedTo;
    const file = join(movedTo ?? join(this.ownership.root, 'data'), 'conf.yaml');
    return existsSync(file) ? file : undefined;
  }
  /** The DeepSeek key in the settings being replaced, with `${NAME}` references filled in. */
  private configuredKey(): string {
    const file = this.currentConfig();
    if (!file) return '';
    try {
      const value = parse(readFileSync(file, 'utf8'))?.character_config?.agent_config?.llm_configs?.deepseek_llm?.llm_api_key;
      return typeof value === 'string' ? value.replace(/\$\{(\w+)\}/g, (_, name: string) => process.env[name] ?? '').trim() : '';
    } catch { return ''; }
  }
  private async checkLegacy(folder: string): Promise<void> {
    this.updateLegacy({ step: 'checking', folder, summary: null, copied: null, error: null, keptAt: null });
    let child: ChildProcess | null = null;
    // A drive that stopped answering can keep the process alive, so giving up does not wait for it.
    const givenUp = new Promise<null>((done) => { this.abandonCheck = () => done(null); });
    const result = await Promise.race([givenUp, legacy.runImporter({ root: this.ownership.root, command: 'inspect', source: folder,
      currentConfig: this.currentConfig(), timeoutMs: INSPECT_TIMEOUT_MS,
      onChild: (next) => {
        if (next) { child = next; this.legacyChild = next; } else if (this.legacyChild === child) this.legacyChild = null;
      },
      log: (line) => this.log(line) })]);
    this.abandonCheck = null;
    if (!result || this.abort.signal.aborted) return;
    if (result.ok) this.updateLegacy({ step: 'found', summary: legacy.toSummary(result.event) });
    else this.updateLegacy({ step: 'choose', error: legacy.toLegacyError(result.reason) });
  }
  private stopCheck(): void {
    this.legacyChild?.kill();
    this.abandonCheck?.();
    this.updateLegacy({ step: 'choose', summary: null, error: null });
  }
  private canImport(): boolean {
    const current = this.state.legacy;
    return current?.step === 'found' && current.summary !== null && !current.summary.oldBackendRunning
      && (current.summary.deepseekKey !== 'required' || this.keys.summary().filled);
  }
  private async importLegacy(recentOnly: boolean): Promise<void> {
    const root = this.ownership.root;
    const { folder, summary } = this.state.legacy!;
    let movedTo = this.legacyReplacing ? legacy.readImportRequest(this.userData)?.movedTo ?? null : null;
    const moveFirst = this.legacyReplacing && !movedTo && existsSync(join(root, 'data'));
    const nothingCopied = { done: 0, total: summary!.totalBytes };
    // The recording helper works inside the data folder.
    if (moveFirst) await this.quitRecorder(root);
    // Without byte counts the screen says that the current data is being moved aside.
    this.updateLegacy({ step: 'copying', copied: moveFirst ? null : nothingCopied, error: null, keptAt: null });
    if (moveFirst) {
      movedTo = legacy.asideName(root);
      // Recorded before the move, so a start after a power cut still knows where the data is.
      legacy.writeImportRequest(this.userData, { root, movedTo });
      try { await legacy.moveDataAside(root, movedTo, this.abort.signal); }
      catch (error) {
        legacy.writeImportRequest(this.userData, { root, movedTo: null });
        this.log(`could not move the current data aside: ${(error as NodeJS.ErrnoException).code ?? 'stopped'}`);
        this.updateLegacy({ step: 'found', copied: null, error: 'data_busy' });
        return;
      }
      this.updateLegacy({ copied: nothingCopied });
    }
    // Whatever goes wrong from here, the data that was moved aside is put back first.
    let result: legacy.ImporterResult;
    try {
      result = await legacy.runImporter({ root, command: 'import', source: folder!, recentOnly,
        currentConfig: this.currentConfig(), key: this.keys.read(),
        onProgress: (done, total) => this.updateLegacy({ copied: { done, total } }),
        onChild: (child) => { this.legacyChild = child; }, log: (line) => this.log(line) });
    } catch (error) {
      this.log(`old version import stopped: ${(error as Error).name}`);
      result = { ok: false, reason: 'unknown' };
    }
    if (this.abort.signal.aborted) return; // Quitting: the next start picks this up.
    if (!result.ok) {
      await legacy.cleanupImport(root, (line) => this.log(line));
      const back = !movedTo || await this.putDataBack(root, movedTo);
      this.updateLegacy({ step: 'found', copied: null,
        error: back ? legacy.toLegacyError(result.reason) : 'restore_failed', keptAt: back ? null : movedTo });
      return;
    }
    if (this.legacyReplacing) legacy.clearImportRequest(this.userData);
    this.legacyReplacing = false;
    this.legacySettled = true;
    this.update({ phase: 'preparing', existingConfig: true, key: this.keySummary(root, true),
      legacy: { ...this.state.legacy!, step: 'done', copied: null } });
    this.run();
  }
  /** Move the data that was set aside back into place; false leaves it where it is. */
  private async putDataBack(root: string, movedTo: string): Promise<boolean> {
    try {
      await legacy.restoreData(root, movedTo);
      legacy.writeImportRequest(this.userData, { root, movedTo: null });
      return true;
    } catch (error) {
      this.log(`could not move the data back: ${(error as NodeJS.ErrnoException).code ?? (error as Error).name}`);
      return false;
    }
  }
  /** A key saved while deciding what to import goes into the data that stays. */
  private async keepTypedKey(root: string): Promise<void> {
    if (!existsSync(join(root, 'data', 'conf.yaml'))) return;
    try {
      if (!this.keys.summary().filled) return;
      if (await legacy.setKey(root, this.keys.read(), (line) => this.log(line))) { this.keyIsSaved(); return; }
    } catch (error) { this.log(`could not keep the typed key: ${(error as Error).name}`); }
    // The stored copy only lasts until the next start, so the user is told to type it again.
    this.keepStoredKey = true;
    this.keyAtFailedSave = this.settingsKey(root);
    this.update({ keyNotSaved: true });
  }
  private async skipLegacy(): Promise<void> {
    if (!this.ownership.root) {
      // The start failed while Settings had asked for an import: carry on where the installation is.
      const previous = loadState(this.userData);
      if (!previous) throw new Error('no installation');
      this.ownership = { root: previous.root, createdPaths: previous.createdPaths };
      this.installed = previous.pieces;
      this.update({ root: previous.root, initStarted: previous.initStarted === true });
    }
    const root = this.ownership.root;
    // A killed import's temporary copy would otherwise stay in `data` for good.
    await legacy.cleanupImport(root, (line) => this.log(line));
    if (this.legacyReplacing) {
      const movedTo = legacy.readImportRequest(this.userData)?.movedTo;
      if (movedTo && existsSync(movedTo) && !await this.putDataBack(root, movedTo)) {
        const shown = this.state.legacy ?? { replacing: true, step: 'choose' as const,
          folder: legacy.rememberedFolder(this.userData), summary: null, copied: null };
        this.update({ phase: 'legacy', error: null, legacy: { ...shown, error: 'restore_failed', keptAt: movedTo } });
        return;
      }
      await this.keepTypedKey(root);
      legacy.clearImportRequest(this.userData);
      this.legacyReplacing = false;
    }
    this.legacySettled = true;
    const existingConfig = existsSync(join(root, 'data', 'conf.yaml'));
    this.update({ phase: 'preparing', legacy: null, error: null, existingConfig, key: this.keySummary(root, existingConfig) });
    // Remembered even if the program is closed before the setup finishes.
    this.persist();
    this.run();
  }
  private async installPiece(piece: RuntimePiece): Promise<void> {
    const root = this.ownership.root;
    const signal = this.abort.signal;
    if (await this.pieceReady(root, piece)) { this.installed[piece.id] = true; return; }
    // Its Python and its ffmpeg (the voice pack) come from these.
    if (piece.target === 'python' || piece.target === 'voice') await this.quitRecorder(root);
    await rm(join(root, 'runtime', piece.target, installer.PIECE_MARKER), { force: true });
    const files: Record<string, string> = {};
    let completed = 0;
    const group = this.manifest.pieces.filter((p) => p.stage === piece.stage);
    const total = group.reduce((sum, p) => sum + p.files.reduce((n, file) => n + file.size, 0), 0);
    const base = group.filter((p) => p.id !== piece.id && this.installed[p.id]).reduce((sum, p) => sum + p.files.reduce((n, file) => n + file.size, 0), 0);
    for (const file of piece.files) {
      const name = file.name ?? file.path!;
      const destination = join(root, 'downloads', piece.id, name);
      this.update({ item: piece.id.startsWith('bge-') ? 'bge' : piece.id, activity: 'downloading' });
      let targets = orderedSources(file.sources, [app.getLocale(), ...app.getPreferredSystemLanguages()]).map((source) => (source.form === 'tar.bz2'
        ? { url: source.url, destination: join(root, 'downloads', piece.id, 'fallback.tar.bz2'), size: source.archive_size!, source }
        : { url: source.url, destination, size: file.size, sha256: file.sha256, source }));
      let lastError: unknown = new Error('source_unavailable');
      while (targets.length) {
        const got = await downloadAny({ request: this.request, signal, targets,
          idleMs: this.options.stallTimeoutMs, slowWindowMs: this.options.slowWindowMs,
          onProgress: (p, target) => {
            if (target.source.form === 'tar.bz2') return;
            const done = base + completed + p.done;
            if (piece.stage === 'background') this.update({ background: { done, total } });
            else this.update({ progress: { ...p, done, total, eta: p.speed ? (total - done) / p.speed : null } });
          },
        });
        if (got.source.form !== 'tar.bz2') { files[name] = destination; lastError = null; break; }
        try {
          const members = piece.files.map((memberFile) => ({ ...memberFile, path: memberFile.path!, member: memberFile.sources.find((s) => s.url === got.url && s.form === 'tar.bz2')!.member! }));
          Object.assign(files, await installer.extractTarMembers({ root, archive: got.destination, archiveSize: got.size, sevenZipPath: this.sevenZip, members, ownership: this.ownership, persist: this.persist, signal, log: (line) => this.log(line) }));
          lastError = null; break;
        } catch (error) { signal.throwIfAborted(); lastError = error; targets = targets.filter((target) => target !== got); }
      }
      if (lastError) throw lastError;
      completed += file.size;
      if (Object.keys(files).length === piece.files.length) break;
    }
    this.update({ activity: 'extracting' });
    if (piece.kind === 'archive') await installer.installArchive({ root, piece, manifestRelease: this.manifest.runtime_release, archives: piece.files.map((f) => files[f.name!]), sevenZip: this.sevenZip, ownership: this.ownership, persist: this.persist, signal, log: (line) => this.log(line), onProgress: (p) => this.update({ activity: p.phase, extractionPercent: p.percent ?? null }) });
    else await installer.installFiles({ root, piece, manifestRelease: this.manifest.runtime_release, files, ownership: this.ownership, persist: this.persist, signal });
    this.installed[piece.id] = true; this.persist();
    for (const destination of Object.values(files)) await rm(destination, { force: true });
    await rm(join(root, 'downloads', piece.id, 'fallback.tar.bz2'), { force: true });
    const tarPartial = join(root, 'runtime', 'asr-tar.partial');
    if (piece.id === 'asr' && this.ownership.createdPaths.some((entry) => entry.path === tarPartial)) await removeOwnedPath(this.ownership, tarPartial, this.persist);
  }
  private async initialize(): Promise<void> {
    const root = this.ownership.root;
    const cwd = join(root, 'runtime', 'app');
    const data = join(root, 'data');
    await withReplyLanguageTemplate(
      join(cwd, 'conf.yaml'),
      join(data, 'conf.yaml'),
      this.userData,
      currentUiLanguage(),
      (template, existing) => new Promise<void>((resolve, reject) => {
        const secret = existing ? '' : this.keys.read();
        const child = spawn(join(root, 'runtime', 'python', 'python.exe'), ['-X', 'utf8', '-m', 'open_llm_vtuber.data_root', 'init', '--data-root', data, '--template', template, '--program-root', cwd], { cwd, env: { ...process.env, PYTHONPATH: join(cwd, 'src'), PYTHONNOUSERSITE: '1' }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
        this.initChild = child;
        const output: Buffer[] = [];
        child.stdout.on('data', (chunk: Buffer) => output.push(chunk)); child.stderr.on('data', (chunk: Buffer) => output.push(chunk));
        child.once('error', () => reject(new Error('init spawn failed')));
        child.once('close', (code) => {
          this.initChild = null;
          const text = Buffer.concat(output).toString('utf8');
          this.log(secret ? text.split(secret).join('[redacted]') : text);
          if (code === 0) resolve(); else reject(new Error(`init exited ${code}`));
        });
        child.stdin.on('error', () => {}); child.stdin.end(existing ? '' : `${secret}\n`);
      }),
      (line) => this.log(line),
    );
    if (!this.keepStoredKey) this.keys.clear();
  }
  async repair(piece: string): Promise<void> {
    const definition = this.manifest.pieces.find((item) => item.id === piece);
    if (!definition || this.changingLocation) return;
    this.changingLocation = true;
    this.abort.abort(); await this.job;
    this.changingLocation = false; this.backgroundOnly = false; this.active = true;
    const root = this.ownership.root;
    const existingConfig = existsSync(join(root, 'data', 'conf.yaml'));
    const key = this.keySummary(root, existingConfig);
    // The page comes back: by now the key may have been typed in the settings.
    const written = this.state.keyNotSaved ? this.settingsKey(root) : null;
    if (written?.trim() && written !== this.keyAtFailedSave) this.keyIsSaved();
    const attempts = this.repairAttempts.get(piece) ?? 0;
    if (attempts >= 2) {
      this.log('runtime piece still missing after two repairs: ' + piece);
      this.update({ repairing: false, updating: false, phase: 'error', item: piece, activity: null, existingConfig, key,
        diary: null, error: { kind: 'repairLimit' } });
      return;
    }
    this.repairAttempts.set(piece, attempts + 1);
    this.installed[piece] = false;
    await rm(join(root, 'runtime', definition.target, installer.PIECE_MARKER), { force: true });
    this.update({ repairing: true, phase: 'preparing', existingConfig, key }); this.persist(); this.run();
  }
  stop(): void { this.abort.abort(); this.moveAbort?.abort(); this.initChild?.kill(); this.legacyChild?.kill(); }
  private async actOnLegacy(action: unknown): Promise<{ ok: boolean }> {
    this.legacyBusy = true;
    try {
      await this.job;
      if (this.state.legacy?.updatePrompt && action !== 'skip') {
        if (action !== 'restart-import') return { ok: false };
        this.restartForImport(this.ownership.root);
      } else if (action === 'choose') {
        const folder = this.options.pickFolder ?? (await dialog.showOpenDialog({ properties: ['openDirectory'] })).filePaths[0];
        if (folder) await this.checkLegacy(folder);
      } else if (action === 'check' && this.state.legacy?.folder) {
        await this.checkLegacy(this.state.legacy.folder);
      } else if ((action === 'import' || action === 'import-recent') && this.canImport()) {
        await this.importLegacy(action === 'import-recent');
      } else if (action === 'skip') {
        await this.skipLegacy();
      } else return { ok: false };
      return { ok: true };
    } catch (error) {
      this.log(`old version import stopped: ${(error as Error).name}`);
      this.updateLegacy({ step: this.state.legacy?.summary ? 'found' : 'choose', copied: null, error: 'failed' });
      return { ok: false };
    } finally { this.legacyBusy = false; }
  }
  private registerIpc(): void {
    const authorized = (event: Electron.IpcMainInvokeEvent) => this.active && this.window()?.webContents === event.sender;
    // While importing, the key typed here is what the importer writes.
    const locked = () => this.state.phase === 'legacy' ? this.state.legacy?.updatePrompt || this.state.legacy?.step === 'copying'
      : this.state.initStarted || this.state.existingConfig;
    ipcMain.handle('rinne-first-run:get-state', (event) => authorized(event) ? this.state : null);
    ipcMain.handle('rinne-first-run:save-key', async (event, key: unknown) => {
      if (!authorized(event) || locked() || typeof key !== 'string') return { ok: false };
      try {
        this.update({ key: this.keys.save(key) });
        if (this.state.phase !== 'legacy') this.run();
        return { ok: true };
      } catch { return { ok: false, error: 'invalid_key' }; }
    });
    ipcMain.handle('rinne-first-run:legacy', async (event, action: unknown) => {
      if (!authorized(event)) return { ok: false };
      // Giving up an import asked for in Settings is offered even when the start failed.
      const failedStart = action === 'skip' && this.state.phase === 'error' && this.legacyReplacing;
      if (!failedStart) {
        if (this.state.phase !== 'legacy' || this.state.legacy?.step === 'copying') return { ok: false };
        if (this.state.legacy?.step === 'checking') {
          // Only choosing another folder or giving up is accepted while a folder is being read.
          if (action !== 'skip' && action !== 'choose') return { ok: false };
          this.stopCheck();
          await this.legacyTask;
        }
      }
      if (this.legacyBusy) return { ok: false };
      const task = this.actOnLegacy(action);
      this.legacyTask = task;
      return task;
    });
    ipcMain.handle('rinne-first-run:test-key', async (event, key: unknown) => {
      if (!authorized(event) || locked() || typeof key !== 'string') return { status: 'error' };
      let secret = key || this.keys.read();
      // While replacing data, an empty field tests the key already in the settings, without copying it.
      const configured = !secret && this.state.phase === 'legacy';
      if (configured) secret = this.configuredKey();
      if (!secret || /\s/.test(secret)) return { status: 'invalid_key' };
      if (!configured) { this.keys.save(secret); this.update({ key: this.keys.summary() }); }
      try {
        const request = this.options.deepseekBaseUrl ? createRequestFile({ testMode: true }) : this.request;
        const response = await request(`${this.options.deepseekBaseUrl ?? 'https://api.deepseek.com'}/models`, { Authorization: `Bearer ${secret}` }, AbortSignal.timeout(15000));
        const code = response.statusCode;
        response.destroy();
        return { status: code === 200 ? 'ok' : [401, 403].includes(code ?? 0) ? 'invalid_key' : 'error' };
      } catch { return { status: 'unreachable' }; } finally { secret = ''; }
    });
    ipcMain.handle('rinne-first-run:show-diary', (event) => (
      { ok: authorized(event) && this.state.diary !== null && this.showDiary() }));
    ipcMain.handle('rinne-first-run:move-cancel', (event) => {
      if (!authorized(event) || !this.moveAbort || this.state.move?.canCancel !== true) return { ok: false };
      this.moveAbort.abort();
      return { ok: true };
    });
    ipcMain.handle('rinne-first-run:move-continue', (event) => {
      if (!authorized(event) || this.state.move?.step !== 'failed') return { ok: false };
      this.update({ move: null });
      this.wakeAfterMove = true;
      void this.begin(this.repairRequested).catch((error) => this.fail(error, 'location'));
      return { ok: true };
    });
    ipcMain.handle('rinne-first-run:retry', (event) => {
      if (!authorized(event) || this.state.error?.kind === 'repairLimit' || this.state.move?.step === 'failed') return { ok: false };
      // The location or space check failed before anything started: run the check again.
      if (!this.ownership.root) { void this.start(this.repairRequested); return { ok: true }; }
      if (this.state.phase === 'ready' || this.state.phase === 'launching') this.backgroundOnly = true;
      this.run(); return { ok: true };
    });
    ipcMain.handle('rinne-first-run:pick-folder', async (event) => {
      if (!authorized(event) || this.state.initStarted || this.legacyReplacing || this.legacyBusy || this.state.legacy?.updatePrompt || this.state.legacy?.step === 'checking') return { ok: false };
      const next = this.options.pickFolder ?? (await dialog.showOpenDialog({ properties: ['openDirectory'] })).filePaths[0];
      if (!next) return { ok: false };
      try {
        // Choosing the current location again is not a change: it only needs room for what is still missing.
        const info = await inspectLocation(next, { needBytes: async (checked) => (checked.toLowerCase() === this.ownership.root.toLowerCase() ? this.spaceStillNeeded(checked) : undefined) });
        if (this.state.initStarted || this.state.legacy?.updatePrompt) return { ok: false };
        if (info.root.toLowerCase() === this.ownership.root.toLowerCase()) return { ok: true };
        this.changingLocation = true; this.abort.abort(); await this.job;
        await cleanupOwnedPaths(this.ownership, this.persist);
        this.ownership = { root: info.root, createdPaths: [] }; this.installed = {};
        this.changingLocation = false;
        this.legacySettled = false;
        this.update({ root: info.root, existingConfig: info.existingConfig, key: this.keySummary(info.root, info.existingConfig), error: null, legacy: null }); this.persist(); this.run();
        return { ok: true };
      } catch (error) { this.changingLocation = false; this.fail(error, 'location'); return { ok: false }; }
    });
    ipcMain.handle('rinne-first-run:meet', (event) =>
      authorized(event) ? this.finishMeeting(() => authorized(event)) : { ok: false });
  }
  private async finishMeeting(stillAuthorized: () => boolean = () => true): Promise<{ ok: boolean }> {
    if (!this.active || this.state.phase !== 'ready' || this.meeting) return { ok: false };
    this.meeting = true;
    try {
      await this.prepareMeet();
      if (!this.active || !stillAuthorized() || this.state.phase !== 'ready' || this.abort.signal.aborted) return { ok: false };
      if (this.state.updating) {
        this.update({ updating: false });
        this.persist();
      }
      this.active = false;
      this.meet();
      return { ok: true };
    } catch {
      this.log('unable to prepare portrait for first meeting');
      return { ok: false };
    } finally {
      this.meeting = false;
    }
  }
}
