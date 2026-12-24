import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

function compile(file, modules = {}, globals = {}) {
  const module = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, { module, exports: module.exports, URL,
    require: (name) => { assert.ok(name in modules, name); return modules[name]; }, ...globals });
  return module.exports;
}
const state = compile('src/renderer/src/utils/settings-api-state.ts', {}, { setTimeout, clearTimeout });
const main = compile('src/main/route-menu.ts');
const translation = JSON.parse(fs.readFileSync('src/renderer/src/locales/zh/translation.json', 'utf8'));
const translate = (key) => key.split('.').reduce((value, part) => value[part], translation);
const plain = (value) => JSON.parse(JSON.stringify(value));
const snapshot = (changes = {}) => ({ type: 'settings-snapshot', revision: 'fixture-revision',
  official_route_enabled: true, route: 'anthropic', keys: { anthropic: { filled: true }, openai: { filled: true }, relay: { filled: true } },
  values: { relay_base_url: 'https://relay.example/v1', relay_model: 'fixture-model' }, ...changes });

function fixture() {
  let status = 'OPEN', requestMenu, selectRoute, errors = 0, nextTimer = 0;
  const messages = new Set(), states = new Set(), timers = new Map(), sent = [], menus = [];
  const transport = { getCurrentState: () => status, sendMessage: (m) => sent.push(m),
    onMessage: (callback) => { messages.add(callback); return { unsubscribe: () => messages.delete(callback) }; },
    onStateChange: (callback) => { states.add(callback); callback(status); return { unsubscribe: () => states.delete(callback) }; } };
  const bridge = { onContextMenuRequested: (callback) => { requestMenu = callback; return () => { requestMenu = undefined; }; },
    onRouteSelected: (callback) => { selectRoute = callback; return () => { selectRoute = undefined; }; },
    showContextMenuWithRoutes: (items) => menus.push(items), showRouteSwitchError: () => { errors += 1; } };
  const clocks = {
    setTimeout: (fn, delay) => { const id = ++nextTimer; timers.set(id, { fn, delay }); return id; },
    clearTimeout: (id) => timers.delete(id),
  };
  const queuedState = compile('src/renderer/src/utils/settings-api-state.ts', {}, clocks);
  const { RouteMenuController } = compile('src/renderer/src/utils/route-menu.ts', { './settings-api-state': queuedState }, clocks);
  const controller = new RouteMenuController(transport, bridge, translate);
  controller.start();
  return { controller, transport, bridge, sent, menus, timers, messages, states, state: queuedState,
    errors: () => errors, requestMenu: () => requestMenu(), select: (route) => selectRoute(route),
    receive: (m) => [...messages].forEach((callback) => callback(m)),
    disconnect: () => { status = 'CLOSED'; [...states].forEach((callback) => callback(status)); },
  };
}

async function open(f, raw = snapshot()) {
  const pending = f.controller.open(); f.receive(raw); await pending;
  return f.menus.at(-1);
}

test('official off, disconnected and 1.5-second read timeout omit only route choices', async () => {
  const f = fixture();
  assert.deepEqual(plain(await open(f, snapshot({ official_route_enabled: false }))), []);
  const pending = f.controller.open();
  assert.equal([...f.timers.values()][0].delay, 1500);
  [...f.timers.values()][0].fn(); await pending;
  assert.deepEqual(plain(f.menus.at(-1)), []);
  f.disconnect(); await f.controller.open();
  assert.deepEqual(plain(f.menus.at(-1)), []);
  assert.equal(f.messages.size + f.states.size, 0);
});

test('usable choices share setting labels and always retain the checked current route', async () => {
  const f = fixture();
  const items = await open(f, snapshot({ route: 'openai', keys: { relay: { filled: true } } }));
  assert.deepEqual(plain(items), [{ value: 'openai', label: 'OpenAI 官方', checked: true },
    { value: 'apinebula', label: '中转站', checked: false }]);
  const full = await open(f);
  assert.deepEqual(plain(full.map((item) => item.label)), ['Anthropic 官方', 'OpenAI 官方', '中转站']);
  assert.equal(full.filter((item) => item.checked).length, 1);
});

test('incomplete relay settings are excluded using the same shared readiness function', async () => {
  for (const values of [{ relay_base_url: 'http://remote.example', relay_model: 'ok' },
    { relay_base_url: 'https://relay.example', relay_model: 'two words' },
    { relay_base_url: 'https://name:pass@relay.example', relay_model: 'ok' }]) {
    const items = await open(fixture(), snapshot({ values }));
    assert.equal(items.some((item) => item.value === 'apinebula'), false);
  }
});

test('selection sends exactly the shared settings-save with route, never model or secrets', async () => {
  const f = fixture(); await open(f);
  const pending = f.controller.select('openai');
  assert.deepEqual(plain(f.sent.at(-1)), { type: 'settings-save', revision: 'fixture-revision', changes: { route: 'openai' } });
  f.receive({ type: 'settings-saved' }); await pending;
  assert.equal(f.errors(), 0);
  await f.controller.select('anthropic');
  assert.equal(f.sent.length, 2);
});

test('failed, timed-out or disconnected saves show the original failure action', async () => {
  for (const reason of ['error', 'timeout', 'disconnected']) {
    const f = fixture(); await open(f);
    const pending = f.controller.select('openai');
    if (reason === 'error') f.receive({ type: 'settings-error', code: 'changed_on_disk' });
    if (reason === 'timeout') [...f.timers.values()][0].fn();
    if (reason === 'disconnected') f.disconnect();
    await pending;
    assert.equal(f.errors(), 1, reason);
    if (reason === 'timeout') f.receive({ type: 'settings-saved' });
    assert.equal(f.messages.size + f.states.size, 0);
  }
});

test('stale reads, repeated selection and disposal cannot perform a second save or popup', async () => {
  const f = fixture(), first = f.controller.open(), second = f.controller.open();
  assert.equal(f.sent.length, 1);
  f.receive(snapshot()); await first;
  assert.equal(f.menus.length, 0);
  f.receive(snapshot({ route: 'openai' })); await second;
  assert.equal(f.menus.length, 1);
  assert.equal(f.menus[0].find((item) => item.checked).value, 'openai');
  const save = f.controller.select('anthropic'); await f.controller.select('apinebula');
  assert.equal(f.sent.filter((m) => m.type === 'settings-save').length, 1);
  f.controller.dispose(); await save;
  assert.equal(f.errors(), 0); assert.equal(f.timers.size, 0);
});

test('main menu preserves position and the rest of the menu and returns selection to renderer', async () => {
  const handlers = {}, popups = [], selected = [], dialogs = [];
  const win = { isDestroyed: () => false };
  const electron = { app: { getLocale: () => 'zh-CN' }, ipcMain: { on: (name, callback) => { handlers[name] = callback; } },
    BrowserWindow: { fromWebContents: () => win, getAllWindows: () => [] },
    screen: { getCursorScreenPoint: () => ({ x: 10, y: 20 }) },
    Menu: { buildFromTemplate: (items) => ({ popup: () => popups.push(items) }) },
    dialog: { showMessageBox: (value) => dialogs.push(value) } };
  const { MenuManager } = compile('src/main/menu-manager.ts', {
    electron, './route-menu': main, './watch-menu': compile('src/main/watch-menu.ts'),
    '../shared/ui-language': compile('src/shared/ui-language.ts'),
    './ui-language': { currentUiLanguage: () => 'zh' },
    './ui-copy': { uiCopy: Object.fromEntries(['zh', 'en', 'ja'].map((language) => [language,
      JSON.parse(fs.readFileSync(`src/renderer/src/locales/${language}/translation.json`, 'utf8'))])) },
    '../../resources/icon.ico?asset': { default: 'fixture-icon' }, '../../resources/tray-32.png?asset': { default: 'fixture-tray' },
  });
  new MenuManager(() => {});
  const f = fixture(), items = await open(f);
  const event = { sender: { send: (...args) => selected.push(args) } };
  handlers['show-context-menu'](event, items);
  const menu = popups.at(-1), names = menu.map((item) => item.label);
  assert.ok(names.indexOf('切换角色') < names.indexOf('Anthropic 官方'));
  assert.ok(names.indexOf('中转站') < names.indexOf('隐藏凛祢'));
  const relayIndex = names.indexOf('中转站'), hideIndex = names.indexOf('隐藏凛祢');
  assert.equal(menu[relayIndex + 1].type, 'separator');
  assert.equal(hideIndex, relayIndex + 2, 'one separator between routes and the hide item');
  assert.notEqual(menu[relayIndex].type, 'separator');
  menu.find((item) => item.label === 'OpenAI 官方').click();
  assert.deepEqual(selected, [['route-selected', 'openai']]);
  handlers['route-switch-error'](event);
  ['en', 'ja'].forEach((language) => {
    handlers['show-context-menu'](event, items, { label: '陪看', enabled: true, watching: true }, language);
    const labels = popups.at(-1).map(({ label }) => label);
    const copy = JSON.parse(fs.readFileSync(`src/renderer/src/locales/${language}/translation.json`, 'utf8'));
    assert.ok(labels.includes(copy.desktopMenu.microphone));
    assert.ok(labels.includes(copy.settings.models.providers.relay));
    assert.ok(labels.includes(copy.watchTogether.menuItem));
    assert.ok(!labels.includes('中转站'));
    handlers['route-switch-error'](event);
    assert.equal(dialogs.at(-1).title, copy.desktopMenu.errorTitle);
  });
  assert.equal(dialogs[0].message, '通道没有切换成功，请重新打开右键菜单确认后再试。');
  for (const routes of [[], undefined, null, [{ value: 'invalid', label: 'bad', checked: true }]]) {
    handlers['show-context-menu'](event, routes);
    const withoutRoutes = popups.at(-1), hide = withoutRoutes.findIndex((item) => item.label === '隐藏凛祢');
    assert.ok(hide >= 0);
    assert.equal(withoutRoutes.some((item) => item.label === 'OpenAI 官方'), false);
    assert.equal(withoutRoutes[hide - 1].type, 'separator');
    assert.equal(withoutRoutes[hide - 2].label, '切换角色', 'no extra separator without routes');
    assert.equal(withoutRoutes.some((item, index) => index > 0 && item.type === 'separator'
      && withoutRoutes[index - 1].type === 'separator'), false);
  }
});

test('main rejects malformed or duplicate renderer route choices', () => {
  for (const items of [[{ value: 'other', label: 'bad', checked: true }],
    [{ value: 'openai', label: 'ok', checked: true }, { value: 'openai', label: 'again', checked: false }],
    [{ value: 'openai', label: 'ok', checked: false }]]) {
    assert.equal(main.routeMenuItems(items, () => {}).length, 0);
  }
});

test('preload forwards context requests and selections, and unregisters listeners', () => {
  const sent = [], listeners = {}, window = {};
  const ipcRenderer = { sendSync: () => false, send: (...args) => sent.push(args), on: (name, fn) => { listeners[name] = fn; },
    removeListener: (name, fn) => { if (listeners[name] === fn) delete listeners[name]; } };
  compile('src/preload/index.ts', { electron: { default: { ipcRenderer } }, '@electron-toolkit/preload': { electronAPI: {} } },
    { window, localStorage: { getItem: () => 'en' }, process: { contextIsolated: false } });
  const api = window.api; let requests = 0, selected;
  const off = api.onContextMenuRequested(() => { requests += 1; });
  api.showContextMenu(); assert.equal(requests, 1); assert.equal(sent.length, 0);
  api.showContextMenuWithRoutes([]); assert.deepEqual(plain(sent[0]), ['show-context-menu', [], null, 'en']);
  const remove = api.onRouteSelected((route) => { selected = route; });
  listeners['route-selected']({}, 'openai'); assert.equal(selected, 'openai'); remove();
  assert.equal(listeners['route-selected'], undefined);
  let supportClicks = 0;
  const offSupport = api.onSupportDeveloper(() => { supportClicks += 1; });
  listeners['support-developer']({});
  assert.equal(supportClicks, 1);
  offSupport();
  assert.equal(listeners['support-developer'], undefined);
  off(); api.showContextMenu(); assert.equal(sent.length, 2);
});

test('menu reads preserve an open settings window draft and key input', () => {
  const f = fixture();
  const client = new f.state.SettingsClient(f.transport, () => {});
  client.start(); f.receive(snapshot());
  client.setField('relay_model', 'user-unsaved-model');
  client.setField('relay_key', 'synthetic-unsaved-key');
  const menu = f.controller.open(); f.receive(snapshot({ revision: 'new-revision' }));
  assert.deepEqual(plain(client.draft), { relay_model: 'user-unsaved-model', relay_key: 'synthetic-unsaved-key' });
  assert.equal(client.snapshot.revision, 'fixture-revision');
  client.dispose();
});

test('renderer hook registers the route controller and cleans it up', async () => {
  const f = fixture(); let cleanup;
  const { useRouteMenu } = compile('src/renderer/src/hooks/electron/use-route-menu.ts', {
    react: { useEffect: (callback) => { cleanup = callback(); } },
    'react-i18next': { useTranslation: () => ({ t: translate }) },
    '@/services/websocket-service': { wsService: f.transport },
    '@/utils/route-menu': { RouteMenuController: f.controller.constructor },
    '@/utils/watch-menu': compile('src/renderer/src/utils/watch-menu.ts', {}, { setTimeout, clearTimeout }),
  }, { window: { api: f.bridge } });
  useRouteMenu(); f.requestMenu(); f.receive(snapshot()); await Promise.resolve();
  assert.equal(f.menus.length, 1);
  cleanup(); assert.equal(f.messages.size, 0);
  assert.match(fs.readFileSync('src/renderer/src/App.tsx', 'utf8'), /useRouteMenu\(\)/);
});

test('late reply after a timed-out read is drained before a fresh read is sent', async () => {
  const f = fixture(), first = f.controller.open();
  [...f.timers.values()][0].fn(); await first;
  const second = f.controller.open();
  assert.equal(f.sent.length, 1);
  f.receive(snapshot({ route: 'anthropic' }));
  assert.equal(f.sent.length, 2);
  f.receive(snapshot({ route: 'openai' })); await second;
  assert.equal(f.menus.at(-1).find((item) => item.checked).value, 'openai');
});

test('settings-window and menu saves wait for their own acknowledgements', async () => {
  const f = fixture(); await open(f);
  const client = new f.state.SettingsClient(f.transport, () => {});
  client.start(); f.receive(snapshot()); client.setField('usd_line', 12);
  const saveWindow = client.save();
  const saveMenu = f.controller.select('openai');
  assert.equal(f.sent.filter((m) => m.type === 'settings-save').length, 1);
  f.receive({ type: 'settings-saved' });
  assert.equal((await saveWindow).ok, true);
  assert.equal(f.sent.filter((m) => m.type === 'settings-save').length, 2);
  f.receive({ type: 'settings-error', code: 'changed_on_disk' }); await saveMenu;
  assert.equal(f.errors(), 1);
  client.dispose();
});

test('Google is offered only with both its key and a model, and the menu takes four routes', async () => {
  const keys = { anthropic: { filled: true }, openai: { filled: true }, relay: { filled: true } };
  const values = { relay_base_url: 'https://relay.example/v1', relay_model: 'fixture-model' };
  for (const [google, model] of [[false, 'fixture-google'], [true, ''], [true, '  ']]) {
    const items = await open(fixture(), snapshot({ keys: { ...keys, google: { filled: google } }, values: { ...values, google_model: model } }));
    assert.equal(items.some((item) => item.value === 'google'), false);
  }
  const f = fixture();
  const items = await open(f, snapshot({ keys: { ...keys, google: { filled: true, last4: '1234' } }, values: { ...values, google_model: 'fixture-google' } }));
  assert.deepEqual(plain(items.map((item) => item.value)), ['anthropic', 'openai', 'google', 'apinebula']);
  assert.equal(items[2].label, 'Google 官方');
  assert.equal(main.routeMenuItems(items, () => {}).length, 4);
  const pending = f.controller.select('google');
  assert.deepEqual(plain(f.sent.at(-1)), { type: 'settings-save', revision: 'fixture-revision', changes: { route: 'google' } });
  f.receive({ type: 'settings-saved', route: 'google' });
  await pending;
});
