const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

// The card runs as an ordinary function: elements are plain objects and effects run
// when their inputs change, as React does. No Electron, DOM or network.
let slots = [];
let slot = 0;
let effects = [];
const element = (type, props) => ({ type, props });
const fakes = {
  react: {
    useRef: (initial) => (slots[slot++] ??= { current: initial }),
    useEffect: (effect, inputs) => {
      const at = slot++;
      const before = slots[at];
      if (!before || inputs.some((value, index) => value !== before[index])) effects.push(effect);
      slots[at] = inputs;
    },
  },
  'react/jsx-runtime': { jsx: element, jsxs: element },
  '@chakra-ui/react': { Box: 'Box', Button: 'Button', Flex: 'Flex', Stack: 'Stack', Text: 'Text' },
  'react-i18next': { useTranslation: () => ({ t: (key) => key }) },
  '../settings-window/settings-fields': { SettingsCard: 'SettingsCard' },
  './first-run-styles': { actionStyle: {} },
  './first-run-legacy': { FirstRunLegacyStep: 'FirstRunLegacyStep' },
};
function load(file) {
  const module = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    fileName: file,
  }).outputText;
  new Function('require', 'exports', 'module', code)((name) => {
    if (name in fakes) return fakes[name];
    assert.ok(name.startsWith('.'), `unexpected dependency: ${name}`);
    return load(path.resolve(path.dirname(file), `${name}.ts`));
  }, module.exports, module);
  return module.exports;
}
const { FirstRunCard } = load(path.join(__dirname, 'first-run-card.tsx'));

function find(node, test_, found = []) {
  if (Array.isArray(node)) node.forEach((child) => find(child, test_, found));
  else if (node && typeof node === 'object') {
    if (test_(node)) found.push(node);
    find(node.props?.children, test_, found);
  }
  return found;
}
const words = (tree) => {
  const out = [];
  const walk = (node) => {
    if (typeof node === 'string') out.push(node);
    else if (Array.isArray(node)) node.forEach(walk);
    else if (node && typeof node === 'object') walk(node.props?.children);
  };
  walk(tree);
  return out;
};
const state = (overrides = {}) => ({ revision: 1, phase: 'preparing', root: 'G:/fixture', existingConfig: true, initStarted: true,
  key: { filled: true }, model: null, progress: { done: 0, total: 10, speed: 0, eta: null }, item: 'app', activity: 'copying',
  background: null, repairing: false, error: null, legacy: null, diary: null, importRequested: false, ...overrides });

/** One mounted card: `show` draws it again and returns what it says; scrolls are counted. */
function mount() {
  slots = [];
  const scrolls = [];
  const node = { scrollIntoView: (options) => scrolls.push(options) };
  const nothing = () => {};
  const show = (value) => {
    slot = 0;
    effects = [];
    const tree = FirstRunCard({ state: value, busy: false, failed: false, onPickFolder: nothing, onRetry: nothing,
      onMeet: nothing, onLegacy: nothing, onShowDiary: nothing });
    const [card] = find(tree, (item) => item.props?.['data-first-run-card'] === 'true');
    card.props.ref.current = node;
    effects.forEach((effect) => effect());
    return words(tree);
  };
  return { show, scrolls };
}

test('during an update the card is scrolled to when it appears and at each new stage', () => {
  const card = mount();
  card.show(null);
  assert.equal(card.scrolls.length, 0);
  card.show(state({ updating: true, repairing: true }));
  assert.deepEqual(card.scrolls, [{ block: 'end' }]);
  card.show(state({ revision: 2, updating: true, repairing: true, progress: { done: 5, total: 10, speed: 0, eta: null } }));
  assert.equal(card.scrolls.length, 1, 'progress alone leaves the page where the user put it');
  card.show(state({ revision: 3, updating: true, phase: 'ready' }));
  assert.equal(card.scrolls.length, 2, 'the button is brought on screen');
});

test('a new installation and a repair of lost files leave the page where it is', () => {
  for (const kind of [{ existingConfig: false, initStarted: false, key: { filled: false } }, { repairing: true, updating: false }]) {
    const card = mount();
    for (const phase of ['preparing', 'awaiting-key', 'initializing', 'launching', 'ready', 'error']) card.show(state({ ...kind, phase }));
    assert.equal(card.scrolls.length, 0);
  }
});

test('an update and a repair of lost files are worded differently', () => {
  const updating = mount().show(state({ repairing: true, updating: true }));
  assert.ok(updating.includes('firstRun.updating') && !updating.includes('firstRun.repairing'));
  const repair = mount().show(state({ repairing: true }));
  assert.ok(repair.includes('firstRun.repairing') && !repair.includes('firstRun.updating'));
  const fresh = mount().show(state({ existingConfig: false }));
  assert.ok(!fresh.includes('firstRun.repairing') && !fresh.includes('firstRun.updating'));
});

test('a held file has its own sentence; other errors read as before', () => {
  const error = (value) => mount().show(state({ phase: 'error', error: value }));
  for (const kind of ['download', 'operation']) assert.ok(error({ kind, reason: 'file_in_use' }).includes('firstRun.fileInUse'));
  assert.ok(error({ kind: 'download', reason: 'network' }).includes('firstRun.downloadNetworkError'));
  assert.ok(error({ kind: 'download', reason: 'size or sha256 mismatch' }).includes('firstRun.downloadError'));
  assert.ok(error({ kind: 'operation', reason: 'something' }).includes('firstRun.operationErrorReason'));
  assert.ok(error({ kind: 'location', reason: 'something' }).includes('firstRun.locationError'));
  assert.ok(error({ kind: 'download', reason: 'file_in_use' }).includes('firstRun.retry'), 'Retry is offered');
});

test('the two new sentences are in both languages as written', () => {
  const read = (language) => JSON.parse(fs.readFileSync(path.join(__dirname, `../../locales/${language}/translation.json`), 'utf8')).firstRun;
  assert.equal(read('zh').updating, '正在换上新版本……');
  assert.equal(read('en').updating, 'Installing the new version…');
  assert.equal(read('zh').fileInUse, '有文件正被别的程序占用，稍等一下再点「重试」。');
  assert.equal(read('en').fileInUse, 'A file is in use by another program. Wait a moment, then choose Retry.');
  for (const language of ['zh', 'en']) assert.ok(read(language).fileInUse.includes(read(language).retry), `${language} names the button`);
});
