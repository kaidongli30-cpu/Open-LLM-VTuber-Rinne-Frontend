import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

function compile(file, modules) {
  const module = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, {
    module, exports: module.exports, process: { resourcesPath: 'G:/renderer-resources', argv: [], env: {} },
    Buffer, AbortController, AbortSignal,
    require(name) {
      assert.ok(Object.hasOwn(modules, name), 'unexpected module ' + name);
      return modules[name];
    },
  }, { filename: file });
  return module.exports;
}

function fixture(t) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'rinne-during-first-run-'));
  t.after(() => fs.rmSync(userData, { recursive: true }));
  const settingsPath = path.join(userData, 'rinne-legacy-renderer.json');
  const handlers = new Map();
  const calls = [];
  const webContents = { isDestroyed: () => false };
  const app = { getPath: () => userData, isPackaged: true };
  const electron = { app, ipcMain: {
    handle(name, callback) { handlers.set(name, callback); },
    removeHandler(name) { handlers.delete(name); },
  } };
  function writeSettings(outfit, renderer = 'rinne') {
    fs.writeFileSync(settingsPath, JSON.stringify({ renderer, outfit_dir: path.join(userData, outfit) }));
  }
  const assets = {
    async createIfPresent(dir) {
      const outfit = path.basename(dir);
      return {
        async preflight(emotion) {
          calls.push(['validated', outfit, emotion]);
          if (outfit === 'broken') throw Error('candidate validation failed');
        },
        status: () => ({ available: true, outfitDisplayName: outfit }),
      };
    },
  };
  const { registerRinneLegacyIpc } = compile('src/main/rinne-legacy-loader.ts', {
    'node:crypto': {}, 'node:fs': { readFileSync: fs.readFileSync }, 'node:path': path, electron,
    './rinne-spirit-asset-source': { RinneSpiritAssetSource: assets },
    './rinne-custom-outfit-asset-source': {},
    './renderer-settings-path': compile('src/main/renderer-settings-path.ts', { 'node:path': path }),
  });
  const { FirstRunController } = compile('src/main/first-run/controller.ts', {
    electron, 'node:fs': { readFileSync: () => '', appendFileSync() {}, mkdirSync() {} },
    'node:fs/promises': {}, 'node:path': path, 'node:child_process': {}, yaml: { parse: () => null },
    './manifest': { parseManifest: () => ({}), validateTestManifestSources() {} },
    './test-options': { readTestOptions: () => ({}), validateTestManifestSources() {} }, './downloader': {},
    './transport': { createRequestFile: () => ({}) }, './storage': { KeyStore: class {} },
    './launch-file': {}, '../launcher/launch-config': {}, './location': {}, './installer': {}, './space': {}, './legacy': {}, './move': {}, './listen-recorder': {},
    './failure': {}, '../launcher/runtime-libs': {},
    '../ui-language': {},
    './reply-language': {},
  });
  let registration = registerRinneLegacyIpc(webContents);
  const invoke = (name, ...args) => Promise.resolve(handlers.get(name)({ sender: webContents }, ...args));
  const status = () => invoke('rinne-legacy:status');
  const handoff = () => registration.refreshForFirstRun?.();
  const controller = new FirstRunController(userData, () => ({ webContents }), () => {},
    () => calls.push(['reload', controller.active, status()]), handoff);
  const meet = () => invoke('rinne-first-run:meet');
  const close = () => (registration.dispose ?? registration)();
  const restart = () => { close(); registration = registerRinneLegacyIpc(webContents); };
  return {
    calls, writeSettings, settingsPath, status, meet, restart,
    refresh: (emotion) => invoke('rinne-legacy:refresh', emotion),
    ready: () => { controller.state.phase = 'ready'; },
    active: () => controller.active,
  };
}

test('first meeting waits for ready and sees settings created after opening the main window', async (t) => {
  const f = fixture(t);
  assert.equal(fs.existsSync(f.settingsPath), false);
  assert.equal((await f.status()).reason, 'not_enabled');
  f.writeSettings('summer');
  assert.equal((await f.meet()).ok, false);
  assert.deepEqual(f.calls, []);
  f.ready();
  assert.equal((await f.meet()).ok, true);
  const [validated, reload] = f.calls;
  assert.deepEqual(validated, ['validated', 'summer', undefined]);
  assert.equal(reload[0], 'reload');
  assert.equal(reload[1], false);
  assert.equal((await reload[2]).outfitDisplayName, 'summer');
});

test('reloading a page keeps the source of the same main-process registration', async (t) => {
  const f = fixture(t);
  f.writeSettings('summer');
  f.ready();
  assert.equal((await f.meet()).ok, true);
  assert.equal((await f.status()).outfitDisplayName, 'summer');
  // No new process or refresh IPC. Reloaded renderer queries the same source.
  assert.equal((await f.status()).outfitDisplayName, 'summer');
  assert.equal(f.calls.filter(([kind]) => kind === 'validated').length, 1);
});

test('an outfit switch still validates before committing the new source', async (t) => {
  const f = fixture(t);
  f.writeSettings('summer');
  f.ready();
  await f.meet();
  f.writeSettings('winter');
  assert.equal((await f.refresh('smile')).outfitDisplayName, 'winter');
  assert.deepEqual(f.calls.at(-1), ['validated', 'winter', 'smile']);
  f.writeSettings('broken');
  await assert.rejects(f.refresh('smile'), /candidate validation failed/);
  assert.equal((await f.status()).outfitDisplayName, 'winter');
});

test('restarting reads the saved outfit from disk without a first-run handoff', async (t) => {
  const f = fixture(t);
  f.writeSettings('summer');
  f.ready();
  await f.meet();
  f.writeSettings('winter');
  f.restart();
  assert.equal((await f.status()).outfitDisplayName, 'winter');
});

test('explicit Live2D skips MP validation on first meeting', async (t) => {
  const f = fixture(t);
  f.writeSettings('unused', 'live2d');
  f.ready();
  assert.equal((await f.meet()).ok, true);
  assert.equal(f.calls.length, 1);
  assert.equal((await f.calls[0][2]).reason, 'not_enabled');
});

test('a failing first-run candidate leaves setup available without reloading', async (t) => {
  const f = fixture(t);
  f.writeSettings('broken');
  f.ready();
  assert.equal((await f.meet()).ok, false);
  assert.equal(f.active(), true);
  assert.deepEqual(f.calls, [['validated', 'broken', undefined]]);
  assert.equal((await f.status()).reason, 'not_enabled');
  f.writeSettings('summer');
  assert.equal((await f.meet()).ok, true);
  assert.equal((await f.status()).outfitDisplayName, 'summer');
});
