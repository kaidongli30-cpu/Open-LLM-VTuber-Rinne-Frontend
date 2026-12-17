const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

test('first-run and normal windows use the same appearance provider', () => {
  const app = fs.readFileSync(path.join(__dirname, '../../App.tsx'), 'utf8');
  const provider = fs.readFileSync(path.join(__dirname, '../ui/provider.tsx'), 'utf8');
  assert.match(app, /import \{ Provider \} from ["']\.\/components\/ui\/provider["']/);
  assert.match(app, /<Provider>\s*\{window\.api\?\.rinneFirstRun\?\.initialMode\s*\?\s*\(\s*<FirstRunWindow api=\{window\.api\.rinneFirstRun\} \/>\s*\)\s*:\s*\(\s*<ModeProvider>\s*<AppWithGlobalStyles \/>\s*<\/ModeProvider>\s*\)\}\s*<\/Provider>/);
  assert.match(provider, /<ColorModeProvider\s+defaultTheme="light"\s+enableSystem\s+storageKey="rinne-color-mode"/);
});

// Compile pure modules in memory: no app, Electron, network or generated files.
const modules = new Map();
function load(file) {
  file = path.resolve(file);
  if (modules.has(file)) return modules.get(file).exports;
  const module = { exports: {} };
  modules.set(file, module);
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  new Function('require', 'exports', 'module', code)((name) => {
    assert.ok(name.startsWith('.'), 'only local pure modules are allowed');
    return load(path.resolve(path.dirname(file), `${name}.ts`));
  }, module.exports, module);
  return module.exports;
}
const { FirstRunSettings, firstRunPickerLocked } = load(path.join(__dirname, 'first-run-settings.ts'));
const { MEMORY_JOBS, memoryModelSummary } = load(path.join(__dirname, '../../utils/settings-api-state.ts'));
const flush = () => new Promise((resolve) => setImmediate(resolve));
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function state(overrides = {}) {
  return { revision: 1, phase: 'preparing', root: 'G:/fixture', existingConfig: false, initStarted: false,
    key: { filled: false }, model: null, progress: { done: 1, total: 10, speed: 1, eta: 9 },
    item: 'python', activity: 'downloading', background: null, repairing: false, error: null, ...overrides };
}
function fixture(initial = state(), overrides = {}) {
  const calls = [];
  let listener;
  let unsubscribed = 0;
  const bridge = {
    initialMode: true, getState: async () => initial,
    onState: (fn) => { listener = fn; return () => { listener = undefined; unsubscribed += 1; }; },
    saveKey: async () => { calls.push('save'); return { ok: true }; },
    testKey: async () => { calls.push('test'); return { status: 'ok' }; },
    pickFolder: async () => { calls.push('pick'); return { ok: true }; },
    retry: async () => { calls.push('retry'); return { ok: true }; },
    meet: async () => { calls.push('meet'); return { ok: true }; }, ...overrides,
  };
  const session = new FirstRunSettings(bridge, () => {});
  session.start();
  return { session, calls, emit: (value) => listener?.(value), unsubscribed: () => unsubscribed };
}

test('a late initial read cannot undo a newer init event', async () => {
  const read = deferred();
  const f = fixture(undefined, { getState: () => read.promise });
  f.emit(state({ revision: 2, initStarted: true, phase: 'initializing' }));
  read.resolve(state());
  await flush();
  assert.equal(f.session.state.revision, 2);
  assert.equal(f.session.locked, true);
  f.session.dispose();
});

test('save erases the draft immediately, serializes IPC and keeps only summaries', async () => {
  const saved = deferred(); let received = false; let count = 0;
  const secret = 'fixture-' + 'x'.repeat(16);
  const f = fixture(state(), { saveKey: (key) => { received = key === secret; count += 1; return saved.promise; } });
  await flush();
  f.session.setField('deepseek_key', secret);
  const pending = f.session.save();
  assert.equal(received, true);
  assert.deepEqual(f.session.draft, {});
  assert.equal((await f.session.save()).ok, false);
  assert.equal(count, 1);
  f.emit(state({ revision: 2, key: { filled: true, last4: 'xxxx' }, model: 'fixture-model' }));
  saved.resolve({ ok: true });
  assert.equal((await pending).ok, true);
  assert.equal(JSON.stringify(f.session.snapshot).includes(secret), false);
  for (const job of MEMORY_JOBS) assert.equal(f.session.snapshot.memory_models[job].model, 'fixture-model');
  assert.equal(f.session.canSave, false);
  f.session.dispose();
});

test('key tests preserve their result and do not prevent saving an unreachable key', async () => {
  let status = 'invalid_key'; let testedDraft = false;
  const secret = 'fixture-' + 'y'.repeat(16);
  const f = fixture(state(), { testKey: async (key) => { testedDraft = key === secret; return { status }; } });
  await flush();
  for (const result of ['invalid_key', 'unreachable', 'timeout', 'ok', 'error']) {
    status = result;
    f.session.setField('deepseek_key', secret);
    assert.deepEqual(f.session.testResults, {});
    f.session.testKey('deepseek');
    await flush();
    assert.equal(testedDraft, true);
    assert.equal(f.session.testResults.deepseek, result);
    assert.equal(f.session.canSave, true);
  }
  f.session.dispose();
});

test('empty draft tests the saved key; unsupported fields and test targets send nothing', async () => {
  let usedSaved = false;
  const f = fixture(state({ key: { filled: true, last4: '1234' } }), { testKey: async (key) => { usedSaved = key === ''; return { status: 'ok' }; } });
  await flush();
  f.session.setField('relay_key', 'ignored');
  f.session.setField('memory_diary_model', 'ignored');
  f.session.testKey('relay');
  assert.deepEqual(f.session.draft, {});
  assert.equal(usedSaved, false);
  f.session.testKey('deepseek');
  await flush();
  assert.equal(usedSaved, true);
  f.session.dispose();
});

test('init locks key/save/test/pick; ready alone permits meet', async () => {
  for (const locked of [{ initStarted: true, phase: 'error' }, { phase: 'initializing' }, { phase: 'launching' }, { phase: 'ready' }]) {
    const f = fixture(state(locked));
    await flush();
    f.session.setField('deepseek_key', 'ignored');
    assert.equal((await f.session.save()).ok, false);
    f.session.testKey('deepseek');
    assert.equal((await f.session.pickFolder()).ok, false);
    assert.deepEqual(f.calls, []);
    assert.equal((await f.session.meet()).ok, locked.phase === 'ready');
    assert.deepEqual(f.calls, locked.phase === 'ready' ? ['meet'] : []);
    await f.session.retry();
    assert.equal(f.calls.at(-1), 'retry');
    f.session.dispose();
  }
});

test('existing configuration locks key/save/test but permits picking before init', async () => {
  const f = fixture(state({ existingConfig: true }));
  await flush();
  f.session.setField('deepseek_key', 'ignored');
  assert.deepEqual(f.session.draft, {});
  assert.equal((await f.session.save()).ok, false);
  f.session.testKey('deepseek');
  assert.deepEqual(f.calls, []);
  assert.equal(firstRunPickerLocked(f.session.state), false);
  assert.equal((await f.session.pickFolder()).ok, true);
  assert.deepEqual(f.calls, ['pick']);
  f.session.dispose();
});

test('picker locks missing state and all init-or-later states regardless of existing config', () => {
  assert.equal(firstRunPickerLocked(null), true);
  for (const existingConfig of [false, true]) {
    for (const phase of ['initializing', 'launching', 'ready']) assert.equal(firstRunPickerLocked(state({ phase, existingConfig })), true);
    assert.equal(firstRunPickerLocked(state({ initStarted: true, phase: 'error', existingConfig })), true);
    assert.equal(firstRunPickerLocked(state({ existingConfig })), false);
    assert.equal(firstRunPickerLocked(state({ phase: 'legacy', existingConfig, legacy: { replacing: false, step: 'choose' } })), false);
    assert.equal(firstRunPickerLocked(state({ phase: 'legacy', existingConfig, legacy: { replacing: true, step: 'choose' } })), true);
  }
});

test('location change preserves the unsaved draft; init clears it', async () => {
  const f = fixture(); await flush();
  const secret = 'fixture-' + 'z'.repeat(16);
  f.session.setField('deepseek_key', secret);
  await f.session.pickFolder();
  f.emit(state({ revision: 2, root: 'G:/other-fixture' }));
  assert.equal(f.session.value('deepseek_key') === secret, true);
  f.emit(state({ revision: 3, initStarted: true }));
  assert.deepEqual(f.session.draft, {});
  f.session.dispose();
});

test('failed save never retains a raw IPC exception or restores the secret', async () => {
  const secret = 'fixture-' + 'q'.repeat(16);
  const f = fixture(state(), { saveKey: async () => { throw new Error(secret); } });
  await flush(); f.session.setField('deepseek_key', secret);
  assert.equal((await f.session.save()).ok, false);
  assert.deepEqual(f.session.draft, {});
  assert.equal(JSON.stringify(f.session.error).includes(secret), false);
  assert.equal(f.session.saving, false);
  f.session.dispose();
});

test('dispose removes listeners and discards late test results', async () => {
  const result = deferred();
  const f = fixture(state(), { testKey: () => result.promise });
  await flush(); f.session.setField('deepseek_key', 'fixture'); f.session.testKey('deepseek');
  f.session.dispose(); result.resolve({ status: 'ok' }); await flush();
  assert.equal(f.unsubscribed(), 1);
  assert.deepEqual(f.session.testResults, {});
  assert.deepEqual(f.session.draft, {});
});

test('meet waits for main reload without reading the revoked first-run IPC', async () => {
  let reads = 0;
  const f = fixture(state({ phase: 'ready' }), { getState: async () => { reads += 1; return state({ phase: 'ready' }); } });
  await flush(); await f.session.meet(); await flush();
  assert.equal(reads, 1);
  assert.equal(f.session.error, null);
  f.session.dispose();
});

test('cancelled folder dialog keeps the draft without a false error', async () => {
  const f = fixture(state(), { pickFolder: async () => ({ ok: false }) });
  await flush(); f.session.setField('deepseek_key', 'fixture');
  await f.session.pickFolder(); await flush();
  assert.equal(f.session.error, null);
  assert.equal(f.session.canSave, true);
  f.session.dispose();
});

test('retry recovers an initial state-read failure', async () => {
  let available = false;
  const f = fixture(state(), { getState: async () => { if (!available) throw new Error('fixture unavailable'); return state(); } });
  await flush(); assert.notEqual(f.session.error, null);
  available = true; await f.session.retry(); await flush();
  assert.equal(f.session.phase, 'ready');
  assert.equal(f.session.error, null);
  f.session.dispose();
});

test('memory summaries use each saved source and model without cross-row fallback', () => {
  const snapshot = { keys: { deepseek: { filled: true, last4: '1111' }, memory_diary: { filled: true, last4: '2222' } },
    memory_models: Object.fromEntries(MEMORY_JOBS.map((job) => [job, { source: 'deepseek', model: `model-${job}` }])) };
  snapshot.memory_models.diary = { source: 'custom', model: 'diary-own-model' };
  assert.deepEqual(memoryModelSummary(snapshot, 'diary'), { last4: '2222', model: 'diary-own-model' });
  for (const job of MEMORY_JOBS.slice(1)) assert.deepEqual(memoryModelSummary(snapshot, job), { last4: '1111', model: `model-${job}` });
  snapshot.memory_models.diary.model = null;
  assert.equal(memoryModelSummary(snapshot, 'diary').model, null);
  snapshot.memory_models.diary.source = 'off';
  assert.equal(memoryModelSummary(snapshot, 'diary'), null);
  delete snapshot.memory_models.events;
  assert.equal(memoryModelSummary(snapshot, 'events'), null);
});

test('preload first-run mode skips cached backend URLs and exposes the agreed IPC', async () => {
  const preload = path.resolve(__dirname, '../../../../preload/index.ts');
  const code = ts.transpileModule(fs.readFileSync(preload, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
  } }).outputText;
  for (const initialMode of [true, false]) {
    const sync = [], invoked = [], handlers = new Map(); let api; let writes = 0;
    const ipc = {
      sendSync: (channel) => { sync.push(channel); if (channel === 'ui-language:initial-sync') return 'ja'; return channel.endsWith('mode-sync') ? initialMode : { wsUrl: 'ws://127.0.0.1:23451/client-ws', baseUrl: 'http://127.0.0.1:23451' }; },
      invoke: async (channel, ...args) => { invoked.push({ channel, args }); return { ok: true }; },
      on: (channel, fn) => handlers.set(channel, fn), removeListener: (channel) => handlers.delete(channel),
    };
    const electron = { ipcRenderer: ipc, contextBridge: { exposeInMainWorld: (name, value) => { if (name === 'api') api = value; } } };
    vm.runInNewContext(code, { exports: {}, process: { contextIsolated: true }, console,
      window: { localStorage: { getItem: () => null, setItem: () => { writes += 1; } } },
      require: (name) => name === 'electron' ? electron : name === '@electron-toolkit/preload' ? { electronAPI: {} } : assert.fail('unexpected preload dependency'),
    });
    assert.equal(sync[0], 'rinne-first-run:mode-sync');
    assert.equal(writes, initialMode ? 0 : 2);
    assert.ok(sync.includes('ui-language:initial-sync'));
    assert.equal(api.uiLanguage.initial, 'ja');
    assert.equal(sync.length, initialMode ? 2 : 3);
    assert.equal(api.rinneFirstRun.initialMode, initialMode);
    const unsubscribe = api.rinneFirstRun.onState(() => {});
    assert.equal(handlers.has('rinne-first-run:state'), true); unsubscribe();
    assert.equal(handlers.size, 0);
    for (const [method, channel] of Object.entries({ getState: 'get-state', saveKey: 'save-key', testKey: 'test-key', pickFolder: 'pick-folder', retry: 'retry', meet: 'meet' })) {
      await api.rinneFirstRun[method](...(['saveKey', 'testKey'].includes(method) ? ['fixture'] : []));
      assert.equal(invoked.at(-1).channel, `rinne-first-run:${channel}`);
      assert.equal(invoked.at(-1).args.length, ['saveKey', 'testKey'].includes(method) ? 1 : 0);
    }
  }
});

test('leaving a folder check is not held back by the check that is still pending', async () => {
  const choosing = deferred();
  const asked = [];
  const { session, emit } = fixture(state({ phase: 'legacy', legacy: { replacing: false, step: 'choose' } }), {
    legacy: (action) => {
      asked.push(action);
      return asked.length === 1 ? choosing.promise : Promise.resolve({ ok: true });
    },
  });
  await flush();
  const pending = session.legacy('choose');
  emit(state({ revision: 2, phase: 'legacy', legacy: { replacing: false, step: 'checking' } }));
  assert.equal((await session.legacy('check')).ok, false, 'one action at a time');
  assert.equal((await session.legacy('choose')).ok, true);
  assert.equal((await session.legacy('skip')).ok, true);
  assert.deepEqual(asked, ['choose', 'choose', 'skip']);
  choosing.resolve({ ok: true });
  await pending;
  session.dispose();
});

test('a requested import keeps the location, even when the start failed', () => {
  assert.equal(firstRunPickerLocked(state({ phase: 'error', importRequested: false })), false);
  assert.equal(firstRunPickerLocked(state({ phase: 'error', importRequested: true })), true);
});
