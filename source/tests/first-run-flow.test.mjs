import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { EventEmitter } from 'node:events';
import { isDeepStrictEqual } from 'node:util';
import ts from 'typescript';
import yaml from 'yaml';

const { parse, stringify } = yaml;

// Every runtime dependency is allowlisted. All file writes, encryption and child
// processes below are in-memory fakes; no Electron app, shell or sockets run.
function compile(file, modules = {}, globals = {}) {
  const module = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, {
    module, exports: module.exports, Buffer, URL, AbortController, AbortSignal,
    process: { platform: 'win32', env: {}, resourcesPath: 'G:\\FlowResources' },
    require: (name) => {
      assert.ok(name in modules, `Unexpected dependency: ${name}`);
      return modules[name];
    },
    ...globals,
  }, { filename: file });
  return module.exports;
}
const plain = (value) => JSON.parse(JSON.stringify(value));
const win = path.win32;
const root = 'G:\\FlowFixture';
const userData = 'G:\\FlowUserData';
const launchPath = win.join(userData, 'rinne-launch.json');
const secret = 'test-only-flow-credential';
const GiB = 1024 ** 3;
const spaceModule = compile('src/main/first-run/space.ts');
const failureModule = compile('src/main/first-run/failure.ts');
const { MIN_FREE_BYTES } = compile('src/main/first-run/location.ts', {
  'node:fs/promises': {}, 'node:path': win, 'node:child_process': {}, 'node:crypto': {},
});
class LocationSpaceError extends Error {
  constructor(need, free) { super('fixture insufficient space'); this.need = need; this.free = free; }
}
const { generateLaunchConfig } = compile('src/main/first-run/launch-file.ts', { 'node:path': win });
const { selectEntryState } = compile('src/main/first-run/entry-state.ts');

function memoryFiles() {
  const files = new Map();
  const normalize = (file) => win.resolve(file).toLowerCase();
  return {
    files,
    existsSync: (file) => files.has(normalize(file)),
    readFileSync(file, encoding) {
      const data = files.get(normalize(file));
      if (!data) throw Object.assign(new Error('fixture file missing'), { code: 'ENOENT' });
      return encoding ? data.toString(encoding) : Buffer.from(data);
    },
    writeFileSync(file, data) { files.set(normalize(file), Buffer.from(data)); },
    renameSync(from, to) {
      const data = files.get(normalize(from));
      assert.ok(data, 'atomic rename source exists');
      files.set(normalize(to), data); files.delete(normalize(from));
    },
    rmSync(file) { files.delete(normalize(file)); },
    mkdirSync() {},
    appendFileSync(file, data) {
      const previous = files.get(normalize(file)) ?? Buffer.alloc(0);
      files.set(normalize(file), Buffer.concat([previous, Buffer.from(data)]));
    },
  };
}

function storageFixture() {
  const disk = memoryFiles();
  let encryptionAvailable = true;
  const safeStorage = {
    isEncryptionAvailable: () => encryptionAvailable,
    encryptString: (value) => Buffer.from(`encrypted:${Buffer.from(value).toString('base64')}`),
    decryptString: (value) => {
      assert.ok(value.toString().startsWith('encrypted:'));
      return Buffer.from(value.toString().slice(10), 'base64').toString();
    },
  };
  const storage = compile('src/main/first-run/storage.ts', { electron: { safeStorage }, 'node:fs': disk, 'node:path': win });
  const launcher = compile('src/main/launcher/launch-config.ts', { 'node:fs': disk, 'node:path': win });
  return { disk, storage, launcher, disableEncryption: () => { encryptionAvailable = false; } };
}

test('generated launch file roundtrips through the real launch parser with absolute paths', () => {
  const { storage, launcher } = storageFixture();
  storage.writeJson(launchPath, generateLaunchConfig(root, { backendPort: 23451, voicePort: 23452 }));
  const result = launcher.readLaunchConfig(launchPath);
  assert.equal(result.backend.port, 23451);
  assert.equal(result.voice.port, 23452);
  assert.ok(result.backend.args.includes('-B'));
  assert.ok(!result.voice.args.includes('-B'));
  assert.equal(result.backend.env.RINNE_DATA_ROOT, win.join(root, 'data'));
  assert.equal(result.backend.env.RINNE_RUNTIME_ROOT, win.join(root, 'runtime'));
  assert.equal(result.backend.env.PYTHONPATH, win.join(root, 'runtime', 'app', 'src'));
  assert.ok(!('RINNE_RENDERER_PROFILE' in result.backend.env));
  for (const process of [result.backend, result.voice]) {
    assert.ok(win.isAbsolute(process.cwd));
    assert.ok(win.isAbsolute(process.executable));
    assert.ok(process.executable.startsWith(`${root}\\runtime\\`));
  }
  assert.equal(result.logsDir, win.join(root, 'data', 'logs', 'client'));
});

test('cache paths survive data/cache cleanup and launch config contains no environment credentials', () => {
  const generated = compile('src/main/first-run/launch-file.ts', { 'node:path': win }, {
    process: { env: { DEEPSEEK_API_KEY: secret, OPENAI_API_KEY: secret } },
  }).generateLaunchConfig(root);
  const cachePaths = [generated.backend.env.MPLCONFIGDIR, generated.voice.env.MPLCONFIGDIR, generated.voice.env.HF_HOME];
  for (const cache of cachePaths) {
    assert.ok(cache.startsWith(`${root}\\runtime\\cache\\`));
    assert.ok(!cache.startsWith(`${root}\\data\\cache\\`));
  }
  const serialized = JSON.stringify(generated);
  assert.ok(!serialized.includes(secret));
  assert.ok(!serialized.includes('<根>'));
  for (const process of [generated.backend, generated.voice]) {
    assert.ok(!Object.keys(process.env).some((name) => /KEY|TOKEN|SECRET|PASSWORD/i.test(name)));
  }
  const warm = generateLaunchConfig(root, { omitBytecodeFlag: true });
  for (const process of [warm.backend, warm.voice]) {
    assert.ok(!process.args.includes('-B'));
    assert.ok(process.args.includes('utf8'));
  }
});

test('entry choices preserve old launches and distinguish fresh setup, resume, skip and owned repair', async (t) => {
  const cases = [
    ['fresh', { configPath: null }, { mode: 'setup', reason: 'first' }],
    ['half installed', { configPath: null, hasInstallState: true }, { mode: 'setup', reason: 'resume' }],
    ['developer bypass', { configPath: null, skipFirstRun: '1' }, { mode: 'direct' }],
    ['bypass half installation', { configPath: null, skipFirstRun: '1', hasInstallState: true }, { mode: 'direct' }],
    ['old desktop pet', { configPath: launchPath }, { mode: 'launcher', resumeBackground: false }],
    ['bypass does not suppress an existing launch', { configPath: launchPath, skipFirstRun: '1' }, { mode: 'launcher', resumeBackground: false }],
    ['unrelated state cannot repair an old launch', { configPath: launchPath, hasInstallState: true, missingFirstPieces: true }, { mode: 'launcher', resumeBackground: false }],
    ['ownership requires state', { configPath: launchPath, ownsLaunch: true, missingFirstPieces: true }, { mode: 'launcher', resumeBackground: false }],
    ['owned installed launch resumes background', { configPath: launchPath, hasInstallState: true, ownsLaunch: true }, { mode: 'launcher', resumeBackground: true }],
    ['owned missing first piece', { configPath: launchPath, hasInstallState: true, ownsLaunch: true, missingFirstPieces: true }, { mode: 'setup', reason: 'repair' }],
    ['skip only affects no-config branch', { configPath: launchPath, hasInstallState: true, ownsLaunch: true, missingFirstPieces: true, skipFirstRun: '1' }, { mode: 'setup', reason: 'repair' }],
  ];
  for (const [label, input, expected] of cases) {
    await t.test(label, () => assert.deepEqual(plain(selectEntryState(Object.freeze(input))), expected));
  }
  for (const skipFirstRun of ['0', 'true', ' 1', '1 ']) {
    assert.equal(selectEntryState({ configPath: null, skipFirstRun }).mode, 'setup');
  }
});

test('installation state preserves resumable progress and ownership, without the temporary key', () => {
  const { storage, disk } = storageFixture();
  const state = {
    root, createdPaths: [{ path: win.join(root, 'runtime', 'python'), kind: 'tree' }],
    pieces: { python: true, voice: false }, startedAt: 100, initStarted: true,
  };
  storage.writeJson(win.join(userData, 'rinne-first-run.json'), state);
  const keys = new storage.KeyStore(userData);
  keys.save(secret);
  assert.deepEqual(plain(storage.loadState(userData)), state);
  assert.ok(!disk.readFileSync(win.join(userData, 'rinne-first-run.json'), 'utf8').includes(secret));
  assert.ok([...disk.files.keys()].every((file) => !file.endsWith('.tmp')));
  disk.writeFileSync(win.join(userData, 'rinne-first-run.json'), '{invalid');
  assert.equal(storage.loadState(userData), null);
  disk.rmSync(win.join(userData, 'rinne-first-run.json'));
  assert.equal(storage.loadState(userData), null);
});

test('KeyStore roundtrip exposes only a safe summary and refuses unencrypted storage', () => {
  const { storage, disk, disableEncryption } = storageFixture();
  const keys = new storage.KeyStore(userData);
  assert.deepEqual(plain(keys.summary()), { filled: false });
  assert.deepEqual(plain(keys.save(secret)), { filled: true, last4: secret.slice(-4) });
  assert.equal(new storage.KeyStore(userData).read(), secret);
  assert.ok(!disk.readFileSync(win.join(userData, 'rinne-first-run-key.bin')).includes(Buffer.from(secret)));
  keys.clear();
  assert.equal(keys.read(), '');
  disableEncryption();
  assert.throws(() => keys.save(secret), /secure storage unavailable/);
  assert.equal(disk.existsSync(win.join(userData, 'rinne-first-run-key.bin')), false);
});

const tick = () => new Promise((resolve) => { setImmediate(resolve); });
async function until(predicate) {
  for (let i = 0; i < 100; i += 1) {
    if (predicate()) return;
    await tick();
  }
  assert.fail('mock controller did not reach the expected state');
}

test('r2 archive readiness follows each ready_file and isolates a missing outfit', async () => {
  const h = controllerFixture();
  for (const piece of h.manifest.pieces) assert.equal(await h.controller.pieceReady(root, piece), true);
  for (const missing of h.manifest.pieces.filter(p => p.id.startsWith('outfit-'))) {
    const file = win.join(root, 'runtime', missing.target, missing.ready_file);
    h.disk.rmSync(file);
    for (const piece of h.manifest.pieces) {
      assert.equal(await h.controller.pieceReady(root, piece), piece.id !== missing.id, piece.id);
    }
    assert.equal(await h.controller.needsRepair(), missing.stage === 'first');
    h.disk.writeFileSync(file, 'fixture');
  }
  for (const id of ['python', 'voice']) {
    const piece = { ...h.manifest.pieces.find(p => p.id === id) };
    delete piece.ready_file;
    assert.equal(await h.controller.pieceReady(root, piece), true, 'r1 archive fallback');
  }
});

test('r2 null download addresses produce a recoverable download error without any request', async () => {
  const h = controllerFixture();
  const summer = h.controller.manifest.pieces.find(p => p.id === 'outfit-mp-summer-uniform');
  for (const file of summer.files) file.sources.forEach((source) => { source.url = null; });
  h.disk.rmSync(win.join(root, 'runtime', summer.target, summer.ready_file));
  await h.controller.start();
  await until(() => h.state().phase === 'error');
  assert.deepEqual(plain(h.state().error), { kind: 'download', reason: 'source_unavailable' });
  assert.equal(h.state().item, summer.id);
  assert.equal(h.children.length, 0);
  assert.equal((await h.invoke('retry')).ok, true);
  await until(() => h.controller.job === null);
});

test('r2 progress identifies every outfit/search piece and missing summer repairs only that piece', async () => {
  const h = controllerFixture({ fakeDownloads: true });
  const pieces = h.controller.manifest.pieces;
  for (const piece of pieces) {
    for (const file of piece.files) file.sources = [{ host: 'fixture', url: 'http://127.0.0.1:23457/fixture' }];
  }
  const additions = pieces.filter(p => p.id.startsWith('outfit-') || p.id === 'deepseek-search');
  for (const piece of additions) {
    h.disk.rmSync(win.join(root, 'runtime', piece.target, piece.ready_file));
    await h.controller.installPiece(piece);
    assert.equal(h.updates.findLast(s => s.activity === 'downloading').item, piece.id);
  }
  assert.deepEqual(plain(additions.filter(p => p.stage === 'first').map(p => p.id)), ['deepseek-search', 'outfit-mp-summer-uniform']);
  assert.equal(additions.filter(p => p.stage === 'background').length, 4);
  h.installs.length = 0;
  await h.controller.start();
  await until(() => h.children.length === 1);
  h.children[0].emit('close', 0);
  await until(() => h.controller.job === null);
  h.disk.writeFileSync(win.join(root, 'data', 'conf.yaml'), 'initialized fixture configuration');
  h.missing('outfit-mp-summer-uniform');
  await until(() => h.children.length === 2);
  assert.deepEqual(h.installs, ['outfit-mp-summer-uniform']);
  h.children[1].emit('close', 0);
  await until(() => h.controller.job === null);
  assert.equal(h.state().phase, 'ready');
});

const under = (disk, folder) => {
  const prefix = `${win.resolve(folder).toLowerCase()}\\`;
  return [...disk.files.keys()].filter((file) => file.startsWith(prefix));
};
/** The in-memory disk, with folders: they exist while they hold a file. */
const withFolders = (disk) => ({ ...disk, existsSync: (file) => disk.existsSync(file) || under(disk, file).length > 0,
  readdirSync: (folder) => [...new Set(under(disk, folder).map((file) => file.slice(win.resolve(folder).length + 1).split('\\')[0]))] });
const folderPromises = (disk) => ({
  rm: async (file) => disk.rmSync(file),
  rename: async (from, to) => {
    const moved = under(disk, from);
    if (!moved.length) throw Object.assign(new Error('fixture folder missing'), { code: 'ENOENT' });
    for (const file of moved) {
      disk.files.set(`${win.resolve(to).toLowerCase()}${file.slice(win.resolve(from).length)}`, disk.files.get(file));
      disk.files.delete(file);
    }
  },
  rmdir: async (folder) => { if (under(disk, folder).length) throw Object.assign(new Error('not empty'), { code: 'ENOTEMPTY' }); },
});

function controllerFixture({ replyLanguage = 'zh', existingConfig = false, configKey, storedKey = true, fakeDownloads = false, autoReady = true, askOldVersion = false, templateFailure } = {}) {
  const fixture = storageFixture();
  const { disk, storage, launcher } = fixture;
  const manifestText = fs.readFileSync('resources/rinne-runtime-manifest.json', 'utf8');
  const manifestModule = compile('src/main/first-run/manifest.ts');
  const manifest = manifestModule.parseManifest(manifestText);
  const testOptions = compile('src/main/first-run/test-options.ts', { 'node:path': win });
  disk.writeFileSync('G:\\FlowResources\\rinne-runtime-manifest.json', manifestText);
  manifest.pieces.forEach((piece) => {
    const files = piece.kind === 'files' ? piece.files.map((file) => file.path)
      : [piece.ready_file ?? (piece.id === 'python' ? 'python.exe' : 'runtime/python.exe')];
    files.forEach((file) => disk.writeFileSync(win.join(root, 'runtime', piece.target, file), 'fixture'));
    disk.writeFileSync(win.join(root, 'runtime', piece.target, '.rinne-piece.json'), 'fixture');
  });
  const appVersion = JSON.stringify({ version: 'flow-fixture-v1' });
  disk.writeFileSync(win.join('G:\\FlowResources', 'rinne-app', 'rinne-app.json'), appVersion);
  disk.writeFileSync(win.join(root, 'runtime', 'app', 'rinne-app.json'), appVersion);
  storage.writeJson(win.join(userData, 'rinne-first-run.json'), {
    root, createdPaths: [], pieces: { python: true, voice: true, asr: true }, startedAt: 100,
  });
  if (existingConfig) {
    disk.writeFileSync(win.join(root, 'data', 'conf.yaml'), stringify({
      character_config: { agent_config: { llm_configs: { deepseek_llm: { llm_api_key: configKey } } } },
    }));
  }
  disk.writeFileSync(win.join(root, 'runtime', 'app', 'conf.yaml'), '# template\ncharacter_config:\n  character_name: Rinne\n');
  const keyStore = new storage.KeyStore(userData);
  if (storedKey) keyStore.save(secret);
  const handlers = new Map();
  const sender = { send: () => {} };
  const h = { ...fixture, manifest, handlers, keyStore, children: [], wakeCalls: [], installs: [], updates: [], meetCalls: 0, dialogs: 0, importRestarts: [],
    free: Infinity, needs: [], ownedDirs: [], sizes: new Map(), pick: null, longTimers: [], runtimeLibs: [], recorderQuits: [] };
  // Timeouts of a minute or more wait until the test fires them.
  const timers = {
    setTimeout: (callback, ms) => {
      if (ms < 60_000) return setTimeout(callback, ms);
      h.longTimers.push(callback);
      return { unref() {} };
    },
    clearTimeout: (timer) => { if (typeof timer?.hasRef === 'function') clearTimeout(timer); },
  };
  sender.send = (_channel, state) => h.updates.push(plain(state));
  const impossible = () => { assert.fail('unexpected download/extraction or network request'); };
  const install = async ({ piece }) => {
    assert.ok(fakeDownloads, 'installation must be explicitly enabled by the test');
    h.installs.push(piece.id);
    for (const file of piece.kind === 'files' ? piece.files.map(f => f.path) : [piece.ready_file]) {
      disk.writeFileSync(win.join(root, 'runtime', piece.target, file), 'fixture');
    }
    disk.writeFileSync(win.join(root, 'runtime', piece.target, '.rinne-piece.json'), 'fixture');
  };
  const spawn = (executable, args, options) => {
    const child = new EventEmitter();
    const stream = () => Object.assign(new EventEmitter(), { setEncoding() {} });
    Object.assign(child, {
      executable, args, options, stdout: stream(), stderr: stream(),
      stdin: Object.assign(new EventEmitter(), { end: (value) => { child.input = value; } }),
      kill: () => { child.emit('close', 1); },
    });
    h.children.push(child);
    return child;
  };
  const legacy = compile('src/main/first-run/legacy.ts', {
    'node:child_process': { spawn }, 'node:fs': withFolders(disk), 'node:fs/promises': folderPromises(disk), 'node:path': win,
    '../launcher/protocol': compile('src/main/launcher/protocol.ts'), './storage': storage,
  }, timers);
  h.legacy = legacy;
  const controllerModule = compile('src/main/first-run/controller.ts', {
    electron: {
      app: { isPackaged: true, getLocale: () => 'en-US', getPreferredSystemLanguages: () => ['en-US'] },
      ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
      dialog: { showOpenDialog: async () => {
        h.dialogs += 1;
        assert.ok(h.pick, 'unexpected native folder dialog');
        return { filePaths: [h.pick] };
      } },
    },
    'node:fs': withFolders(disk), 'node:path': win,
    'node:fs/promises': { rm: async (file) => disk.rmSync(file) },
    'node:child_process': { spawn },
    './legacy': legacy,
    // 陪听's recording helper: here only the moment it is asked to quit is recorded.
    './listen-recorder': {
      quitListenRecorder: async (from) => {
        h.recorderQuits.push({ root: from, appVersion: disk.existsSync(win.join(from, 'runtime', 'app', 'rinne-app.json'))
          ? disk.readFileSync(win.join(from, 'runtime', 'app', 'rinne-app.json'), 'utf8') : null });
      },
    },
    // No move was asked for in these runs; the move itself has its own tests (first-run-move.test.mjs).
    './move': { recoverMove: async () => h.recovery ?? { kind: 'none' } },
    '../ui-language': { currentUiLanguage: () => replyLanguage },
    './reply-language': compile('src/main/first-run/reply-language.ts', {
      yaml,
      'node:path': win,
      'node:util': { isDeepStrictEqual },
      'node:fs': {
        ...disk,
        mkdtempSync: (prefix) => {
          if (templateFailure === 'prepare') throw new Error('fixture temporary directory unavailable');
          return prefix.concat('fixture');
        },
        rmSync: (folder) => {
          if (templateFailure === 'cleanup') throw new Error('fixture temporary directory locked');
          under(disk, folder).forEach((file) => disk.rmSync(file));
        },
      },
    }),
    yaml: { parse }, './manifest': manifestModule, './test-options': testOptions,
    './downloader': { downloadAny: fakeDownloads ? async ({ targets }) => targets[0] : impossible }, './transport': { createRequestFile: () => impossible },
    './storage': storage, './launch-file': { generateLaunchConfig }, '../launcher/launch-config': launcher,
    './space': spaceModule, './failure': failureModule,
    // The Microsoft C++ runtime files are copied beside python.exe; here only the call is recorded.
    '../launcher/runtime-libs': {
      ensureRuntimeLibraries: (bundle, executables) => { h.runtimeLibs.push({ bundle, executables: [...executables], started: h.children.length }); return { copied: [], problems: [] }; },
    },
    './location': {
      LocationSpaceError,
      selectDefaultRoot: () => root, listDrives: async () => [],
      inspectLocation: async (input, options = {}) => {
        // Pieces installed before start() leave an empty root in the saved state; keep the fixture root then.
        const checked = input ? win.resolve(input) : root;
        const need = (await options.needBytes?.(checked)) ?? MIN_FREE_BYTES;
        h.needs.push(need);
        if (h.free < need) throw new LocationSpaceError(need, h.free);
        return { root: checked, existingConfig };
      },
      ensureOwnedDirectory: async (_ownership, directory) => { h.ownedDirs.push(directory); },
      cleanupOwnedPaths: async () => { assert.ok(h.pick, 'unexpected cleanup'); }, removeOwnedPath: impossible,
    },
    './installer': {
      countTree: async (directory) => {
        const prefix = `${win.resolve(directory).toLowerCase()}\\`;
        const found = [...disk.files].filter(([file]) => file.startsWith(prefix));
        if (!found.length) throw Object.assign(new Error('fixture folder missing'), { code: 'ENOENT' });
        return { files: found.length, bytes: found.reduce((sum, [file, data]) => sum + (h.sizes.get(file) ?? data.length), 0) };
      },
      PIECE_MARKER: '.rinne-piece.json', SevenZipError: class SevenZipError extends Error {},
      markerMatches: async (_root, piece) => disk.existsSync(win.join(root, 'runtime', piece.target, '.rinne-piece.json')),
      installApp: async (options) => {
        const error = h.appError;
        h.appError = null;
        if (error) throw error;
        // Like the real one, only a different installed version is replaced.
        const installed = win.join(root, 'runtime', 'app', 'rinne-app.json');
        if (disk.existsSync(installed)
          && disk.readFileSync(installed, 'utf8') !== disk.readFileSync(win.join('G:\\FlowResources', 'rinne-app', 'rinne-app.json'), 'utf8')) await options.beforeReplace?.();
        disk.writeFileSync(win.join(root, 'runtime', 'app', 'rinne-app.json'),
          disk.readFileSync(win.join('G:\\FlowResources', 'rinne-app', 'rinne-app.json')));
      }, installArchive: install,
      installFiles: install, extractTarMembers: impossible,
    },
  });
  h.Controller = controllerModule.FirstRunController;
  h.makeController = () => new h.Controller(userData, () => ({ webContents: sender, isDestroyed: () => false }),
    (config, ready, missing, diary) => {
      h.keyAtWake = keyStore.read();
      h.wakeCalls.push(config);
      h.missing = missing;
      h.ready = ready;
      h.diaryWaiting = diary;
      if (autoReady) ready();
    }, () => { h.meetCalls += 1; }, async () => {}, () => { h.diaryShown = (h.diaryShown ?? 0) + 1; return true; },
    (target) => h.importRestarts.push(target));
  h.controller = h.makeController();
  // Most tests are about a user who has already answered "no older version".
  h.controller.legacySettled = !askOldVersion;
  h.invoke = (action, value, allowed = true) => handlers.get(`rinne-first-run:${action}`)({ sender: allowed ? sender : {} }, value);
  h.state = () => h.invoke('get-state');
  return h;
}

test('controller ownership follows the saved data root; unrelated or unreadable launches stay unowned', () => {
  const h = controllerFixture();
  h.storage.writeJson(launchPath, generateLaunchConfig(root));
  assert.equal(h.Controller.ownsLaunch(userData, launchPath), true);
  h.storage.writeJson(launchPath, generateLaunchConfig('G:\\AnotherInstall'));
  assert.equal(h.Controller.ownsLaunch(userData, launchPath), false);
  h.disk.writeFileSync(launchPath, 'broken JSON');
  assert.equal(h.Controller.ownsLaunch(userData, launchPath), false);
});

test('first-piece readiness checks actual required files while missing background bge does not block', async () => {
  const h = controllerFixture();
  assert.equal(await h.controller.needsRepair(), false);
  h.disk.rmSync(win.join(root, 'runtime', 'models', 'huggingface', 'models--BAAI--bge-reranker-base',
    'snapshots', '2cfc18c9415c912f9d8155881c133215df768a70', 'model.safetensors'));
  assert.equal(await h.controller.needsRepair(), false);
  h.disk.rmSync(win.join(root, 'runtime', 'models', 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17', 'tokens.txt'));
  assert.equal(await h.controller.needsRepair(), true);
});

test('successful mocked init clears the encrypted key before launching; launch and logs contain no key', async () => {
  const h = controllerFixture();
  await h.controller.start();
  await until(() => h.children.length === 1);
  assert.equal(h.children[0].input, `${secret}\n`);
  assert.equal(h.state().initStarted, true);
  h.children[0].stdout.emit('data', Buffer.from(`output ${secret.slice(0, 8)}`));
  h.children[0].stdout.emit('data', Buffer.from(secret.slice(8)));
  h.children[0].emit('close', 0);
  await until(() => h.wakeCalls.length === 1);
  assert.equal(h.keyAtWake, '', 'temporary key is gone before the launcher is called');
  assert.equal(h.keyStore.read(), '');
  assert.equal(h.state().phase, 'ready');
  assert.ok(h.state().progress.total > 0, 'reused first-stage packages retain a nonzero byte total');
  assert.equal(h.state().progress.done, h.state().progress.total, 'ready reports every first-stage byte complete');
  h.launcher.readLaunchConfig(launchPath);
  assert.ok(!h.disk.readFileSync(launchPath, 'utf8').includes(secret));
  assert.ok(!h.disk.readFileSync(win.join(userData, 'logs', 'first-run.log'), 'utf8').includes(secret));
});

test('failed mocked init retains encrypted key for retry and writes no launch file', async () => {
  const h = controllerFixture();
  await h.controller.start();
  await until(() => h.children.length === 1);
  h.children[0].emit('close', 2);
  await until(() => h.state().phase === 'error');
  assert.equal(h.keyStore.read(), secret);
  assert.equal((await h.invoke('save-key', 'replacement')).ok, false, 'init lock stays set after failure');
  assert.equal(h.disk.existsSync(launchPath), false);
  assert.equal(h.wakeCalls.length, 0);
});

test('IPC rejects foreign senders and locks key/location changes during init through ready', async () => {
  const h = controllerFixture({ storedKey: false });
  assert.equal(h.invoke('get-state', undefined, false), null);
  assert.equal((await h.invoke('save-key', secret, false)).ok, false);
  assert.equal((await h.invoke('test-key', secret, false)).status, 'error');
  assert.equal((await h.invoke('pick-folder', undefined, false)).ok, false);
  assert.equal(h.dialogs, 0);
  await h.controller.start();
  await until(() => h.state().phase === 'awaiting-key');
  assert.equal((await h.invoke('meet')).ok, false);
  assert.equal((await h.invoke('save-key', secret)).ok, true);
  await until(() => h.children.length === 1);
  assert.equal((await h.invoke('save-key', 'replacement')).ok, false);
  assert.equal((await h.invoke('test-key', secret)).status, 'error');
  assert.equal((await h.invoke('pick-folder')).ok, false);
  assert.equal(h.dialogs, 0);
  h.children[0].emit('close', 0);
  await until(() => h.state().phase === 'ready');
  assert.equal((await h.invoke('save-key', secret)).ok, false);
  assert.equal((await h.invoke('pick-folder')).ok, false);
  assert.equal((await h.invoke('meet')).ok, true);
  assert.equal(h.meetCalls, 1);
  assert.equal(h.invoke('get-state'), null);
});

test('existing data uses its own key and disables key actions without requiring a temporary key', async () => {
  const h = controllerFixture({ existingConfig: true, storedKey: false });
  await h.controller.start();
  await until(() => h.children.length === 1);
  assert.equal(h.children[0].input, '');
  assert.equal((await h.invoke('save-key', secret)).ok, false);
  assert.equal((await h.invoke('test-key', secret)).status, 'error');
  h.children[0].emit('close', 0);
  await until(() => h.wakeCalls.length === 1);
  assert.equal(h.keyStore.read(), '');
});

const existingConfigSecret = 'fixture-key-ends-in-Z9q7';
for (const [name, configKey, filled] of [
  ['saved', existingConfigSecret, true], ['missing', undefined, false], ['blank', '   ', false],
]) {
  test('existing configuration reports only key presence: ' + name, async () => {
    const h = controllerFixture({ existingConfig: true, configKey, storedKey: false });
    await h.controller.start(true);
    await until(() => h.children.length === 1);
    assert.deepEqual(plain(h.state().key), { filled });
    assert.equal(h.children[0].input, '');
    h.children[0].emit('close', 0);
    await until(() => h.controller.job === null);
    assert.deepEqual(plain(h.state().key), { filled });
    const logs = h.disk.readFileSync(win.join(userData, 'logs', 'first-run.log'), 'utf8');
    const exposed = JSON.stringify(h.updates) + logs;
    assert.ok(!exposed.includes(existingConfigSecret));
    assert.ok(!exposed.includes(existingConfigSecret.slice(-4)));
  });
}

test('runtime repair stops on the third report per piece and resets at backend ready', async () => {
  const h = controllerFixture({ existingConfig: true, storedKey: false, fakeDownloads: true, autoReady: false });
  const first = 'outfit-mp-summer-uniform';
  const second = 'deepseek-search';
  for (const entry of h.controller.manifest.pieces.filter(p => [first, second].includes(p.id))) {
    for (const file of entry.files) file.sources = [{ host: 'fixture', url: 'http://127.0.0.1:23457/fixture' }];
  }
  const finishInitialization = async (childCount) => {
    await until(() => h.children.length === childCount);
    h.children.at(-1).emit('close', 0);
    await until(() => h.controller.job === null);
  };
  await h.controller.start();
  await finishInitialization(1);

  const expectRepair = async (piece) => {
    const priorChildren = h.children.length;
    const expected = [...h.installs, piece];
    h.missing(piece);
    await finishInitialization(priorChildren + 1);
    assert.deepEqual(h.installs, expected);
    assert.equal(h.state().repairing, true);
  };
  const expectLimit = async (piece) => {
    const priorChildren = h.children.length;
    const priorInstalls = [...h.installs];
    h.missing(piece);
    await until(() => h.state().phase === 'error');
    assert.equal(h.state().item, piece);
    assert.deepEqual(plain(h.state().error), { kind: 'repairLimit' });
    assert.equal(h.state().repairing, false);
    assert.equal(h.state().activity, null);
    assert.deepEqual(plain(h.invoke('retry')), { ok: false });
    await tick();
    assert.equal(h.children.length, priorChildren);
    assert.deepEqual(h.installs, priorInstalls);
  };

  await expectRepair(first);
  await expectRepair(first);
  await expectLimit(first);
  await expectRepair(second);
  await expectRepair(second);
  h.ready();
  assert.equal(h.state().phase, 'ready');
  assert.equal(h.state().repairing, false);
  await expectRepair(second);
  await expectRepair(second);
  await expectLimit(second);
});

const spirit = 'outfit-mp-spirit-dress';
const downloadBytes = (piece) => piece.files.reduce((sum, file) => sum + file.size, 0);
const firstRunLog = (h) => h.disk.readFileSync(win.join(userData, 'logs', 'first-run.log'), 'utf8');
function removePiece(h, id) {
  const piece = h.controller.manifest.pieces.find((item) => item.id === id);
  h.disk.rmSync(win.join(root, 'runtime', piece.target, piece.ready_file));
  return piece;
}

test('continuing the background downloads asks only for what is missing and logs why it cannot start', async () => {
  const h = controllerFixture({ fakeDownloads: true });
  const piece = removePiece(h, spirit);
  const need = piece.extracted.bytes + downloadBytes(piece) + GiB;
  assert.ok(need < MIN_FREE_BYTES);
  h.free = need - 1;
  await h.controller.startBackground();
  assert.deepEqual(plain(h.controller.state.error), { kind: 'space', need, free: need - 1 });
  assert.match(firstRunLog(h), /not enough free space for the background downloads: \d+\.\d\d GiB needed, \d+\.\d\d GiB free/);
  assert.equal(h.installs.length, 0);
  h.free = need;
  await h.controller.startBackground();
  await until(() => h.controller.job === null);
  assert.deepEqual(h.installs, [spirit]);
});

test('a complete installation asks for no free space when the client starts', async () => {
  const h = controllerFixture();
  h.free = 0;
  await h.controller.startBackground();
  await until(() => h.controller.job === null);
  assert.deepEqual(h.needs, [0]);
  assert.equal(h.controller.state.error, null);
});

test('downloads and half unpacked folders already written are not asked for again', async () => {
  const h = controllerFixture();
  const piece = removePiece(h, spirit);
  const partDownload = win.join(root, 'downloads', spirit, `${piece.files[0].name}.part`);
  const halfUnpacked = win.join(root, 'runtime', `${piece.target}.partial`, 'half.bin');
  h.disk.writeFileSync(partDownload, 'x');
  h.disk.writeFileSync(halfUnpacked, 'y');
  h.sizes.set(win.resolve(partDownload).toLowerCase(), downloadBytes(piece));
  h.sizes.set(win.resolve(halfUnpacked).toLowerCase(), 1000);
  h.free = 0;
  await h.controller.startBackground();
  assert.deepEqual(h.needs, [piece.extracted.bytes - 1000 + GiB]);
});

test('after a client update only the new program and the margin are needed', async () => {
  const h = controllerFixture({ existingConfig: true, storedKey: false });
  const sourceVersion = win.join('G:\\FlowResources', 'rinne-app', 'rinne-app.json');
  h.disk.writeFileSync(sourceVersion, JSON.stringify({ version: 'flow-fixture-v2' }));
  h.sizes.set(win.resolve(sourceVersion).toLowerCase(), 300_000_000);
  assert.equal(await h.controller.needsRepair(), true);
  await h.controller.start(true);
  await until(() => h.children.length === 1);
  assert.deepEqual(h.needs, [300_000_000 + GiB]);
  h.children[0].emit('close', 0);
  await until(() => h.controller.job === null);
});

const newVersion = (h) => h.disk.writeFileSync(win.join('G:\\FlowResources', 'rinne-app', 'rinne-app.json'), JSON.stringify({ version: 'flow-fixture-v2' }));
/** Errors have to be made in the controller's own context to be read as errors there. */
const contextError = (h, message, fields) => Object.assign(new (h.controller.state.constructor.constructor('return Error')())(message), fields);
const finishStart = async (h) => {
  await until(() => h.children.length === 1);
  h.children[0].emit('close', 0);
  await until(() => h.controller.job === null);
  assert.equal(h.controller.state.phase, 'ready');
};

test('an update that only puts a new program in stays marked until chat opens', async () => {
  const h = controllerFixture({ existingConfig: true, storedKey: false, fakeDownloads: true });
  newVersion(h);
  await h.controller.start(true);
  assert.equal(h.state().updating, true);
  assert.equal(h.state().repairing, true);
  await finishStart(h);
  await until(() => h.meetCalls === 1);
  assert.equal(h.controller.state.updating, false);
  assert.equal(h.controller.state.repairing, false);
  // A part reported lost afterwards is an ordinary repair.
  h.missing('outfit-mp-summer-uniform');
  await until(() => h.state()?.repairing === true);
  assert.equal(h.state().updating, false);
  await until(() => h.children.length === 2);
  h.children[1].emit('close', 0);
  await until(() => h.controller.job === null);
});

const moveNote = { from: 'G:\\Old\\RinneEden', to: root, stage: 'switched', toCreated: false, fromOwned: false, keptAt: null };

test('an update asks the listening recorder to quit while the old program is still there', async () => {
  const h = controllerFixture({ existingConfig: true, storedKey: false, fakeDownloads: true });
  newVersion(h);
  const installed = h.disk.readFileSync(win.join(root, 'runtime', 'app', 'rinne-app.json'), 'utf8');
  await h.controller.start(true);
  await finishStart(h);
  assert.deepEqual(plain(h.recorderQuits), [{ root, appVersion: installed }]);
});

test('a new installation and an unchanged start have no recorder to ask', async () => {
  const fresh = controllerFixture({ fakeDownloads: true });
  fresh.disk.rmSync(win.join(root, 'runtime', 'app', 'rinne-app.json'));
  await fresh.controller.start();
  await until(() => fresh.children.length === 1);
  assert.equal(fresh.recorderQuits.length, 0);
});

test('after a finished move Rinne opens the chat by herself, and the page says where the old data stays (MON-283)', async () => {
  const h = controllerFixture({ existingConfig: true, storedKey: false, fakeDownloads: true });
  h.recovery = { kind: 'finished', note: moveNote, keptAt: 'G:\\Old\\RinneEden\\data-old' };
  await h.controller.start(false);
  assert.equal(h.state().move.step, 'done');
  assert.equal(h.state().move.keptAt, 'G:\\Old\\RinneEden\\data-old');
  await finishStart(h);
  await until(() => h.meetCalls === 1);
});

test('a move that was cut off shows the reason, waits for Continue, then Rinne wakes by herself (MON-283)', async () => {
  const h = controllerFixture({ existingConfig: true, storedKey: false, fakeDownloads: true });
  h.recovery = { kind: 'rolled-back', note: { ...moveNote, stage: 'copying' } };
  await h.controller.start(false);
  assert.equal(h.state().move.step, 'failed');
  assert.equal(h.state().move.reason, 'interrupted');
  assert.equal(h.children.length, 0, 'nothing starts behind the message');
  assert.equal((await h.invoke('retry')).ok, false, 'Retry does not skip the message');
  assert.equal((await h.invoke('move-continue')).ok, true);
  assert.equal(h.state().move, null);
  await finishStart(h);
  await until(() => h.meetCalls === 1);
  assert.equal((await h.invoke('move-continue')).ok, false, 'only a failed move can be continued');
});

test('a repair for lost files, and any new installation, is not an update', async (t) => {
  const cases = [
    ['the same version with a part lost', true, (h) => removePiece(h, 'python')],
    ['the program folder lost', true, (h) => { newVersion(h); h.disk.rmSync(win.join(root, 'runtime', 'app', 'rinne-app.json')); }],
    ['a new version and a part lost as well', true, (h) => { newVersion(h); removePiece(h, 'python'); }],
    ['no repair was asked for', false, (h) => newVersion(h)],
  ];
  for (const [name, repairing, damage] of cases) {
    await t.test(name, async () => {
      const h = controllerFixture({ existingConfig: true, storedKey: false, fakeDownloads: true });
      damage(h);
      await h.controller.start(repairing);
      assert.equal(h.state().repairing, repairing);
      assert.equal(h.state().updating, false);
      await finishStart(h);
    });
  }
});

test('an update stopped by a held file says so, and can be retried', async () => {
  const h = controllerFixture({ existingConfig: true, storedKey: false });
  newVersion(h);
  h.appError = contextError(h, "EBUSY: resource busy or locked, rename 'app' -> 'app.previous'", { code: 'EBUSY' });
  await h.controller.start(true);
  await until(() => h.controller.job === null);
  assert.equal(h.state().phase, 'error');
  assert.deepEqual(plain(h.state().error), { kind: 'download', reason: 'file_in_use' });
  assert.match(firstRunLog(h), /download stopped: EBUSY: resource busy or locked, rename 'app' -> 'app\.previous'/);
  assert.equal((await h.invoke('retry')).ok, true);
  await finishStart(h);
  await until(() => h.meetCalls === 1);
  assert.equal(h.controller.state.updating, false);
  assert.equal(h.controller.state.error, null);
});

test('updates ask about legacy import for missing or false legacySettled, even after closing', async () => {
  for (const settled of [undefined, false]) {
    const h = controllerFixture({ existingConfig: true, storedKey: false, askOldVersion: true });
    const state = win.join(userData, 'rinne-first-run.json');
    h.storage.writeJson(state, { ...h.storage.loadState(userData), legacySettled: settled });
    newVersion(h);
    await h.controller.start(true);
    await until(() => h.state().legacy?.updatePrompt && h.controller.job === null);
    assert.equal(h.wakeCalls.length, 0);
    assert.equal((await h.invoke('pick-folder')).ok, false);
    assert.equal((await h.invoke('save-key', secret)).ok, false);
    assert.equal(h.storage.loadState(userData).updatePending, true);
    h.controller.stop();
    h.controller = h.makeController();
    assert.equal(await h.controller.needsRepair(), true, 'backend files were already updated');
    await h.controller.start(true);
    await until(() => h.state().legacy?.updatePrompt && h.controller.job === null);
    assert.equal((await h.invoke('legacy', 'skip')).ok, true);
    await finishStart(h);
    await until(() => h.meetCalls === 1);
    assert.equal(h.storage.loadState(userData).legacySettled, true);
    assert.equal(await h.controller.needsRepair(), false);
  }
});

test('a settled updated user goes directly to chat; a fresh setup still waits for Meet', async () => {
  const update = controllerFixture({ existingConfig: true, storedKey: false, askOldVersion: true });
  update.storage.writeJson(win.join(userData, 'rinne-first-run.json'), {
    ...update.storage.loadState(userData), legacySettled: true,
  });
  newVersion(update);
  await update.controller.start(true);
  await finishStart(update);
  await until(() => update.meetCalls === 1);
  assert.equal(update.updates.some((state) => state.legacy?.updatePrompt), false);
  const fresh = controllerFixture({ storedKey: false, askOldVersion: true });
  await fresh.controller.start();
  await until(() => fresh.state().phase === 'legacy' && fresh.controller.job === null);
  assert.equal(fresh.state().legacy.updatePrompt, false);
  await fresh.invoke('legacy', 'skip');
  await until(() => fresh.state().phase === 'awaiting-key');
  assert.equal(fresh.meetCalls, 0);
  await fresh.invoke('save-key', secret);
  await finishStart(fresh);
  assert.equal(fresh.meetCalls, 0);
  assert.equal((await fresh.invoke('meet')).ok, true);
  assert.equal(fresh.meetCalls, 1);
});

test('accepting the update question hands off to the Settings restart path', async () => {
  const h = controllerFixture({ existingConfig: true, storedKey: false, askOldVersion: true });
  newVersion(h);
  await h.controller.start(true);
  await until(() => h.state().legacy?.updatePrompt && h.controller.job === null);
  assert.equal((await h.invoke('legacy', 'restart-import')).ok, true);
  assert.deepEqual(h.importRestarts, [root]);
  assert.equal(h.wakeCalls.length, 0);
  assert.equal(h.dialogs, 0);
  assert.equal(h.storage.loadState(userData).updatePending, true);
  h.legacy.writeImportRequest(userData, { root, movedTo: null });
  h.controller.stop();
  h.controller = h.makeController();
  await h.controller.start(false);
  await until(() => h.state().legacy?.replacing && h.controller.job === null);
  assert.equal(h.state().legacy.updatePrompt, false);
  assert.equal(h.state().updating, true);
  assert.equal(h.wakeCalls.length, 0);
});

test('a held file, a full disk and the network each have a code of their own; the original text only goes to the log', () => {
  const h = controllerFixture();
  const shown = (message, fields, kind) => {
    h.controller.fail(contextError(h, message, fields), kind);
    return h.controller.state.error.reason;
  };
  for (const code of ['EBUSY', 'EPERM', 'EACCES']) assert.equal(shown(`${code}: rename`, { code }), 'file_in_use');
  assert.equal(shown('ENOSPC: no space left on device, write', { code: 'ENOSPC' }), 'disk_full');
  assert.equal(shown('size or sha256 mismatch', {}), 'size or sha256 mismatch');
  assert.equal(shown('connect EACCES', { code: 'EACCES', from: 'network' }), 'network');
  assert.equal(shown('EPERM: operation not permitted, mkdir', { code: 'EPERM' }, 'location'), 'not_writable');
  assert.match(firstRunLog(h), /ENOSPC: no space left on device, write \(ENOSPC\) -> disk_full/);
});

test('choosing another location asks for a new installation; choosing the current one again does not', async () => {
  const h = controllerFixture({ storedKey: false, fakeDownloads: true });
  await h.controller.start();
  await until(() => h.state().phase === 'awaiting-key');
  const piece = removePiece(h, spirit);
  const current = piece.extracted.bytes + downloadBytes(piece) + GiB;
  h.free = current;
  h.pick = root;
  assert.equal((await h.invoke('pick-folder')).ok, true);
  assert.equal(h.needs.at(-1), current);
  h.pick = 'G:\\OtherPlace';
  assert.equal((await h.invoke('pick-folder')).ok, false);
  assert.deepEqual(plain(h.state().error), { kind: 'space', need: MIN_FREE_BYTES, free: current });
  assert.equal(h.state().root, root);
  h.free = MIN_FREE_BYTES;
  assert.equal((await h.invoke('pick-folder')).ok, true);
  assert.equal(h.needs.at(-1), MIN_FREE_BYTES);
  assert.equal(h.state().root, 'G:\\OtherPlace');
  await until(() => h.controller.job === null);
});

test('retry after a failed first check checks again instead of installing into an empty path', async () => {
  const h = controllerFixture({ storedKey: false });
  h.disk.rmSync(win.join(userData, 'rinne-first-run.json'));
  h.free = 0;
  await h.controller.start();
  assert.deepEqual(plain(h.state().error), { kind: 'space', need: MIN_FREE_BYTES, free: 0 });
  assert.equal((await h.invoke('retry')).ok, true);
  await tick();
  assert.equal((await h.invoke('save-key', secret)).ok, true);
  await tick();
  assert.deepEqual(h.ownedDirs, [], 'nothing is created without a checked location');
  h.free = MIN_FREE_BYTES;
  assert.equal((await h.invoke('retry')).ok, true);
  await until(() => h.children.length === 1);
  assert.ok(h.ownedDirs.length > 0 && h.ownedDirs.every((directory) => directory.startsWith(root)));
  h.children[0].emit('close', 0);
  await until(() => h.controller.job === null);
});

test('a download stopped by the network is one plain sentence on screen, with the reason in the log', async () => {
  const h = controllerFixture();
  // The controller runs in its own context, so the errors are made with that context's Error.
  const Made = h.controller.state.constructor.constructor('return Error')();
  h.controller.fail(Object.assign(new Made('source idle'), { from: 'network' }));
  assert.deepEqual(plain(h.controller.state.error), { kind: 'download', reason: 'network' });
  assert.match(firstRunLog(h), /download stopped: source idle/);
  h.controller.fail(Object.assign(new Made('size or sha256 mismatch'), { from: 'content' }));
  assert.deepEqual(plain(h.controller.state.error), { kind: 'download', reason: 'size or sha256 mismatch' });
  for (const language of ['zh', 'en']) {
    const words = JSON.parse(fs.readFileSync(`src/renderer/src/locales/${language}/translation.json`, 'utf8')).firstRun;
    assert.ok(words.downloadNetworkError.includes(words.retry), `${language} names the button`);
  }
});

test('a background download failure leaves its reason in the log', async () => {
  const h = controllerFixture({ fakeDownloads: true });
  for (const file of removePiece(h, spirit).files) file.sources.forEach((source) => { source.url = null; });
  await h.controller.startBackground();
  await until(() => h.controller.job === null);
  assert.deepEqual(plain(h.controller.state.error), { kind: 'download', reason: 'source_unavailable' });
  assert.match(firstRunLog(h), /background downloads stopped: source_unavailable/);
});

test('the first-run page shows tools and web search as a new installation starts with them, and writes neither', async () => {
  const stateApi = compile('src/renderer/src/utils/settings-api-state.ts');
  const { FirstRunSettings } = compile('src/renderer/src/components/first-run/first-run-settings.ts',
    { '../../utils/settings-api-state': stateApi });
  const calls = [];
  const state = { revision: 1, phase: 'awaiting-key', existingConfig: false, initStarted: false, key: { filled: false }, model: 'deepseek-chat' };
  const bridge = new Proxy({ onState: () => () => {}, getState: async () => state }, {
    get: (target, name) => target[name] ?? (async () => { calls.push(String(name)); return { ok: true }; }),
  });
  const session = new FirstRunSettings(bridge, () => {});
  session.start();
  await until(() => session.snapshot);
  assert.equal(session.snapshot.use_mcpp, true);
  assert.equal(session.value('search_enabled'), true);
  assert.equal(session.snapshot.official_route_enabled, false);
  assert.equal(session.value('cny_line'), null);
  session.setField('search_enabled', false);
  assert.equal(session.value('search_enabled'), true);
  assert.deepEqual(plain(session.draft), {});
  assert.deepEqual(calls, []);
  session.dispose();
});

const settingsText = (agent) => stringify({ character_config: { agent_config: {
  llm_configs: { deepseek_llm: { llm_api_key: 'x' } }, agent_settings: { basic_memory_agent: agent } } } });

for (const [name, existingConfig, agent, shown] of [
  ['a new installation: the program\'s own file', false,
    { use_mcpp: true, mcp_enabled_servers: ['deepseek-search', 'audio-player'], usage_today: { cny_reminder_line: 30 } },
    { useMcpp: true, webSearch: true, cnyLine: 30 }],
  ['existing data with search off and no line', true,
    { use_mcpp: true, mcp_enabled_servers: ['audio-player'], usage_today: { cny_reminder_line: null } },
    { useMcpp: true, webSearch: false, cnyLine: null }],
  ['existing data with the old search name and tools off', true,
    { use_mcpp: false, mcp_enabled_servers: ['ddg-search'] },
    { useMcpp: false, webSearch: true, cnyLine: null }],
]) {
  test('the first-run page is told what the settings file says, and the file is not written: ' + name, async () => {
    const h = controllerFixture({ existingConfig });
    const factory = win.join('G:\\FlowResources', 'rinne-app', 'conf.yaml');
    const data = win.join(root, 'data', 'conf.yaml');
    const file = existingConfig ? data : factory;
    // The other file says something else, so reading the wrong one shows.
    h.disk.writeFileSync(factory, settingsText({ use_mcpp: false, mcp_enabled_servers: [], usage_today: { cny_reminder_line: 99 } }));
    h.disk.writeFileSync(file, settingsText(agent));
    await h.controller.start();
    await until(() => h.children.length === 1);
    assert.deepEqual(plain(h.state().shown), shown);
    assert.equal(h.disk.readFileSync(file, 'utf8'), settingsText(agent));
    h.children[0].emit('close', 0);
    await until(() => h.controller.job === null);

    const stateApi = compile('src/renderer/src/utils/settings-api-state.ts');
    const { FirstRunSettings } = compile('src/renderer/src/components/first-run/first-run-settings.ts',
      { '../../utils/settings-api-state': stateApi });
    const session = new FirstRunSettings({ onState: () => () => {}, getState: async () => h.state() }, () => {});
    session.start();
    await until(() => session.snapshot);
    assert.deepEqual([session.snapshot.use_mcpp, session.value('search_enabled'), session.value('cny_line')],
      [shown.useMcpp, shown.webSearch, shown.cnyLine]);
    session.dispose();
  });
}

test('with a settings file that cannot be read the page keeps its usual display', async () => {
  const h = controllerFixture({ existingConfig: true, storedKey: false });
  h.disk.writeFileSync(win.join(root, 'data', 'conf.yaml'), 'character_config: [unclosed');
  await h.controller.start();
  await until(() => h.children.length === 1);
  assert.equal(h.state().shown, undefined);
  h.children[0].emit('close', 0);
  await until(() => h.controller.job === null);
});

// MON-276: the "have you used an older version?" step.  The importer is a fake process.
const OLD = 'G:\\OldRinne';
const summaryLine = (extra = {}) => `@@RINNE_CLIENT@@ ${JSON.stringify({
  event: 'import_summary', chat_days: 12, diaries: 5, album_files: 3, total_bytes: 4096, pending_diary_days: 9,
  estimated_yuan: 0.6, offer_recent_only: true, deepseek_key: 'none', old_backend_running: false,
  custom_assets: { backgrounds: 1 }, notes: ['official_key_only_in_launch_script'], ...extra,
})}\n`;
const errorLine = (reason) => `@@RINNE_CLIENT@@ ${JSON.stringify({ event: 'import_error', reason })}\n`;
function answer(child, line, code = 0) { child.stdout.emit('data', line); child.emit('close', code); }
const flag = (child, name) => child.args[child.args.indexOf(name) + 1];

test('a new installation asks about an older version before anything is initialised', async () => {
  const h = controllerFixture({ askOldVersion: true, storedKey: false });
  await h.controller.start();
  await until(() => h.controller.job === null);
  assert.equal(h.state().phase, 'legacy');
  assert.equal(h.state().legacy.step, 'choose');
  assert.equal(h.children.length, 0);
  // Saving a key does not answer the question.
  assert.equal((await h.invoke('save-key', secret)).ok, true);
  await tick();
  assert.equal(h.state().phase, 'legacy');
  assert.equal(h.children.length, 0);
  assert.equal((await h.invoke('legacy', 'skip', false)).ok, false, 'foreign sender');
  assert.equal((await h.invoke('legacy', 'skip')).ok, true);
  await until(() => h.children.length === 1);
  assert.ok(h.children[0].args.includes('open_llm_vtuber.data_root'));
  assert.equal(h.children[0].input, `${secret}\n`);
  h.children[0].emit('close', 0);
  await until(() => h.controller.job === null);
  assert.equal(h.state().legacy, null);
});

const initTemplate = win.join(root, 'runtime', 'app', 'conf.yaml');
const languageHeader = 'character_config: # 角色配置\r\n';
const baseTemplate = `# 模板\r\n${languageHeader}    character_name: Rinne\r\n    enabled: True\r\n\r\nother:\r\n  reply_language: 'ja' # unrelated\r\n`;
const languageLine = "    reply_language: 'zh' # 回复语言\r\n";

[false, true].forEach((withLanguage) => {
  ['en', 'ja', 'zh'].forEach((replyLanguage) => {
    test(`fresh ${replyLanguage} initialization preserves template bytes (field present: ${withLanguage})`, async () => {
      const h = controllerFixture({ replyLanguage });
      const original = withLanguage
        ? baseTemplate.replace('    enabled:', `${languageLine}    enabled:`) : baseTemplate;
      h.disk.writeFileSync(initTemplate, original);
      await h.controller.start();
      await until(() => h.children.length === 1);
      const template = flag(h.children[0], '--template');
      let expected = original;
      if (replyLanguage !== 'zh') {
        expected = withLanguage
          ? original.replace(languageLine, languageLine.replace("'zh'", `'${replyLanguage}'`))
          : original.replace(languageHeader, `${languageHeader}    reply_language: '${replyLanguage}'\r\n`);
      }
      assert.deepEqual(h.disk.readFileSync(template), Buffer.from(expected));
      assert.deepEqual(h.disk.readFileSync(initTemplate), Buffer.from(original));
      assert.equal(template === initTemplate, replyLanguage === 'zh');
      h.children[0].emit('close', 0);
      await until(() => h.controller.job === null);
      assert.equal(h.disk.existsSync(template), replyLanguage === 'zh');
    });
  });
});

['validation', 'prepare', 'cleanup'].forEach((templateFailure) => {
  test(`reply language template ${templateFailure} failure does not stop initialization`, async () => {
    const h = controllerFixture({ replyLanguage: 'ja', templateFailure });
    // Updating an anchored character block would change both copies of the language.
    if (templateFailure === 'validation') {
      h.disk.writeFileSync(initTemplate, "character_config:\n  &character\n  reply_language: 'zh'\nother: *character\n");
    }
    await h.controller.start();
    await until(() => h.children.length === 1);
    const template = flag(h.children[0], '--template');
    assert.equal(template === initTemplate, templateFailure !== 'cleanup');
    h.children[0].emit('close', 0);
    await until(() => h.controller.job === null);
    assert.notEqual(h.state().phase, 'error');
    assert.match(firstRunLog(h), templateFailure === 'cleanup'
      ? /Unable to remove the temporary/u : /initializing with the original template/u);
    assert.equal(h.children.length, 1);
  });
});

test('existing data is never asked about an older version', async () => {
  const h = controllerFixture({ askOldVersion: true, existingConfig: true, replyLanguage: 'ja' });
  const config = win.join(root, 'data', 'conf.yaml');
  const original = h.disk.readFileSync(config, 'utf8');
  await h.controller.start();
  await until(() => h.children.length === 1);
  assert.ok(h.children[0].args.includes('open_llm_vtuber.data_root'));
  h.children[0].emit('close', 0);
  await until(() => h.controller.job === null);
  assert.equal(flag(h.children[0], '--template'), win.join(root, 'runtime', 'app', 'conf.yaml'));
  assert.equal(h.disk.readFileSync(config, 'utf8'), original);
});

test('a remembered old folder is checked at once and imported; the typed key goes by stdin only', async () => {
  const h = controllerFixture({ askOldVersion: true, storedKey: false });
  h.disk.writeFileSync(win.join(OLD, 'conf.yaml'), 'old');
  h.disk.writeFileSync(win.join(userData, 'rinne-backend-location.json'), JSON.stringify({ path: OLD }));
  await h.controller.start();
  await until(() => h.children.length === 1);
  const inspect = h.children[0];
  assert.deepEqual(plain(inspect.args), ['-X', 'utf8', '-m', 'open_llm_vtuber.legacy_import', 'inspect',
    '--source', OLD, '--data-root', win.join(root, 'data'), '--program-root', win.join(root, 'runtime', 'app')]);
  assert.equal(inspect.options.env.PYTHONPATH, win.join(root, 'runtime', 'app', 'src'));
  assert.equal(h.state().legacy.step, 'checking');
  assert.equal((await h.invoke('pick-folder')).ok, false, 'no location change while reading the old folder');
  answer(inspect, summaryLine({ deepseek_key: 'required' }));
  await until(() => h.state().legacy.step === 'found');
  assert.deepEqual(plain(h.state().legacy.summary), {
    chatDays: 12, diaries: 5, albumFiles: 3, totalBytes: 4096, pendingDiaryDays: 9, estimatedYuan: 0.6,
    offerRecentOnly: true, deepseekKey: 'required', oldBackendRunning: false, noChatHistory: false,
    officialKeyOnlyInScript: true, hasCustomAssets: true, usedQQ: false,
  });
  assert.equal((await h.invoke('legacy', 'import')).ok, false, 'chat needs a key first');
  assert.equal((await h.invoke('save-key', secret)).ok, true);
  const importing = h.invoke('legacy', 'import-recent');
  await until(() => h.children.length === 2);
  const child = h.children[1];
  for (const argument of ['import', '--recent-only', '--key-from-stdin']) assert.ok(child.args.includes(argument), argument);
  assert.ok(!child.args.includes('--current-config') && !child.args.includes(secret));
  assert.equal(child.input, `${secret}\n`);
  assert.equal(h.state().legacy.step, 'copying');
  assert.equal((await h.invoke('save-key', 'other-key-123456')).ok, false);
  assert.equal((await h.invoke('legacy', 'skip')).ok, false);
  child.stdout.emit('data', '@@RINNE_CLIENT@@ {"event":"import_progress","copied_bytes":1024,"total_bytes":4096}\n');
  assert.deepEqual(plain(h.state().legacy.copied), { done: 1024, total: 4096 });
  child.stderr.emit('data', `an importer log line with ${secret}\n`);
  h.disk.writeFileSync(win.join(root, 'data', 'conf.yaml'), 'imported');
  answer(child, '@@RINNE_CLIENT@@ {"event":"import_done","files":3,"bytes":4096}\n');
  assert.equal((await importing).ok, true);
  await until(() => h.children.length === 3);
  assert.ok(h.children[2].args.includes('open_llm_vtuber.data_root'));
  assert.equal(h.children[2].input, '', 'the imported configuration is not rewritten');
  assert.equal(h.state().legacy.step, 'done');
  assert.equal(h.state().existingConfig, true);
  assert.equal((await h.invoke('save-key', secret)).ok, false);
  h.children[2].emit('close', 0);
  await until(() => h.controller.job === null);
  assert.equal(h.state().phase, 'ready');
  assert.equal(h.keyStore.read(), '');
  assert.ok(!firstRunLog(h).includes(secret));
  assert.ok(!JSON.stringify(h.updates).includes(secret));
});

test('importer reasons become plain error codes and a running old version blocks the import', async () => {
  const h = controllerFixture({ askOldVersion: true, storedKey: false });
  h.pick = OLD;
  await h.controller.start();
  await until(() => h.controller.job === null);
  let action = h.invoke('legacy', 'choose');
  await until(() => h.children.length === 1);
  answer(h.children[0], errorLine('packaged_app'), 1);
  await action;
  assert.deepEqual([h.state().legacy.step, h.state().legacy.error], ['choose', 'not_old_folder']);
  action = h.invoke('legacy', 'choose');
  await until(() => h.children.length === 2);
  answer(h.children[1], summaryLine({ old_backend_running: true }));
  await action;
  assert.equal((await h.invoke('legacy', 'import')).ok, false);
  action = h.invoke('legacy', 'check');
  await until(() => h.children.length === 3);
  answer(h.children[2], summaryLine({ deepseek_key: 'optional' }));
  await action;
  assert.deepEqual([h.state().legacy.step, h.state().legacy.error], ['found', null]);
  action = h.invoke('legacy', 'import');
  await until(() => h.children.length === 4);
  assert.ok(!h.children[3].args.includes('--key-from-stdin'), 'a key left for later is not asked of the importer');
  answer(h.children[3], errorLine('no_space'), 1);
  await action;
  assert.deepEqual([h.state().phase, h.state().legacy.step, h.state().legacy.error], ['legacy', 'found', 'no_space']);
});

test('replacing from Settings moves the data aside and puts it back when the import fails', async () => {
  const h = controllerFixture({ askOldVersion: true, existingConfig: true, storedKey: false });
  const chats = win.join(root, 'data', 'chat_history', 'new.json');
  h.disk.writeFileSync(chats, 'chats from this installation');
  h.legacy.writeImportRequest(userData, { root, movedTo: null });
  h.pick = OLD;
  await h.controller.start();
  await until(() => h.controller.job === null);
  assert.deepEqual([h.state().phase, h.state().legacy.replacing], ['legacy', true]);
  let action = h.invoke('legacy', 'choose');
  await until(() => h.children.length === 1);
  assert.equal(flag(h.children[0], '--current-config'), win.join(root, 'data', 'conf.yaml'));
  answer(h.children[0], summaryLine());
  await action;
  action = h.invoke('legacy', 'import');
  await until(() => h.children.length === 2);
  const { movedTo } = h.legacy.readImportRequest(userData);
  assert.match(movedTo, /data-搬家前-\d{8}-\d{6}$/);
  assert.deepEqual(h.recorderQuits.map((quit) => quit.root), [root], 'the recorder lets go of the data folder first');
  assert.equal(h.disk.existsSync(chats), false);
  assert.equal(h.disk.existsSync(win.join(movedTo, 'chat_history', 'new.json')), true);
  assert.equal(flag(h.children[1], '--current-config'), win.join(movedTo, 'conf.yaml'));
  // A killed importer leaves its temporary copy; the importer is asked to remove it.
  const staging = win.join(root, 'data', '.importing-20261211-120000', 'moves.json');
  h.disk.writeFileSync(staging, '[]');
  answer(h.children[1], errorLine('file_in_use'), 1);
  await until(() => h.children.length === 3);
  assert.deepEqual([...h.children[2].args].slice(3), ['open_llm_vtuber.legacy_import', 'cleanup', '--data-root', win.join(root, 'data')]);
  h.disk.rmSync(staging);
  h.children[2].emit('close', 0);
  await action;
  assert.equal(h.disk.existsSync(chats), true, 'the data is back');
  assert.equal(h.legacy.readImportRequest(userData).movedTo, null);
  assert.equal(h.state().legacy.error, 'file_in_use');
  // Giving up keeps the current data and starts as usual.
  assert.equal((await h.invoke('legacy', 'skip')).ok, true);
  assert.equal(h.legacy.readImportRequest(userData), null);
  await until(() => h.children.length === 4);
  assert.ok(h.children[3].args.includes('open_llm_vtuber.data_root'));
  h.children[3].emit('close', 0);
  await until(() => h.controller.job === null);
});

test('after a restart a finished import is not repeated, and an unfinished one is offered again', async () => {
  const aside = win.join(root, 'data-搬家前-20261211-120000');
  const finished = controllerFixture({ askOldVersion: true, existingConfig: true });
  finished.disk.writeFileSync(win.join(aside, 'conf.yaml'), 'before');
  finished.legacy.writeImportRequest(userData, { root, movedTo: aside });
  await finished.controller.start();
  await until(() => finished.children.length === 1);
  assert.ok(finished.children[0].args.includes('open_llm_vtuber.data_root'));
  assert.equal(finished.legacy.readImportRequest(userData), null);
  finished.children[0].emit('close', 0);
  await until(() => finished.controller.job === null);

  const unfinished = controllerFixture({ askOldVersion: true, storedKey: false });
  unfinished.disk.writeFileSync(win.join(aside, 'conf.yaml'), 'before');
  unfinished.legacy.writeImportRequest(userData, { root, movedTo: aside });
  await unfinished.controller.start();
  await until(() => unfinished.controller.job === null);
  assert.deepEqual([unfinished.state().phase, unfinished.state().legacy.replacing], ['legacy', true]);
  assert.equal((await unfinished.invoke('legacy', 'skip')).ok, true);
  assert.equal(unfinished.disk.existsSync(win.join(root, 'data', 'conf.yaml')), true);
  await until(() => unfinished.children.length === 1);
  unfinished.children[0].emit('close', 0);
  await until(() => unfinished.controller.job === null);
});

test('a data folder that is still in use is waited for, then reported', async () => {
  let calls = 0;
  const legacy = compile('src/main/first-run/legacy.ts', {
    'node:child_process': {}, 'node:fs': {}, 'node:path': win, '../launcher/protocol': {}, './storage': {},
    'node:fs/promises': { rmdir: async () => {}, rename: async () => {
      calls += 1;
      if (calls < 3) throw Object.assign(new Error('held'), { code: 'EPERM' });
    } },
  }, { setTimeout });
  await legacy.moveDataAside(root, `${root}\\aside`, undefined, 60000, 1);
  assert.equal(calls, 3);
  calls = -1_000_000;
  await assert.rejects(legacy.moveDataAside(root, `${root}\\aside`, undefined, 5, 1), { code: 'EPERM' });
});

test('MON-276: a waiting diary is shown on the setup page and can be opened again', async () => {
  const h = controllerFixture({ autoReady: false });
  await h.controller.start();
  await until(() => h.children.length === 1);
  h.children[0].emit('close', 0);
  await until(() => h.wakeCalls.length === 1);
  assert.equal(h.state().diary, null);
  assert.deepEqual({ ...await h.invoke('show-diary') }, { ok: false });
  h.diaryWaiting({ index: 2, total: 3 });
  assert.deepEqual({ ...h.state().diary }, { index: 2, total: 3 });
  const revision = h.state().revision;
  h.diaryWaiting({ index: 2, total: 3 });
  assert.equal(h.state().revision, revision, 'an unchanged diary does not redraw the page');
  assert.deepEqual({ ...await h.invoke('show-diary') }, { ok: true });
  assert.deepEqual({ ...await h.invoke('show-diary', undefined, false) }, { ok: false });
  assert.equal(h.diaryShown, 1);
  h.ready();
  assert.equal(h.state().diary, null);
  assert.equal(h.state().phase, 'ready');
});

// Review of the import step (MON-276).

const stateFile = win.join(userData, 'rinne-first-run.json');
/** An installation that already runs, with one background download still missing. */
function installedWithMissingBackground(h) {
  const background = h.manifest.pieces.find((piece) => piece.stage === 'background');
  h.disk.rmSync(win.join(root, 'runtime', background.target, '.rinne-piece.json'));
  h.storage.writeJson(stateFile, { root, createdPaths: [], pieces: { python: true, voice: true, asr: true }, startedAt: 100,
    initStarted: true, legacySettled: true });
}

test('an import asked for in Settings does not wait for room for the background downloads', async () => {
  const h = controllerFixture({ askOldVersion: true, existingConfig: true, storedKey: false });
  installedWithMissingBackground(h);
  h.legacy.writeImportRequest(userData, { root, movedTo: null });
  h.free = 1024 ** 3;
  await h.controller.start();
  await until(() => h.controller.job === null);
  assert.deepEqual([h.state().phase, h.state().legacy.replacing, h.state().importRequested], ['legacy', true, true]);
  assert.equal(h.needs.at(-1), 0);
  assert.equal((await h.invoke('pick-folder')).ok, false, 'the location stays');
});

test('a start that fails during a requested import keeps the location and offers to keep the data', async () => {
  const h = controllerFixture({ askOldVersion: true, existingConfig: true, storedKey: false });
  installedWithMissingBackground(h);
  h.legacy.writeImportRequest(userData, { root, movedTo: null });
  // Part of the program is missing too, and there is no room to install it again.
  h.disk.rmSync(win.join(root, 'runtime', 'app', 'rinne-app.json'));
  h.free = 0;
  await h.controller.start();
  assert.deepEqual([h.state().phase, h.state().error.kind, h.state().importRequested], ['error', 'space', true]);
  assert.equal((await h.invoke('pick-folder')).ok, false);
  assert.equal((await h.invoke('legacy', 'choose')).ok, false, 'only giving up is possible here');
  assert.equal((await h.invoke('legacy', 'skip')).ok, true);
  assert.equal(h.legacy.readImportRequest(userData), null);
  await until(() => h.children.length === 1);
  assert.ok(h.children[0].args.includes('open_llm_vtuber.data_root'));
  h.children[0].emit('close', 0);
  await until(() => h.controller.job === null);
  assert.deepEqual([h.state().importRequested, h.state().initStarted], [false, true]);
});

/** Settings asked to import, and the old folder was read. */
async function replacingWithSummary(options = {}) {
  const h = controllerFixture({ askOldVersion: true, existingConfig: true, storedKey: false, ...options });
  h.disk.writeFileSync(win.join(root, 'data', 'chat_history', 'new.json'), 'chats from this installation');
  h.legacy.writeImportRequest(userData, { root, movedTo: null });
  h.pick = OLD;
  await h.controller.start();
  await until(() => h.controller.job === null);
  const choosing = h.invoke('legacy', 'choose');
  await until(() => h.children.length === 1);
  answer(h.children[0], summaryLine());
  await choosing;
  return h;
}

test('anything that goes wrong after the data was moved aside puts it back first', async () => {
  const h = await replacingWithSummary();
  h.controller.keys.read = () => { throw new Error('secure storage unavailable'); };
  assert.equal((await h.invoke('legacy', 'import')).ok, true);
  assert.equal(h.disk.existsSync(win.join(root, 'data', 'chat_history', 'new.json')), true);
  assert.equal(h.legacy.readImportRequest(userData).movedTo, null);
  assert.deepEqual([h.state().legacy.step, h.state().legacy.error, h.state().legacy.keptAt], ['found', 'failed', null]);
});

test('data that cannot be moved back is reported where it is, and giving up tries again', async () => {
  const h = await replacingWithSummary();
  const restore = h.legacy.restoreData;
  h.legacy.restoreData = async () => { throw Object.assign(new Error('held'), { code: 'EPERM' }); };
  const importing = h.invoke('legacy', 'import');
  await until(() => h.children.length === 2);
  const { movedTo } = h.legacy.readImportRequest(userData);
  answer(h.children[1], errorLine('file_in_use'), 1);
  await importing;
  assert.deepEqual([h.state().legacy.error, h.state().legacy.keptAt], ['restore_failed', movedTo]);
  assert.equal((await h.invoke('legacy', 'skip')).ok, true);
  assert.deepEqual([h.state().phase, h.state().legacy.error, h.state().legacy.keptAt], ['legacy', 'restore_failed', movedTo]);
  assert.equal(h.legacy.readImportRequest(userData).movedTo, movedTo, 'still recorded');
  h.legacy.restoreData = restore;
  assert.equal((await h.invoke('legacy', 'skip')).ok, true);
  assert.equal(h.disk.existsSync(win.join(root, 'data', 'chat_history', 'new.json')), true);
  assert.equal(h.legacy.readImportRequest(userData), null);
  await until(() => h.children.length === 3);
  h.children[2].emit('close', 0);
  await until(() => h.controller.job === null);
});

test('reading an old folder can be given up, and stops by itself after five minutes', async () => {
  const h = controllerFixture({ askOldVersion: true, storedKey: false });
  h.pick = OLD;
  await h.controller.start();
  await until(() => h.controller.job === null);
  let choosing = h.invoke('legacy', 'choose');
  await until(() => h.children.length === 1);
  h.longTimers.at(-1)();
  await choosing;
  assert.deepEqual([h.state().legacy.step, h.state().legacy.error], ['choose', 'slow_folder']);
  choosing = h.invoke('legacy', 'choose');
  await until(() => h.children.length === 2);
  const reading = h.children[1];
  let killed = false;
  // A drive that stopped answering: the process does not end when it is told to.
  reading.kill = () => { killed = true; };
  assert.equal((await h.invoke('legacy', 'import')).ok, false);
  assert.equal((await h.invoke('legacy', 'skip')).ok, true);
  assert.equal(killed, true);
  assert.equal((await choosing).ok, true);
  assert.equal(h.state().legacy, null);
  await until(() => h.state().phase === 'awaiting-key');
});

test('a remembered folder being read at start can be given up', async () => {
  const h = controllerFixture({ askOldVersion: true, storedKey: false });
  h.disk.writeFileSync(win.join(OLD, 'conf.yaml'), 'old');
  h.disk.writeFileSync(win.join(userData, 'rinne-backend-location.json'), JSON.stringify({ path: OLD }));
  await h.controller.start();
  await until(() => h.children.length === 1);
  h.children[0].kill = () => {};
  assert.equal((await h.invoke('legacy', 'skip')).ok, true);
  await until(() => h.state().phase === 'awaiting-key');
});

test('while the current data is being moved aside the page says so, not 0%', async () => {
  const h = await replacingWithSummary();
  const importing = h.invoke('legacy', 'import');
  await until(() => h.children.length === 2);
  const seen = h.updates.filter((state) => state.legacy?.step === 'copying').map((state) => state.legacy.copied);
  assert.equal(seen[0], null);
  assert.deepEqual(seen.at(-1), { done: 0, total: 4096 });
  answer(h.children[1], errorLine('no_space'), 1);
  await importing;
});

test('a key saved before giving up the import is written into the data that stays', async () => {
  const h = await replacingWithSummary({ configKey: 'configured-key-1234' });
  assert.equal((await h.invoke('save-key', secret)).ok, true);
  const skipping = h.invoke('legacy', 'skip');
  await until(() => h.children.length === 2);
  const write = h.children[1];
  assert.deepEqual([...write.args].slice(3), ['open_llm_vtuber.legacy_import', 'set-key', '--data-root', win.join(root, 'data')]);
  assert.equal(write.input, `${secret}\n`);
  write.emit('close', 0);
  assert.equal((await skipping).ok, true);
  assert.equal(h.keyStore.read(), '');
  await until(() => h.children.length === 3);
  assert.equal(h.children[2].input, '');
  h.children[2].emit('close', 0);
  await until(() => h.controller.job === null);
  assert.ok(!firstRunLog(h).includes(secret));
});

test('a key that could not be written into the settings is not thrown away', async () => {
  const h = await replacingWithSummary();
  assert.equal((await h.invoke('save-key', secret)).ok, true);
  const skipping = h.invoke('legacy', 'skip');
  await until(() => h.children.length === 2);
  h.children[1].emit('close', 1);
  await skipping;
  await until(() => h.children.length === 3);
  h.children[2].emit('close', 0);
  await until(() => h.controller.job === null);
  assert.equal(h.keyStore.read(), secret);
  assert.equal(h.state().keyNotSaved, true, 'the page says to type it again');
});

test('once a key is in the settings after all, the setup page stops asking for it', async () => {
  const h = await replacingWithSummary({ configKey: 'configured-key-1234', fakeDownloads: true });
  const settle = async (child) => {
    await until(() => h.children.length === child + 1);
    h.children[child].emit('close', 0);
    await until(() => h.controller.job === null);
  };
  assert.equal((await h.invoke('save-key', secret)).ok, true);
  const skipping = h.invoke('legacy', 'skip');
  await until(() => h.children.length === 2);
  h.children[1].emit('close', 1);
  await skipping;
  await settle(2);
  assert.equal(h.state().keyNotSaved, true);

  // A repair brings the page back. The settings still hold what they held: it still asks.
  await h.controller.repair('python');
  await settle(3);
  assert.equal(h.state().keyNotSaved, true);
  assert.equal(h.keyStore.read(), secret);

  // Typed under "Models & keys" meanwhile.
  h.disk.writeFileSync(win.join(root, 'data', 'conf.yaml'), stringify({
    character_config: { agent_config: { llm_configs: { deepseek_llm: { llm_api_key: 'typed-in-settings-5678' } } } },
  }));
  await h.controller.repair('python');
  assert.equal(h.state().keyNotSaved, false);
  assert.equal(h.keyStore.read(), '');
  await settle(4);
  assert.ok(!firstRunLog(h).includes('typed-in-settings-5678'));
});

test('while a folder is being read another one can be chosen, without answering "first time"', async () => {
  const h = controllerFixture({ askOldVersion: true, storedKey: false });
  h.pick = OLD;
  await h.controller.start();
  await until(() => h.controller.job === null);
  const first = h.invoke('legacy', 'choose');
  await until(() => h.children.length === 1);
  let killed = false;
  // A drive that stopped answering: the process does not end when it is told to.
  h.children[0].kill = () => { killed = true; };
  const second = h.invoke('legacy', 'choose');
  await until(() => h.children.length === 2);
  assert.equal(killed, true);
  assert.equal((await first).ok, true);
  assert.equal(h.state().legacy.step, 'checking');
  answer(h.children[1], summaryLine());
  assert.equal((await second).ok, true);
  assert.equal(h.state().legacy.step, 'found');
  assert.ok(!h.disk.existsSync(stateFile) || !JSON.parse(h.disk.readFileSync(stateFile, 'utf8')).legacySettled);
});

test('an empty field tests the key already in the settings being replaced, without copying it', async () => {
  const h = await replacingWithSummary({ configKey: 'configured-key-1234' });
  const sent = [];
  h.controller.request = async (url, headers) => { sent.push(headers.Authorization); return { statusCode: 200, destroy() {} }; };
  assert.deepEqual(plain(await h.invoke('test-key', '')), { status: 'ok' });
  assert.deepEqual(sent, ['Bearer configured-key-1234']);
  assert.equal(h.keyStore.read(), '');
});

test('"I am new here" is remembered if the program is closed before setup finishes', async () => {
  const h = controllerFixture({ askOldVersion: true, storedKey: false });
  await h.controller.start();
  await until(() => h.controller.job === null);
  assert.equal((await h.invoke('legacy', 'skip')).ok, true);
  await until(() => h.state().phase === 'awaiting-key');
  assert.equal(JSON.parse(h.disk.readFileSync(stateFile, 'utf8')).legacySettled, true);
  // The next start, with the same files.
  const again = new h.Controller(userData, () => ({ webContents: h.controller.window().webContents, isDestroyed: () => false }),
    () => {}, () => {}, async () => {});
  await again.start();
  await until(() => again.job === null);
  assert.equal(again.state.phase, 'awaiting-key');
});

test('a start after a killed client stops the importer it left running', async () => {
  const h = controllerFixture({ askOldVersion: true, storedKey: false });
  h.disk.writeFileSync(win.join(root, 'legacy-import.lock'), '4242');
  const starting = h.controller.start();
  await until(() => h.children.length === 1);
  assert.deepEqual([...h.children[0].args].slice(3), ['open_llm_vtuber.legacy_import', 'cleanup', '--data-root', win.join(root, 'data')]);
  h.children[0].emit('close', 0);
  await starting;
  await until(() => h.controller.job === null);
  assert.equal(h.state().phase, 'legacy');
});

test('the missing-key hint points at the key field above the setup card', () => {
  const page = fs.readFileSync('src/renderer/src/components/settings-window/models-settings-page.tsx', 'utf8');
  const field = page.indexOf("{keyField('deepseek')}");
  assert.ok(field > 0 && field < page.lastIndexOf('{preparation}'));
  for (const [language, word] of [['zh', '上面'], ['en', ' above ']]) {
    const locale = JSON.parse(fs.readFileSync(`src/renderer/src/locales/${language}/translation.json`, 'utf8'));
    assert.ok(locale.firstRun.legacy.keyHint.includes(word), language);
  }
});

test('only a QQ setup reported by the importer brings up the QQ line', () => {
  const h = controllerFixture();
  const summary = (notes) => h.legacy.toSummary({ notes });
  assert.equal(summary([]).usedQQ, false);
  assert.equal(summary(['qq_connected']).usedQQ, true);
});

// ---- MON-293: a key box that is not locked for nothing, runtime files, plain-language failures --------------------

const savedFirstRun = (extra = {}) => ({ root, createdPaths: [], pieces: { python: true, voice: true, asr: true }, startedAt: 100, ...extra });
const firstRunPage = () => compile('src/renderer/src/components/first-run/first-run-settings.ts', {
  '../../utils/settings-api-state': compile('src/renderer/src/utils/settings-api-state.ts'),
});

test('a finished setup whose data folder was deleted asks for the key again, and the key box and the location button work', async () => {
  const { firstRunLocked, firstRunPickerLocked } = firstRunPage();
  const h = controllerFixture({ storedKey: false });
  // The earlier setup got as far as making the settings, which is what this file remembers.
  h.storage.writeJson(win.join(userData, 'rinne-first-run.json'), savedFirstRun({ initStarted: true }));
  await h.controller.start();
  await until(() => h.state().phase === 'awaiting-key');
  assert.equal(h.state().initStarted, false);
  assert.equal(h.storage.loadState(userData).initStarted, false, 'forgotten on disk too, so the next start agrees');
  assert.match(firstRunLog(h), /the settings file is gone and no key is waiting/);
  // The page and the main process give the same answer: nothing is locked.
  for (const state of [plain(h.state())]) {
    assert.equal(firstRunLocked(state), false);
    assert.equal(firstRunPickerLocked(state), false);
  }
  assert.equal((await h.invoke('save-key', secret)).ok, true);
  await until(() => h.children.length === 1);
  assert.equal(h.children[0].input, `${secret}\n`, 'the typed key is what the settings are made with');
  h.children[0].emit('close', 0);
  await until(() => h.wakeCalls.length === 1);
  assert.equal(h.state().phase, 'ready');
  // Making the settings again locks the box for as long as it runs, as for a first setup.
  assert.equal(h.state().initStarted, true);
  assert.equal((await h.invoke('save-key', 'replacement')).ok, false);
});

test('only the settings file deleted, the rest of the data left alone: the key box opens and nothing else is touched', async () => {
  const h = controllerFixture({ storedKey: false });
  const keep = ['chat_history\\2026-12-01.json', 'memory\\notes.md', 'characters\\a.yaml'].map((file) => win.join(root, 'data', file));
  for (const file of keep) h.disk.writeFileSync(file, 'keep');
  h.storage.writeJson(win.join(userData, 'rinne-first-run.json'), savedFirstRun({ initStarted: true }));
  await h.controller.start();
  await until(() => h.state().phase === 'awaiting-key');
  assert.deepEqual([h.state().initStarted, h.state().existingConfig], [false, false]);
  assert.equal((await h.invoke('save-key', secret)).ok, true);
  await until(() => h.children.length === 1);
  h.children[0].emit('close', 0);
  await until(() => h.wakeCalls.length === 1);
  for (const file of keep) assert.equal(h.disk.readFileSync(file, 'utf8'), 'keep', `${file} was left as it was`);
});

test('a setup cut short while the settings were being made carries on with the stored key and stays locked', async () => {
  const { firstRunLocked, firstRunPickerLocked } = firstRunPage();
  const h = controllerFixture();
  h.storage.writeJson(win.join(userData, 'rinne-first-run.json'), savedFirstRun({ initStarted: true }));
  await h.controller.start();
  await until(() => h.children.length === 1);
  assert.equal(h.state().initStarted, true);
  assert.equal(h.children[0].input, `${secret}\n`);
  // Nothing has been logged in this run, so there may not be a log file at all.
  assert.doesNotMatch(h.disk.existsSync(win.join(userData, 'logs', 'first-run.log')) ? firstRunLog(h) : '', /the settings file is gone/);
  assert.equal(firstRunLocked(plain(h.state())), true);
  assert.equal(firstRunPickerLocked(plain(h.state())), true);
  assert.equal((await h.invoke('save-key', 'replacement')).ok, false);
  assert.equal((await h.invoke('pick-folder')).ok, false);
  h.children[0].emit('close', 0);
  await until(() => h.wakeCalls.length === 1);
});

test('settings that exist keep the lock whatever the file remembers; a failed settings run keeps it after a restart', async () => {
  const h = controllerFixture({ existingConfig: true, storedKey: false });
  h.storage.writeJson(win.join(userData, 'rinne-first-run.json'), savedFirstRun({ initStarted: true }));
  await h.controller.start();
  await until(() => h.children.length === 1);
  assert.equal(h.state().initStarted, true);
  assert.equal((await h.invoke('save-key', secret)).ok, false);
  h.children[0].emit('close', 0);
  await until(() => h.wakeCalls.length === 1);
  // A run that failed keeps the typed key and the mark; the next start finds both and does not forget them.
  const failed = controllerFixture();
  await failed.controller.start();
  await until(() => failed.children.length === 1);
  failed.children[0].emit('close', 2);
  await until(() => failed.state().phase === 'error');
  failed.controller.stop();
  failed.controller = failed.makeController();
  failed.controller.legacySettled = true;
  await failed.controller.start();
  await until(() => failed.children.length === 2);
  assert.equal(failed.state().initStarted, true);
  assert.equal(failed.keyStore.read(), secret);
  assert.equal((await failed.invoke('save-key', 'replacement')).ok, false);
});

test('the Microsoft C++ runtime files are put beside both python.exe after the first pieces and before the settings are made', async () => {
  const h = controllerFixture();
  await h.controller.start();
  await until(() => h.children.length === 1);
  const { backend, voice } = generateLaunchConfig(root);
  assert.deepEqual(plain(h.runtimeLibs), [{ bundle: win.join('G:\\FlowResources', 'vc-runtime'), executables: [backend.executable, voice.executable], started: 0 }]);
  h.children[0].emit('close', 0);
  await until(() => h.wakeCalls.length === 1);
});

test('every failure becomes a code with its own sentence, and the original text goes to the log', () => {
  const h = controllerFixture();
  const seven = (problem, file, message = '7z 解压失败（退出码 2）：ERROR: x') => contextError(h, message, { name: 'SevenZipError', problem, ...(file ? { file } : {}) });
  const cases = [
    [seven('busy', 'python310.dll'), { reason: 'extract_busy', file: 'python310.dll' }],
    [seven('busy'), { reason: 'extract_busy' }],
    [seven('full'), { reason: 'disk_full' }],
    [seven('bad'), { reason: 'extract_bad' }],
    [seven('memory'), { reason: 'extract_memory' }],
    [seven('unavailable'), { reason: 'extract_unavailable' }],
    [seven('other'), { reason: 'extract_failed' }],
    [contextError(h, 'HTTP 404', { from: 'source' }), { reason: 'not_found' }],
    [contextError(h, 'HTTP 503', { from: 'network' }), { reason: 'network' }],
    [contextError(h, '文件大小不符：python.7z'), { reason: 'size or sha256 mismatch' }],
    [contextError(h, 'SHA256 不符：python.7z'), { reason: 'size or sha256 mismatch' }],
    [contextError(h, '解压后的文件数或总字节不符'), { reason: 'incomplete' }],
    [contextError(h, 'init spawn failed'), { reason: 'init_not_started' }],
    [contextError(h, 'init exited 1'), { reason: 'init_failed' }],
    [contextError(h, 'no available source'), { reason: 'failed' }],
    [contextError(h, 'a message that mentions a secret token'), { reason: 'failed' }],
  ];
  for (const [error, shown] of cases) {
    h.controller.fail(error);
    assert.deepEqual(plain(h.controller.state.error), { kind: 'download', ...shown }, error.message);
    assert.ok(!JSON.stringify(h.controller.state.error).includes('7z') && !/ERROR|exited|HTTP/.test(JSON.stringify(h.controller.state.error)), 'no original text on screen');
  }
  const log = firstRunLog(h);
  assert.match(log, /setup stopped: 7z 解压失败（退出码 2）：ERROR: x -> extract_busy/);
  assert.match(log, /setup stopped: init exited 1 -> init_failed/);
  assert.match(log, /download stopped: HTTP 503 -> network/);
  assert.doesNotMatch(log, /secret token/, 'a message that may hold a secret is not written down');
  // Where a location is checked, the sentences of the checks have codes, and anything else is the general one.
  const location = [['路径太长', 'path_too_long'], ['不能使用整个磁盘作为安装目录', 'drive_root'], ['有中文或空格，或不是本地绝对路径', 'path_characters'],
    ['路径包含无效目录名', 'path_name'], ['是系统文件夹', 'system_folder'], ['没有可用的本地固定磁盘', 'no_disk'], ['位置包含符号链接或目录联接', 'path_link'],
    ['不能写入', 'not_writable'], ['something nobody wrote down', 'failed']];
  for (const [message, reason] of location) {
    h.controller.fail(contextError(h, message), 'location');
    assert.deepEqual(plain(h.controller.state.error), { kind: 'location', reason }, message);
  }
});

test('every location check message in location.ts has a code', () => {
  const source = fs.readFileSync('src/main/first-run/location.ts', 'utf8');
  const spoken = [...source.matchAll(/\bfail\('([^']+)'\)/g)].map((match) => match[1]);
  const h = controllerFixture();
  const forLocation = ['路径太长', '不能使用整个磁盘作为安装目录', '有中文或空格，或不是本地绝对路径', '路径包含无效目录名', '是系统文件夹', '没有可用的本地固定磁盘', '位置包含符号链接或目录联接', '不能写入'];
  // The rest are internal consistency checks that cannot be reached by choosing a folder.
  for (const message of spoken.filter((text) => forLocation.includes(text) || /路径|文件夹|磁盘|写入|链接/.test(text))) {
    h.controller.fail(contextError(h, message), 'location');
    const { reason } = plain(h.controller.state.error);
    if (forLocation.includes(message)) assert.notEqual(reason, 'failed', message);
  }
  for (const message of forLocation) assert.ok(spoken.includes(message), `${message} is still thrown by location.ts`);
});

test('each code has a sentence in both languages, in plain words: what to do, no raw text, no exit codes, nothing private', () => {
  const { firstRunReasonKey } = compile('src/renderer/src/components/first-run/first-run-errors.ts');
  const codes = [...failureModule.INSTALL_REASONS, ...failureModule.LOCATION_REASONS];
  for (const language of ['zh', 'en']) {
    const locale = JSON.parse(fs.readFileSync(`src/renderer/src/locales/${language}/translation.json`, 'utf8'));
    const words = locale.firstRun;
    const find = (key) => key.split('.').reduce((node, part) => node?.[part], locale);
    const seen = new Set();
    for (const code of codes) {
      for (const file of [undefined, 'x.dll']) {
        const key = firstRunReasonKey(code, file);
        const text = find(key);
        assert.equal(typeof text, 'string', `${language}: ${code} -> ${key}`);
        seen.add(text);
        for (const found of text.matchAll(/\{\{(\w+)\}\}/g)) assert.ok(['file', 'path'].includes(found[1]), `${language} ${key}: {{${found[1]}}}`);
        assert.ok(!/Claude|MON-\d|ticket|exit code|退出码|ERROR|Cannot|HTTP \d/.test(text), `${language} ${key}: ${text}`);
        // The file name is only in the sentence that is given one.
        assert.equal(text.includes('{{file}}'), code === 'extract_busy' && Boolean(file), `${language} ${key}`);
      }
    }
    assert.equal(firstRunReasonKey('something raw: ENOENT', undefined), 'firstRun.unknownReason', 'an unknown code never shows its own text');
    // What the reader is told to press exists on the page, in this language.
    const button = (text) => ['retry', 'pickFolder'].some((name) => text.includes(words[name]));
    for (const code of [...failureModule.INSTALL_REASONS.filter((reason) => !['failed', 'source_unavailable'].includes(reason) || reason === 'failed'), ...failureModule.LOCATION_REASONS]) {
      const key = firstRunReasonKey(code, 'x.dll');
      if (key !== 'firstRun.unknownReason' || code === 'failed') assert.ok(button(find(key)), `${language} ${code} names a button: ${find(key)}`);
    }
    for (const key of ['downloadError', 'operationErrorReason']) assert.equal(words[key], '{{reason}}');
    assert.ok(words.repairing.length > 20 && !/\{\{/.test(words.repairing));
  }
});
