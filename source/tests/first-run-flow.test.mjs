import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { EventEmitter } from 'node:events';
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

function controllerFixture({ existingConfig = false, configKey, storedKey = true, fakeDownloads = false, autoReady = true } = {}) {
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
  const keyStore = new storage.KeyStore(userData);
  if (storedKey) keyStore.save(secret);
  const handlers = new Map();
  const sender = { send: () => {} };
  const h = { ...fixture, manifest, handlers, keyStore, children: [], wakeCalls: [], installs: [], updates: [], meetCalls: 0, dialogs: 0,
    free: Infinity, needs: [], ownedDirs: [], sizes: new Map(), pick: null };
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
    'node:fs': disk, 'node:path': win,
    'node:fs/promises': { rm: async (file) => disk.rmSync(file) },
    'node:child_process': { spawn: (executable, args, options) => {
      const child = new EventEmitter();
      Object.assign(child, {
        executable, args, options, stdout: new EventEmitter(), stderr: new EventEmitter(),
        stdin: Object.assign(new EventEmitter(), { end: (value) => { child.input = value; } }),
        kill: () => { child.emit('close', 1); },
      });
      h.children.push(child);
      return child;
    } },
    yaml: { parse }, './manifest': manifestModule, './test-options': testOptions,
    './downloader': { downloadFile: fakeDownloads ? async () => {} : impossible }, './transport': { createRequestFile: () => impossible },
    './storage': storage, './launch-file': { generateLaunchConfig }, '../launcher/launch-config': launcher,
    './space': spaceModule,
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
      installApp: async () => {}, installArchive: install,
      installFiles: install, extractTarMembers: impossible,
    },
  });
  h.Controller = controllerModule.FirstRunController;
  h.controller = new h.Controller(userData, () => ({ webContents: sender, isDestroyed: () => false }),
    (config, ready, missing) => {
      h.keyAtWake = keyStore.read();
      h.wakeCalls.push(config);
      h.missing = missing;
      h.ready = ready;
      if (autoReady) ready();
    }, () => { h.meetCalls += 1; }, async () => {});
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
  session.setField('search_enabled', false);
  assert.equal(session.value('search_enabled'), true);
  assert.deepEqual(plain(session.draft), {});
  assert.deepEqual(calls, []);
  session.dispose();
});
