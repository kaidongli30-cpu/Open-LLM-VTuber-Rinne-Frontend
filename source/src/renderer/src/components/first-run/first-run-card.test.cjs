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
// Most tests read the card by its keys; a test that wants the real words swaps this for a reader of the locale files.
let translate = (key) => key;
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
  'react-i18next': { useTranslation: () => ({ t: (key, params) => translate(key, params) }) },
  '../settings-window/settings-fields': { SettingsCard: 'SettingsCard' },
  './first-run-styles': { actionStyle: {} },
  './first-run-language': { FirstRunLanguagePicker: 'FirstRunLanguagePicker' },
  './first-run-legacy': { FirstRunLegacyStep: 'FirstRunLegacyStep' },
  './first-run-move': { FirstRunMoveStep: 'FirstRunMoveStep', moveDoneText: () => '' },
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

test('while Rinne is moved to another folder the card is scrolled to at each new step, also when the move fails', () => {
  const card = mount();
  const move = (step, extra = {}) => state({ move: { step, from: 'G:/old', to: 'G:/new', copied: null, canCancel: false, ...extra } });
  card.show(null);
  assert.equal(card.scrolls.length, 0);
  card.show(move('checking'));
  assert.deepEqual(card.scrolls, [{ block: 'end' }]);
  card.show(move('copying', { copied: { done: 1, total: 10 } }));
  assert.equal(card.scrolls.length, 2, 'the progress bar is brought on screen');
  card.show(move('copying', { copied: { done: 5, total: 10 } }));
  assert.equal(card.scrolls.length, 2, 'progress alone leaves the page where the user put it');
  card.show(move('failed', { reason: 'busy' }));
  assert.equal(card.scrolls.length, 3, 'the reason and the button are brought on screen');
  card.show(state({ phase: 'launching' }));
  assert.equal(card.scrolls.length, 3);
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

test('while Rinne is being moved to another folder the page shows only the move (MON-283)', () => {
  const moving = { step: 'copying', from: 'G:\\A', to: 'H:\\B', copied: { done: 1, total: 4 }, canCancel: true };
  for (const move of [moving, { ...moving, step: 'checking', copied: null }, { ...moving, step: 'failed', reason: 'no_space', canCancel: false }]) {
    const card = mount();
    const shown = card.show(state({ move }));
    assert.ok(!shown.includes('firstRun.pickFolder') && !shown.includes('firstRun.retry') && !shown.includes('firstRun.resumeHint'), JSON.stringify(shown));
  }
  // once the move is over the usual page comes back, with one line about where the old data is
  const done = mount().show(state({ move: { ...moving, step: 'done', copied: null, canCancel: false, keptAt: 'G:\\A\\data-old' } }));
  assert.ok(done.includes('firstRun.pickFolder'));
});

test('the two new sentences are in both languages as written', () => {
  const read = (language) => JSON.parse(fs.readFileSync(path.join(__dirname, `../../locales/${language}/translation.json`), 'utf8')).firstRun;
  assert.equal(read('zh').updating, '正在换上新版本……');
  assert.equal(read('en').updating, 'Installing the new version…');
  assert.equal(read('zh').fileInUse, '有文件正被别的程序占用，稍等一下再点「重试」。');
  assert.equal(read('en').fileInUse, 'A file is in use by another program. Wait a moment, then choose Retry.');
  for (const language of ['zh', 'en']) assert.ok(read(language).fileInUse.includes(read(language).retry), `${language} names the button`);
});

// ---- MON-293: every stop on the setup card reads as plain words -------------------------------------------------

function inLanguage(language, run) {
  const table = JSON.parse(fs.readFileSync(path.join(__dirname, `../../locales/${language}/translation.json`), 'utf8'));
  const before = translate;
  translate = (key, params = {}) => {
    const text = key.split('.').reduce((node, part) => node?.[part], table);
    return typeof text === 'string' ? text.replace(/\{\{\s*(\w+)\s*\}\}/g, (_match, name) => String(params[name] ?? '')) : key;
  };
  try { return run(table.firstRun); } finally { translate = before; }
}

test('a failed download or unpacking says what happened and what to do, in both languages, with the blanks filled', () => {
  const reasons = ['network', 'file_in_use', 'source_unavailable', 'size or sha256 mismatch', 'not_found', 'disk_full', 'extract_busy', 'extract_bad',
    'extract_memory', 'extract_unavailable', 'extract_failed', 'incomplete', 'init_not_started', 'init_failed', 'failed', 'something raw: ENOENT'];
  for (const language of ['zh', 'en']) {
    inLanguage(language, (copy) => {
      for (const kind of ['download', 'operation']) {
        for (const reason of reasons) {
          const text = mount().show(state({ phase: 'error', root: 'G:/RinneEden', error: { kind, reason, ...(reason === 'extract_busy' ? { file: 'python310.dll' } : {}) } })).join('');
          assert.ok(!text.includes('{{') && !text.includes('ENOENT') && !text.includes('sha256'), `${language} ${kind} ${reason}: ${text}`);
          assert.ok(text.length > 15, `${language} ${kind} ${reason}`);
          assert.ok(text.includes(copy.retry), `${language} ${kind} ${reason} names the Retry button: ${text}`);
          if (reason === 'extract_busy') assert.ok(text.includes('python310.dll'), `the file is named: ${text}`);
          if (['disk_full', 'incomplete', 'init_not_started', 'init_failed'].includes(reason)) assert.ok(text.includes('G:/RinneEden'), `${language} ${reason} names the folder: ${text}`);
        }
      }
    });
  }
});

test('a held file during unpacking names the file when 7-Zip gave it, and reads fully without it', () => {
  inLanguage('zh', () => {
    const named = mount().show(state({ phase: 'error', error: { kind: 'download', reason: 'extract_busy', file: 'msvcp140.dll' } })).join('');
    const unnamed = mount().show(state({ phase: 'error', error: { kind: 'download', reason: 'extract_busy' } })).join('');
    assert.ok(named.includes('msvcp140.dll') && !unnamed.includes('（）') && !unnamed.includes('()'), `${named} / ${unnamed}`);
  });
});

test('a location that cannot be used says why and which button to press, never a code', () => {
  const codes = ['path_too_long', 'drive_root', 'path_characters', 'path_name', 'system_folder', 'no_disk', 'path_link', 'not_writable', 'disk_full', 'failed'];
  for (const language of ['zh', 'en']) {
    inLanguage(language, (copy) => {
      for (const reason of codes) {
        const text = mount().show(state({ phase: 'error', error: { kind: 'location', reason } })).join('');
        assert.ok(text.includes(language === 'zh' ? '这个位置不能用：' : 'This location can\'t be used: '), `${language} ${reason}: ${text}`);
        assert.ok(!text.includes('{{') && !/\bpath_|drive_root|no_disk|not_writable/.test(text), `${language} ${reason}: ${text}`);
        if (reason !== 'failed') assert.ok(text.includes(copy.pickFolder), `${language} ${reason} names the button: ${text}`);
      }
    });
  }
});

test('the card passes on what the main process decided: a reason it does not know reads as the general sentence', () => {
  for (const language of ['zh', 'en']) {
    inLanguage(language, (copy) => {
      const text = mount().show(state({ phase: 'error', error: { kind: 'download', reason: 'EPERM: operation not permitted, open \'C:\\x\'' } })).join('');
      assert.ok(text.includes(copy.unknownReason), `${language}: ${text}`);
      assert.ok(!text.includes('EPERM'), 'the system\'s own text is never on screen');
    });
  }
});
