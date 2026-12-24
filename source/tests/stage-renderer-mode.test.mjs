import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const jsx = (type, props) => ({ type, props });
const noop = () => {};
const base = 'src/renderer/src/';

function compile(file, modules, globals = {}) {
  const module = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(base + file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  vm.runInNewContext(code, {
    module, exports: module.exports, require: (name) => {
      if (!(name in modules)) throw new Error(`Unexpected dependency: ${name}`);
      return modules[name];
    }, ...globals,
  }, { filename: file });
  return module.exports;
}

function collect(node, out = []) {
  if (Array.isArray(node)) { node.forEach((child) => collect(child, out)); return out; }
  if (!node || typeof node !== 'object') return out;
  out.push(node); collect(node.props?.children, out); return out;
}

function storeFixture() {
  let updates = 0, off, serverSnapshot;
  const store = compile('utils/stage-renderer-mode.ts', {
    react: { useSyncExternalStore: (subscribe, snapshot, server) => {
      off ??= subscribe(() => { updates += 1; });
      serverSnapshot = server;
      return snapshot();
    } },
  });
  return { store, updates: () => updates, unsubscribe: () => off?.(), server: () => serverSnapshot() };
}

function pagesFixture() {
  const general = { settings: { language: ['zh'], selectedBgUrl: [], customBgUrl: '', imageCompressionQuality: .8, imageMaxWidth: 0, selectedCharacterPreset: [] }, handleSettingChange: noop };
  return compile('components/settings-window/settings-pages.tsx', {
    // Keep exactly the legacy import boundary: the new stage module must not be required here.
    react: { useEffect: noop, useRef: (value) => ({ current: value }), useState: (value) => [value, noop] }, 'react/jsx-runtime': { jsx, jsxs: jsx },
    '@chakra-ui/react': Object.fromEntries(['Box', 'Button', 'Flex', 'Grid', 'Stack', 'Text'].map((name) => [name, name])),
    'next-themes': { useTheme: () => ({ theme: 'system', setTheme: noop }) },
    'react-i18next': { useTranslation: () => ({ t: (key) => key, i18n: { language: 'zh' } }) },
    '@/context/bgurl-context': { useBgUrl: () => ({ backgroundFiles: [] }) },
    '@/context/character-config-context': { useConfig: () => ({ configFiles: [], confName: '' }) },
    '@/context/websocket-context': { useWebSocket: () => ({}) },
    '@/utils/outfit-label': compile('utils/outfit-label.ts'),
    '@/utils/outfit-ready': compile('utils/outfit-ready.ts'), '@/context/rinne-outfit-context': { useRinneOutfits: () => ({ profiles: [] }) },
    '@/hooks/sidebar/setting/use-general-settings': { useGeneralSettings: () => general },
    '@/hooks/sidebar/setting/use-agent-settings': { useAgentSettings: () => ({ settings: {} }) },
    '@/hooks/sidebar/setting/use-live2d-settings': { useLive2dSettings: () => ({ modelInfo: { pointerInteractive: true, scrollToResize: true }, handleInputChange: noop }) },
    '@/hooks/sidebar/setting/use-asr-settings': { useASRSettings: () => ({ localSettings: {} }) },
    './settings-fields': Object.fromEntries(['SettingsAdvancedLink', 'SettingsCard', 'SettingsInput', 'SettingsNumber', 'SettingsRow', 'SettingsSelect', 'SettingsSwitch'].map((name) => [name, name])),
    './developer-card': { DeveloperSettingsCard: 'DeveloperSettingsCard' },
    './support-developer-page': { SupportDeveloperPage: 'SupportDeveloperPage' }, './legacy-import-card': { LegacyImportCard: 'LegacyImportCard' }, './move-location-card': { MoveLocationCard: 'MoveLocationCard' },
    './settings-window-state': { scrollSettingsToTop: noop },
  });
}

const pageProps = { activePage: 'appearance', onNavigate: noop, onSave: () => noop, onCancel: () => noop };

function assertRows(tree, mode) {
  const nodes = collect(tree);
  assert.equal(nodes.filter((node) => node.props?.labelKey === 'settings.live2d.pointerInteractive').length, mode === 'live2d' ? 1 : 0, `${mode}: pointer row`);
  assert.equal(nodes.filter((node) => node.props?.labelKey === 'settings.live2d.scrollToResize').length, 1, `${mode}: scroll row`);
}

test('stage mode: starts checking, reports changes once, and unsubscribes without changing the mode', () => {
  const f = storeFixture();
  assert.equal(f.store.getStageRendererMode(), 'checking');
  assert.equal(f.store.useStageRendererMode(), 'checking');
  assert.equal(f.server(), 'checking');
  for (const mode of ['live2d', 'rinne', 'rinne-spirit', 'checking']) {
    const before = f.updates();
    f.store.setStageRendererMode(mode);
    assert.equal(f.store.useStageRendererMode(), mode);
    assert.equal(f.updates(), before + 1);
    f.store.setStageRendererMode(mode);
    assert.equal(f.updates(), before + 1);
  }
  f.unsubscribe(); f.store.setStageRendererMode('live2d');
  assert.equal(f.updates(), 4);
});

test('appearance: pointer appears only for live2d; scroll appears in all four modes and with a missing prop', () => {
  const { SettingsPages } = pagesFixture();
  for (const rendererMode of ['checking', 'live2d', 'rinne', 'rinne-spirit']) assertRows(SettingsPages({ ...pageProps, rendererMode }), rendererMode);
  assertRows(SettingsPages(pageProps), 'checking');
});

function bridgeFixture(store) {
  let context, cachedClient;
  class Client {
    phase = 'ready'; draft = {}; error = null; saving = false; testResults = {};
    start() {} dispose() {} save() {} setField() {} value() {} testKey() {} reload() {}
  }
  const api = compile('context/settings-api-context.tsx', {
    react: {
      createContext: () => (context = { Provider: 'SettingsApiProvider', current: null }),
      useContext: (current) => current.current, useState: () => [0, noop],
      useEffect: noop, useMemo: (factory) => (cachedClient ??= factory()),
    },
    'react/jsx-runtime': { jsx, jsxs: jsx }, '@/services/websocket-service': { wsService: {} },
    '@/utils/settings-api-state': { SettingsClient: Client }, '@/utils/stage-renderer-mode': store,
  });
  const { ConnectedSettingsWindow } = compile('components/settings-window/connected-settings-window.tsx', {
    '../../../../shared/ui-language': {},
    '@chakra-ui/react': { Box: 'Box' }, 'react/jsx-runtime': { jsx, jsxs: jsx },
    'react-i18next': { useTranslation: () => ({ t: (key) => key }) },
    'lxgw-wenkai-screen-webfont/OFL.txt?raw': {}, '@/context/settings-api-context': api,
    '@/components/ui/toaster': { toaster: {} }, './settings-window': { SettingsWindow: 'SettingsWindow' },
    './settings-fields': { SettingsSelect: 'SettingsSelect' },
    './models-settings-page': { ModelsSettingsPage: 'ModelsSettingsPage' },
    './companion-settings-page': { CompanionSettingsPage: 'CompanionSettingsPage' },
    react: { useEffect: noop, useRef: (value) => ({ current: value }) },
    '@/components/canvas/restart-button': { RestartBannerButton: 'RestartBannerButton', useRestartAction: () => noop },
    '@/utils/rinne-restart': { noteRestartNeeded: async () => {}, getRestartState: () => ({ available: false }) },
    '@/context/client-files-context': { ClientFilesScope: 'ClientFilesScope', useSettingsFiles: () => ({ store: { saving: false, saveProblem: null, verify: async () => true, apply: async () => true }, version: 0, jump: null, showProblem() {} }) },
    './memory-settings-page': { MemorySettingsPage: 'MemorySettingsPage' }, './library-settings-page': { LibrarySettingsPage: 'LibrarySettingsPage' },
  });
  const state = compile('components/settings-window/settings-window-state.ts', {});
  const { SettingsWindow } = compile('components/settings-window/settings-window.tsx', {
    '@chakra-ui/react': Object.fromEntries(['Box', 'Button', 'Flex', 'Text'].map((name) => [name, name])),
    react: { useCallback: (fn) => fn, useEffect: noop, useRef: (value) => ({ current: value }), useState: (value) => [value, noop] },
    'react/jsx-runtime': { jsx, jsxs: jsx }, 'react-i18next': { useTranslation: () => ({ t: (key) => key }) },
    'react-icons/fi': { FiX: 'FiX' }, 'lxgw-wenkai-screen-webfont/lxgwwenkaiscreen.css': {},
    './settings-pages': { SettingsPages: 'SettingsPages' }, './settings-window-state': state,
  }, { window: {} });
  const { SettingsPages } = pagesFixture();
  return () => {
    const provider = api.SettingsApiProvider({ children: null });
    context.current = provider.type(provider.props).props.value;
    const connected = ConnectedSettingsWindow({ onClose: noop }).props.children;
    const windowProps = connected.type(connected.props).props;
    assert.equal(windowProps.rendererMode, store.getStageRendererMode());
    const pages = collect(SettingsWindow(windowProps)).find((node) => node.type === 'SettingsPages');
    assert.equal(pages.props.rendererMode, store.getStageRendererMode());
    return SettingsPages({ ...pages.props, activePage: 'appearance' });
  };
}

test('settings bridge: an open window follows every mode change through context, Connected, Window and Pages', () => {
  const f = storeFixture(), render = bridgeFixture(f.store);
  for (const mode of ['checking', 'rinne', 'live2d', 'rinne-spirit', 'live2d', 'checking']) {
    f.store.setStageRendererMode(mode);
    assertRows(render(), mode);
  }
  assert.ok(f.updates() >= 5, 'mounted settings subscribed to the shared store');
  f.unsubscribe();
});

function rendererFixture(store, statuses, browser = false) {
  let renderer, revision = 0, effectIndex = 0, dirty = false;
  const effects = [], deps = [], cleanups = [];
  const queueEffect = (effect, nextDeps) => {
    const index = effectIndex++;
    if (!deps[index] || nextDeps.some((value, i) => !Object.is(value, deps[index][i]))) {
      deps[index] = nextDeps;
      effects.push(() => { cleanups[index]?.(); cleanups[index] = effect(); });
    }
  };
  let committedRevision;
  let hitHandoff;
  const t = (key) => key;
  const { CharacterRenderer } = compile('components/canvas/character-renderer.tsx', {
    'react-i18next': { useTranslation: () => ({ t, i18n: { language: 'zh' } }) },
    '@/context/mode-context': { useMode: () => ({ mode: 'window' }) },
    './portrait-hit-handoff': { PortraitHitHandoff: function mockHitHandoff() { this.reset = noop; } },
    react: {
      useState: (initial) => { renderer ??= initial; return [renderer, (next) => { renderer = next; dirty = true; }]; },
      useCallback: (fn) => fn,
      useEffect: queueEffect,
      useLayoutEffect: queueEffect,
      useRef: (initial) => {
        if (typeof initial === 'number') {
          committedRevision ??= { current: initial };
          return committedRevision;
        }
        hitHandoff ??= { current: initial };
        return hitHandoff;
      },
    }, 'react/jsx-runtime': { jsx, jsxs: jsx },
    '@/components/canvas/live2d': { Live2D: 'Live2D' }, '@/components/canvas/rinne-legacy': { RinneLegacy: 'RinneLegacy' },
    '@/components/canvas/rinne-spirit-dress': { RinneSpiritDress: 'RinneSpiritDress' },
    '@/hooks/utils/use-ipc-handlers': { useIpcHandlers: noop }, '@/hooks/utils/use-interrupt': { useInterrupt: noop },
    '@/hooks/utils/use-audio-task': { useAudioTask: noop }, '@/utils/outfit-label': compile('utils/outfit-label.ts'),
    '@/utils/outfit-ready': compile('utils/outfit-ready.ts'), '@/context/rinne-outfit-context': { useRinneOutfits: () => ({ rendererRevision: revision }) },
    '@/utils/stage-renderer-mode': store,
    './renderer-revision': compile('components/canvas/renderer-revision.ts', {}),
  }, { window: browser ? {} : { api: { rinneLegacy: { getStatus: () => {
    const next = statuses.shift(); return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  } } } }, console: { error: noop } });
  const render = () => {
    let tree;
    do {
      dirty = false; effectIndex = 0;
      tree = CharacterRenderer({ showSidebar: true });
      effects.splice(0).forEach((effect) => effect());
    } while (dirty);
    return tree;
  };
  return { render, revision: () => { revision += 1; }, unmount: () => cleanups.forEach((cleanup) => cleanup?.()) };
}

test('renderer reporting: unchanged status selection publishes MP, spirit, unavailable and browser Live2D', async () => {
  const f = storeFixture(), settings = bridgeFixture(f.store);
  const renderer = rendererFixture(f.store, [{ available: true }, { available: true, runtimeKind: 'spirit' }, { available: false, reason: 'fake unavailable' }]);
  assert.equal(renderer.render(), null); assertRows(settings(), 'checking');
  for (const [mode, component] of [['rinne', 'RinneLegacy'], ['rinne-spirit', 'RinneSpiritDress'], ['live2d', 'Live2D']]) {
    await Promise.resolve(); await Promise.resolve();
    assert.equal(renderer.render().type, component);
    assert.equal(f.store.getStageRendererMode(), mode); assertRows(settings(), mode);
    if (mode !== 'live2d') { renderer.revision(); renderer.render(); }
  }
  renderer.unmount();
  const browser = rendererFixture(f.store, [], true);
  assert.equal(browser.render().type, 'Live2D'); assertRows(settings(), 'live2d');
  browser.unmount(); f.unsubscribe();
});

test('fatal fallback: both MP and spirit publish live2d and reveal pointer without reopening settings', async () => {
  for (const runtimeKind of ['outfit', 'spirit']) {
    const f = storeFixture(), settings = bridgeFixture(f.store);
    const renderer = rendererFixture(f.store, [{ available: true, runtimeKind }]);
    renderer.render(); await Promise.resolve(); await Promise.resolve();
    const tree = renderer.render();
    const mode = runtimeKind === 'spirit' ? 'rinne-spirit' : 'rinne';
    assertRows(settings(), mode);
    tree.props.onFatal(new Error('fake renderer failure'));
    assert.equal(renderer.render().type, 'Live2D');
    assert.equal(f.store.getStageRendererMode(), 'live2d'); assertRows(settings(), 'live2d');
    renderer.unmount(); f.unsubscribe();
  }
});

test('status rejection: failed status lookup reports the existing Live2D fallback', async () => {
  const f = storeFixture(), renderer = rendererFixture(f.store, [new Error('fake status failure')]);
  renderer.render(); await Promise.resolve(); await Promise.resolve();
  assert.equal(renderer.render().type, 'Live2D');
  assert.equal(f.store.getStageRendererMode(), 'live2d');
  renderer.unmount();
});

test('outfit revisions discard old fatal callbacks and keep an existing Live2D mounted', async () => {
  const f = storeFixture();
  const renderer = rendererFixture(f.store, [
    { available: true },
    { available: true, runtimeKind: 'spirit' },
    { available: true },
  ]);
  renderer.render();
  await Promise.resolve();
  const old = renderer.render();
  assert.equal(old.type, 'RinneLegacy');
  renderer.revision();
  assert.equal(renderer.render(), null);
  old.props.onFatal(new Error('old renderer failed after the switch'));
  assert.equal(renderer.render(), null);
  assert.equal(f.store.getStageRendererMode(), 'rinne');

  await Promise.resolve();
  const spirit = renderer.render();
  assert.equal(spirit.type, 'RinneSpiritDress');
  spirit.props.onFatal(new Error('current renderer failed'));
  assert.equal(renderer.render().type, 'Live2D');
  renderer.revision();
  assert.equal(renderer.render().type, 'Live2D');
  await Promise.resolve();
  assert.equal(renderer.render().type, 'RinneLegacy');
  renderer.unmount();
});
