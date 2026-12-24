import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

// MON-98: the right-click "陪看" tick and the note that a recording started.
function compile(file, modules = {}, globals = {}) {
  const module = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, { module, exports: module.exports, URL,
    require: (name) => { assert.ok(name in modules, name); return modules[name]; }, ...globals });
  return module.exports;
}
const main = compile('src/main/watch-menu.ts');
const plain = (value) => JSON.parse(JSON.stringify(value));
const routes = [{ value: 'anthropic', label: 'Anthropic 官方', checked: true },
  { value: 'apinebula', label: '中转站', checked: false }];
const tick = async () => { for (let i = 0; i < 4; i += 1) await Promise.resolve(); };

function fixture({ watchBridge = true } = {}) {
  let status = 'OPEN', requestMenu, selectWatch, errors = 0, nextTimer = 0, routeRequests = 0;
  const messages = new Set(), states = new Set(), timers = new Map(), sent = [], menus = [];
  const transport = { getCurrentState: () => status, sendMessage: (m) => { sent.push(m); return true; },
    onMessage: (callback) => { messages.add(callback); return { unsubscribe: () => messages.delete(callback) }; },
    onStateChange: (callback) => { states.add(callback); callback(status); return { unsubscribe: () => states.delete(callback) }; } };
  const bridge = { onContextMenuRequested: (callback) => { requestMenu = callback; return () => { requestMenu = undefined; }; },
    onRouteSelected: () => () => {}, showRouteSwitchError: () => {},
    showContextMenuWithRoutes: (...args) => menus.push(args),
    ...(watchBridge ? { onWatchSelected: (callback) => { selectWatch = callback; return () => { selectWatch = undefined; }; },
      showWatchSwitchError: () => { errors += 1; } } : {}) };
  const clocks = {
    setTimeout: (fn, delay) => { const id = ++nextTimer; timers.set(id, { fn, delay }); return id; },
    clearTimeout: (id) => timers.delete(id),
  };
  const { WatchMenuController } = compile('src/renderer/src/utils/watch-menu.ts', {}, clocks);
  const controller = new WatchMenuController(transport, bridge, () => '陪看');
  controller.start();
  // What the route controller does with the bridge it is given.
  const routeBridge = controller.routeBridge();
  routeBridge.onContextMenuRequested(() => { routeRequests += 1; });
  return { controller, routeBridge, sent, menus, timers, messages, states,
    errors: () => errors, routeRequests: () => routeRequests, hasWatchListener: () => Boolean(selectWatch),
    requestMenu: () => requestMenu(), select: (watching) => selectWatch(watching),
    receive: (m) => [...messages].forEach((callback) => callback(m)),
    fire: () => { const [id, timer] = [...timers.entries()][0]; timers.delete(id); timer.fn(); },
    setStatus: (next) => { status = next; [...states].forEach((callback) => callback(status)); },
  };
}

async function open(f, reply = { type: 'watch-together-state', enabled: true, watching: false }) {
  f.requestMenu(); f.routeBridge.showContextMenuWithRoutes(routes);
  if (reply) f.receive(reply);
  await tick();
  return f.menus.at(-1);
}

test('failed connection check cancels the tick without a second switch dialog', async () => {
  const f = fixture();
  await open(f);
  f.select(true);
  assert.equal(f.sent.at(-1).watching, true);
  f.receive({ type: 'watch-together-notice', phase: 'start', status: 'invalid_key' });
  await tick();
  assert.equal(f.errors(), 0);
  assert.equal(f.timers.size, 0);
  const menu = await open(f);
  assert.equal(menu[1].watching, false);
  f.controller.dispose();
});

test('main shows a tick only for a well-formed state and sends the opposite on click', () => {
  const selected = [];
  const [off] = main.watchMenuItems({ label: '陪看', enabled: true, watching: false }, (next) => selected.push(next));
  assert.deepEqual([off.label, off.type, off.checked, off.enabled], ['陪看', 'checkbox', false, true]);
  off.click();
  const [on] = main.watchMenuItems({ label: '陪看', enabled: true, watching: true }, (next) => selected.push(next));
  assert.equal(on.checked, true); on.click();
  assert.deepEqual(selected, [true, false]);
  const [grey] = main.watchMenuItems({ label: '陪看', enabled: false, watching: true }, () => {});
  assert.deepEqual([grey.checked, grey.enabled], [false, false]);
  for (const raw of [null, undefined, [], 'x', {}, { label: '陪看', enabled: true },
    { label: '', enabled: true, watching: true }, { label: 'a\nb', enabled: true, watching: true },
    { label: 'x'.repeat(81), enabled: true, watching: true }, { label: '陪看', enabled: 'yes', watching: true },
    { label: '陪看', enabled: true, watching: 1 }]) {
    assert.equal(main.watchMenuItems(raw, () => {}).length, 0);
  }
});

test('right-click menu puts the tick between the routes and the hide item, each with one separator', () => {
  const handlers = {}, popups = [], dialogs = [], sent = [];
  const electron = { app: { getLocale: () => 'zh-CN' }, ipcMain: { on: (name, callback) => { handlers[name] = callback; } },
    BrowserWindow: { fromWebContents: () => ({ isDestroyed: () => false }), getAllWindows: () => [] },
    screen: { getCursorScreenPoint: () => ({ x: 10, y: 20 }) },
    Menu: { buildFromTemplate: (items) => ({ popup: () => popups.push(items) }) },
    dialog: { showMessageBox: (value) => dialogs.push(value) } };
  const { MenuManager } = compile('src/main/menu-manager.ts', {
    electron, './route-menu': compile('src/main/route-menu.ts'), './watch-menu': main,
    '../shared/ui-language': compile('src/shared/ui-language.ts'),
    './ui-language': { currentUiLanguage: () => 'zh' },
    './ui-copy': { uiCopy: Object.fromEntries(['zh', 'en', 'ja'].map((language) => [language,
      JSON.parse(fs.readFileSync(`src/renderer/src/locales/${language}/translation.json`, 'utf8'))])) },
    '../../resources/icon.ico?asset': { default: 'fixture-icon' }, '../../resources/tray-32.png?asset': { default: 'fixture-tray' },
  });
  new MenuManager(() => {});
  const event = { sender: { send: (...args) => sent.push(args) } };
  const watch = { label: '陪看', enabled: true, watching: false };
  const doubled = (menu) => menu.some((item, index) => index > 0 && item.type === 'separator'
    && menu[index - 1].type === 'separator');

  handlers['show-context-menu'](event, routes, watch);
  let menu = popups.at(-1), names = menu.map((item) => item.label);
  const relay = names.indexOf('中转站'), item = names.indexOf('陪看'), hide = names.indexOf('隐藏凛祢');
  assert.deepEqual([item, hide], [relay + 2, relay + 4]);
  assert.deepEqual([menu[relay + 1].type, menu[item + 1].type], ['separator', 'separator']);
  assert.equal(doubled(menu), false);
  menu[item].click();
  assert.deepEqual(sent, [['watch-selected', true]]);

  handlers['show-context-menu'](event, [], watch);
  menu = popups.at(-1); names = menu.map((entry) => entry.label);
  assert.equal(names.indexOf('隐藏凛祢'), names.indexOf('陪看') + 2);
  assert.equal(menu[names.indexOf('陪看') - 2].label, '切换角色');
  assert.equal(doubled(menu), false);

  for (const bad of [undefined, null, { enabled: true, watching: true }]) {
    handlers['show-context-menu'](event, routes, bad);
    menu = popups.at(-1); names = menu.map((entry) => entry.label);
    assert.equal(names.includes('陪看'), false);
    assert.equal(names.indexOf('隐藏凛祢'), names.indexOf('中转站') + 2);
  }
  handlers['watch-switch-error'](event);
  assert.equal(dialogs[0].message, '陪看没有切换成功，请重新打开右键菜单确认后再试。');
});

test('preload forwards the tick with the routes and the selection back', () => {
  const sent = [], listeners = {}, window = {};
  const ipcRenderer = { sendSync: () => false, send: (...args) => sent.push(args), on: (name, fn) => { listeners[name] = fn; },
    removeListener: (name, fn) => { if (listeners[name] === fn) delete listeners[name]; } };
  compile('src/preload/index.ts', { electron: { default: { ipcRenderer } }, '@electron-toolkit/preload': { electronAPI: {} } },
    { window, localStorage: { getItem: () => 'en' }, process: { contextIsolated: false } });
  const api = window.api, watch = { label: '陪看', enabled: true, watching: true };
  api.showContextMenuWithRoutes(routes, watch); api.showContextMenuWithRoutes(routes);
  assert.deepEqual(plain(sent), [['show-context-menu', routes, watch, 'en'], ['show-context-menu', routes, null, 'en']]);
  let selected;
  const remove = api.onWatchSelected((next) => { selected = next; });
  listeners['watch-selected']({}, false); assert.equal(selected, false);
  remove(); assert.equal(listeners['watch-selected'], undefined);
  api.showWatchSwitchError(); assert.deepEqual(sent.at(-1), ['watch-switch-error']);
});

test('the menu waits for the tick the backend reports', async () => {
  const f = fixture();
  f.requestMenu();
  assert.equal(f.routeRequests(), 1);
  assert.deepEqual(plain(f.sent), [{ type: 'watch-together-read', notice_v2: true }]);
  assert.equal([...f.timers.values()][0].delay, 800);
  f.routeBridge.showContextMenuWithRoutes(routes); await tick();
  assert.equal(f.menus.length, 0, 'not shown before the answer');
  f.receive({ type: 'watch-together-state', enabled: true, watching: true }); await tick();
  assert.deepEqual(plain(f.menus), [[routes, { enabled: true, watching: true, label: '陪看' }]]);
  assert.equal(f.timers.size, 0);
  assert.deepEqual(plain(await open(f, { type: 'watch-together-state', enabled: false, watching: false })),
    [routes, { enabled: false, watching: false, label: '陪看' }]);
});

test('an error, a malformed answer or a closed socket shows the menu without the tick', async () => {
  const f = fixture();
  assert.deepEqual(plain(await open(f, { type: 'watch-together-error' })), [routes, null]);
  assert.deepEqual(plain(await open(f, { type: 'watch-together-state', enabled: 'yes', watching: true })), [routes, null]);
  f.setStatus('CLOSED');
  const before = f.sent.length;
  f.requestMenu(); f.routeBridge.showContextMenuWithRoutes(routes);
  assert.deepEqual(plain(f.menus.at(-1)), [routes], 'shown at once, the old way');
  assert.equal(f.sent.length, before);
});

test('a backend that never answers costs one wait, then nothing until it answers or reconnects', async () => {
  const f = fixture();
  f.requestMenu(); f.routeBridge.showContextMenuWithRoutes(routes); f.fire(); await tick();
  assert.deepEqual(plain(f.menus.at(-1)), [routes, null]);
  f.requestMenu(); f.routeBridge.showContextMenuWithRoutes(routes);
  assert.equal(f.sent.length, 1, 'no second read');
  assert.deepEqual(plain(f.menus.at(-1)), [routes]);
  f.receive({ type: 'watch-together-state', enabled: true, watching: false });
  assert.deepEqual(plain(await open(f)), [routes, { enabled: true, watching: false, label: '陪看' }]);
  f.requestMenu(); f.routeBridge.showContextMenuWithRoutes(routes); f.fire(); await tick();
  f.setStatus('CLOSED'); f.setStatus('OPEN');
  assert.deepEqual(plain(await open(f)), [routes, { enabled: true, watching: false, label: '陪看' }]);
});

test('only the newest right-click shows a menu', async () => {
  const f = fixture();
  f.requestMenu(); f.routeBridge.showContextMenuWithRoutes(routes);
  f.requestMenu(); await tick();
  assert.equal(f.menus.length, 0, 'the first one was replaced');
  f.routeBridge.showContextMenuWithRoutes(routes);
  f.receive({ type: 'watch-together-state', enabled: true, watching: true }); await tick();
  assert.equal(f.menus.length, 1);
});

test('ticking sets the state and reports a failure once', async () => {
  const f = fixture();
  await open(f);
  f.select(true);
  assert.deepEqual(plain(f.sent.at(-1)), { type: 'watch-together-set', watching: true, notice_v2: true });
  assert.equal([...f.timers.values()][0].delay, 12000);
  // A late answer to an older read does not count as the answer to the set.
  f.receive({ type: 'watch-together-state', enabled: true, watching: false }); await tick();
  assert.equal(f.timers.size, 1);
  f.receive({ type: 'watch-together-state', enabled: true, watching: true }); await tick();
  assert.deepEqual([f.timers.size, f.errors()], [0, 0]);

  await open(f, { type: 'watch-together-state', enabled: true, watching: true });
  f.select(false); f.receive({ type: 'watch-together-error' }); await tick();
  assert.equal(f.errors(), 1);
  await open(f, { type: 'watch-together-state', enabled: true, watching: true });
  f.select(false); f.fire(); await tick();
  assert.equal(f.errors(), 2);
});

test('a greyed, stale or repeated choice sends nothing', async () => {
  const f = fixture();
  f.select(true);
  await open(f, { type: 'watch-together-state', enabled: false, watching: false });
  f.select(true);
  await open(f, { type: 'watch-together-state', enabled: true, watching: true });
  f.select(true);
  assert.equal(f.sent.filter((m) => m.type === 'watch-together-set').length, 0);
  f.select(false); f.select(false);
  assert.equal(f.sent.filter((m) => m.type === 'watch-together-set').length, 1);
  assert.equal(f.errors(), 0);
});

test('an older preload without the tick keeps the menu exactly as before', () => {
  const f = fixture({ watchBridge: false });
  assert.equal(f.messages.size, 0);
  f.requestMenu(); f.routeBridge.showContextMenuWithRoutes(routes);
  assert.deepEqual(plain(f.menus), [[routes]]);
  assert.equal(f.sent.length, 0);
});

test('dispose removes every listener and drops a waiting menu', async () => {
  const f = fixture();
  f.requestMenu(); f.routeBridge.showContextMenuWithRoutes(routes);
  f.controller.dispose(); await tick();
  assert.deepEqual([f.messages.size, f.states.size, f.timers.size, f.hasWatchListener()], [0, 0, 0, false]);
  assert.equal(f.menus.length, 0);
});

test('the hook wires both controllers and the app mounts the recording note', async () => {
  const f = fixture(); let cleanup; const built = [];
  class Route { constructor(transport, bridge) { built.push(bridge); } start() { built.push('route'); } dispose() { built.push('route-off'); } }
  class Watch { constructor() { built.push('new-watch'); } routeBridge() { return 'wrapped'; } start() { built.push('watch'); } dispose() { built.push('watch-off'); } }
  const { useRouteMenu } = compile('src/renderer/src/hooks/electron/use-route-menu.ts', {
    react: { useEffect: (callback) => { cleanup = callback(); } },
    'react-i18next': { useTranslation: () => ({ t: (key) => key }) },
    '@/services/websocket-service': { wsService: {} },
    '@/utils/route-menu': { RouteMenuController: Route },
    '@/utils/watch-menu': { WatchMenuController: Watch },
  }, { window: { api: { onContextMenuRequested: () => () => {} } } });
  useRouteMenu(); cleanup();
  assert.deepEqual(built, ['new-watch', 'wrapped', 'watch', 'route', 'route-off', 'watch-off']);
  const app = fs.readFileSync('src/renderer/src/App.tsx', 'utf8');
  assert.match(app, /useRouteMenu\(\);\r?\n\s*useWatchSpeechStart\(\);/);
  assert.equal(f.sent.length, 0);
});

test('a recording that starts is reported once, and only on an open socket', () => {
  let state = 'idle', status = 'OPEN', effect; const sent = [], ref = {};
  const { useWatchSpeechStart } = compile('src/renderer/src/hooks/electron/use-watch-speech-start.ts', {
    react: { useEffect: (callback) => { effect = callback; }, useRef: (value) => { if (!('current' in ref)) ref.current = value; return ref; } },
    '@/context/ai-state-context': { useAiState: () => ({ aiState: state }) },
    '@/services/websocket-service': { wsService: { getCurrentState: () => status, sendMessage: (m) => sent.push(m) } },
  });
  const render = (next) => { state = next; useWatchSpeechStart(); effect(); };
  render('idle'); render('listening'); render('listening'); render('recognizing'); render('idle');
  assert.deepEqual(plain(sent), [{ type: 'manual-audio-start' }]);
  status = 'CLOSED'; render('listening'); render('idle');
  status = 'OPEN'; render('listening');
  assert.equal(sent.length, 2);
});

test('the label exists in both languages', () => {
  for (const [language, label] of [['zh', '陪看'], ['en', 'Watch together']]) {
    const json = JSON.parse(fs.readFileSync(`src/renderer/src/locales/${language}/translation.json`, 'utf8'));
    assert.equal(json.watchTogether.menuItem, label);
  }
});

test('the watch mode starts no local program and reads no file from the client', () => {
  for (const file of ['src/main/watch-menu.ts', 'src/renderer/src/utils/watch-menu.ts',
    'src/renderer/src/hooks/electron/use-watch-speech-start.ts']) {
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /execFile|child_process|spawn\(|readFile|writeFile|node:fs/);
  }
});
