import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

// 陪听: off until the user says yes, its pop-up, and the right-click tick.
function compile(file, modules = {}, globals = {}) {
  const module = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  vm.runInNewContext(code, {
    module, exports: module.exports, URL,
    require: (name) => { assert.ok(name in modules, `unexpected dependency ${name}`); return modules[name]; },
    ...globals,
  }, { filename: file });
  return module.exports;
}
const plain = (value) => JSON.parse(JSON.stringify(value));
const stateApi = compile('src/renderer/src/utils/settings-api-state.ts', {}, { setTimeout, clearTimeout });

function client() {
  let receive;
  const sent = [];
  const transport = {
    getCurrentState: () => 'OPEN', sendMessage: (message) => sent.push(message),
    onMessage: (callback) => { receive = callback; return { unsubscribe() {} }; },
    onStateChange: () => ({ unsubscribe() {} }),
  };
  const settings = new stateApi.SettingsClient(transport, () => {});
  settings.start();
  const read = (listen = { consent_needed: true, gemini_ready: true }, enabled = false) => receive({
    type: 'settings-snapshot', revision: 'a'.repeat(64), values: { listen_enabled: enabled }, keys: {}, models: {}, listen,
  });
  return { settings, sent, read, receive: (message) => receive(message) };
}

test('the save that turns listening on carries the yes; turning it off carries none', async () => {
  const f = client(); f.read();
  f.settings.allowListening(true, 'zh-CN');
  assert.equal(f.settings.value('listen_enabled'), true);
  const saving = f.settings.save();
  assert.deepEqual(plain(f.sent.at(-1).changes), { listen_enabled: true });
  assert.deepEqual(plain(f.sent.at(-1).listen_consent), { accepted: true, no_prompt: true, language: 'zh' });
  f.receive({ type: 'settings-saved', revision: 'b'.repeat(64), restart_needed: true, listen_started: false });
  assert.deepEqual(plain(await saving), { ok: true, restart_needed: true, listen_started: false });
  f.settings.dispose();
});

test('a yes that was taken back is not sent with a later tick', () => {
  const f = client(); f.read({ consent_needed: false, gemini_ready: true });
  f.settings.allowListening(false, 'fr');
  f.settings.setField('listen_enabled', false);
  assert.equal(Object.keys(f.settings.draft).length, 0);
  f.settings.setField('listen_enabled', true);
  void f.settings.save();
  assert.equal(Object.hasOwn(f.sent.at(-1), 'listen_consent'), false);
  f.settings.dispose();
});

test('a refusal keeps its code, and an older backend offers no listening', async () => {
  const f = client(); f.read();
  f.settings.setField('listen_enabled', true);
  const saving = f.settings.save();
  f.receive({ type: 'settings-error', code: 'listen_needs_gemini', field: 'listen_enabled' });
  assert.equal((await saving).ok, false);
  assert.deepEqual(plain(f.settings.error), { code: 'listen_needs_gemini', field: 'listen_enabled' });
  const old = stateApi.normalizeSettingsSnapshot({ values: {} });
  assert.deepEqual([old.listen, old.values.listen_enabled], [null, null]);
  f.settings.dispose();
});

/** The companion page with a tiny state store, so that it can be rendered again after a click. */
function page({ enabled = false, listen = { consent_needed: true, gemini_ready: true }, draft = {} } = {}) {
  const snapshot = stateApi.normalizeSettingsSnapshot({ values: { listen_enabled: enabled }, keys: {}, listen });
  const calls = [], store = [];
  let index = 0, form = { ...draft };
  const api = {
    snapshot, phase: 'ready', saving: false, testResults: {}, testKey() {}, reload() {},
    get draft() { return form; },
    value: (name) => (name in form ? form[name] : snapshot.values[name]),
    setField: (name, value) => { calls.push(['set', name, value]); form = { ...form, [name]: value }; },
    allowListening: (noPrompt, language) => { calls.push(['allow', noPrompt, language]); form = { ...form, listen_enabled: true }; },
  };
  const Page = compile('src/renderer/src/components/settings-window/companion-settings-page.tsx', {
    react: {
      useId: () => 'id',
      useState: (initial) => {
        const at = index++;
        if (!(at in store)) store[at] = initial;
        return [store[at], (next) => { store[at] = typeof next === 'function' ? next(store[at]) : next; }];
      },
    },
    'react/jsx-runtime': { jsx: (type, props, key) => ({ type, props, key }), jsxs: (type, props, key) => ({ type, props, key }) },
    '@chakra-ui/react': Object.fromEntries(['Box', 'Button', 'Grid', 'Input', 'Stack', 'Text'].map((name) => [name, name])),
    'react-i18next': { useTranslation: () => ({ t: (key) => key, i18n: { language: 'ja' } }) },
    '@/context/settings-api-context': { useSettingsApi: () => api },
    '@/utils/settings-api-state': stateApi,
    '@/components/ui/switch': { Switch: 'Switch' },
    './settings-fields': Object.fromEntries(['SettingsCard', 'SettingsInput', 'SettingsRow'].map((name) => [name, name])),
    './listen-consent-popup': { ListenConsentPopup: 'ListenConsentPopup' },
  }).CompanionSettingsPage;
  const walk = (node, nodes) => {
    if (Array.isArray(node)) node.forEach((child) => walk(child, nodes));
    else if (node && typeof node === 'object') {
      nodes.push(node);
      walk(typeof node.type === 'function' ? node.type(node.props) : node.props?.children, nodes);
    }
    return nodes;
  };
  const render = () => { index = 0; return walk(Page({ onListenAccepted: () => calls.push(['save']) }), []); };
  const row = () => render().find((node) => node.type === 'SettingsRow' && node.props.labelKey === 'settings.models.listen');
  const toggle = () => walk(row().props.children, []).find((node) => node.type === 'Switch');
  return {
    calls, render, row,
    checked: () => toggle().props.checked,
    switchKey: () => toggle().key,
    click: (next) => toggle().props.onCheckedChange({ checked: next }),
    popup: () => render().find((node) => node.type === 'ListenConsentPopup'),
    hint: () => render().some((node) => node.props?.['data-listen-needs-gemini']),
  };
}

test('no listening card where the backend cannot listen', () => {
  assert.equal(page({ enabled: null, listen: null }).row(), undefined);
  assert.equal(page().checked(), false);
});

test('without Gemini the box stays empty and says where to fill it in', () => {
  const f = page({ listen: { consent_needed: true, gemini_ready: false } });
  assert.equal(f.hint(), false);
  const before = f.switchKey();
  f.click(true);
  assert.notEqual(f.switchKey(), before);  // or the hidden box would stay ticked
  assert.equal(f.hint(), true);
  assert.equal(f.checked(), false);
  assert.equal(f.popup(), undefined);
  assert.deepEqual(f.calls, []);
});

test('a key typed just now is enough to be asked', () => {
  const f = page({ listen: { consent_needed: true, gemini_ready: false }, draft: { gemini_key: 'typed-now' } });
  f.click(true);
  assert.ok(f.popup());
});

test('declining leaves no trace', () => {
  const f = page();
  const before = f.switchKey();
  f.click(true);
  f.popup().props.onDecline();
  assert.notEqual(f.switchKey(), before);
  assert.equal(f.popup(), undefined);
  assert.equal(f.checked(), false);
  assert.deepEqual(f.calls, []);
});

test('accepting ticks the box and saves at once', () => {
  const f = page();
  f.click(true);
  f.popup().props.onAccept(true);
  assert.deepEqual(f.calls, [['allow', true, 'ja'], ['save']]);
  assert.equal(f.checked(), true);
  assert.equal(f.popup(), undefined);
});

test('no pop-up after 不再提示, when re-ticking a saved box, or when turning off', () => {
  for (const [options, next] of [
    [{ listen: { consent_needed: false, gemini_ready: true } }, true],
    [{ enabled: true, draft: { listen_enabled: false } }, true],
    [{ enabled: true }, false],
  ]) {
    const f = page(options);
    f.click(next);
    assert.equal(f.popup(), undefined);
    assert.deepEqual(f.calls, [['set', 'listen_enabled', next]]);
  }
});

function popup() {
  const jsx = (type, props) => ({ type, props });
  const store = [];
  let index = 0;
  const chosen = [];
  const Popup = compile('src/renderer/src/components/settings-window/listen-consent-popup.tsx', {
    react: {
      useEffect() {}, useRef: () => ({ current: null }),
      useState: (initial) => {
        const at = index++;
        if (!(at in store)) store[at] = initial;
        return [store[at], (next) => { store[at] = next; }];
      },
    },
    'react-dom': { createPortal: (node) => node },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    '@chakra-ui/react': Object.fromEntries(['Box', 'Button', 'Flex', 'Text'].map((name) => [name, name])),
    'react-i18next': { useTranslation: () => ({ t: (key) => key }) },
  }, { document: { body: {} } }).ListenConsentPopup;
  const walk = (node, nodes) => {
    if (Array.isArray(node)) node.forEach((child) => walk(child, nodes));
    else if (node && typeof node === 'object') { nodes.push(node); walk(node.props?.children, nodes); }
    return nodes;
  };
  const render = () => {
    index = 0;
    return walk(Popup({ onAccept: (noPrompt) => chosen.push(['accept', noPrompt]), onDecline: () => chosen.push(['decline']) }), []);
  };
  const find = (name) => render().find((node) => node.props?.[name]);
  return { chosen, find };
}

test('the pop-up: 不再提示 goes only with a yes; Esc says no', () => {
  const f = popup();
  f.find('data-listen-decline').props.onClick();
  f.find('data-listen-no-prompt').props.onChange({ target: { checked: true } });
  f.find('data-listen-accept').props.onClick();
  f.find('data-settings-popup').props.onKeyDown({ key: 'Escape', preventDefault() {} });
  assert.deepEqual(f.chosen, [['decline'], ['accept', true], ['decline']]);
});

test('the pop-up text is the agreed one', () => {
  const zh = JSON.parse(fs.readFileSync('src/renderer/src/locales/zh/translation.json', 'utf8'));
  assert.deepEqual(zh.settings.companion.listenConsent, {
    text: '陪听需要一个小工具，它会随电脑启动，把你在音乐软件里播放的歌录下来，存在这台电脑上。一起听歌时，歌曲声音会发给你填写的 Gemini 服务。',
    noPrompt: '不再提示', accept: '接受并打开', decline: '不接受',
  });
  for (const language of ['en', 'ja']) {
    const other = JSON.parse(fs.readFileSync(`src/renderer/src/locales/${language}/translation.json`, 'utf8'));
    assert.deepEqual(Object.keys(other.settings.companion).sort(), Object.keys(zh.settings.companion).sort());
    assert.ok(other.listenTogether.menuItem && other.desktopMenu.listenError);
  }
});

test('the right-click tick follows what the backend says and sends the opposite', () => {
  const main = compile('src/main/watch-menu.ts');
  const chosen = [];
  for (const listening of [false, true]) {
    const [item] = main.listenMenuItems({ listening }, (next) => chosen.push(next), '陪听');
    assert.deepEqual([item.label, item.type, item.checked], ['陪听', 'checkbox', listening]);
    item.click();
  }
  assert.deepEqual(chosen, [true, false]);
  for (const raw of [null, undefined, {}, 'x', { listening: 1 }]) assert.equal(main.listenMenuItems(raw, () => {}, '陪听').length, 0);
});

test('a tick reaches the backend; a closed connection is reported', async () => {
  let status = 'OPEN', select, message, errors = 0, requestMenu;
  const sent = [], menus = [];
  const transport = {
    getCurrentState: () => status, sendMessage: (value) => { sent.push(value); return true; },
    onMessage: (callback) => { message = callback; return { unsubscribe() {} }; },
    onStateChange: () => ({ unsubscribe() {} }),
  };
  const bridge = {
    onContextMenuRequested: (callback) => { requestMenu = callback; return () => {}; },
    onRouteSelected: () => () => {}, showRouteSwitchError() {},
    showContextMenuWithRoutes: (...args) => menus.push(args),
    onWatchSelected: () => () => {},
    onListenSelected: (callback) => { select = callback; return () => { select = undefined; }; },
    showListenSwitchError: () => { errors += 1; },
  };
  const { WatchMenuController } = compile('src/renderer/src/utils/watch-menu.ts', {}, { setTimeout, clearTimeout });
  const controller = new WatchMenuController(transport, bridge, () => '陪看');
  controller.start();
  const route = controller.routeBridge();
  route.onContextMenuRequested(() => {});
  requestMenu(); route.showContextMenuWithRoutes([]);
  message({ type: 'watch-together-state', enabled: true, watching: false, listening: true });
  for (let i = 0; i < 4; i += 1) await Promise.resolve();
  assert.equal(menus.at(-1)[1].listening, true);
  select(false);
  assert.deepEqual(plain(sent.at(-1)), { type: 'listen-together-set', listening: false });
  status = 'CLOSED';
  select(true);
  assert.deepEqual([sent.filter((value) => value.type === 'listen-together-set').length, errors], [1, 1]);
  controller.dispose();
  assert.equal(select, undefined);
});
