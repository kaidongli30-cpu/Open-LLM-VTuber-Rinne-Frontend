import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

// MON-135: what the page remembers about 「重启凛祢」.

function compile(file, modules, globals = {}) {
  const module = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, {
    module, exports: module.exports,
    require: (name) => {
      assert.ok(name in modules, `Unexpected dependency: ${name}`);
      return modules[name];
    },
    ...globals,
  }, { filename: file });
  return module.exports;
}

const plain = (value) => JSON.parse(JSON.stringify(value));
const flush = async () => { for (let i = 0; i < 5; i += 1) await new Promise((resolve) => { setImmediate(resolve); }); };

/** A fresh copy of the store, with a fake launcher (or none) and fake timers. */
function store({ launcher = null } = {}) {
  const timers = [];
  const requests = [];
  const exports = compile('src/renderer/src/utils/rinne-restart.ts', {
    react: { useSyncExternalStore: (subscribe, get) => get() },
    '@/utils/settings-api-state': {
      requestSettings(transport, message, reply, timeout, callback) {
        const request = { transport, message, reply, timeout, callback, cancelled: false };
        requests.push(request);
        return () => { request.cancelled = true; };
      },
    },
  }, {
    ...(launcher ? { window: { api: { rinneLauncher: launcher } } } : {}),
    setTimeout: (fn, ms) => { const timer = { fn, ms }; timers.push(timer); return timer; },
    clearTimeout: (timer) => { const at = timers.indexOf(timer); if (at >= 0) timers.splice(at, 1); },
  });
  const fireNext = async () => { const timer = timers.shift(); assert.ok(timer, 'a timer was waiting'); timer.fn(); await flush(); return timer.ms; };
  return { ...exports, timers, requests, fireNext };
}

function fakeLauncher({ canRestart = true, active = true, restart = async () => ({ ok: true }), phases = [] } = {}) {
  const calls = { info: 0, restart: 0, getState: 0 };
  return {
    calls,
    info: async () => { calls.info += 1; return { active, canRestart }; },
    restart: async () => { calls.restart += 1; return restart(); },
    getState: async () => { calls.getState += 1; const phase = phases.shift(); return phase === undefined ? null : { phase }; },
  };
}

test('restart store: only a clear yes or no from the backend changes it', async () => {
  const s = store({ launcher: fakeLauncher() });
  let changes = 0;
  s.subscribeRestart(() => { changes += 1; });
  for (const value of [undefined, null, 'true', 1]) await s.noteRestartNeeded(value);
  assert.deepEqual(plain(s.getRestartState()), { needed: false, available: false, restarting: false });
  assert.equal(changes, 0);
  await s.noteRestartNeeded(true);
  assert.deepEqual(plain(s.getRestartState()), { needed: true, available: true, restarting: false });
  assert.deepEqual(plain(s.useRinneRestart()), plain(s.getRestartState()));
  await s.noteRestartNeeded(false);
  assert.equal(s.getRestartState().needed, false);
  assert.equal(changes, 2);
});

test('restart store: without the launcher, or when it cannot restart, the button stays away', async () => {
  const web = store();
  await web.noteRestartNeeded(true);
  assert.deepEqual(plain(web.getRestartState()), { needed: true, available: false, restarting: false });
  assert.equal(await web.restartRinne(), 'failed');
  assert.equal(web.getRestartState().restarting, false);

  for (const launcher of [fakeLauncher({ canRestart: false }), fakeLauncher({ active: false })]) {
    const s = store({ launcher });
    await s.noteRestartNeeded(true);
    assert.equal(s.getRestartState().available, false);
  }
});

test('restart store: an older answer that arrives late does not win', async () => {
  let release;
  const launcher = fakeLauncher();
  launcher.info = () => new Promise((resolve) => { release = () => resolve({ active: true, canRestart: true }); });
  const s = store({ launcher });
  const first = s.noteRestartNeeded(true);
  await s.noteRestartNeeded(false);
  release();
  await first;
  assert.equal(s.getRestartState().needed, false);
});

test('restart store: a refused or broken request says failed; a second press while restarting says busy', async () => {
  const refused = store({ launcher: fakeLauncher({ restart: async () => ({ ok: false, error: 'not_ready' }) }) });
  assert.equal(await refused.restartRinne(), 'failed');
  assert.equal(refused.getRestartState().restarting, false);

  const broken = store({ launcher: fakeLauncher({ restart: async () => { throw new Error('ipc closed'); } }) });
  assert.equal(await broken.restartRinne(), 'failed');
  assert.equal(broken.getRestartState().restarting, false);

  let finish;
  const slow = store({ launcher: fakeLauncher({ restart: () => new Promise((resolve) => { finish = resolve; }) }) });
  const started = slow.restartRinne();
  assert.equal(slow.getRestartState().restarting, true, 'the label changes at once');
  assert.equal(await slow.restartRinne(), 'busy');
  finish({ ok: true });
  assert.equal(await started, 'started');
});

test('restart store: the label stays while the launcher works, then steps aside after the reload grace', async () => {
  const launcher = fakeLauncher({ phases: ['starting', 'diary', 'ready'] });
  const s = store({ launcher });
  await s.noteRestartNeeded(true);
  assert.equal(await s.restartRinne(), 'started');
  assert.equal(await s.fireNext(), 2000);
  assert.equal(await s.fireNext(), 2000);
  assert.equal(s.getRestartState().restarting, true, 'still restarting during the diary check');
  assert.equal(await s.fireNext(), 2000);
  assert.equal(s.getRestartState().restarting, true, 'the reload normally comes first');
  assert.equal(await s.fireNext(), 5000);
  assert.deepEqual(plain(s.getRestartState()), { needed: false, available: false, restarting: false });
  assert.equal(s.timers.length, 0);
});

test('restart store: when the launcher shows an error, the label goes and the button stays away', async () => {
  for (const phases of [['error'], []]) {
    const s = store({ launcher: fakeLauncher({ phases }) });
    await s.noteRestartNeeded(true);
    assert.equal(await s.restartRinne(), 'started');
    await s.fireNext();
    assert.deepEqual(plain(s.getRestartState()), { needed: true, available: false, restarting: false });
    assert.equal(s.timers.length, 0);
  }
});

function fakeTransport(initial) {
  let current = initial;
  const listeners = new Set();
  return {
    getCurrentState: () => current,
    sendMessage() {},
    onMessage: () => ({ unsubscribe() {} }),
    onStateChange(listener) {
      listeners.add(listener);
      listener(current);
      return { unsubscribe() { listeners.delete(listener); } };
    },
    set(state) { current = state; listeners.forEach((listener) => listener(state)); },
    get listeners() { return listeners.size; },
  };
}

test('restart store: each time the connection opens it asks the backend once, only where it can restart', async () => {
  const s = store({ launcher: fakeLauncher() });
  const transport = fakeTransport('CONNECTING');
  const stop = s.watchRestartNeeded(transport);
  await flush();
  assert.equal(s.requests.length, 0, 'nothing is asked before the connection is open');
  transport.set('OPEN');
  await flush();
  assert.equal(s.requests.length, 1);
  const [request] = s.requests;
  assert.equal(request.transport, transport);
  assert.deepEqual(plain(request.message), { type: 'settings-read' });
  assert.equal(request.reply, 'settings-snapshot');
  assert.equal(request.timeout, 3000);
  request.callback({ type: 'settings-snapshot', pending_restart: true });
  await flush();
  assert.deepEqual(plain(s.getRestartState()), { needed: true, available: true, restarting: false });

  transport.set('CLOSED');
  transport.set('CONNECTING');
  transport.set('OPEN');
  await flush();
  assert.equal(s.requests.length, 2, 'asked again after reconnecting');
  s.requests[1].callback(null);
  await flush();
  assert.equal(s.getRestartState().needed, true, 'no answer changes nothing');
  transport.set('OPEN');
  await flush();
  stop();
  assert.equal(s.requests[2].cancelled, true, 'closing cancels a question still waiting');
  assert.equal(transport.listeners, 0);

  const opened = store({ launcher: fakeLauncher() });
  opened.watchRestartNeeded(fakeTransport('OPEN'));
  await flush();
  assert.equal(opened.requests.length, 1, 'an open connection is asked once, not twice');

  for (const launcher of [null, fakeLauncher({ canRestart: false })]) {
    const quiet = store({ launcher });
    quiet.watchRestartNeeded(fakeTransport('OPEN'));
    await flush();
    assert.equal(quiet.requests.length, 0, 'the web page and an attached backend are never asked');
  }
});

test('restart translations: both languages have the button, the failure note and the restart error', () => {
  for (const language of ['zh', 'en']) {
    const text = JSON.parse(fs.readFileSync(`src/renderer/src/locales/${language}/translation.json`, 'utf8'));
    for (const key of ['button', 'failed']) assert.equal(typeof text.restart[key], 'string', `${language} restart.${key}`);
    assert.equal(typeof text.launcher.errors.restartStuck, 'string', language);
  }
  const zh = JSON.parse(fs.readFileSync('src/renderer/src/locales/zh/translation.json', 'utf8'));
  assert.equal(zh.restart.button, '重启凛祢');
});
