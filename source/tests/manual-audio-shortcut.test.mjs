import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

function desktop({ available = false, native = true, initiallyHeld = false } = {}) {
  const app = new EventEmitter();
  const window = new EventEmitter();
  const sent = [];
  const timers = new Map();
  const held = new Set(initiallyHeld ? [0x77] : []);
  const statuses = [];
  const h = { available, focused: false, time: 1000, held, sent, timers, statuses };
  window.isDestroyed = () => false;
  window.isFocused = () => h.focused;
  window.webContents = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    send: (channel) => { assert.equal(channel, 'manual-audio-toggle'); sent.push(h.time); },
  });
  const globalShortcut = {
    register(key, fn) {
      assert.equal(key, 'F8');
      if (h.available) h.shortcut = fn;
      return h.available;
    },
    unregister() { h.shortcut = undefined; },
    isRegistered() { return !!h.shortcut; },
  };
  const source = readFileSync('src/main/manual-audio-shortcut.ts', 'utf8');
  const context = {
    exports: {}, window, onStatus: (status) => statuses.push(`${status.global}/${status.keyState}`),
    process: { platform: 'win32' }, performance: { now: () => h.time },
    console: { warn() {}, info() {} },
    require(name) {
      if (name === 'electron') return { app, globalShortcut };
      assert.equal(name, 'koffi');
      if (!native) throw new Error('unavailable');
      return { load: () => ({ func: () => key => held.has(key) ? -32768 : 0 }) };
    },
    setInterval(fn, ms) { const timer = { unref() {} }; timers.set(timer, { fn, ms }); return timer; },
    clearInterval(timer) { timers.delete(timer); },
  };
  h.stop = vm.runInNewContext(ts.transpile(source, { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }) +
    '\nexports.setupManualAudioShortcut(window, onStatus)', context);
  h.tick = () => {
    h.time += 16;
    for (const { fn, ms } of timers.values()) if (ms < 1000) fn();
  };
  h.focus = () => { h.focused = true; window.emit('focus'); };
  h.local = (props = {}) => window.webContents.emit('before-input-event', { preventDefault() {} },
    { type: 'keyDown', key: 'F8', ...props });
  h.press = () => { held.add(0x77); h.tick(); };
  h.release = () => { held.delete(0x77); h.tick(); };
  return h;
}

test('background with F8 occupied: two presses toggle twice, holding never repeats', () => {
  const h = desktop();
  h.press();
  for (let i = 0; i < 75; i++) h.tick();
  assert.equal(h.sent.length, 1);
  h.release(); h.press(); h.release();
  assert.equal(h.sent.length, 2);
  h.stop();
  assert.equal(h.timers.size, 0);
  h.press();
  assert.equal(h.sent.length, 2);
});

test('registered F8: missing, early, late and repeated notifications do not double toggle', () => {
  const h = desktop({ available: true });
  h.press(); h.release();
  assert.equal(h.sent.length, 1);
  h.shortcut();
  assert.equal(h.sent.length, 1);
  h.held.add(0x77); h.shortcut(); h.tick(); h.shortcut(); h.release();
  assert.equal(h.sent.length, 2);
  h.press(); h.shortcut(); h.release();
  assert.equal(h.sent.length, 3);
  h.stop();
  assert.equal(h.shortcut, undefined);
});

test('skip held-at-launch and modified F8, including releasing the modifier first', () => {
  const h = desktop({ initiallyHeld: true });
  h.tick(); h.release();
  for (const key of [0x10, 0x11, 0x12, 0x5b, 0x5c]) {
    h.held.add(key); h.press(); h.held.delete(key); h.tick(); h.release();
  }
  assert.deepEqual(h.sent, []);
  h.press();
  assert.equal(h.sent.length, 1);
});

test('focus changes and successful registration retry while held do not retrigger', () => {
  const h = desktop();
  h.press(); h.available = true; h.focus(); h.shortcut(); h.local(); h.release();
  assert.equal(h.sent.length, 1);
  h.held.add(0x77); h.shortcut(); h.release();
  assert.equal(h.sent.length, 2);
});

test('without native support the existing foreground path and global retry still work', () => {
  const h = desktop({ native: false });
  h.focus(); h.local({ control: true }); h.local({ isAutoRepeat: true }); h.local();
  assert.equal(h.sent.length, 1);
  h.available = true;
  for (const { fn, ms } of h.timers.values()) if (ms === 5000) fn();
  h.local(); h.shortcut();
  assert.equal(h.sent.length, 2);
  h.stop();
  assert.equal(h.timers.size, 0);
});

test('the log hears once how F8 arrives, and again only when that changes', () => {
  const h = desktop();
  assert.deepEqual(h.statuses, ['false/true']);
  for (const { fn, ms } of h.timers.values()) if (ms === 5000) fn();
  assert.deepEqual(h.statuses, ['false/true']);
  h.available = true;
  for (const { fn, ms } of [...h.timers.values()]) if (ms === 5000) fn();
  h.focus();
  assert.deepEqual(h.statuses, ['false/true', 'true/true']);
  const plain = desktop({ available: true, native: false });
  assert.deepEqual(plain.statuses, ['true/false']);
});
