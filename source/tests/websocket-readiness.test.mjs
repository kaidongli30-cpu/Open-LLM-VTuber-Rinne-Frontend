import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { BehaviorSubject, Subject } from 'rxjs';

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

function fixture() {
  const sockets = [], states = [], messages = [];
  class Socket {
    static CONNECTING = 0;
    static OPEN = 1;
    readyState = 0;
    sent = [];
    constructor(url) { this.url = url; sockets.push(this); }
    open() { this.readyState = 1; this.onopen(); }
    send(value) { this.sent.push(JSON.parse(value)); }
    receive(message) { this.onmessage({ data: JSON.stringify(message) }); }
    close() { this.readyState = 3; }
  }
  const { wsService: service } = compile('src/renderer/src/services/websocket-service.tsx', {
    i18next: { default: { t: (key) => key } },
    rxjs: { BehaviorSubject, Subject },
    '@/components/ui/toaster': { toaster: { create() {} } },
    '@/utils/friendly-error': {
      ERROR_TOAST_DURATION: 6000,
      ERROR_TOAST_META: { closable: true },
      sanitizeErrorForLog: (e) => String(e ?? ''),
    },
  }, { WebSocket: Socket, console: { error() {}, warn() {} } });
  service.onStateChange((state) => states.push(state));
  service.onMessage((message) => messages.push(message));
  service.connect('ws://fixture.invalid/client-ws');
  return { service, sockets, states, messages };
}

test('socket opening stays connecting until backend initialization has finished', () => {
  const f = fixture(), socket = f.sockets[0];
  assert.equal(f.service.sendMessage({ type: 'fixture-message' }), false);
  socket.open();
  assert.equal(f.service.sendMessage({ type: 'fixture-message' }), true);
  assert.equal(f.service.getCurrentState(), 'CONNECTING');
  assert.deepEqual(f.states, ['CLOSED', 'CONNECTING']);
  assert.deepEqual(socket.sent.map(({ type }) => type), [
    'fetch-backgrounds', 'fetch-configs', 'fetch-history-list', 'create-new-history', 'fixture-message',
  ]);
  for (const message of [
    { type: 'full-text', text: 'Connection established' },
    { type: 'set-model-and-conf', conf_uid: 'fixture' },
    { type: 'control', text: 'start-mic' },
  ]) socket.receive(message);
  assert.equal(f.service.getCurrentState(), 'CONNECTING');
  socket.receive({ type: 'background-files', files: [] });
  assert.equal(f.service.getCurrentState(), 'OPEN');
  assert.deepEqual(f.states, ['CLOSED', 'CONNECTING', 'OPEN']);
  assert.equal(f.messages.length, 4);
  socket.receive({ type: 'config-files', configs: [] });
  assert.deepEqual(f.states, ['CLOSED', 'CONNECTING', 'OPEN']);
});

test('each existing initialization reply can confirm backend readiness', () => {
  for (const type of ['background-files', 'config-files', 'history-list', 'new-history-created']) {
    const f = fixture(), socket = f.sockets[0];
    socket.open(); socket.receive({ type });
    assert.equal(f.service.getCurrentState(), 'OPEN', type);
  }
});

test('closed or failed initialization reports disconnected and permits reconnecting', () => {
  for (const event of ['onclose', 'onerror']) {
    const f = fixture(), socket = f.sockets[0];
    socket.open(); socket.readyState = 3; socket[event]();
    assert.equal(f.service.getCurrentState(), 'CLOSED');
    assert.deepEqual(f.states, ['CLOSED', 'CONNECTING', 'CLOSED']);
    f.service.connect('ws://fixture.invalid/retry');
    assert.equal(f.service.getCurrentState(), 'CONNECTING');
  }
});

test('late callbacks from the previous socket cannot mark a new connection ready or closed', () => {
  const f = fixture(), old = f.sockets[0];
  old.open();
  f.service.connect('ws://fixture.invalid/retry');
  const current = f.sockets[1];
  current.open();
  old.receive({ type: 'background-files', files: [] });
  old.onclose(); old.onerror(); old.onopen();
  assert.equal(f.service.getCurrentState(), 'CONNECTING');
  assert.equal(f.messages.length, 0);
  current.receive({ type: 'background-files', files: [] });
  assert.equal(f.service.getCurrentState(), 'OPEN');
  old.onclose();
  assert.equal(f.service.getCurrentState(), 'OPEN');
});

test('explicit disconnect clears the ready label without waiting for a close callback', () => {
  const f = fixture(), socket = f.sockets[0];
  socket.open(); socket.receive({ type: 'background-files', files: [] });
  f.service.disconnect();
  assert.equal(f.service.getCurrentState(), 'CLOSED');
  socket.receive({ type: 'background-files', files: [] });
  assert.equal(f.service.getCurrentState(), 'CLOSED');
});

test('subscribers joining after connect immediately receive the pending or ready state', () => {
  const f = fixture(), lateStates = [];
  f.service.onStateChange((state) => lateStates.push(state));
  assert.deepEqual(lateStates, ['CONNECTING']);
  f.sockets[0].open();
  f.sockets[0].receive({ type: 'background-files', files: [] });
  assert.deepEqual(lateStates, ['CONNECTING', 'OPEN']);
  const readyStates = [];
  f.service.onStateChange((state) => readyStates.push(state));
  assert.deepEqual(readyStates, ['OPEN']);
});

test('the badge says 正在连接 while pending and only offers reconnect after disconnection', () => {
  const translations = JSON.parse(fs.readFileSync('src/renderer/src/locales/zh/translation.json', 'utf8'));
  for (const [state, expected] of [['CONNECTING', '正在连接'], ['OPEN', '已连接'], ['CLOSED', '点击重新连接']]) {
    let reconnects = 0;
    const { useWSStatus } = compile('src/renderer/src/hooks/canvas/use-ws-status.ts', {
      react: { useMemo: (fn) => fn(), useCallback: (fn) => fn },
      '@/context/websocket-context': { useWebSocket: () => ({ wsState: state, reconnect: () => { reconnects += 1; } }) },
    });
    const badge = useWSStatus();
    assert.equal(translations.wsStatus[badge.textKey.split('.')[1]], expected);
    badge.handleClick();
    assert.equal(reconnects, state === 'CLOSED' ? 1 : 0);
  }
});

test('while connecting or restarting, the badge adds 现在不要对凛祢说话 and offers no reconnect (MON-135)', () => {
  const zh = JSON.parse(fs.readFileSync('src/renderer/src/locales/zh/translation.json', 'utf8'));
  const en = JSON.parse(fs.readFileSync('src/renderer/src/locales/en/translation.json', 'utf8'));
  assert.equal(zh.wsStatus.dontTalk, '现在不要对凛祢说话');
  assert.equal(zh.wsStatus.restarting, '正在重启');
  for (const key of ['restarting', 'dontTalk']) assert.equal(typeof en.wsStatus[key], 'string', key);
  for (const state of ['CONNECTING', 'OPEN', 'CLOSED']) {
    for (const restarting of [false, true]) {
      let reconnects = 0;
      const { useWSStatus } = compile('src/renderer/src/hooks/canvas/use-ws-status.ts', {
        react: { useMemo: (fn) => fn(), useCallback: (fn) => fn },
        '@/context/websocket-context': { useWebSocket: () => ({ wsState: state, reconnect: () => { reconnects += 1; } }) },
      });
      const badge = useWSStatus({ restarting });
      const label = `${state}${restarting ? ' while restarting' : ''}`;
      if (restarting) {
        assert.equal(badge.textKey, 'wsStatus.restarting', label);
        assert.equal(badge.isDisconnected, false, label);
      }
      const hinted = restarting || state === 'CONNECTING';
      assert.equal(badge.hintKey, hinted ? 'wsStatus.dontTalk' : undefined, label);
      badge.handleClick();
      assert.equal(reconnects, !restarting && state === 'CLOSED' ? 1 : 0, label);
    }
  }
});
