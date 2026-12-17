import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

function compile(file, modules = {}, globals = {}) {
  const module = { exports: {} };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { module, exports: module.exports, URL,
    require(name) { assert.ok(name in modules, name); return modules[name]; }, ...globals });
  return module.exports;
}

test('progress minutes and download-only rate visibility', () => {
  const p = compile('src/renderer/src/components/first-run/first-run-progress.ts');
  for (const [seconds, minutes] of [[588, 10], [20, 1], [0, 1], [3600, 60]]) {
    assert.equal(p.remainingMinutes(seconds), minutes);
  }
  const state = { phase: 'preparing', activity: 'downloading', progress: { done: 1, total: 10, speed: 2 } };
  assert.equal(p.showDownloadRate(state), true);
  for (const phase of ['ready', 'launching', 'initializing', 'awaiting-key', 'error']) {
    assert.equal(p.showDownloadRate({ ...state, phase }), false);
  }
  for (const activity of ['verifying', 'extracting', 'copying']) {
    assert.equal(p.showDownloadRate({ ...state, activity }), false);
  }
  assert.equal(p.showDownloadRate({ ...state, progress: { ...state.progress, speed: 0 } }), false);
  assert.equal(p.showDownloadRate({ ...state, progress: { ...state.progress, done: 10 } }), false);
});

test('outfit availability supports older backends and blocks both immediate and queued requests', () => {
  const { outfitReady } = compile('src/renderer/src/utils/outfit-ready.ts');
  assert.equal(outfitReady({ ready: false }), false);
  assert.equal(outfitReady({ ready: true }), true);
  assert.equal(outfitReady({}), true);
  const source = fs.readFileSync('src/renderer/src/context/rinne-outfit-context.tsx', 'utf8');
  const tree = ts.createSourceFile('context.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let callback;
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(tree) === 'requestSwitch') callback = node.initializer.arguments[0].getText(tree);
    ts.forEachChild(node, visit);
  }
  visit(tree);
  for (const ready of [false, true, undefined]) for (const busy of [false, true]) {
    const calls = [];
    const compiled = ts.transpileModule(`const callback = ${callback};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
    const fn = vm.runInNewContext(`${compiled}\ncallback`, {
      available: true, isSwitching: false, currentProfileRef: { current: 'current' },
      profiles: [{ profile_id: 'target', ready }], outfitReady,
      aiState: busy ? 'speaking' : 'idle', backendSynthComplete: false,
      audioTaskQueue: { hasTask: () => false },
      setPendingProfileId: (id) => calls.push(['queue', id]),
      beginSwitch: (id) => calls.push(['send', id]), toaster: { create() {} },
      i18next: { t: (key) => key },
    });
    fn('target');
    assert.deepEqual(calls, ready === false ? [] : [[busy ? 'queue' : 'send', 'target']]);
  }
  const picker = fs.readFileSync('src/renderer/src/components/outfit/outfit-picker-button.tsx', 'utf8');
  assert.match(picker, /disabled=\{current \|\| isSwitching \|\| !ready\}/);
  assert.match(picker, /!ready && !current \? \{ color: 'rinne.muted', cursor: 'not-allowed'/);
  assert.match(picker, /t\('outfit.notReady'\)/);
  const settings = fs.readFileSync('src/renderer/src/components/settings-window/settings-pages.tsx', 'utf8');
  assert.match(settings, /disabled: !outfitReady\(profile\)/);
  assert.match(settings, /t\('outfit.notReady'\)/);
});

test('tray keeps the ICO path on Windows and resizes the close crop on macOS', () => {
  for (const platform of ['win32', 'darwin']) {
    const calls = [], tray = [];
    const { MenuManager } = compile('src/main/menu-manager.ts', {
      electron: { Tray: class { constructor(icon) { tray.push(icon); } },
        nativeImage: { createFromPath(path) { calls.push(path); return { resize(size) { calls.push(size); return 'resized'; } }; } } },
      './route-menu': {}, './watch-menu': {},
      '../shared/ui-language': {},
      './ui-language': { currentUiLanguage: () => 'zh' },
      './ui-copy': {},
      '../../resources/icon.ico?asset': { default: 'ico-path' },
      '../../resources/tray-32.png?asset': { default: 'png-path' },
    }, { process: { platform } });
    MenuManager.prototype.createTray.call({ updateTrayMenu() {} });
    assert.deepEqual(tray, [platform === 'win32' ? 'ico-path' : 'resized']);
    assert.deepEqual(JSON.parse(JSON.stringify(calls)), platform === 'win32' ? [] : ['png-path', { width: 18, height: 18 }]);
  }
});

test('both outfit menus hide only unready Live2D and preserve legacy availability', () => {
  const { outfitReady, outfitVisible } = compile('src/renderer/src/utils/outfit-ready.ts');
  for (const ready of [false, true, undefined]) {
    assert.equal(outfitVisible({ profile_id: 'live2d', ready }), ready !== false);
    assert.equal(outfitVisible({ profile_id: 'mp_summer_uniform', ready }), true);
    assert.equal(outfitReady({ ready }), ready !== false);
  }
  assert.match(fs.readFileSync('src/renderer/src/components/outfit/outfit-picker-button.tsx','utf8'), /profile.group === group.id && outfitVisible\(profile\)/);
  assert.match(fs.readFileSync('src/renderer/src/components/settings-window/settings-pages.tsx','utf8'), /profiles.filter\(outfitVisible\).map/);
});
