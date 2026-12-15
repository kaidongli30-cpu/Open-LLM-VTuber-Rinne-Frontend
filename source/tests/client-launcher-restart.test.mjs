import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import vm from 'node:vm';
import ts from 'typescript';

// MON-135: 「重启凛祢」 restarts only the backend this client started, with
// fake processes, windows, ports and a fake clock. Nothing real is started.

function compile(file, modules = {}, globals = {}) {
  const module = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, {
    module, exports: module.exports, Buffer, process, setTimeout, clearTimeout,
    require: (name) => { assert.ok(name in modules, name); return modules[name]; }, ...globals,
  });
  return module.exports;
}

const plain = (value) => JSON.parse(JSON.stringify(value));
const protocol = compile('src/main/launcher/protocol.ts');
const BACKEND_PORT = 18393;
const VOICE_PORT = 18395;

/** Timers wait on a fake clock; `fireNext` runs the earliest one and moves the clock to it. */
function fakeTimers() {
  const clock = { now: Date.UTC(2026, 10, 12, 3, 0) };
  const queue = [];
  let seq = 0;
  const RealDate = Date;
  function FakeDate(...args) { return args.length ? new RealDate(...args) : new RealDate(clock.now); }
  FakeDate.now = () => clock.now;
  FakeDate.UTC = RealDate.UTC;
  return {
    clock, queue, Date: FakeDate,
    setTimeout(fn, ms = 0, ...args) {
      seq += 1;
      const timer = { due: clock.now + Math.max(0, ms), seq, run: () => fn(...args) };
      queue.push(timer);
      return timer;
    },
    clearTimeout(timer) {
      const at = queue.indexOf(timer);
      if (at >= 0) queue.splice(at, 1);
    },
    fireNext() {
      if (!queue.length) return false;
      queue.sort((a, b) => a.due - b.due || a.seq - b.seq);
      const timer = queue.shift();
      clock.now = Math.max(clock.now, timer.due);
      timer.run();
      return true;
    },
  };
}

const tick = () => new Promise((resolve) => { setImmediate(resolve); });

/** Lets the launcher's own work run; when it only waits for time, the next timer fires. */
async function until(h, predicate, label) {
  for (let round = 0; round < 3000; round += 1) {
    for (let i = 0; i < 3; i += 1) await tick();
    if (predicate()) return;
    h.timers.fireNext();
  }
  assert.fail(`timed out waiting for ${label}`);
}

function harness({ voice = false, busy = [], answering = [], freePort = null, env = {}, backendEnv = {}, runtimeLibraries, runtimeProblems = [] } = {}) {
  const timers = fakeTimers();
  const h = {
    timers, busy: new Set(busy), answering: new Set(answering), freePort,
    stuck: false, portLingers: false, exitAfterMs: 0,
    backends: [], voices: [], byPid: new Map(), nextPid: 4100,
    plans: [], kills: [], treeKills: [], windows: [], logLines: [], mainOpens: 0, main: null, runtimeCalls: [],
    app: { quits: 0, quit() { this.quits += 1; } },
    ipc: {
      handlers: new Map(), listeners: new Map(),
      handle(channel, fn) { this.handlers.set(channel, fn); },
      on(channel, fn) { this.listeners.set(channel, fn); },
    },
  };
  const config = {
    path: 'C:\\fake\\rinne-launch.json',
    baseDir: 'C:\\fake',
    backend: { cwd: 'C:\\fake\\backend', executable: 'C:\\fake\\backend\\python.exe', args: ['run_server.py'], env: backendEnv, port: BACKEND_PORT },
    voice: voice ? { cwd: 'C:\\fake\\voice', executable: 'C:\\fake\\voice\\runtime.exe', args: ['api.py'], env: {}, port: VOICE_PORT } : null,
    logsDir: 'C:\\fake\\logs',
    reservedPorts: [],
    extraTasks: [],
  };

  class FakeContents extends EventEmitter {
    reloads = 0;
    sent = [];
    send(channel, value) { this.sent.push([channel, value]); }
    reload() { this.reloads += 1; }
    setWindowOpenHandler() {}
  }
  class FakeWindow extends EventEmitter {
    constructor(options = {}) {
      super();
      this.options = options;
      this.webContents = new FakeContents();
      this.destroyed = false;
      this.visible = false;
      this.shows = 0;
      h.windows.push(this);
    }
    isDestroyed() { return this.destroyed; }
    isMinimized() { return false; }
    restore() {}
    isVisible() { return this.visible; }
    show() { this.visible = true; this.shows += 1; }
    focus() {}
    isFocused() { return true; }
    flashFrame() {}
    minimize() {}
    close() {
      if (this.destroyed) return;
      this.emit('close');
      this.destroyed = true;
      this.visible = false;
      this.emit('closed');
    }
    loadFile() {
      setImmediate(() => { if (!this.destroyed) this.emit('ready-to-show'); });
      return Promise.resolve();
    }
    loadURL() { return this.loadFile(); }
  }

  class FakeChild extends EventEmitter {
    constructor(pid, executable, args, options) {
      super();
      Object.assign(this, { pid, executable, args, options, killed: false, exited: false, port: null });
      this.stdout = new EventEmitter();
      this.stderr = new EventEmitter();
      this.stdin = Object.assign(new EventEmitter(), {
        written: [],
        write(text, encoding, callback) { this.written.push(text); callback?.(); return true; },
      });
    }
    say(event) {
      if (event.event === 'listening') { this.port = event.port; h.answering.add(event.port); }
      this.stdout.emit('data', Buffer.from(`${protocol.CLIENT_EVENT_PREFIX}${JSON.stringify(event)}\r\n`, 'utf8'));
    }
    kill() {
      this.killed = true;
      if (h.stuck) return;
      // Like a real process, it answers on its port until it has actually gone.
      const exit = () => {
        if (this.port !== null) {
          h.answering.delete(this.port);
          if (h.portLingers) h.busy.add(this.port);
        }
        this.exited = true;
        this.emit('exit', 1, null);
      };
      if (h.exitAfterMs) timers.setTimeout(exit, h.exitAfterMs);
      else setImmediate(exit);
    }
  }

  const modules = {
    electron: { app: h.app, BrowserWindow: FakeWindow, ipcMain: h.ipc, shell: { openPath: async () => '' } },
    'node:child_process': {
      spawn(executable, args, options) {
        h.nextPid += 1;
        const child = new FakeChild(h.nextPid, executable, args, options);
        (executable === config.voice?.executable ? h.voices : h.backends).push(child);
        h.byPid.set(child.pid, child);
        return child;
      },
    },
    'node:fs': {
      existsSync: (file) => !String(file).endsWith('launcher-pids.json'),
      readFileSync: () => '{}', rmSync() {}, writeFileSync() {},
    },
    'node:path': path.win32,
    'node:stream': {},
    'node:string_decoder': { StringDecoder },
    '@electron-toolkit/utils': { is: { dev: false } },
    './launch-config': { LaunchConfigError: class extends Error {}, readLaunchConfig: () => config },
    './log-files': {
      ClientLogs: class {
        constructor(dir) { this.dir = dir; }
        write(source, line) { h.logLines.push(`${source}: ${line}`); }
        tail() { return []; }
        clearTail() {}
        close() { return Promise.resolve(); }
      },
      pruneLogs: () => [],
    },
    './protocol': protocol,
    '../renderer-settings-path': compile('src/main/renderer-settings-path.ts', { 'node:path': path.win32 }, { process: { env } }),
    './ports': {
      LOCAL_HOST: '127.0.0.1',
      backendProbeUrl: (port) => `backend:${port}`,
      voiceProbeUrl: (port) => `voice:${port}`,
      voiceApiUrl: (port) => `http://127.0.0.1:${port}`,
      httpGet: async (url) => url,
      isPortFree: async (port) => !h.busy.has(port) && !h.answering.has(port),
      isRinneBackendResponse: (response) => typeof response === 'string' && response.startsWith('backend:')
        && h.answering.has(Number(response.slice('backend:'.length))),
      isVoiceReadyResponse: (response) => typeof response === 'string' && response.startsWith('voice:')
        && h.voices.some((child) => !child.exited),
      pickFreePort: async () => h.freePort,
    },
    // The Microsoft C++ runtime files are copied beside python.exe; here only the call is recorded.
    './runtime-libs': {
      ensureRuntimeLibraries: (bundle, executables) => {
        h.runtimeCalls.push({ bundle, executables: [...executables], spawned: h.backends.length + h.voices.length });
        return { copied: [], problems: runtimeProblems };
      },
    },
    './process-tree': {
      snapshotProcesses: () => [],
      planShutdownKills: (snapshot, roots) => { h.plans.push(plain(roots)); return roots.map((root) => root.pid); },
      killProcesses: (pids) => { h.kills.push([...pids]); for (const pid of pids) h.byPid.get(pid)?.kill(); },
      killProcessTree: (pid) => { h.treeKills.push(pid); h.byPid.get(pid)?.kill(); },
    },
  };
  const mod = compile('src/main/launcher/launcher.ts', modules, {
    Date: timers.Date, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout,
    // No real environment reaches the fake processes.
    process: { env, platform: 'win32' },
    __dirname: 'C:\\fake\\out\\main',
  });
  h.launcher = new mod.RinneLauncher({
    configPath: config.path,
    userDataDir: 'C:\\fake\\userData',
    ...(runtimeLibraries ? { runtimeLibraries } : {}),
    openMainWindow: () => { h.mainOpens += 1; h.main = new FakeWindow({ main: true }); return h.main; },
  });
  mod.registerLauncherIpc(() => h.launcher);
  h.launcherWindows = () => h.windows.filter((window) => window !== h.main && !window.isDestroyed());
  h.launcher.start();
  return h;
}

/** Starts the fake backend, waits until Rinne is online and the waking window has closed. */
async function online(h) {
  await until(h, () => h.backends.length === 1, 'the first backend');
  h.backends[0].say({ event: 'listening', port: BACKEND_PORT });
  await until(h, () => h.launcher.getState().phase === 'ready', 'Rinne online');
  await until(h, () => h.launcherWindows().length === 0, 'the waking window to close');
  while (h.timers.fireNext()) await tick();
  assert.equal(h.mainOpens, 1);
  assert.equal(h.app.quits, 0);
}

test('restart: only the backend restarts; the voice and memory workers keep running, the page reloads once', async () => {
  const h = harness({ voice: true });
  await online(h);
  assert.equal(h.launcher.getInfo().canRestart, true);
  const old = h.backends[0];
  const windowsBefore = h.windows.length;
  // A slow goodbye: longer than the wait for the port, shorter than the restart's limit.
  h.exitAfterMs = 6000;

  assert.deepEqual(plain(h.launcher.restartBackend()), { ok: true });
  assert.deepEqual(plain(h.launcher.restartBackend()), { ok: false, error: 'busy' }, 'a second press waits');
  const restarting = h.launcher.getState();
  assert.equal(restarting.phase, 'starting');
  assert.equal(restarting.backend, 'pending');
  assert.equal(restarting.voice, 'ready');
  assert.equal(h.launcher.getInfo().canRestart, false);
  assert.equal(h.launcher.getBackendUrls(), null, 'a page that loads now waits for the new backend');
  assert.ok(h.logLines.includes('client: restart requested from the main window'));

  await until(h, () => h.backends.length === 2, 'the new backend');
  assert.equal(old.exited, true);
  assert.deepEqual(h.plans, [[{ pid: old.pid, keepMemoryWorkers: true }]], 'memory workers are kept');
  assert.deepEqual(h.treeKills, [], 'the voice is not touched');
  assert.equal(h.voices.length, 1);
  assert.equal(h.voices[0].killed, false);
  const fresh = h.backends[1];
  assert.equal(fresh.options.env.RINNE_SERVER_PORT, String(BACKEND_PORT));
  assert.equal(fresh.options.env.RINNE_TTS_API_URL, `http://127.0.0.1:${VOICE_PORT}`);
  assert.equal(fresh.options.env.RINNE_CLIENT_LAUNCH, '1');
  assert.equal(h.main.webContents.reloads, 0, 'no reload before the backend is back');

  fresh.say({ event: 'listening', port: BACKEND_PORT });
  await until(h, () => h.launcher.getState().phase === 'ready', 'Rinne back online');
  while (h.timers.fireNext()) await tick();
  assert.equal(h.main.webContents.reloads, 1);
  assert.equal(h.mainOpens, 1, 'the same main window, reloaded');
  assert.equal(h.windows.length, windowsBefore, 'no waking window for a plain restart');
  assert.equal(h.app.quits, 0);
  assert.equal(h.launcher.getInfo().canRestart, true);
  assert.deepEqual(plain(h.launcher.getBackendUrls()), {
    wsUrl: `ws://127.0.0.1:${BACKEND_PORT}/client-ws`, baseUrl: `http://127.0.0.1:${BACKEND_PORT}`,
  });
});

test('restart: refused before Rinne is online, for a backend this client did not start, and after closing', async () => {
  const starting = harness();
  await until(starting, () => starting.backends.length === 1, 'the backend');
  assert.deepEqual(plain(starting.launcher.restartBackend()), { ok: false, error: 'not_ready' });
  assert.equal(starting.launcher.getInfo().canRestart, false);

  const attached = harness({ busy: [BACKEND_PORT], answering: [BACKEND_PORT] });
  await until(attached, () => attached.launcher.getState().phase === 'ready', 'online with an existing backend');
  assert.equal(attached.launcher.getState().backend, 'attached');
  assert.equal(attached.backends.length, 0);
  assert.equal(attached.launcher.getInfo().canRestart, false);
  assert.deepEqual(plain(attached.launcher.restartBackend()), { ok: false, error: 'not_ready' });
  assert.deepEqual(attached.plans, []);

  const closed = harness();
  await online(closed);
  closed.launcher.shutdownSync();
  assert.equal(closed.launcher.getInfo().canRestart, false);
  assert.deepEqual(plain(closed.launcher.restartBackend()), { ok: false, error: 'not_ready' });
});

test('restart: only the main window may ask, and info says whether it can', async () => {
  const h = harness();
  await online(h);
  const restart = h.ipc.handlers.get('rinne-launcher:restart');
  const info = h.ipc.handlers.get('rinne-launcher:info');
  assert.equal(plain(await info({ sender: h.main.webContents })).canRestart, true);
  const wakingWindow = h.windows.find((window) => window !== h.main);
  assert.equal(h.launcher.isMainSender(wakingWindow.webContents), false);
  assert.equal(h.launcher.isMainSender({}), false);
  assert.deepEqual(plain(await restart({ sender: wakingWindow.webContents })), { ok: false, error: 'inactive' });
  assert.deepEqual(plain(await restart({ sender: {} })), { ok: false, error: 'inactive' });
  assert.equal(h.backends[0].killed, false);
  assert.equal(h.launcher.isMainSender(h.main.webContents), true);
  assert.deepEqual(plain(await restart({ sender: h.main.webContents })), { ok: true });
  assert.equal(plain(await info({ sender: h.main.webContents })).canRestart, false);
});

test('restart: an old backend that does not close shows restartStuck in the waking window', async () => {
  const h = harness();
  await online(h);
  h.stuck = true;
  assert.deepEqual(plain(h.launcher.restartBackend()), { ok: true });
  await until(h, () => h.launcher.getState().phase === 'error', 'the error');
  const { error, backend } = h.launcher.getState();
  assert.equal(error.code, 'restartStuck');
  assert.deepEqual(plain(error.params), { seconds: 20 });
  assert.equal(backend, 'failed');
  assert.equal(h.backends.length, 1, 'nothing new starts next to the old backend');
  await until(h, () => h.launcherWindows().some((window) => window.isVisible()), 'the waking window');
  assert.equal(h.launcher.focusWindow(), true);
  assert.equal(h.app.quits, 0);
  for (const language of ['zh', 'en']) {
    const text = JSON.parse(fs.readFileSync(`src/renderer/src/locales/${language}/translation.json`, 'utf8'));
    assert.match(text.launcher.errors.restartStuck, /\{\{seconds\}\}/, language);
  }

  // 「重试」 finds the old backend still answering and uses it, as at a normal start;
  // that backend is not one a restart can stop cleanly, so the button stays away.
  await h.launcher.retry();
  await until(h, () => h.launcher.getState().phase === 'ready', 'online again');
  assert.equal(h.launcher.getState().backend, 'attached');
  assert.equal(h.backends.length, 1);
  assert.equal(h.main.webContents.reloads, 1);
  assert.equal(h.launcher.getInfo().canRestart, false);
  assert.deepEqual(plain(h.launcher.restartBackend()), { ok: false, error: 'not_ready' });
});

test('restart: when the old port stays taken, the new backend takes a free one and the page follows it', async () => {
  const h = harness({ freePort: 18400 });
  await online(h);
  h.portLingers = true;
  h.launcher.restartBackend();
  await until(h, () => h.backends.length === 2, 'the new backend');
  const fresh = h.backends[1];
  assert.equal(fresh.options.env.RINNE_SERVER_PORT, '18400');
  fresh.say({ event: 'listening', port: 18400 });
  await until(h, () => h.launcher.getState().phase === 'ready', 'Rinne back online');
  assert.equal(h.main.webContents.reloads, 1);
  assert.equal(h.launcher.getBackendUrls().wsUrl, 'ws://127.0.0.1:18400/client-ws');
});

test('restart: a diary check on the way opens the waking window, which can be brought back', async () => {
  const h = harness();
  await online(h);
  h.launcher.restartBackend();
  await until(h, () => h.backends.length === 2, 'the new backend');
  assert.equal(h.launcher.focusWindow(), false, 'nothing to check yet: the main window comes forward');
  const fresh = h.backends[1];
  fresh.say({ event: 'diary_review', memory_day: '2026-11-11', text: '测试用的编的日记。', characters: 9 });
  await until(h, () => h.launcherWindows().some((window) => window.isVisible()), 'the diary window');
  assert.equal(h.launcher.getState().phase, 'diary');
  const first = h.launcherWindows()[0];
  first.close();
  assert.equal(h.app.quits, 0, 'closing it does not quit while the main window is open');
  assert.equal(h.launcher.focusWindow(), true);
  await until(h, () => h.launcherWindows().some((window) => window !== first && window.isVisible()), 'the diary window again');

  const approval = h.launcher.approveDiary('2026-11-11', '测试用的编的日记。');
  assert.match(fresh.stdin.written.at(-1), /diary_approve/);
  fresh.say({ event: 'diary_approved', memory_day: '2026-11-11' });
  assert.deepEqual(plain(await approval), { ok: true });
  fresh.say({ event: 'listening', port: BACKEND_PORT });
  await until(h, () => h.launcher.getState().phase === 'ready', 'Rinne back online');
  await until(h, () => h.launcherWindows().length === 0, 'the diary window to close');
  assert.equal(h.main.webContents.reloads, 1);
});

test('restart: closing the client while it waits for the old backend starts nothing new', async () => {
  const h = harness();
  await online(h);
  h.stuck = true;
  h.launcher.restartBackend();
  for (let i = 0; i < 5; i += 1) { await tick(); h.timers.fireNext(); }
  h.launcher.shutdownSync();
  for (let i = 0; i < 20; i += 1) { await tick(); h.timers.fireNext(); }
  assert.equal(h.backends.length, 1);
  assert.notEqual(h.launcher.getState().phase, 'error');
});

test('backend starts with the same settings path the client reads, resolved at spawn time', async () => {
  const env = {};
  const backendEnv = { RINNE_RENDERER_SETTINGS_PATH: 'C:\\fake\\ignored.json' };
  const h = harness({ env, backendEnv, voice: true });
  await online(h);
  assert.equal(h.backends[0].options.env.RINNE_RENDERER_SETTINGS_PATH, 'C:\\fake\\userData\\rinne-legacy-renderer.json');
  assert.equal(h.voices[0].options.env.RINNE_RENDERER_SETTINGS_PATH, undefined);

  env.RINNE_RENDERER_SETTINGS_PATH = '  C:\\fixture\\renderer.json  ';
  const alias = harness({ env, backendEnv });
  await until(alias, () => alias.backends.length === 1, 'backend with renderer override');
  assert.equal(alias.backends[0].options.env.RINNE_RENDERER_SETTINGS_PATH, 'C:\\fixture\\renderer.json');

  env.RINNE_LEGACY_SETTINGS_PATH = '  C:\\fixture\\legacy.json  ';
  const legacy = harness({ env, backendEnv });
  await until(legacy, () => legacy.backends.length === 1, 'backend with legacy override');
  assert.equal(legacy.backends[0].options.env.RINNE_RENDERER_SETTINGS_PATH, 'C:\\fixture\\legacy.json');
});

test('a setting written wrong is named on screen, even when the exit is noticed first', async () => {
  const section = 'character_config.diary_generation';
  for (const exitFirst of [false, true]) {
    const h = harness();
    await until(h, () => h.backends.length === 1, 'the backend');
    const child = h.backends[0];
    const say = () => child.say({ event: 'fatal', reason: 'config_invalid', piece: section });
    if (!exitFirst) say();
    child.exited = true;
    child.emit('exit', 1, null);
    if (exitFirst) say();
    while (h.timers.fireNext()) await tick();
    const { phase, error } = plain(h.launcher.getState());
    assert.deepEqual([phase, error.code, error.params], ['error', 'configInvalid', { section }], `exit first: ${exitFirst}`);
  }
  for (const language of ['zh', 'en']) {
    const words = JSON.parse(fs.readFileSync(`src/renderer/src/locales/${language}/translation.json`, 'utf8')).launcher;
    assert.ok(words.errors.configInvalid.includes('{{section}}'), language);
    assert.ok(words.errors.configInvalid.includes(words.retry), `${language} names the button`);
  }
});

test('a file that cannot be read names the line, even when the exit is noticed first', async () => {
  for (const exitFirst of [false, true]) {
    const h = harness();
    await until(h, () => h.backends.length === 1, 'the backend');
    const child = h.backends[0];
    const say = () => child.say({ event: 'fatal', reason: 'config_syntax', piece: '470' });
    if (!exitFirst) say();
    child.exited = true;
    child.emit('exit', 1, null);
    if (exitFirst) say();
    while (h.timers.fireNext()) await tick();
    const { phase, error } = plain(h.launcher.getState());
    assert.deepEqual([phase, error.code, error.params], ['error', 'configSyntax', { line: '470' }], `exit first: ${exitFirst}`);
  }
  for (const language of ['zh', 'en']) {
    const words = JSON.parse(fs.readFileSync(`src/renderer/src/locales/${language}/translation.json`, 'utf8')).launcher;
    assert.ok(words.errors.configSyntax.includes('{{line}}'), language);
    assert.ok(words.errors.configSyntax.includes(words.retry), `${language} names the button`);
  }
});

test('a file that cannot be read says so even when no line can be named', async () => {
  const h = harness();
  await until(h, () => h.backends.length === 1, 'the backend');
  const child = h.backends[0];
  child.say({ event: 'fatal', reason: 'config_syntax', piece: '' });
  child.exited = true;
  child.emit('exit', 1, null);
  while (h.timers.fireNext()) await tick();
  const { phase, error } = plain(h.launcher.getState());
  assert.deepEqual([phase, error.code, error.params], ['error', 'configSyntaxNoLine', {}]);
  for (const language of ['zh', 'en']) {
    const words = JSON.parse(fs.readFileSync(`src/renderer/src/locales/${language}/translation.json`, 'utf8')).launcher;
    assert.ok(!words.errors.configSyntaxNoLine.includes('{{'), language);
    assert.ok(words.errors.configSyntaxNoLine.includes(words.retry), `${language} names the button`);
  }
});

test('any other reason to give up is reported as the backend having quit', async () => {
  const h = harness();
  await until(h, () => h.backends.length === 1, 'the backend');
  h.backends[0].say({ event: 'fatal', reason: 'something_else', piece: 'x' });
  assert.equal(h.launcher.getState().error.code, 'backendExited');
});

// ---- MON-293: a Microsoft C++ runtime that is too old, and a part that could not start --------------------------

const PARTS = [
  ['asr', 'asr'], ['tts', 'tts'], ['vad', 'vad'], ['live2d', 'live2d'], ['mcp', 'mcp'], ['agent', 'agent'], ['recall', 'recall'],
  ['translate', 'translate'], ['something_new', 'unknown'], ['', 'unknown'],
];

for (const exitFirst of [false, true]) {
  test(`a runtime too old to load a part is named with the part, whichever of the news and the exit is noticed first (exit first: ${exitFirst})`, async () => {
    for (const [piece, part] of PARTS) {
      const h = harness();
      await until(h, () => h.backends.length === 1, 'the backend');
      const child = h.backends[0];
      const say = () => child.say({ event: 'fatal', reason: 'runtime_dll_failed', piece });
      if (!exitFirst) say();
      child.exited = true;
      child.emit('exit', 1, null);
      if (exitFirst) say();
      while (h.timers.fireNext()) await tick();
      const { phase, error } = plain(h.launcher.getState());
      assert.deepEqual([phase, error.service, error.code, error.params], ['error', 'backend', 'runtimeDllFailed', { part }], piece);
      assert.ok(h.logLines.some((line) => line.includes('runtime_dll_failed')), 'what the backend said is in the log as it was');
    }
  });
}

test('a part that could not start says which part and where the log is', async () => {
  for (const [piece, part] of PARTS) {
    const h = harness();
    await until(h, () => h.backends.length === 1, 'the backend');
    const child = h.backends[0];
    child.say({ event: 'fatal', reason: 'context_init_failed', piece });
    child.exited = true;
    child.emit('exit', 1, null);
    while (h.timers.fireNext()) await tick();
    const { phase, error } = plain(h.launcher.getState());
    assert.deepEqual([phase, error.code, error.params], ['error', 'contextInitFailed', { part, logs: 'C:\\fake\\logs' }], piece);
    assert.ok(h.logLines.some((line) => line.includes('context_init_failed')));
  }
});

test('the runtime files are put beside python.exe before the program starts, and a copy that fails does not stop the start', async () => {
  const none = harness({ voice: true });
  await until(none, () => none.backends.length === 1, 'the backend without the option');
  assert.equal(none.runtimeCalls.length, 0, 'nothing is copied when the client has no files to copy');

  const problem = { file: 'msvcp140.dll', folder: 'C:\\fake\\backend', reason: 'denied' };
  const h = harness({ voice: true, runtimeLibraries: 'C:\\fake\\resources\\vc-runtime', runtimeProblems: [problem] });
  await until(h, () => h.backends.length === 1, 'the backend despite a file that could not be placed');
  assert.deepEqual(plain(h.runtimeCalls.map(({ bundle, executables, spawned }) => ({ bundle, executables, spawned }))), [
    { bundle: 'C:\\fake\\resources\\vc-runtime', executables: ['C:\\fake\\voice\\runtime.exe'], spawned: 0 },
    { bundle: 'C:\\fake\\resources\\vc-runtime', executables: ['C:\\fake\\backend\\python.exe'], spawned: h.runtimeCalls[1].spawned },
  ]);
  assert.ok(h.runtimeCalls[1].spawned <= 1, 'the backend is started after its files were placed, not before');
  assert.equal(h.launcher.getState().phase, 'starting', 'a failed copy alone is not an error');
  // Only when the backend then reports the old runtime does the message mention the file.
  h.backends[0].say({ event: 'fatal', reason: 'runtime_dll_failed', piece: 'asr' });
  const { code, params } = plain(h.launcher.getState().error);
  assert.deepEqual([code, params], ['runtimeDllCopyFailed', { part: 'asr', file: 'msvcp140.dll' }]);
});

test('the sentences for the new failures are in both languages, with the address of the runtime installer', () => {
  for (const language of ['zh', 'en']) {
    const words = JSON.parse(fs.readFileSync(`src/renderer/src/locales/${language}/translation.json`, 'utf8')).launcher;
    for (const code of ['runtimeDllFailed', 'runtimeDllCopyFailed']) {
      assert.ok(words.errors[code].includes('https://aka.ms/vc14/vc_redist.x64.exe'), `${language} ${code}`);
      assert.ok(words.errors[code].includes('{{part}}'), `${language} ${code}`);
    }
    assert.ok(words.errors.runtimeDllCopyFailed.includes('{{file}}'));
    assert.ok(words.errors.contextInitFailed.includes('{{part}}') && words.errors.contextInitFailed.includes('{{logs}}'), language);
    for (const part of ['asr', 'tts', 'vad', 'live2d', 'mcp', 'agent', 'recall', 'translate', 'unknown']) assert.ok(typeof words.parts[part] === 'string' && words.parts[part], `${language} part ${part}`);
  }
  const zh = JSON.parse(fs.readFileSync('src/renderer/src/locales/zh/translation.json', 'utf8')).launcher.errors;
  assert.equal(zh.runtimeDllFailed, '凛祢的{{part}}加载不了：电脑上的微软运行库太旧。装一下 https://aka.ms/vc14/vc_redist.x64.exe 再重新打开凛祢。');
});

test('no start failure shows an exit code, a raw error text or a name only the makers know', () => {
  for (const language of ['zh', 'en']) {
    const words = JSON.parse(fs.readFileSync(`src/renderer/src/locales/${language}/translation.json`, 'utf8')).launcher;
    for (const [code, text] of Object.entries(words.errors)) {
      assert.ok(!/\{\{(code|detail)\}\}/.test(text), `${language} ${code}: the exit code and the original text go to the log`);
      assert.ok(!/退出码|exit code|Claude|MON-\d|ticket/i.test(text), `${language} ${code}: ${text}`);
    }
    assert.ok(!/\{\{code\}\}/.test(words.diaryErrors.other), language);
  }
});

test('a program that quits on its own says where the log is, and the exit code goes to the log', async () => {
  const h = harness();
  await until(h, () => h.backends.length === 1, 'the backend');
  h.backends[0].exited = true;
  h.backends[0].emit('exit', 3221225781, null);
  while (h.timers.fireNext()) await tick();
  const { code, params } = plain(h.launcher.getState().error);
  assert.deepEqual([code, params], ['backendExited', { code: 3221225781, logs: 'C:\\fake\\logs' }]);
  assert.ok(h.logLines.some((line) => /backend exited \(code 3221225781\)/.test(line)), 'the code is in the log');
  assert.ok(h.logLines.some((line) => /start failed: backendExited/.test(line) && line.includes('3221225781')), 'and in the line that records the failure');
});
