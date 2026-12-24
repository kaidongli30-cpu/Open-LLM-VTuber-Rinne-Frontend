import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

// A character switch the server refuses leaves the old character running: the picker and the
// figure go back to it. Test doubles only; no backend.
function compile(file, resolve, globals = {}) {
  const module = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  vm.runInNewContext(code, { module, exports: module.exports, require: resolve, ...globals }, { filename: file });
  return module.exports;
}
const plain = (value) => JSON.parse(JSON.stringify(value));

// Stands in for every dependency the handler touches but this test does not look at.
function anything() {
  const known = new Map();
  return new Proxy(function stub() {}, {
    get: (_target, key) => {
      if (key === Symbol.iterator) return function* three() { yield anything(); yield anything(); yield anything(); };
      if (key === Symbol.toPrimitive) return () => '';
      if (key === 'then') return undefined;
      if (!known.has(key)) known.set(key, anything());
      return known.get(key);
    },
    apply: () => anything(),
  });
}

function handlerFixture() {
  const sent = [], toasts = [], events = [], effects = [];
  let receive;
  const jsx = (type, props) => ({ type, props });
  const chinese = JSON.parse(fs.readFileSync('src/renderer/src/locales/zh/translation.json', 'utf8'));
  const translate = (key, options) => {
    const value = key.split('.').reduce((result, part) => result?.[part], chinese);
    return typeof value === 'string' ? value.replace(/{{(\w+)}}/g, (_, field) => options?.[field] ?? '') : key;
  };
  const modules = {
    react: {
      useEffect: (effect) => effects.push(effect),
      useState: (value) => [typeof value === 'function' ? value() : value, () => {}],
      useCallback: (callback) => callback,
      useMemo: (make) => make(),
      useRef: (value) => ({ current: value }),
    },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'react-i18next': { useTranslation: () => ({ t: translate }) },
    '@/utils/settings-api-state': compile('src/renderer/src/utils/settings-api-state.ts', () => {}),
    '@/utils/friendly-error': compile('src/renderer/src/utils/friendly-error.ts', () => {}),
    '@/services/websocket-service': {
      wsService: {
        sendMessage: (message) => sent.push(message),
        onMessage: (callback) => { receive = callback; return { unsubscribe() {} }; },
        onStateChange: () => ({ unsubscribe() {} }),
        connect() {}, disconnect() {},
      },
    },
    '@/components/ui/toaster': { toaster: { create: (toast) => toasts.push(toast) } },
  };
  const handler = compile('src/renderer/src/services/websocket-handler.tsx', (name) => modules[name] ?? anything(), {
    console: { log() {}, warn() {}, error() {} },
    window: { dispatchEvent: (event) => events.push(event.type), addEventListener() {}, removeEventListener() {} },
    CustomEvent: class { constructor(type) { this.type = type; } },
    localStorage: { getItem: () => null, setItem() {} },
  }).default;
  handler({ children: null });
  effects.forEach((effect) => effect());
  return { sent, toasts, events, receive };
}

test('watch notices show a system toast with the reason and do not send a chat request', () => {
  const { sent, toasts, events, receive } = handlerFixture();
  const before = sent.length;
  receive({ type: 'watch-together-notice', phase: 'start', status: 'invalid_key' });
  receive({ type: 'watch-together-notice', phase: 'watching', status: 'http_503' });
  assert.deepEqual(toasts.map(({ title, description, type }) => [title, description, type]), [
    ['陪看还没开始', '密钥不对，或没有使用权限。请检查设置里的钥匙。', 'error'],
    ['陪看暂时看不到画面', '服务返回 HTTP 503，请稍后再试。', 'error'],
  ]);
  for (const status of ['rate_limit', 'timeout', 'proxy_failed']) {
    receive({ type: 'watch-together-notice', phase: 'watching', status });
    assert.doesNotMatch(toasts.at(-1).description, /钥匙|型号/);
  }
  assert.equal(sent.length, before);
  assert.deepEqual(events, []);
});

test('a refused switch asks for the running character and tells the picker', () => {
  const { sent, toasts, events, receive } = handlerFixture();

  receive({ type: 'error', message: 'Something else failed' });
  assert.equal(sent.some((message) => message.type === 'request-init-config'), false);
  assert.deepEqual(events, []);

  receive({ type: 'error', message: 'Error switching configuration: x', request: 'switch-config' });
  assert.deepEqual(plain(sent.filter((message) => message.type === 'request-init-config')), [{ type: 'request-init-config' }]);
  assert.deepEqual(events, ['rinne:config-switch-failed']);
  assert.equal(toasts.length, 2, 'the error is still shown');
  assert.equal(toasts[1].title, '切换角色没成功，已恢复原来的角色');
  assert.equal(toasts[1].duration, 6000);
  assert.deepEqual(plain(toasts[1].meta), { closable: true });

  receive({ type: 'error', message: 'Conversation error: Error code: 401 - invalid_api_key' });
  assert.match(toasts[2].title, /密钥可能不对/);
  assert.equal(toasts[2].duration, 6000);
});

test('the line on screen comes back after a refused switch', () => {
  const subtitles = [], listeners = new Set();
  const modules = {
    react: { useCallback: (callback) => callback, useRef: (value) => ({ current: value }) },
    '@/context/websocket-context': { useWebSocket: () => ({ sendMessage() {} }) },
    '@/context/character-config-context': {
      useConfig: () => ({ confName: 'Running', getFilenameByName: () => 'conf.yaml' }),
    },
    '@/components/canvas/live2d': { useInterrupt: () => ({ interrupt() {} }) },
    '@/context/vad-context': { useVAD: () => ({ stopMic() {} }) },
    '@/context/subtitle-context': {
      useSubtitle: () => ({
        dialogueText: '刚才说的话', subtitleKind: 'character',
        setSubtitleText: (text, kind) => subtitles.push([text, kind]),
      }),
    },
    '@/context/ai-state-context': { useAiState: () => ({ setAiState() {} }) },
    '@/context/live2d-config-context': { useLive2DConfig: () => ({ setModelInfo() {} }) },
  };
  const { useSwitchCharacter } = compile('src/renderer/src/hooks/utils/use-switch-character.tsx', (name) => {
    if (!(name in modules)) throw new Error(`Unexpected dependency ${name}`);
    return modules[name];
  }, {
    console: { log() {} },
    window: {
      addEventListener: (_type, listener) => listeners.add(listener),
      removeEventListener: (_type, listener) => listeners.delete(listener),
    },
  });

  useSwitchCharacter().switchCharacter('first.yaml');
  useSwitchCharacter().switchCharacter('broken.yaml');
  assert.equal(listeners.size, 1, 'only the latest switch can put its line back');
  assert.deepEqual(subtitles.at(-1), ['New Character Loading...', 'system']);
  [...listeners][0]();
  assert.deepEqual(subtitles.at(-1), ['刚才说的话', 'character']);
});

test('the character picker goes back to the running character after a refused switch', () => {
  const switched = [], listeners = new Map();
  const cells = [], lastDeps = [];
  let cell = 0, hook = 0;
  let due = [];
  const configFiles = [{ filename: 'conf.yaml', name: 'Running' }, { filename: 'broken.yaml', name: 'Broken' }];
  const modules = {
    react: {
      useState: (initial) => {
        const index = cell++;
        if (!(index in cells)) cells[index] = typeof initial === 'function' ? initial() : initial;
        return [cells[index], (next) => { cells[index] = typeof next === 'function' ? next(cells[index]) : next; }];
      },
      // As in React, an effect runs again only when its dependencies change.
      useEffect: (effect, deps) => {
        const index = hook++;
        const before = lastDeps[index];
        if (!before || deps.some((value, i) => !Object.is(value, before[i]))) due.push(effect);
        lastDeps[index] = deps;
      },
    },
    '@/context/websocket-context': { defaultBaseUrl: '', defaultWsUrl: '' },
    '@/context/subtitle-context': { useSubtitle: () => ({ showSubtitle: true, setShowSubtitle() {} }) },
    '@/context/camera-context': { useCamera: () => ({}) },
    '@/hooks/utils/use-switch-character': { useSwitchCharacter: () => ({ switchCharacter: (file) => switched.push(file) }) },
    '@/context/character-config-context': {
      useConfig: () => ({ configFiles, getFilenameByName: (name) => configFiles.find((file) => file.name === name)?.filename }),
    },
    i18next: { default: { language: 'zh', changeLanguage() {} } },
  };
  const { useGeneralSettings } = compile('src/renderer/src/hooks/sidebar/setting/use-general-settings.ts', (name) => {
    if (!(name in modules)) throw new Error(`Unexpected dependency ${name}`);
    return modules[name];
  }, {
    localStorage: { getItem: () => null, setItem() {} },
    console: { log() {}, error() {} },
    window: {
      addEventListener: (type, listener) => listeners.set(type, listener),
      removeEventListener: (type) => listeners.delete(type),
    },
  });
  const props = {
    confName: 'Running', setConfName() {}, baseUrl: '', wsUrl: '', onWsUrlChange() {}, onBaseUrlChange() {},
  };
  const render = () => {
    cell = 0;
    hook = 0;
    due = [];
    const result = useGeneralSettings(props);
    due.forEach((effect) => effect());
    return result;
  };

  assert.deepEqual(plain(render().settings.selectedCharacterPreset), ['conf.yaml']);
  render().handleCharacterPresetChange(['broken.yaml']);
  assert.deepEqual(switched, ['broken.yaml']);
  render();
  assert.deepEqual(plain(cells[0].selectedCharacterPreset), ['broken.yaml'], 'shows the pick while loading');
  listeners.get('rinne:config-switch-failed')();
  assert.deepEqual(plain(render().settings.selectedCharacterPreset), ['conf.yaml']);
});
