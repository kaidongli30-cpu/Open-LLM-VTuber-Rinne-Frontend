import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const stateFile = 'src/renderer/src/utils/settings-api-state.ts';
const windowFile = 'src/renderer/src/components/settings-window/connected-settings-window.tsx';
const translations = Object.fromEntries(['zh', 'en', 'ja'].map((language) => [language,
  JSON.parse(fs.readFileSync(`src/renderer/src/locales/${language}/translation.json`, 'utf8')),
]));

function compile(file, modules = {}, globals = {}) {
  const module = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  vm.runInNewContext(code, {
    module, exports: module.exports,
    require: (name) => {
      if (!(name in modules)) throw new Error(`Unexpected dependency: ${name}`);
      return modules[name];
    },
    ...globals,
  }, { filename: file });
  return module.exports;
}

function fixture(values = {}) {
  let callback, now = 0, nextTimer = 0;
  const timers = new Map(), messages = [];
  const api = compile(stateFile, {}, {
    setTimeout: (fn, delay) => { const id = ++nextTimer; timers.set(id, { fn, due: now + delay }); return id; },
    clearTimeout: (id) => timers.delete(id),
  });
  const transport = {
    getCurrentState: () => 'OPEN', sendMessage: (message) => messages.push(message),
    onMessage: (fn) => { callback = fn; return { unsubscribe: () => { callback = undefined; } }; },
    onStateChange: () => ({ unsubscribe() {} }),
  };
  const client = new api.SettingsClient(transport, () => {});
  client.start();
  const receive = (message) => callback?.(message);
  receive({ type: 'settings-snapshot', revision: 'fake-revision', values });
  return {
    api, client, messages, timers, receive,
    tick: (delay) => {
      now += delay;
      for (const [id, timer] of [...timers]) if (timer.due <= now) { timers.delete(id); timer.fn(); }
    },
  };
}

const lookup = (language, key) => key.split('.').reduce((value, part) => value?.[part], translations[language]);

function connectedWindow(client, language = 'zh', toasts = []) {
  const jsx = (type, props) => ({ type, props });
  const t = (key, options = {}) => {
    const value = lookup(language, key);
    return typeof value === 'string' ? value.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name) => options[name] ?? '') : key;
  };
  const { ConnectedSettingsWindow } = compile(windowFile, {
    '@chakra-ui/react': { Box: 'Box' }, 'react/jsx-runtime': { jsx, jsxs: jsx },
    'react-i18next': { useTranslation: () => ({ t }) },
    '../../../../shared/ui-language': compile('src/shared/ui-language.ts'),
    'lxgw-wenkai-screen-webfont/OFL.txt?raw': { default: 'fake license text' },
    '@/context/settings-api-context': { SettingsApiProvider: 'SettingsApiProvider', useSettingsApi: () => client },
    '@/components/ui/toaster': { toaster: { create: (toast) => toasts.push(toast) } },
    './settings-window': { SettingsWindow: 'SettingsWindow' },
    './settings-fields': { SettingsSelect: 'SettingsSelect' },
    './models-settings-page': { ModelsSettingsPage: 'ModelsSettingsPage' },
    './companion-settings-page': { CompanionSettingsPage: 'CompanionSettingsPage' },
    react: { useEffect() {}, useRef: (value) => ({ current: value }) },
    '@/components/canvas/restart-button': { RestartBannerButton: 'RestartBannerButton', useRestartAction: () => () => {} },
    '@/utils/rinne-restart': { noteRestartNeeded: async () => {}, getRestartState: () => ({ available: false }) },
    '@/context/client-files-context': { ClientFilesScope: 'ClientFilesScope', useSettingsFiles: () => ({ store: { saving: false, saveProblem: null, verify: async () => true, apply: async () => true }, version: 0, jump: null, showProblem() {} }) },
    './memory-settings-page': { MemorySettingsPage: 'MemorySettingsPage' }, './library-settings-page': { LibrarySettingsPage: 'LibrarySettingsPage' },
  });
  const provider = ConnectedSettingsWindow({ onClose() {} });
  return provider.props.children.type(provider.props.children.props);
}

test('part3: four pasted text fields trim before comparison and before sending', async () => {
  const original = {
    relay_base_url: 'https://relay.example.test/v1', relay_model: 'relay-model',
    gemini_base_url: 'https://gemini.example.test', gemini_model: 'gemini-model',
  };
  const f = fixture(original);
  for (const [name, value] of Object.entries(original)) {
    f.client.setField(name, ` \t${value}\r\n`);
    assert.equal(Object.hasOwn(f.client.draft, name), false, `${name}: unchanged after trimming`);
  }
  for (const name of Object.keys(original)) f.client.setField(name, ` \tnew-${name} \n`);
  const promise = f.client.save();
  for (const name of Object.keys(original)) assert.equal(f.messages.at(-1).changes[name], `new-${name}`);
  f.receive({ type: 'settings-saved', restart_needed: true });
  assert.equal((await promise).ok, true);
  f.client.setField('relay_model', '  ');
  assert.equal(f.client.draft.relay_model, '', 'blank model remains an explicit edit for backend validation');
  f.client.setField('deepseek_key', '  ');
  assert.equal(Object.hasOwn(f.client.draft, 'deepseek_key'), false, 'blank key still means unchanged');
  f.client.setField('llm_provider', ' deepseek_llm ');
  assert.equal(f.client.draft.llm_provider, ' deepseek_llm ', 'no unrelated field normalization');
  f.client.dispose();
});

test('part3: invalid_value names every known field using the existing localized label, with safe fallbacks', () => {
  const labels = {
    deepseek_key: 'deepseekKey', relay_key: 'relayKey', gemini_key: 'geminiKey',
    llm_provider: 'chatModel', route: 'chatModel', search_enabled: 'search',
    cny_line: 'cnyLine', usd_line: 'usdLine', relay_base_url: 'relayUrl', relay_model: 'relayModel',
    anthropic_model: 'anthropicModel', anthropic_thinking: 'thinking', anthropic_effort: 'anthropicEffort',
    openai_model: 'openaiModel', openai_effort: 'openaiEffort', media_enabled: 'media', listen_enabled: 'listen',
    gemini_base_url: 'geminiUrl', gemini_model: 'geminiModel',
    google_key: 'googleKey', google_model: 'googleModel', google_effort: 'googleEffort',
    reply_language: 'replyLanguage', own_calendar_enabled: 'calendar',
  };
  const f = fixture();
  assert.deepEqual(Object.keys(labels).sort(), Array.from(f.api.SETTINGS_FIELDS).sort());
  for (const language of ['zh', 'en']) {
    for (const [field, labelKey] of Object.entries(labels)) {
      f.client.error = { code: 'invalid_value', field };
      const section = { reply_language: 'general', own_calendar_enabled: 'memory' }[field] ?? 'models';
      const label = lookup(language, `settings.${section}.${labelKey}`);
      const expected = language === 'zh' ? `「${label}」填写不对，请检查后再保存。` : `"${label}" is invalid. Check your entry and save again.`;
      assert.equal(connectedWindow(f.client, language).props.statusBanner.props.children, expected);
    }
    for (const field of [undefined, 'unrecognized-field', '__proto__', 'toString', 'sk-test-do-not-echo']) {
      f.client.error = { code: 'invalid_value', field };
      assert.equal(connectedWindow(f.client, language).props.statusBanner.props.children, lookup(language, 'settings.models.errors.invalid_value'));
    }
    f.client.error = { code: 'validation_failed', field: 'relay_base_url' };
    assert.equal(connectedWindow(f.client, language).props.statusBanner.props.children, lookup(language, 'settings.models.errors.validation_failed'));
    f.client.error = { code: 'write_failed', field: 'route' };
    assert.equal(connectedWindow(f.client, language).props.statusBanner.props.children, lookup(language, 'settings.models.errors.route_result_unknown'));
  }
  f.client.dispose();
});

test('part3: both amber banner variants reserve 48px outside the banner for the window close button', () => {
  const f = fixture();
  f.client.snapshot.pending_restart = true;
  const pending = connectedWindow(f.client).props.statusBanner;
  assert.equal(pending.props['data-pending-restart'], 'true');
  assert.equal(pending.props.mr, '48px');
  f.client.error = { code: 'invalid_value', field: 'relay_base_url' };
  const error = connectedWindow(f.client).props.statusBanner;
  assert.equal(error.props.role, 'alert');
  assert.equal(error.props.mr, '48px');
  assert.equal(error.props.bg, pending.props.bg);
  f.client.dispose();
});

test('part3: settings-error immediately ends all key tests, clears timers and enables Save', async () => {
  for (const code of ['not_local', 'invalid_value', 'validation_failed', 'unexpected-code']) {
    const f = fixture({ cny_line: 30 });
    f.client.setField('cny_line', 31);
    f.client.testKey('deepseek'); f.client.testKey('relay');
    assert.equal(connectedWindow(f.client).props.saveDisabled, true);
    assert.equal(f.timers.size, 2);
    f.receive({ type: 'settings-error', code, field: 'relay_base_url' });
    assert.equal(f.client.testResults.deepseek, 'error');
    assert.equal(f.client.testResults.relay, 'error');
    assert.equal(lookup('zh', 'settings.models.testResults.error'), '测试未完成，请稍后再试');
    assert.equal(f.timers.size, 0);
    assert.equal(connectedWindow(f.client).props.saveDisabled, false);
    f.tick(16000);
    f.receive({ type: 'settings-test-result', target: 'relay', status: 'ok' });
    assert.equal(f.client.testResults.deepseek, 'error');
    assert.equal(f.client.testResults.relay, 'error', 'discard the abandoned test reply');
    const promise = f.client.save();
    assert.equal(f.messages.at(-1).type, 'settings-save');
    f.receive({ type: 'settings-saved' });
    assert.equal((await promise).ok, true);
    f.client.dispose();
  }
  const f = fixture();
  f.client.testKey('deepseek');
  f.receive({ type: 'settings-test-result', target: 'deepseek', status: 'ok' });
  f.client.testKey('relay');
  f.receive({ type: 'settings-error', code: 'not_local' });
  assert.equal(f.client.testResults.deepseek, 'ok', 'retain results from an already completed test');
  assert.equal(f.client.testResults.relay, 'error');
  f.client.dispose();
});

test('part3: 「重启凛祢」 follows the backend; the reminder after 保存 offers it, a restart from the amber line skips it (MON-135)', async () => {
  const jsx = (type, props) => ({ type, props });
  const t = (key) => lookup('zh', key) ?? key;
  const toasts = [], noted = [], effects = [];
  const startRestart = () => {};
  let available = true, saveResult = { ok: true, restart_needed: true };
  const client = { snapshot: { pending_restart: true, values: {} }, error: null, saving: false, testResults: {}, rendererMode: 'checking', save: async () => saveResult };
  const files = { store: { saving: false, saveProblem: null, verify: async () => true, apply: async () => true }, jump: null, showProblem() {} };
  const { ConnectedSettingsWindow } = compile(windowFile, {
    '@chakra-ui/react': { Box: 'Box' }, 'react/jsx-runtime': { jsx, jsxs: jsx },
    react: { useEffect: (fn) => { effects.push(fn); }, useRef: (value) => ({ current: value }) },
    'react-i18next': { useTranslation: () => ({ t }) },
    '../../../../shared/ui-language': compile('src/shared/ui-language.ts'),
    'lxgw-wenkai-screen-webfont/OFL.txt?raw': { default: 'fake license text' },
    '@/context/settings-api-context': { SettingsApiProvider: 'SettingsApiProvider', useSettingsApi: () => client },
    '@/components/ui/toaster': { toaster: { create: (toast) => toasts.push(toast) } },
    '@/components/canvas/restart-button': { RestartBannerButton: 'RestartBannerButton', useRestartAction: () => startRestart },
    '@/utils/rinne-restart': { noteRestartNeeded: async (value) => { noted.push(value); }, getRestartState: () => ({ available }) },
    './settings-window': { SettingsWindow: 'SettingsWindow' },
    './settings-fields': { SettingsSelect: 'SettingsSelect' },
    './models-settings-page': { ModelsSettingsPage: 'ModelsSettingsPage' },
    './companion-settings-page': { CompanionSettingsPage: 'CompanionSettingsPage' },
    '@/context/client-files-context': { ClientFilesScope: 'ClientFilesScope', useSettingsFiles: () => files },
    './memory-settings-page': { MemorySettingsPage: 'MemorySettingsPage' }, './library-settings-page': { LibrarySettingsPage: 'LibrarySettingsPage' },
  });
  const render = () => {
    const provider = ConnectedSettingsWindow({ onClose() {} });
    return provider.props.children.type(provider.props.children.props);
  };
  const restartButton = (view) => view.props.statusBanner.props.children.find((child) => child?.type === 'RestartBannerButton');

  let view = render();
  effects.forEach((fn) => fn());
  assert.deepEqual(noted, [true], 'the pending line tells the status row');
  const banner = view.props.statusBanner;
  assert.equal(banner.props['data-pending-restart'], 'true');
  assert.equal(banner.props.children[0].props.children, lookup('zh', 'settings.models.pendingRestart'), 'the existing line is unchanged');
  const runs = [];
  view.props.saveHandle.current = (after) => runs.push(after);
  assert.equal(restartButton(view).props.disabled, false);
  restartButton(view).props.onClick();
  assert.deepEqual(runs, [startRestart], 'the amber line saves through the window first');
  client.saving = true;
  assert.equal(restartButton(render()).props.disabled, true);
  client.saving = false;
  client.testResults = { relay: 'testing' };
  assert.equal(restartButton(render()).props.disabled, true);
  client.testResults = {};

  view = render();
  noted.length = 0;
  assert.equal(await view.props.beforeSave(), true);
  assert.deepEqual(noted, [true]);
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0].title, lookup('zh', 'settings.models.savedRestart'));
  assert.equal(toasts[0].action.label, '重启凛祢');
  assert.equal(toasts[0].action.onClick, startRestart);

  available = false;
  assert.equal(await render().props.beforeSave(), true);
  assert.equal(toasts.length, 2);
  assert.equal(toasts[1].action, undefined, 'no button where this client cannot restart');

  available = true;
  assert.equal(await render().props.beforeSave({ restart: true }), true);
  assert.equal(toasts.length, 2, 'no reminder when the restart follows at once');

  saveResult = { ok: true };
  assert.equal(await render().props.beforeSave(), true);
  assert.equal(toasts.length, 2);
  saveResult = { ok: false };
  assert.equal(await render().props.beforeSave(), false);
  assert.equal(toasts.length, 2);
});

test('reply language changes use the settings save and restart flow', async () => {
  const f = fixture({ reply_language: 'zh' });
  const toasts = [];
  const { props } = connectedWindow(f.client, 'ja', toasts);
  const row = props.replyLanguageControl;
  assert.equal(row.props.value[0], 'zh');
  assert.deepEqual(Array.from(row.props.options, (option) => option.value), ['zh', 'en', 'ja']);
  row.props.onChange(['ja']);
  const save = props.beforeSave();
  await new Promise((resolve) => { setImmediate(resolve); });
  assert.deepEqual(JSON.parse(JSON.stringify(f.messages.at(-1))), {
    type: 'settings-save', revision: 'fake-revision', changes: { reply_language: 'ja' },
  });
  f.receive({ type: 'settings-saved', revision: 'updated-revision', restart_needed: true });
  assert.equal(await save, true);
  assert.equal(toasts[0].title, '保存しました。凜祢を再起動すると反映されます。');
  assert.equal(f.client.value('reply_language'), 'ja');
  assert.equal(f.client.snapshot.pending_restart, true);
  f.client.dispose();
});

test('older snapshots and unsupported reply languages never add a config change', async () => {
  const older = fixture();
  assert.equal(connectedWindow(older.client).props.replyLanguageControl, false);
  older.client.setField('reply_language', 'ja');
  assert.equal((await older.client.save()).ok, true);
  assert.equal(older.messages.length, 1);
  older.client.dispose();
  const current = fixture({ reply_language: 'zh' });
  current.client.setField('reply_language', 'fr');
  current.client.setField('reply_language', 'zh');
  assert.equal((await current.client.save()).ok, true);
  assert.equal(current.messages.length, 1);
  current.client.dispose();
});
