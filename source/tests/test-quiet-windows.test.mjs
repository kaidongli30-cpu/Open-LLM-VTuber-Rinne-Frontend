import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { EventEmitter } from 'node:events';
import ts from 'typescript';

// No real Electron, browser, network or process environment enters this VM.
function harness(value, shellResult = Promise.resolve()) {
  const app = new EventEmitter();
  const logs = [], opened = [];
  const shell = { openExternal(url) { opened.push(url); return shellResult; } };
  const module = { exports: {} };
  const file = 'src/main/test-quiet-windows.ts';
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, {
    module, exports: module.exports, URL,
    process: { env: value === undefined ? {} : { RINNE_TEST_QUIET_WINDOWS: value } },
    console: { info: (...args) => logs.push(args.join(' ')), warn: (...args) => logs.push(args.join(' ')) },
    require(name) {
      if (name === './external-url') {
        const mod = { exports: {} };
        vm.runInNewContext(ts.transpileModule(fs.readFileSync('src/main/external-url.ts', 'utf8'), {
          compilerOptions: { module: ts.ModuleKind.CommonJS },
        }).outputText, {
          module: mod, exports: mod.exports, URL,
          require(shared) {
            assert.equal(shared, '../shared/support-url');
            return { KO_FI_URL: 'https://ko-fi.com/moneshizuka' };
          },
        });
        return mod.exports;
      }
      assert.equal(name, 'electron', 'unexpected dependency must never reach the host');
      return { app, shell };
    },
  }, { filename: file });
  return { ...module.exports, app, logs, opened, shellResult };
}

function mockWindow() {
  const calls = [];
  const window = { calls, focusable: true, ignoresMouse: false, focused: false };
  for (const method of ['show', 'showInactive', 'focus', 'setFocusable', 'setIgnoreMouseEvents']) {
    window[method] = function (...args) {
      assert.equal(this, window, `${method} must retain the target window receiver`);
      calls.push([method, ...args]);
      if (method === 'focus' || method === 'show') this.focused = true;
      if (method === 'setFocusable') this.focusable = args[0];
      if (method === 'setIgnoreMouseEvents') this.ignoresMouse = args[0];
    };
  }
  return window;
}

test('quiet mode requires the exact explicit value 1', () => {
  for (const value of [undefined, '', '0', 'true', ' 1', '1 ', '01']) {
    assert.equal(harness(value).quietWindowsEnabled(), false, JSON.stringify(value));
  }
  assert.equal(harness('1').quietWindowsEnabled(), true);
});

test('quiet external URLs resolve without calling shell and produce a timestamped audit log', async () => {
  const h = harness('1');
  for (const url of ['https://example.invalid/api_keys', 'http://example.invalid/']) {
    const result = h.openExternal(url);
    assert.equal(typeof result.then, 'function');
    assert.equal(await result, undefined);
    assert.match(h.logs.at(-1), /^\[RINNE_TEST_QUIET_WINDOWS\] \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z external blocked /);
    assert.ok(h.logs.at(-1).endsWith(url));
  }
  assert.deepEqual(h.opened, []);
  assert.equal(h.logs.length, 2);
});

test('without quiet mode shell receives the URL and its promise is preserved', async () => {
  for (const value of [undefined, '0']) {
    const promise = Promise.resolve();
    const h = harness(value, promise);
    assert.equal(h.openExternal('https://example.invalid/normal'), promise);
    await promise;
    assert.deepEqual(h.opened, ['https://example.invalid/normal']);
    assert.deepEqual(h.logs, []);
  }
});

test('external protocol allowlist blocks unsafe and malformed URLs without logging the address', async () => {
  for (const mode of [undefined, '1']) {
    const h = harness(mode);
    for (const url of ['file:///C:/Windows/System32/calc.exe', 'javascript:alert(1)', 'ms-settings:', 'smb://host/share', 'mailto:a@example.com', 'not a url', '']) {
      await h.openExternal(url);
      assert.match(h.logs.at(-1), /^External URL blocked: (file:|javascript:|ms-settings:|smb:|mailto:|invalid)$/);
    }
    assert.deepEqual(h.opened, []);
  }
  const h = harness(undefined);
  for (const url of ['https://platform.deepseek.com/api_keys', 'http://example.com/', 'HTTPS://EXAMPLE.COM']) {
    await h.openExternal(url);
  }
  assert.equal(h.opened.length, 3);
});

test('normal shell failures propagate to the caller', async () => {
  const error = new Error('mock shell refusal');
  const h = harness(undefined, Promise.reject(error));
  await assert.rejects(h.openExternal('https://example.invalid/fail'), (actual) => actual === error);
});

test('quiet windows reject later focus and mouse overrides while showing inactively', () => {
  const h = harness('1');
  const w = mockWindow();
  h.makeWindowQuiet(w);
  assert.equal(w.focusable, false);
  assert.equal(w.ignoresMouse, true);
  for (let i = 0; i < 3; i += 1) {
    w.show();
    w.focus();
    w.setFocusable(true);
    w.setIgnoreMouseEvents(false, { forward: false });
  }
  w.showInactive();
  assert.equal(w.focused, false);
  assert.equal(w.focusable, false);
  assert.equal(w.ignoresMouse, true);
  assert.equal(w.calls.filter(([name]) => name === 'showInactive').length, 4);
  assert.equal(w.calls.some(([name]) => name === 'show' || name === 'focus'), false);
  for (const [name, value, options] of w.calls) {
    if (name === 'setFocusable') assert.equal(value, false);
    if (name === 'setIgnoreMouseEvents') {
      assert.equal(value, true);
      assert.equal(options.forward, true);
      assert.deepEqual(Object.keys(options), ['forward']);
    }
  }
});

test('normal windows retain original method identities and normal activation/input behavior', () => {
  const h = harness(undefined);
  const w = mockWindow();
  const original = { ...w };
  h.makeWindowQuiet(w);
  assert.deepEqual(w.calls, []);
  for (const method of ['show', 'showInactive', 'focus', 'setFocusable', 'setIgnoreMouseEvents']) {
    assert.equal(w[method], original[method]);
  }
  w.show(); w.focus(); w.setFocusable(true); w.setIgnoreMouseEvents(false);
  assert.equal(w.focused, true);
  assert.equal(w.focusable, true);
  assert.equal(w.ignoresMouse, false);
});

test('installation registers one creation listener and quiets every newly created window independently', () => {
  const h = harness('1');
  assert.equal(h.app.listenerCount('browser-window-created'), 0);
  h.installQuietWindows();
  assert.equal(h.app.listenerCount('browser-window-created'), 1);
  assert.deepEqual(h.logs, ['[RINNE_TEST_QUIET_WINDOWS] enabled']);
  const windows = Array.from({ length: 5 }, mockWindow);
  for (const w of windows) h.app.emit('browser-window-created', { sender: 'mock' }, w);
  for (const w of windows) {
    assert.equal(w.focusable, false);
    assert.equal(w.ignoresMouse, true);
    w.show(); w.focus(); w.setFocusable(true); w.setIgnoreMouseEvents(false);
    assert.equal(w.focused, false);
    assert.equal(w.focusable, false);
    assert.equal(w.ignoresMouse, true);
    assert.equal(w.calls.filter(([name]) => name === 'showInactive').length, 1);
  }
});

test('normal installation neither registers event listeners nor logs or changes created windows', () => {
  const h = harness(undefined);
  h.installQuietWindows();
  assert.equal(h.app.listenerCount('browser-window-created'), 0);
  assert.deepEqual(h.logs, []);
  const w = mockWindow();
  h.app.emit('browser-window-created', {}, w);
  assert.deepEqual(w.calls, []);
  w.show();
  assert.equal(w.focused, true);
});
