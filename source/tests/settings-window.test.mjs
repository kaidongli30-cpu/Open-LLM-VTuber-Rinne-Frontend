import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const base = 'src/renderer/src/components/settings-window/';
const read = (p) => fs.readFileSync(p, 'utf8');
function compile(file, modules = {}, globals = {}) {
  const source = ts.transpileModule(read(file), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(source, { module, exports: module.exports, require: (name) => {
    if (!(name in modules)) throw new Error('Unexpected dependency: ' + name);
    return modules[name];
  }, ...globals }, { filename: file });
  return module.exports;
}
const state = compile(base + 'settings-window-state.ts');
function harness(extra = {}) {
  const listeners = new Map(), cleanups = [], refs = [];
  let refIndex = 0, dropdown = false, closed = 0;
  const document = { activeElement: null, querySelector: () => dropdown ? {} : null,
    addEventListener: (name, callback, capture) => { assert.equal(capture, true); listeners.set(name, callback); },
    removeEventListener: (name, callback) => { assert.equal(listeners.get(name), callback); listeners.delete(name); } };
  const jsx = (type, props) => ({ type, props });
  const { SettingsWindow } = compile(base + 'settings-window.tsx', {
    '@chakra-ui/react': Object.fromEntries(['Box', 'Button', 'Flex', 'Text'].map((n) => [n, n])),
    react: { useState: (initial) => [initial, () => {}], useRef: (initial) => refs[refIndex++] ??= { current: initial },
      useCallback: (fn) => fn, useEffect: (fn) => { const cleanup = fn(); if (cleanup) cleanups.push(cleanup); } },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'react-i18next': { useTranslation: () => ({ t: (key) => key }) },
    'react-icons/fi': { FiX: 'FiX' },
    'lxgw-wenkai-screen-webfont/lxgwwenkaiscreen.css': {},
    './settings-pages': { SettingsPages: 'SettingsPages' },
    './settings-window-state': state,
  }, { document, window: {}, HTMLElement: class {} });
  const root = SettingsWindow({ onClose: () => { closed += 1; }, ...extra });
  const nodes = [];
  const walk = (n) => { if (!n || typeof n !== 'object') return; if (Array.isArray(n)) { n.forEach(walk); return; } nodes.push(n); walk(n.props?.children); };
  walk(root);
  return { root, nodes, pages: nodes.find((n) => n.type === 'SettingsPages').props,
    closed: () => closed, dropdown: (value) => { dropdown = value; },
    key: (key) => { const e = { key, defaultPrevented: false, isComposing: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {} }; listeners.get('keydown')?.(e); return e; },
    cleanup: () => cleanups.forEach((fn) => fn()), listeners };
}

test('window: close button invokes every registered cancel and then closes', () => {
  const h = harness(), calls = [];
  for (const page of ['general', 'appearance', 'sound']) h.pages.onCancel(() => calls.push(page));
  h.pages.onSave(() => assert.fail('Close must not save'));
  h.nodes.find((n) => n.props?.['aria-label'] === 'settings.window.close').props.onClick();
  assert.deepEqual(calls, ['general', 'appearance', 'sound']); assert.equal(h.closed(), 1); h.cleanup();
});

test('window: cancel footer and Escape use the same cancellation path', () => {
  for (const action of ['button', 'escape']) {
    const h = harness(); let cancels = 0;
    h.pages.onCancel(() => { cancels += 1; });
    if (action === 'button') h.nodes.find((n) => n.props?.['data-settings-cancel']).props.onClick();
    else assert.equal(h.key('Escape').defaultPrevented, true);
    assert.equal(cancels, 1); assert.equal(h.closed(), 1); h.cleanup();
  }
});

test('window: an open dropdown consumes the first Escape without cancelling the window', () => {
  const h = harness(); let cancelled = 0;
  h.pages.onCancel(() => { cancelled += 1; }); h.dropdown(true);
  assert.equal(h.key('Escape').defaultPrevented, false); assert.equal(h.closed(), 0); assert.equal(cancelled, 0);
  h.dropdown(false); h.key('Escape'); assert.equal(cancelled, 1); assert.equal(h.closed(), 1); h.cleanup();
});

test('window: saving reaches hidden page handlers before closing, without cancellation', () => {
  const h = harness(), calls = [];
  for (const page of ['general', 'appearance', 'sound']) h.pages.onSave(() => { assert.equal(h.closed(), 0); calls.push(page); });
  h.pages.onCancel(() => assert.fail('Save must not cancel'));
  h.nodes.find((n) => n.props?.['data-settings-save']).props.onClick();
  assert.deepEqual(calls, ['general', 'appearance', 'sound']); assert.equal(h.closed(), 1); h.cleanup();
});

test('window: unmount removes the document Escape listener', () => {
  const h = harness(); assert.equal(h.listeners.size, 1); h.cleanup(); assert.equal(h.listeners.size, 0);
});

test('registrations: obsolete and unmounted page callbacks are removed', () => {
  const c = state.createSettingsCallbacks(), calls = [];
  const old = c.onSave(() => calls.push('old')); old();
  c.onSave(() => calls.push('current')); c.save(); assert.deepEqual(calls, ['current']);
  c.onCancel(() => calls.push('cancel')); c.clear(); c.cancel(); c.save(); assert.deepEqual(calls, ['current']);
});

test('Escape: composing, prevented, and non-Escape events never close settings', () => {
  for (const event of [{key:'Escape',isComposing:true,defaultPrevented:false},{key:'Escape',isComposing:false,defaultPrevented:true},{key:'Enter',isComposing:false,defaultPrevented:false}]) assert.equal(state.escapeCancelsSettings(event,false),false);
});

test('pages: every category and advanced page stays mounted when another page is selected', () => {
  const jsx = (type, props) => ({ type, props });
  const noop = () => {};
  const general = { settings: { language: ['zh'], useCameraBackground: false, selectedBgUrl: [], customBgUrl: '', wsUrl: '', baseUrl: '', imageCompressionQuality: 0.8, imageMaxWidth: 0, selectedCharacterPreset: [] }, handleSettingChange: noop, setShowSubtitle: noop, handleCameraToggle: noop, handleCharacterPresetChange: noop, showSubtitle: true };
  const { SettingsPages } = compile(base + 'settings-pages.tsx', {
    react: { useEffect: noop },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    '@chakra-ui/react': Object.fromEntries(['Box','Button','Grid','Link','Stack','Text'].map((n) => [n,n])),
    'react-i18next': { useTranslation: () => ({ t: (key) => key, i18n: { language: 'zh' } }) },
    '@/context/bgurl-context': { useBgUrl: () => ({ backgroundFiles: [] }) },
    '@/context/character-config-context': { useConfig: () => ({ configFiles: [], confName: '', setConfName: noop }) },
    '@/context/websocket-context': { useWebSocket: () => ({ wsUrl: '', baseUrl: '', setWsUrl: noop, setBaseUrl: noop }) },
    '@/utils/outfit-label': compile('src/renderer/src/utils/outfit-label.ts'),
    '@/utils/outfit-ready': compile('src/renderer/src/utils/outfit-ready.ts'), '@/context/rinne-outfit-context': { useRinneOutfits: () => ({ profiles: [], available: false }) },
    '@/hooks/sidebar/setting/use-general-settings': { useGeneralSettings: () => general },
    '@/hooks/sidebar/setting/use-agent-settings': { useAgentSettings: () => ({ settings: { allowProactiveSpeak: true, idleSecondsToSpeak: 30, allowButtonTrigger: true }, handleAllowProactiveSpeakChange: noop, handleIdleSecondsChange: noop, handleAllowButtonTriggerChange: noop }) },
    '@/hooks/sidebar/setting/use-live2d-settings': { useLive2dSettings: () => ({ modelInfo: {}, handleInputChange: noop, handleSave: noop, handleCancel: noop }) },
    '@/hooks/sidebar/setting/use-asr-settings': { useASRSettings: () => ({ localSettings: {positiveSpeechThreshold: 50,negativeSpeechThreshold: 35,redemptionFrames: 8}, handleInputChange: noop, handleSave: noop, handleCancel: noop }) },
    './settings-fields': Object.fromEntries(['SettingsAdvancedLink','SettingsCard','SettingsInput','SettingsNumber','SettingsRow','SettingsSelect','SettingsSwitch'].map((n) => [n,n])),
    './developer-card': { DeveloperSettingsCard: 'DeveloperSettingsCard' },
    './support-developer-page': { SupportDeveloperPage: 'SupportDeveloperPage' }, './legacy-import-card': { LegacyImportCard: 'LegacyImportCard' },
  });
  const pages = ['general','general-advanced','appearance','sound','sound-advanced','models','memory','library','about'];
  for (const activePage of pages) {
    const tree = SettingsPages({ activePage, onNavigate: noop, onSave: () => noop, onCancel: () => noop });
    const mountedPages = Array.from(tree.props.children).filter(Boolean);
    assert.deepEqual(mountedPages.map((n) => n.props.page), pages);
    const sections = mountedPages.map((n) => n.type(n.props));
    assert.equal(sections.filter((n) => !n.props.hidden).length, 1);
    assert.equal(sections.find((n) => !n.props.hidden).props['data-settings-page'], activePage);
  }
  const support = SettingsPages({ activePage: 'support', onNavigate: noop, onSave: () => noop, onCancel: () => noop });
  assert.equal(support.props.children.at(-1).type, 'SupportDeveloperPage');
});

test('About shows the program\'s own version, not a written-in number', () => {
  const page = read(base + 'settings-pages.tsx');
  assert.match(page, /labelKey="settings\.about\.version"[^\n]*<AppVersion \/>/);
  assert.doesNotMatch(page, />\s*\d+\.\d+\.\d+\s*</);
  assert.match(read('src/preload/index.ts'), /getAppVersion:[^\n]*ipcRenderer\.invoke\("get-app-version"\)/);
  assert.match(read('src/main/index.ts'), /ipcMain\.handle\("get-app-version", \(\) => app\.getVersion\(\)\)/);
});

function leaves(node, prefix = '') { return Object.entries(node).flatMap(([k, v]) => typeof v === 'object' && v ? leaves(v, prefix + k + '.') : [[prefix + k, v]]); }
test('translations: shared settings keys pair in Chinese and English; Ko-fi is English and Japanese only', () => {
  const added = {}, currentByLanguage = {};
  const previousTranslations = JSON.parse(read(new URL('./fixtures/settings-window-translations-1eff6a2.json', import.meta.url)));
  for (const lang of ['zh', 'en']) {
    const file = `src/renderer/src/locales/${lang}/translation.json`;
    const old = previousTranslations[lang];
    const now = JSON.parse(read(file));
    // Every usage text of the earlier fixture stays word for word. The only keys added since are the reasons a
    // failed reading can give (MON-293), which the backend now words in a sentence of its own.
    const oldUsage = Object.fromEntries(leaves(old.usage)), nowUsage = Object.fromEntries(leaves(now.usage));
    for (const key of Object.keys(oldUsage)) assert.equal(nowUsage[key], oldUsage[key], lang + ' usage text changed: ' + key);
    assert.deepEqual(
      Object.keys(nowUsage).filter((key) => !(key in oldUsage)).sort(),
      ['busy', 'noBalance', 'noQuery', 'notYet', 'other', 'queryTimeout', 'unexpectedStatus', 'unreadable'].map((name) => 'errors.' + name).sort(),
      lang + ' usage keys added',
    );
    const before = Object.fromEntries(leaves(old.settings)), current = Object.fromEntries(leaves(now.settings));
    currentByLanguage[lang] = current;
    for (const key of Object.keys(before)) assert.ok(key in current, 'Old settings key removed: ' + key);
    added[lang] = Object.keys(current).filter((key) => !(key in before)).sort();
    assert.ok(added[lang].length > 0);
  }
  // Some legacy keys existed in only one language before this change. A new
  // counterpart must pair too, without treating that legacy asymmetry as new.
  const ja = Object.fromEntries(leaves(JSON.parse(read('src/renderer/src/locales/ja/translation.json')).settings));
  for (const key of new Set([...added.zh, ...added.en])) {
    if (['support.koFiButton', 'support.koFiQrAlt', 'support.koFiPayment'].includes(key)) {
      assert.equal(currentByLanguage.zh[key], undefined, key + ' zh');
      assert.equal(typeof currentByLanguage.en[key], 'string', key + ' en');
      assert.equal(typeof ja[key], 'string', key + ' ja');
      continue;
    }
    assert.equal(typeof currentByLanguage.zh[key], 'string', key + ' zh');
    assert.equal(typeof currentByLanguage.en[key], 'string', key + ' en');
    const variables = (s) => [...s.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]).sort();
    assert.deepEqual(variables(currentByLanguage.zh[key]), variables(currentByLanguage.en[key]), key + ' interpolation');
  }
});

const settle = () => new Promise((resolve) => { setImmediate(resolve); });

test('window: 「重启凛祢」 in the amber line saves like 保存, then restarts once the window has closed (MON-135)', async () => {
  const saveHandle = { current: null }, order = [], seen = [];
  const h = harness({ saveHandle, beforeSave: async (options) => { seen.push(JSON.parse(JSON.stringify(options ?? null))); order.push('check'); return true; } });
  h.pages.onSave(() => order.push('pages'));
  assert.equal(typeof saveHandle.current, 'function');
  saveHandle.current(() => order.push(`restart, closed ${h.closed()}`));
  await settle();
  assert.deepEqual(seen, [{ restart: true }]);
  assert.deepEqual(order, ['check', 'pages', 'restart, closed 1']);
  h.cleanup();
  assert.equal(saveHandle.current, null, 'a closed window leaves nothing behind');

  const plainSave = harness({ beforeSave: async (options) => { seen.push(options); return true; } });
  plainSave.nodes.find((n) => n.props?.['data-settings-save']).props.onClick();
  await settle();
  assert.equal(seen.at(-1), undefined, '保存 itself still asks without options');
  plainSave.cleanup();
});

test('window: when saving is refused or busy, 「重启凛祢」 neither closes nor restarts (MON-135)', async () => {
  let restarts = 0;
  const refusedHandle = { current: null };
  const refused = harness({ saveHandle: refusedHandle, beforeSave: async () => false });
  refusedHandle.current(() => { restarts += 1; });
  await settle();
  assert.equal(refused.closed(), 0);
  assert.equal(restarts, 0);
  refused.cleanup();

  let checks = 0;
  const busyHandle = { current: null };
  const busy = harness({ saveHandle: busyHandle, busy: true, beforeSave: async () => { checks += 1; return true; } });
  busyHandle.current(() => { restarts += 1; });
  await settle();
  assert.equal(checks, 0);
  assert.equal(busy.closed(), 0);
  assert.equal(restarts, 0);
  busy.cleanup();
});

test('the compact Memory entry and General entry open one confirmation and restart through one API', async () => {
  const jsx = (type, props) => ({ type, props });
  let stateIndex = 0;
  const state = [];
  let pending;
  let restarts = 0;
  const { LegacyImportCard } = compile(base + 'legacy-import-card.tsx', {
    '@chakra-ui/react': { Button: 'Button', Flex: 'Flex', Stack: 'Stack', Text: 'Text' },
    'react': {
      useState: (value) => {
        const index = stateIndex++;
        state[index] ??= value;
        return [state[index], (next) => { state[index] = next; }];
      },
      useEffect: (effect) => { effect(); },
    },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'react-i18next': { useTranslation: () => ({ t: (key) => key }) },
    './settings-fields': { SettingsCard: 'SettingsCard', SettingsRow: 'SettingsRow' },
  }, { window: { api: { rinneImport: {
    available: async () => true,
    start: () => { restarts++; return pending = Promise.resolve({ ok: true }); },
  } } } });
  function* nodes(node) {
    if (Array.isArray(node)) yield* node.flatMap((child) => [...nodes(child)]);
    else if (node?.props) {
      yield node.props;
      yield* nodes(node.props.children);
    }
  }
  const render = (compact) => {
    stateIndex = 0;
    return [...nodes(LegacyImportCard({ compact }))];
  };
  for (const compact of [true, false]) {
    state.length = 0;
    render(compact);
    await Promise.resolve();
    const open = render(compact).find((props) => props['data-legacy-import-open']);
    assert.notEqual(open.disabled, true);
    open.onClick();
    const confirmation = render(compact);
    assert.ok(confirmation.some((props) => props.children === 'settings.general.legacyImportConfirm'));
    confirmation.find((props) => props['data-legacy-import-restart']).onClick();
    await pending;
  }
  assert.equal(restarts, 2);
});
