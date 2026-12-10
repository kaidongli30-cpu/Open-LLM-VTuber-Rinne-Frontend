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
import { downloadFile, type RequestFile } from './downloader';
import { createRequestFile } from './transport';
import { KeyStore, loadState, writeJson } from './storage';
import { generateLaunchConfig } from './launch-file';
import { readLaunchConfig } from '../launcher/launch-config';
import { selectDefaultRoot, listDrives, inspectLocation, ensureOwnedDirectory, cleanupOwnedPaths, removeOwnedPath, LocationSpaceError, type Ownership } from './location';
import { pieceSpace, remainingSpaceNeed, type PendingSpace } from './space';
import * as installer from './installer';

const gib = (value: number): string => `${(value / 1024 ** 3).toFixed(2)} GiB`;

export class FirstRunController {
  active = true;
  private state: FirstRunState = { revision: 0, phase: 'preparing', root: '', existingConfig: false, initStarted: false, key: { filled: false }, model: null, progress: { done: 0, total: 0, speed: 0, eta: null }, item: null, activity: null, background: null, repairing: false, error: null, legacy: null, diary: null };
  private ownership: Ownership = { root: '', createdPaths: [] };
  /** Settings asked to replace this installation's data with an older one's. */
  private legacyReplacing = false;
  /** The older-version step was answered. */
  private legacySettled = false;
  private legacyBusy = false;
  private legacyChild: ChildProcess | null = null;
  private abort = new AbortController();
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
  private readonly request: RequestFile;
  constructor(private readonly userData: string, private readonly window: () => BrowserWindow | null,
    private readonly wake: (config: string, ready: () => void, missing: (piece: string) => void,
      diary: (waiting: FirstRunDiary | null) => void) => void,
    private readonly meet: () => void, private readonly prepareMeet: () => Promise<void>,
    private readonly showDiary: () => boolean = () => false) {
    this.keys = new KeyStore(userData);
    this.options = readTestOptions(process.env, (line) => this.log(line));
    this.manifest = parseManifest(readFileSync(this.options.runtimeManifest ?? (app.isPackaged ? join(process.resourcesPath, 'rinne-runtime-manifest.json') : join(app.getAppPath(), 'resources', 'rinne-runtime-manifest.json')), 'utf8'));
    validateTestManifestSources(this.manifest, this.options);
    this.request = createRequestFile({ testMode: this.options.runtimeManifest !== undefined });
    this.source = this.options.appSource ?? join(process.resourcesPath, 'rinne-app');
    this.sevenZip = app.isPackaged ? join(process.resourcesPath, '7zip', '7z.exe') : join(app.getAppPath(), 'resources', '7zip', '7z.exe');
    try { this.state.model = parse(readFileSync(join(this.source, 'conf.yaml'), 'utf8'))?.character_config?.agent_config?.llm_configs?.deepseek_llm?.model ?? null; } catch { /* 4c supplies the public program. */ }
    this.registerIpc();
  }
  private log(line: string): void {
    mkdirSync(join(this.userData, 'logs'), { recursive: true });
    appendFileSync(join(this.userData, 'logs', 'first-run.log'), `${new Date().toISOString()} ${line}\n`);
  }
  private update(patch: Partial<FirstRunState>): void {
    this.state = { ...this.state, ...patch, revision: this.state.revision + 1 };
    const win = this.window();
    if (win && !win.isDestroyed()) win.webContents.send('rinne-first-run:state', this.state);
  }
  private persist = (): void => writeJson(join(this.userData, 'rinne-first-run.json'), {
    root: this.ownership.root, createdPaths: this.ownership.createdPaths, pieces: this.installed, progress: this.state.progress,
    startedAt: this.startedAt, completedAt: this.state.phase === 'ready' ? Date.now() : undefined, initStarted: this.state.initStarted,
  });
  static ownsLaunch(userData: string, launch: string): boolean {
    const state = loadState(userData);
    if (!state) return false;
    try { return resolve(readLaunchConfig(launch).backend.env.RINNE_DATA_ROOT ?? '') === resolve(state.root, 'data'); } catch { return false; }
  }
  async needsRepair(): Promise<boolean> {
    const previous = loadState(this.userData);
    if (!previous) return false;
    if (!this.appCurrent(previous.root)) return true;
    for (const piece of this.manifest.pieces.filter((p) => p.stage === 'first')) {
      if (!(await this.pieceReady(previous.root, piece))) return true;
    }
    return false;
  }
  private async pieceReady(root: string, piece: RuntimePiece): Promise<boolean> {
    if (!(await installer.markerMatches(root, piece, this.manifest.runtime_release))) return false;
    const required = piece.kind === 'files' ? piece.files.map((file) => file.path!) : [piece.ready_file ?? (piece.id === 'python' ? 'python.exe' : 'runtime/python.exe')];
    return required.every((file) => existsSync(join(root, 'runtime', piece.target, file)));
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
  /** Free space needed to finish what is still missing in a location this installation already uses. */
  private async spaceStillNeeded(root: string): Promise<number> {
    const pending: PendingSpace[] = [];
    let present = 0;
    if (!this.backgroundOnly && !this.appCurrent(root)) {
      pending.push({ installed: await this.bytesAt(this.source), temporary: 0 });
      present += await this.bytesAt(join(root, 'runtime', 'app.partial'));
    }
    for (const piece of this.manifest.pieces) {
      if (this.backgroundOnly && piece.stage !== 'background') continue;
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
      const previous = loadState(this.userData);
      const root = previous?.root ?? selectDefaultRoot(this.options.defaultRoot ? [] : await listDrives(), this.options.defaultRoot);
      const info = await inspectLocation(root, { resume: Boolean(previous), needBytes: previous ? (checked) => this.spaceStillNeeded(checked) : undefined });
      const sameRoot = previous && resolve(previous.root).toLowerCase() === resolve(info.root).toLowerCase();
      this.ownership = { root: info.root, createdPaths: sameRoot ? previous.createdPaths : [] };
      this.installed = sameRoot ? previous.pieces : {};
      this.readImportRequest(info.root, info.existingConfig);
      this.update({ root: info.root, existingConfig: info.existingConfig, initStarted: previous?.initStarted === true, repairing, progress: previous?.progress ?? this.state.progress, key: this.keySummary(info.root, info.existingConfig) });
      this.persist(); this.run();
    } catch (error) { this.fail(error, 'location'); }
  }
  private keySummary(root: string, existingConfig: boolean): FirstRunState['key'] {
    if (!existingConfig) return this.keys.summary();
    try {
      const config = parse(readFileSync(join(root, 'data', 'conf.yaml'), 'utf8'));
      const key = config?.character_config?.agent_config?.llm_configs?.deepseek_llm?.llm_api_key;
      return { filled: typeof key === 'string' && key.trim() !== '' };
    } catch {
      return { filled: false };
    }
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
    const reason = error instanceof installer.SevenZipError ? error.message.slice(-240)
      : error instanceof Error && !/key|token|secret|bearer|sk-/i.test(error.message) ? error.message.slice(0, 240) : 'operation failed';
    if (this.state.phase === 'ready' || this.state.phase === 'launching' || this.backgroundOnly) {
      this.log(`background downloads stopped: ${reason}`);
      this.update({ error: { kind, reason } });
    } else this.update({ phase: 'error', error: { kind, reason } });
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
    await installer.installApp({ root, source: this.source, ownership: this.ownership, persist: this.persist, signal });
    for (const piece of this.manifest.pieces.filter((p) => p.stage === 'first')) await this.installPiece(piece);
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
      this.backendReady();
      this.update({ phase: 'ready', repairing: false, diary: null });
      this.persist();
    }, (piece) => { void this.repair(piece); }, (waiting) => {
      if (JSON.stringify(waiting) !== JSON.stringify(this.state.diary)) this.update({ diary: waiting });
    });
    for (const piece of this.manifest.pieces.filter((p) => p.stage === 'background')) await this.installPiece(piece);
  }
  private readImportRequest(root: string, existingConfig: boolean): void {
    const request = legacy.readImportRequest(this.userData);
    if (!request || resolve(request.root).toLowerCase() !== resolve(root).toLowerCase()) return;
    if (request.movedTo && existsSync(request.movedTo)) {
      // The importer writes conf.yaml last: with it in place the import had finished.
      if (existingConfig) { legacy.clearImportRequest(this.userData); this.legacySettled = true; return; }
    } else if (request.movedTo) legacy.writeImportRequest(this.userData, { root: request.root, movedTo: null });
    this.legacyReplacing = true;
  }
  /** Asked once on a new installation, or when Settings requested an import. */
  private asksAboutOldVersion(): boolean {
    if (this.legacySettled) return false;
    return this.legacyReplacing || (!this.state.existingConfig && !this.state.initStarted && !this.state.repairing);
  }
  private updateLegacy(patch: Partial<FirstRunLegacy>): void {
    if (this.state.legacy) this.update({ legacy: { ...this.state.legacy, ...patch } });
  }
  private async enterLegacy(): Promise<void> {
    if (this.state.legacy) { this.update({ phase: 'legacy', activity: null, item: null }); return; }
    const folder = legacy.rememberedFolder(this.userData);
    this.update({ phase: 'legacy', activity: null, item: null,
      legacy: { replacing: this.legacyReplacing, step: 'choose', folder, summary: null, copied: null, error: null } });
    if (folder) await this.checkLegacy(folder);
  }
  /** The keys already filled in here travel along when the data is replaced. */
  private currentConfig(): string | undefined {
    if (!this.legacyReplacing) return undefined;
    const movedTo = legacy.readImportRequest(this.userData)?.movedTo;
    const file = join(movedTo ?? join(this.ownership.root, 'data'), 'conf.yaml');
    return existsSync(file) ? file : undefined;
  }
  private async checkLegacy(folder: string): Promise<void> {
    this.updateLegacy({ step: 'checking', folder, summary: null, copied: null, error: null });
    const result = await legacy.runImporter({ root: this.ownership.root, command: 'inspect', source: folder,
      currentConfig: this.currentConfig(), onChild: (child) => { this.legacyChild = child; }, log: (line) => this.log(line) });
    if (this.abort.signal.aborted) return;
    if (result.ok) this.updateLegacy({ step: 'found', summary: legacy.toSummary(result.event) });
    else this.updateLegacy({ step: 'choose', error: legacy.toLegacyError(result.reason) });
  }
  private canImport(): boolean {
    const current = this.state.legacy;
    return current?.step === 'found' && current.summary !== null && !current.summary.oldBackendRunning
      && (current.summary.deepseekKey !== 'required' || this.keys.summary().filled);
  }
  private async importLegacy(recentOnly: boolean): Promise<void> {
    const root = this.ownership.root;
    const { folder, summary } = this.state.legacy!;
    this.updateLegacy({ step: 'copying', copied: { done: 0, total: summary!.totalBytes }, error: null });
    let movedTo = this.legacyReplacing ? legacy.readImportRequest(this.userData)?.movedTo ?? null : null;
    if (this.legacyReplacing && !movedTo && existsSync(join(root, 'data'))) {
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
    }
    const result = await legacy.runImporter({ root, command: 'import', source: folder!, recentOnly,
      currentConfig: this.currentConfig(), key: this.keys.read(),
      onProgress: (done, total) => this.updateLegacy({ copied: { done, total } }),
      onChild: (child) => { this.legacyChild = child; }, log: (line) => this.log(line) });
    if (this.abort.signal.aborted) return; // Quitting: the next start picks this up.
    if (!result.ok) {
      await legacy.cleanupImport(root, (line) => this.log(line));
      if (movedTo) {
        await legacy.restoreData(root, movedTo);
        legacy.writeImportRequest(this.userData, { root, movedTo: null });
      }
      this.updateLegacy({ step: 'found', copied: null, error: legacy.toLegacyError(result.reason) });
      return;
    }
    if (this.legacyReplacing) legacy.clearImportRequest(this.userData);
    this.legacyReplacing = false;
    this.legacySettled = true;
    this.update({ phase: 'preparing', existingConfig: true, key: this.keySummary(root, true),
      legacy: { ...this.state.legacy!, step: 'done', copied: null } });
    this.run();
  }
  private async skipLegacy(): Promise<void> {
    const root = this.ownership.root;
    // A killed import's temporary copy would otherwise stay in `data` for good.
    await legacy.cleanupImport(root, (line) => this.log(line));
    if (this.legacyReplacing) {
      const movedTo = legacy.readImportRequest(this.userData)?.movedTo;
      if (movedTo && existsSync(movedTo)) await legacy.restoreData(root, movedTo);
      legacy.clearImportRequest(this.userData);
      this.legacyReplacing = false;
    }
    this.legacySettled = true;
    const existingConfig = existsSync(join(root, 'data', 'conf.yaml'));
    this.update({ phase: 'preparing', legacy: null, existingConfig, key: this.keySummary(root, existingConfig) });
    this.run();
  }
  private async installPiece(piece: RuntimePiece): Promise<void> {
    const root = this.ownership.root;
    const signal = this.abort.signal;
    if (await this.pieceReady(root, piece)) { this.installed[piece.id] = true; return; }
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
      const sources = orderedSources(file.sources, [app.getLocale(), ...app.getPreferredSystemLanguages()]);
      let lastError: unknown = new Error('source_unavailable');
      for (const source of sources) {
        try {
          if (source.form === 'tar.bz2') {
            const archivePath = join(root, 'downloads', piece.id, 'fallback.tar.bz2');
            await downloadFile({ request: this.request, signal, size: source.archive_size!, destination: archivePath, sources: [source], idleMs: this.options.stallTimeoutMs, slowWindowMs: this.options.slowWindowMs });
            const members = piece.files.map((memberFile) => ({ ...memberFile, path: memberFile.path!, member: memberFile.sources.find((s) => s.url === source.url && s.form === 'tar.bz2')!.member! }));
            Object.assign(files, await installer.extractTarMembers({ root, archive: archivePath, archiveSize: source.archive_size!, sevenZipPath: this.sevenZip, members, ownership: this.ownership, persist: this.persist, signal, log: (line) => this.log(line) }));
          } else {
            await downloadFile({ request: this.request, signal, size: file.size, sha256: file.sha256, destination, sources: [source],
              idleMs: this.options.stallTimeoutMs, slowWindowMs: this.options.slowWindowMs,
              onProgress: (p) => { const done = base + completed + p.done; if (piece.stage === 'background') this.update({ background: { done, total } }); else this.update({ progress: { ...p, done, total, eta: p.speed ? (total - done) / p.speed : null } }); },
            });
            files[name] = destination;
          }
          lastError = null; break;
        } catch (error) { signal.throwIfAborted(); lastError = error; }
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
    const existing = existsSync(join(root, 'data', 'conf.yaml'));
    const secret = existing ? '' : this.keys.read();
    await new Promise<void>((resolve, reject) => {
      const child = spawn(join(root, 'runtime', 'python', 'python.exe'), ['-X', 'utf8', '-m', 'open_llm_vtuber.data_root', 'init', '--data-root', join(root, 'data'), '--template', join(cwd, 'conf.yaml'), '--program-root', cwd], { cwd, env: { ...process.env, PYTHONPATH: join(cwd, 'src'), PYTHONNOUSERSITE: '1' }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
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
    });
    this.keys.clear();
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
    const attempts = this.repairAttempts.get(piece) ?? 0;
    if (attempts >= 2) {
      this.log('runtime piece still missing after two repairs: ' + piece);
      this.update({ repairing: false, phase: 'error', item: piece, activity: null, existingConfig, key,
        diary: null, error: { kind: 'repairLimit' } });
      return;
    }
    this.repairAttempts.set(piece, attempts + 1);
    this.installed[piece] = false;
    await rm(join(root, 'runtime', definition.target, installer.PIECE_MARKER), { force: true });
    this.update({ repairing: true, phase: 'preparing', existingConfig, key }); this.persist(); this.run();
  }
  stop(): void { this.abort.abort(); this.initChild?.kill(); this.legacyChild?.kill(); }
  private registerIpc(): void {
    const authorized = (event: Electron.IpcMainInvokeEvent) => this.active && this.window()?.webContents === event.sender;
    // While importing, the key typed here is what the importer writes.
    const locked = () => this.state.phase === 'legacy' ? this.state.legacy?.step === 'copying'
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
      const step = this.state.legacy?.step;
      if (!authorized(event) || this.state.phase !== 'legacy' || this.legacyBusy || step === 'checking' || step === 'copying') return { ok: false };
      this.legacyBusy = true;
      try {
        await this.job;
        if (action === 'choose') {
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
    });
    ipcMain.handle('rinne-first-run:test-key', async (event, key: unknown) => {
      if (!authorized(event) || locked() || typeof key !== 'string') return { status: 'error' };
      let secret = key || this.keys.read();
      if (!secret || /\s/.test(secret)) return { status: 'invalid_key' };
      this.keys.save(secret); this.update({ key: this.keys.summary() });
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
    ipcMain.handle('rinne-first-run:retry', (event) => {
      if (!authorized(event) || this.state.error?.kind === 'repairLimit') return { ok: false };
      // The location or space check failed before anything started: run the check again.
      if (!this.ownership.root) { void this.start(this.repairRequested); return { ok: true }; }
      if (this.state.phase === 'ready' || this.state.phase === 'launching') this.backgroundOnly = true;
      this.run(); return { ok: true };
    });
    ipcMain.handle('rinne-first-run:pick-folder', async (event) => {
      if (!authorized(event) || this.state.initStarted || this.legacyReplacing || this.legacyBusy || this.state.legacy?.step === 'checking') return { ok: false };
      const next = this.options.pickFolder ?? (await dialog.showOpenDialog({ properties: ['openDirectory'] })).filePaths[0];
      if (!next) return { ok: false };
      try {
        // Choosing the current location again is not a change: it only needs room for what is still missing.
        const info = await inspectLocation(next, { needBytes: async (checked) => (checked.toLowerCase() === this.ownership.root.toLowerCase() ? this.spaceStillNeeded(checked) : undefined) });
        if (this.state.initStarted) return { ok: false };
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
    ipcMain.handle('rinne-first-run:meet', async (event) => {
      if (!authorized(event) || this.state.phase !== 'ready' || this.meeting) return { ok: false };
      this.meeting = true;
      try {
        await this.prepareMeet();
        if (!authorized(event) || this.state.phase !== 'ready') return { ok: false };
        this.active = false;
        this.meet();
        return { ok: true };
      } catch {
        this.log('unable to prepare portrait for first meeting');
        return { ok: false };
      } finally {
        this.meeting = false;
      }
    });
  }
}
