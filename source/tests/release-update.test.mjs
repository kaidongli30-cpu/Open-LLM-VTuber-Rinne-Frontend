import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn as nodeSpawn } from 'node:child_process';
import crypto from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import vm from 'node:vm';
import ts from 'typescript';

// The update check runs here with doubles for Electron, the network, the clock and the installer process.
// Files go to a temporary folder. The real downloader, manifest and transport modules are the ones tested.
function compile(file, modules = {}, globals = {}) {
  const module = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, {
    module, exports: module.exports, URL, AbortController, AbortSignal, Buffer,
    setTimeout, clearTimeout, setInterval, clearInterval,
    process: { env: {}, platform: 'win32' },
    require: (name) => {
      assert.ok(Object.hasOwn(modules, name), `Unexpected dependency: ${name}`);
      return modules[name];
    },
    ...globals,
  }, { filename: file });
  return module.exports;
}

const plain = (value) => JSON.parse(JSON.stringify(value));
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const tick = () => new Promise((resolve) => { setImmediate(resolve); });

const manifest = compile('src/main/first-run/manifest.ts');
const testOptions = compile('src/main/first-run/test-options.ts', { 'node:path': path });
const downloader = compile('src/main/first-run/downloader.ts', {
  'node:crypto': crypto, 'node:fs': fs, 'node:fs/promises': fsp, 'node:path': path,
});

const helperModule = compile('src/main/release-update-helper.ts', { 'node:fs/promises': fsp, 'node:path': path });

function loadUpdate(transport = { createRequestFile() { throw new Error('unexpected real transport'); } }) {
  return compile('src/main/release-update.ts', {
    electron: {
      app: {
        isPackaged: true, getVersion: () => '3.0.0', getLocale: () => 'zh-CN',
        getPreferredSystemLanguages: () => ['zh-CN'], getPath: () => 'C:\\Rinne\\user-data',
        quit() { throw new Error('unexpected quit'); },
      },
      dialog: { showMessageBox() { throw new Error('unexpected dialog'); } },
      shell: { openExternal() { throw new Error('unexpected openExternal'); } },
    },
    'node:child_process': { spawn() { throw new Error('unexpected spawn'); } },
    'node:fs': fs, 'node:fs/promises': fsp, 'node:path': path,
    './first-run/downloader': downloader,
    './first-run/manifest': manifest,
    './first-run/storage': { loadState() { return null; } },
    './first-run/test-options': testOptions,
    './first-run/transport': transport,
    './release-update-helper': helperModule,
    './smart-app-control': { readSmartAppControlState: async () => 0 },
    './ui-copy': { uiCopy: Object.fromEntries(['zh', 'en', 'ja'].map((language) => [language,
      JSON.parse(fs.readFileSync(`src/renderer/src/locales/${language}/translation.json`, 'utf8'))])) },
    '../shared/ui-language': compile('src/shared/ui-language.ts'),
  }, { process: { env: {}, platform: 'win32', resourcesPath: 'C:\\Rinne\\resources', execPath: 'C:\\Rinne\\app.exe', pid: 1, argv: [] } });
}

const update = loadUpdate();

const REAL_MANIFEST = path.resolve('resources/rinne-runtime-manifest.json');
// The options are read as on Windows, which only takes a Windows path. The path is checked, never opened.
const TEST_RUNTIME_MANIFEST = process.platform === 'win32' ? REAL_MANIFEST : 'C:\\Rinne\\rinne-runtime-manifest.json';
/** The shipped manifest with only its GitHub notice address left. Most tests are about the update flow, not about which host answers. */
function githubOnlyManifest(folder) {
  const data = JSON.parse(fs.readFileSync(REAL_MANIFEST, 'utf8'));
  data.update_feed.sources = data.update_feed.sources.map((source) => (source.host === 'github' ? source : { ...source, url: null }));
  const file = path.join(folder, 'manifest-github-only.json');
  fs.writeFileSync(file, JSON.stringify(data));
  return file;
}
const FEED_URL = 'https://raw.githubusercontent.com/kaidongli30-cpu/Open-LLM-VTuber-Rinne-Frontend/main/rinne-update.json';
const MODELSCOPE_FEED_URL = 'https://www.modelscope.cn/models/example/resolve/master/rinne-update.json';
const PAGE = 'https://github.com/kaidongli30-cpu/Open-LLM-VTuber-Rinne-Frontend/releases/tag/rinne-desktop-v3.0.1-20270101';
const GITHUB_INSTALLER = 'https://github.com/kaidongli30-cpu/Open-LLM-VTuber-Rinne-Frontend/releases/download/rinne-desktop-v3.0.1-20270101/open-llm-vtuber-3.0.1-setup.exe';
const MODELSCOPE_INSTALLER = 'https://www.modelscope.cn/models/example/resolve/master/open-llm-vtuber-3.0.1-setup.exe';
const INSTALLER_NAME = 'open-llm-vtuber-3.0.1-setup.exe';
const INSTALLER = (() => {
  const bytes = Buffer.from('rinne installer bytes\n'.repeat(300));
  return { bytes, size: bytes.length, sha256: sha256(bytes) };
})();
const TEST_FEED_URL = 'http://127.0.0.1:23454/rinne-update.json?token=abc123';
const TEST_INSTALLER_URL = 'http://127.0.0.1:23454/open-llm-vtuber-3.0.1-setup.exe?download=987';

function goodFeed(version = '3.0.1') {
  return {
    schema_version: 1,
    version,
    release_page: PAGE,
    installer: {
      name: `open-llm-vtuber-${version}-setup.exe`,
      size: INSTALLER.size,
      sha256: INSTALLER.sha256,
      sources: [
        { host: 'modelscope', url: MODELSCOPE_INSTALLER },
        { host: 'github', url: GITHUB_INSTALLER },
      ],
    },
    notes: { zh: '修了几个小问题。', en: 'Fixed a few small things.' },
  };
}

function response(status, body, headers = {}) {
  const bytes = Buffer.isBuffer(body) ? body : Buffer.from(body ?? '');
  return Object.assign(Readable.from([bytes]), { statusCode: status, headers });
}

function serveBytes(bytes, headers = {}) {
  const range = /^bytes=(\d+)-$/u.exec(headers.Range ?? '');
  if (!range) return response(200, bytes);
  const offset = Number(range[1]);
  return response(206, bytes.subarray(offset), { 'content-range': `bytes ${offset}-${bytes.length - 1}/${bytes.length}` });
}

/** Feed addresses answer with `feed`; installer addresses serve `bytes`; everything else is a 404. */
function routeFor({ feed = goodFeed(), feedUrls = [FEED_URL, MODELSCOPE_FEED_URL, TEST_FEED_URL], bytes = INSTALLER.bytes,
  installerUrls = [GITHUB_INSTALLER, MODELSCOPE_INSTALLER, TEST_INSTALLER_URL] } = {}) {
  return (url, headers) => {
    if (feedUrls.includes(url)) return response(200, JSON.stringify(feed));
    if (installerUrls.includes(url)) return serveBytes(bytes, headers);
    return response(404, '');
  };
}

async function world(t, {
  version = '3.0.0', languages = ['zh-CN'], env = {}, manifestPath = null, route = routeFor(), answers = [],
  isBusy = () => false, installRoot = 'auto', platform = 'win32', packaged = true, spawnFails = false, helperMode = 'ok',
  helperLimits = { exitMs: 300, proofMs: 600, pollMs: 10 },
  argv = ['electron.exe', '--remote-debugging-port=23455'], createRequest = null, feedTimeoutMs = 10_000, updateModule = update, readSmartAppControl = undefined,
} = {}) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'rinne-update-'));
  t.after(() => fsp.rm(root, { recursive: true, force: true }));
  if (manifestPath === null) {
    const folder = await fsp.mkdtemp(path.join(os.tmpdir(), 'rinne-manifest-'));
    t.after(() => fsp.rm(folder, { recursive: true, force: true }));
    manifestPath = githubOnlyManifest(folder);
  }
  const w = {
    root, updates: path.join(root, 'updates'), requests: [], transport: [], dialogs: [], opened: [], spawns: [],
    timers: [], tooltips: [], quits: 0, signals: [], answers: [...answers],
  };
  w.execPath = path.join(root, 'Rinne 凛祢 (x)', 'open-llm-vtuber-electron.exe');
  const send = (url, headers, signal) => {
    w.requests.push({ url, headers: { ...headers } });
    w.signals.push(signal);
    return Promise.resolve().then(() => route(url, headers, signal, w));
  };
  const deps = {
    platform, isPackaged: packaged, version, languages, userDataDir: path.join(root, 'user-data'), manifestPath,
    execPath: w.execPath, pid: 4242, argv, env: { KEEP_ME: 'yes', ...env }, systemRoot: 'C:\\Windows', feedTimeoutMs,
    now: () => new Date('2026-12-09T05:00:00.000Z'),
    schedule: (fn, ms) => {
      const entry = { fn, ms, cancelled: false, fired: false };
      w.timers.push(entry);
      return () => { entry.cancelled = true; };
    },
    installRoot: () => (typeof installRoot === 'function' ? installRoot(root) : installRoot === 'auto' ? root : installRoot),
    helperLimits,
    readSmartAppControl,
    createRequest: (options) => { w.transport.push(plain(options)); return createRequest ? createRequest(options) : send; },
    download: downloader.downloadFile,
    downloadRetryWaitMs: 10,
    fileMatches: downloader.fileMatches,
    showMessage: async (options) => {
      w.dialogs.push(options);
      if (w.answers.length === 0) assert.fail(`unexpected dialog: ${options.title}`);
      return w.answers.shift();
    },
    openExternal: async (url) => { w.opened.push(url); },
    // The launcher double. Like the real one it exits with 0 at once, and the helper it stands for writes its two
    // proof lines to update.log. helperMode picks how it goes wrong: no-lines (the script never ran), first-line-only
    // (it ran but cannot see the client), exit-1 (the launcher failed), no-exit (the launcher never finishes).
    spawn: (command, args, options) => {
      const child = new EventEmitter();
      child.unref = () => { child.unrefCalled = true; };
      w.spawns.push({ command, args: [...args], options: { ...options, env: { ...options.env } }, child });
      setImmediate(() => {
        if (spawnFails) { child.emit('error', new Error('spawn failed')); return; }
        const say = (text) => fs.appendFileSync(options.env.RINNE_UPDATE_LOG, `12:00:00,00 helper version=${options.env.RINNE_UPDATE_VERSION} ${text}\r\n`);
        if (['ok', 'no-exit', 'first-line-only'].includes(helperMode)) say('helper started, waiting for the client to exit');
        if (['ok', 'no-exit'].includes(helperMode)) say('the client is running, watching it');
        if (helperMode === 'exit-1') child.emit('exit', 1, null);
        else if (helperMode !== 'no-exit') child.emit('exit', 0, null);
      });
      return child;
    },
    quit: () => { w.quits += 1; },
  };
  w.start = () => {
    w.stop = updateModule.startReleaseChecks({ isBusy, setTrayTooltip: (text) => w.tooltips.push(text) }, deps);
    return w.stop;
  };
  w.pending = () => w.timers.filter((entry) => !entry.cancelled && !entry.fired);
  w.fire = async () => {
    const pending = w.pending();
    assert.equal(pending.length, 1, 'exactly one pending timer');
    pending[0].fired = true;
    await pending[0].fn();
  };
  w.log = () => (fs.existsSync(path.join(w.updates, 'update.log')) ? fs.readFileSync(path.join(w.updates, 'update.log'), 'utf8') : '');
  /** start() logs in the background; wait until a line shows up. */
  w.logged = async (pattern) => {
    assert.equal(await waitFor(() => pattern.test(w.log()), 4000), true, `log line did not appear: ${pattern}\n${w.log()}`);
  };
  w.titles = () => w.dialogs.map((dialog) => dialog.title);
  w.installerPath = path.join(w.updates, INSTALLER_NAME);
  return w;
}

// --------------------------------------------------------------------------------------------------- the notice

test('a complete notice is accepted; the checksum is lower-cased and notes keep their own language', () => {
  const feed = goodFeed();
  feed.installer.sha256 = INSTALLER.sha256.toUpperCase();
  feed.notes.zh = '  修好了\u0007几个\u0000问题\n  ';
  const parsed = plain(update.parseUpdateFeed(feed));
  assert.equal(parsed.version, '3.0.1');
  assert.equal(parsed.releasePage, PAGE);
  assert.equal(parsed.installer.sha256, INSTALLER.sha256);
  assert.equal(parsed.installer.name, INSTALLER_NAME);
  assert.deepEqual(parsed.installer.sources.map((source) => source.host), ['modelscope', 'github']);
  assert.deepEqual(parsed.notes, { zh: '修好了几个问题', en: 'Fixed a few small things.' });
  const bare = goodFeed();
  delete bare.notes;
  assert.deepEqual(plain(update.parseUpdateFeed(bare).notes), {});
  assert.equal(update.parseUpdateFeed(bare).installer.sources.length, 2);
  const allowedPages = ['https://github.com/kaidongli30-cpu/x', 'https://modelscope.cn/models/a', 'https://www.modelscope.cn/models/a'];
  allowedPages.forEach((page) => assert.equal(update.parseUpdateFeed({ ...goodFeed(), release_page: page }).releasePage, page));
});

test('every rule of the notice rejects, and the reason never repeats a value from the notice', () => {
  const change = (edit) => { const feed = goodFeed(); edit(feed); return feed; };
  const SECRET = 'secret-value-777';
  const rejected = [
    ['not an object', null, /update feed must be an object/],
    ['a list', [], /update feed must be an object/],
    ['schema 2', change((f) => { f.schema_version = 2; }), /schema_version must be 1/],
    ['schema as text', change((f) => { f.schema_version = '1'; }), /schema_version must be 1/],
    ['version with a v', change((f) => { f.version = 'v3.0.1'; }), /version must be x\.y\.z/],
    ['two-part version', change((f) => { f.version = '3.0'; }), /version must be x\.y\.z/],
    ['four-part version', change((f) => { f.version = '3.0.1.2'; }), /version must be x\.y\.z/],
    ['leading zero', change((f) => { f.version = '03.0.1'; }), /version must be x\.y\.z/],
    ['prerelease', change((f) => { f.version = '3.0.1-beta'; }), /version must be x\.y\.z/],
    ['name with a slash', change((f) => { f.installer.name = 'dir/open-llm-vtuber-3.0.1-setup.exe'; }), /installer\.name/],
    ['name with a backslash', change((f) => { f.installer.name = 'dir\\open-llm-vtuber-3.0.1-setup.exe'; }), /installer\.name/],
    ['name with a space', change((f) => { f.installer.name = 'open llm-3.0.1-setup.exe'; }), /installer\.name/],
    ['name with other characters', change((f) => { f.installer.name = '凛祢-3.0.1-setup.exe'; }), /installer\.name/],
    ['name for another version', change((f) => { f.installer.name = 'open-llm-vtuber-3.0.0-setup.exe'; }), /installer\.name/],
    ['name without the setup suffix', change((f) => { f.installer.name = 'open-llm-vtuber-3.0.1.exe'; }), /installer\.name/],
    ['empty name', change((f) => { f.installer.name = ''; }), /installer\.name/],
    ['size zero', change((f) => { f.installer.size = 0; }), /installer\.size/],
    ['negative size', change((f) => { f.installer.size = -5; }), /installer\.size/],
    ['fractional size', change((f) => { f.installer.size = 10.5; }), /installer\.size/],
    ['size as text', change((f) => { f.installer.size = '404122187'; }), /installer\.size/],
    ['checksum too short', change((f) => { f.installer.sha256 = INSTALLER.sha256.slice(1); }), /installer\.sha256/],
    ['checksum not hex', change((f) => { f.installer.sha256 = `${INSTALLER.sha256.slice(1)}g`; }), /installer\.sha256/],
    ['no installer', change((f) => { delete f.installer; }), /installer must be an object/],
    ['no sources', change((f) => { f.installer.sources = []; }), /installer\.sources/],
    ['too many sources', change((f) => { f.installer.sources = Array(9).fill(f.installer.sources[0]); }), /installer\.sources/],
    ['source is not an object', change((f) => { f.installer.sources = ['x']; }), /installer source must be an object/],
    ['source without a host label', change((f) => { delete f.installer.sources[0].host; }), /installer source host/],
    ['null address', change((f) => { f.installer.sources[0].url = null; }), /installer source url/],
    ['plain http', change((f) => { f.installer.sources[0].url = `http://github.com/a/b?k=${SECRET}`; }), /plain https/],
    ['unknown host', change((f) => { f.installer.sources[0].url = `https://downloads.example.com/a?k=${SECRET}`; }), /host is not allowed/],
    ['look-alike host', change((f) => { f.installer.sources[0].url = `https://github.com.example.com/a?k=${SECRET}`; }), /host is not allowed/],
    ['other github host', change((f) => { f.installer.sources[0].url = 'https://raw.githubusercontent.com/a/b'; }), /host is not allowed/],
    ['host with a port', change((f) => { f.installer.sources[0].url = 'https://github.com:8443/a'; }), /host is not allowed/],
    ['credentials', change((f) => { f.installer.sources[0].url = `https://user:${SECRET}@github.com/a`; }), /plain https/],
    ['fragment', change((f) => { f.installer.sources[0].url = 'https://github.com/a#frag'; }), /plain https/],
    ['whitespace', change((f) => { f.installer.sources[0].url = 'https://github.com/a b'; }), /plain address/],
    ['one bad source among good ones', change((f) => { f.installer.sources[1].url = 'ftp://github.com/a'; }), /installer source url/],
    ['page on another account', change((f) => { f.release_page = `https://github.com/someone-else/repo?k=${SECRET}`; }), /release_page/],
    ['page over http', change((f) => { f.release_page = 'http://github.com/kaidongli30-cpu/x'; }), /release_page/],
    ['page on a look-alike host', change((f) => { f.release_page = 'https://github.com.example.com/kaidongli30-cpu/'; }), /release_page/],
    ['no page', change((f) => { delete f.release_page; }), /release_page/],
    ['notes not an object', change((f) => { f.notes = 'text'; }), /notes must be an object/],
    ['note not text', change((f) => { f.notes.en = 5; }), /notes\.en must be text/],
    ['note too long', change((f) => { f.notes.zh = '字'.repeat(201); }), /notes\.zh is longer than 200/],
  ];
  for (const [name, feed, pattern] of rejected) {
    assert.throws(() => update.parseUpdateFeed(feed), pattern, name);
    try { update.parseUpdateFeed(feed); } catch (error) { assert.ok(!String(error.message).includes(SECRET), `${name} leaks a value`); }
  }
});

test('notes: up to 200 characters count as characters, and control characters are removed before counting', () => {
  const feed = goodFeed();
  feed.notes = { zh: '字'.repeat(200), en: `${'a'.repeat(200)}\u0001\u0002` };
  const parsed = update.parseUpdateFeed(feed);
  assert.equal([...parsed.notes.zh].length, 200);
  assert.equal(parsed.notes.en.length, 200);
  feed.notes = { zh: '😀'.repeat(200) };
  assert.equal([...update.parseUpdateFeed(feed).notes.zh].length, 200);
  feed.notes = { zh: '\n\t ', en: '' };
  assert.deepEqual(plain(update.parseUpdateFeed(feed).notes), {});
});

test('test mode: installer addresses follow the loopback test rule, the page rule stays', () => {
  const feed = goodFeed();
  feed.installer.sources = [{ host: 'test', url: TEST_INSTALLER_URL }];
  assert.equal(update.parseUpdateFeed(feed, true).installer.sources[0].url, TEST_INSTALLER_URL);
  assert.throws(() => update.parseUpdateFeed(feed, false), /plain https/);
  const real = goodFeed();
  assert.throws(() => update.parseUpdateFeed(real, true), /http:\/\/127\.0\.0\.1/);
  feed.installer.sources = [{ host: 'test', url: 'http://127.0.0.1:12393/x' }];
  assert.throws(() => update.parseUpdateFeed(feed, true), /allowed port/);
  feed.installer.sources = [{ host: 'test', url: TEST_INSTALLER_URL }];
  feed.release_page = 'http://127.0.0.1:23454/page';
  assert.throws(() => update.parseUpdateFeed(feed, true), /release_page/);
});

test('versions compare as numbers, not as text', () => {
  const compare = update.compareVersions;
  assert.ok(compare('3.0.1', '3.0.0') > 0);
  assert.ok(compare('3.0.0', '3.0.1') < 0);
  assert.equal(compare('3.0.0', '3.0.0'), 0);
  assert.ok(compare('3.0.10', '3.0.9') > 0);
  assert.ok(compare('3.1.0', '3.0.99') > 0);
  assert.ok(compare('10.0.0', '9.9.9') > 0);
  assert.ok(compare('3.0.0', '2.99.99') > 0);
  assert.equal(compare('3.0.0-beta', '3.0.0'), 0);
  assert.equal(compare('nonsense', '3.0.0'), null);
  assert.equal(compare('3.0.0', '3.0'), null);
  assert.deepEqual(plain(update.parseVersion('3.0.1')), [3, 0, 1]);
  assert.equal(update.parseVersion('3.0.1-beta'), null);
  assert.deepEqual(plain(update.parseVersion('3.0.1-beta', true)), [3, 0, 1]);
});

test('the dialogs say what the spec says in Chinese, and the English set carries the same facts', () => {
  const values = { version: '3.0.1', sizeMb: 385 };
  assert.deepEqual(plain(update.dialogText('found', 'zh', values)), {
    title: '凛祢有新版本',
    message: '3.0.1 版发布了。更新要先下载安装包（约 385 MB），装好后会自己重新打开，聊天、日记和记忆都不受影响。',
    buttons: ['稍后', '更新'],
  });
  assert.equal(update.dialogText('found', 'zh', { ...values, notes: '修了几个小问题。' }).message,
    '3.0.1 版发布了。修了几个小问题。更新要先下载安装包（约 385 MB），装好后会自己重新打开，聊天、日记和记忆都不受影响。',
    'Chinese notes end with their own full stop and are not followed by a space');
  assert.deepEqual(plain(update.dialogText('ready', 'zh', values)), {
    title: '新版本下载好了',
    message: '现在更新吗？凛祢会先退出，装好后自己重新打开，一般一两分钟。',
    buttons: ['稍后', '现在更新'],
  });
  assert.deepEqual(plain(update.dialogText('failed', 'zh', values)), {
    title: '更新没下载下来',
    message: '网络不通或代理没开，这次没下载完。已经下好的部分会留着，下次接着下；也可以打开下载页自己下载。',
    buttons: ['知道了', '打开下载页'],
  });
  assert.deepEqual(plain(update.dialogText('mismatch', 'zh', values)), {
    title: '这次更新没有安装',
    message: '下载的安装包和发布的不一致，已经丢掉了，没有安装。可以稍后再试，或者打开下载页自己下载。',
    buttons: ['知道了', '打开下载页'],
  });
  assert.deepEqual(plain(update.dialogText('notstarted', 'zh', values)), {
    title: '这次没能更新',
    message: '安装程序没能启动，这次没有更新，凛祢照常运行。下次会再提醒；也可以打开下载页自己下载安装。',
    buttons: ['知道了', '打开下载页'],
  });
  assert.deepEqual(plain(update.dialogText('notstarted', 'en', values)), {
    title: 'The update did not start',
    message: 'The installer could not be started, so nothing was updated and Rinne keeps running. You will be reminded next time, or you can open the download page and install it yourself.',
    buttons: ['OK', 'Open download page'],
  });
  const found = update.dialogText('found', 'en', { ...values, notes: 'Fixed a few small things.' });
  assert.match(found.message, /^Version 3\.0\.1 is out\. Fixed a few small things\. The update downloads an installer first \(about 385 MB\)/);
  assert.deepEqual(plain(found.buttons), ['Later', 'Update']);
  for (const kind of ['found', 'ready', 'failed', 'mismatch', 'notstarted']) {
    const text = update.dialogText(kind, 'en', values);
    assert.ok(text.title && text.message && text.buttons.length === 2, kind);
    assert.doesNotMatch(`${text.title}${text.message}${text.buttons.join('')}`, /[^\x20-\x7e]/u, kind);
  }
});

// -------------------------------------------------------------------------------------- the helper script

test('the helper script is plain ASCII with CRLF line ends, takes every path from RINNE_UPDATE_* and never uses --force-run', () => {
  const script = update.buildUpdateScript();
  assert.match(script, /^[\x20-\x7e\r\n]+$/u);
  assert.ok(!script.replace(/\r\n/gu, '').includes('\n'), 'no bare line feeds');
  assert.ok(!script.replace(/\r\n/gu, '').includes('\r'), 'no bare carriage returns');
  assert.ok(!/force-run/iu.test(script));
  assert.ok(!/\btimeout\b/iu.test(script), 'timeout fails without console input; ping is the sleep');
  assert.match(script, /^"%SystemRoot%\\System32\\ping\.exe" -n 2 127\.0\.0\.1 >nul$/mu);
  assert.match(script, /^"%SystemRoot%\\System32\\tasklist\.exe" \/FI "PID eq %RINNE_UPDATE_PID%" \/FO CSV \/NH 2>nul \| "%SystemRoot%\\System32\\find\.exe" """%RINNE_UPDATE_PID%""" >nul$/mu);
  for (const line of script.split('\r\n')) {
    // A tool looked up through PATH can be another program: a Git shell lists its own find.exe first.
    assert.doesNotMatch(line, /(^|[|&(\s])(tasklist|find|findstr|ping|taskkill|timeout|powershell|wmic)(\.exe)?(\s|$)/iu, line);
  }
  assert.match(script, /EnableDelayedExpansion/u);
  assert.match(script, /^start "" \/wait "!RINNE_UPDATE_INSTALLER!" \/S --updated \/D=!RINNE_UPDATE_APPDIR!$/mu);
  const lines = script.split('\r\n');
  const install = lines.findIndex((line) => line.startsWith('start "" /wait'));
  const reopen = lines.findIndex((line) => line.startsWith('start "" "!RINNE_UPDATE_EXE!"'));
  assert.ok(install > 0 && reopen > install, 'the client is reopened after the installer');
  assert.deepEqual(lines.slice(install + 1, reopen).filter((line) => /^(if|goto)\b/iu.test(line)), [],
    'nothing between the installer and the reopen can skip the reopen');
  assert.match(lines[reopen], /!RINNE_UPDATE_ARGS!$/u);
  // A missing installer is caught before `start`, which would wait on a message box nobody can see.
  const exists = lines.indexOf('if exist "!RINNE_UPDATE_INSTALLER!" goto run');
  assert.ok(exists > 0 && exists < install, 'the installer file is checked first');
  assert.equal(lines[exists + 2], 'goto reopen');
  assert.ok(lines.indexOf(':reopen') > install && lines.indexOf(':reopen') < reopen, 'the missing-installer branch still reopens the client');
  // The installer line ends with /D=<folder> and nothing after it.
  assert.equal(lines[install].endsWith('/D=!RINNE_UPDATE_APPDIR!'), true);
  // Only variable names, never a literal path, appear in the script.
  assert.doesNotMatch(script, /[A-Za-z]:\\/u);
  const names = new Set([...script.matchAll(/RINNE_UPDATE_[A-Z]+/gu)].map((match) => match[0]));
  assert.deepEqual([...names].sort(), ['RINNE_UPDATE_APPDIR', 'RINNE_UPDATE_ARGS', 'RINNE_UPDATE_CANCEL', 'RINNE_UPDATE_EXE',
    'RINNE_UPDATE_INSTALLER', 'RINNE_UPDATE_LOG', 'RINNE_UPDATE_PID', 'RINNE_UPDATE_VERSION']);
  assert.ok(!script.includes('RINNE_UPDATE_SCRIPT'), 'the script path is for the launcher only; the script itself never needs it');
});

test('the helper script: the two proof lines and the stand-down file are where the client needs them', () => {
  const lines = update.buildUpdateScript().split('\r\n');
  const stand = 'if exist "!RINNE_UPDATE_CANCEL!" goto cancelled';
  const index = (text) => lines.indexOf(text);
  // The first line is written before anything else can go wrong; the stand-down file is looked at at the top of every round.
  assert.equal(lines[index('call :log "helper started, waiting for the client to exit"') + 1], ':wait');
  assert.equal(lines[index(':wait') + 1], stand, 'a late helper looks for the stand-down file first thing in every round');
  // The second line comes after the first look at the client's process and only on the first round.
  const after = lines.indexOf('if errorlevel 1 goto exited');
  assert.ok(lines[after - 1].includes('tasklist.exe') && lines[after - 1].includes('find.exe'));
  assert.equal(lines[after + 1], 'if !WAITED! EQU 0 call :log "the client is running, watching it"');
  // Once more right before the installer, because the wait can end (client gone, or 60 s) just after the file appears.
  assert.equal(lines[index(':install') + 1], stand);
  const label = index(':cancelled');
  assert.ok(label > index('call :log "helper finished"') && label < index(':log'), 'the stand-down branch sits between the end and :log');
  assert.deepEqual(lines.slice(label, label + 3), [':cancelled', 'call :log "the client asked the helper to stand down, nothing was installed"', 'exit /b 0']);
  assert.equal(lines.filter((line) => line === stand).length, 2);
});

async function waitFor(check, milliseconds = 8000) {
  const end = Date.now() + milliseconds;
  while (Date.now() < end) {
    if (await check()) return true;
    await new Promise((resolve) => { setTimeout(resolve, 40); });
  }
  return false;
}

// A small Windows program stands in for the installer, the reopened client and (under other names) for tools
// that a hostile PATH could offer first. It is compiled once with the C# compiler that ships with Windows.
const STAND_IN_SOURCE = `
using System;
using System.IO;
using System.Text;

static class StandIn
{
    static int Main()
    {
        string self = System.Reflection.Assembly.GetExecutingAssembly().Location;
        string dir = Path.GetDirectoryName(self);
        string name = Path.GetFileNameWithoutExtension(self).ToLowerInvariant();
        string line = Environment.CommandLine;
        string tail;
        if (line.Length > 0 && line[0] == (char)34)
        {
            int end = line.IndexOf((char)34, 1);
            tail = end < 0 ? "" : line.Substring(end + 1);
        }
        else
        {
            int space = line.IndexOf(' ');
            tail = space < 0 ? "" : line.Substring(space + 1);
        }
        tail = tail.Trim();
        UTF8Encoding utf8 = new UTF8Encoding(false);
        if (name == "find") return 1;
        if (name == "tasklist" || name == "ping") return 0;
        if (name.EndsWith("-setup"))
        {
            File.WriteAllText(Path.Combine(dir, "installer-args.txt"), "[" + tail + "]", utf8);
            File.WriteAllText(Path.Combine(dir, "installer-ran.txt"), "ran", utf8);
            string codeFile = Path.Combine(dir, "exit-code.txt");
            return File.Exists(codeFile) ? int.Parse(File.ReadAllText(codeFile).Trim()) : 5;
        }
        File.WriteAllText(Path.Combine(dir, "relaunched.txt"), "[" + tail + "]", utf8);
        return 0;
    }
}
`;

let standInDir = null;
let standInBuild = null;
function standIn() {
  standInBuild ??= (async () => {
    if (process.platform !== 'win32') return null;
    const windows = process.env.SystemRoot ?? 'C:\\Windows';
    const compiler = ['Framework64', 'Framework']
      .map((folder) => path.join(windows, 'Microsoft.NET', folder, 'v4.0.30319', 'csc.exe'))
      .find((candidate) => fs.existsSync(candidate));
    if (!compiler) return null;
    standInDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'rinne-standin-'));
    const source = path.join(standInDir, 'stand-in.cs');
    const exe = path.join(standInDir, 'stand-in.exe');
    await fsp.writeFile(source, STAND_IN_SOURCE, 'utf8');
    execFileSync(compiler, ['/nologo', '/target:winexe', `/out:${exe}`, source], { stdio: 'pipe', windowsHide: true });
    return { exe };
  })();
  return standInBuild;
}
after(() => { if (standInDir) fs.rmSync(standInDir, { recursive: true, force: true }); });

const HELPER_LIMIT_MS = 40_000;

async function runHelper(t, { clientPid, installerExit, installerExists = true, args = '', poisonPath = false, cancel = false }) {
  const tool = await standIn();
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), 'rinne-helper-'));
  t.after(() => fsp.rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const updates = path.join(base, 'updates');
  const appDir = path.join(base, 'App Dir (x)');
  const installerDir = path.join(updates, 'R&D 凛祢 (setup)');
  const exeDir = path.join(base, 'Rinne & Co (凛祢) apps');
  await Promise.all([updates, appDir, installerDir, exeDir].map((dir) => fsp.mkdir(dir, { recursive: true })));
  const installer = path.join(installerDir, 'open-llm-vtuber-3.0.1-setup.exe');
  const exe = path.join(exeDir, 'open-llm-vtuber-electron.exe');
  if (installerExists) await fsp.copyFile(tool.exe, installer);
  if (installerExit !== undefined) await fsp.writeFile(path.join(installerDir, 'exit-code.txt'), String(installerExit));
  await fsp.copyFile(tool.exe, exe);
  const script = path.join(updates, 'rinne-update.cmd');
  await fsp.writeFile(script, update.buildUpdateScript(), 'ascii');
  const cancelPath = path.join(updates, 'rinne-update.cancel');
  if (cancel) await fsp.writeFile(cancelPath, 'stand down\r\n', 'ascii');
  const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === 'path') ?? 'Path';
  let pathValue = process.env[pathKey] ?? '';
  if (poisonPath) {
    // Tools that would break the wait if the script looked them up through PATH (a Git shell lists its own find.exe first).
    const poison = path.join(base, 'poison');
    await fsp.mkdir(poison);
    await Promise.all(['find.exe', 'tasklist.exe', 'ping.exe'].map((name) => fsp.copyFile(tool.exe, path.join(poison, name))));
    pathValue = `${poison};${pathValue}`;
  }
  const env = {
    ...process.env, [pathKey]: pathValue, POWERSHELL_TELEMETRY_OPTOUT: '1',
    RINNE_UPDATE_PID: String(clientPid), RINNE_UPDATE_INSTALLER: installer, RINNE_UPDATE_EXE: exe, RINNE_UPDATE_APPDIR: appDir,
    RINNE_UPDATE_LOG: path.join(updates, 'update.log'), RINNE_UPDATE_VERSION: '3.0.1', RINNE_UPDATE_ARGS: args,
    RINNE_UPDATE_CANCEL: cancelPath,
  };
  const helper = nodeSpawn(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'cmd.exe'), ['/d', '/c', script],
    { env, windowsHide: true, stdio: 'ignore' });
  let limit;
  const finished = Promise.race([
    once(helper, 'exit'),
    new Promise((resolve, reject) => {
      limit = setTimeout(() => {
        nodeSpawn('taskkill', ['/PID', String(helper.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
        reject(new Error(`the helper script did not finish within ${HELPER_LIMIT_MS / 1000} s`));
      }, HELPER_LIMIT_MS);
    }),
  ]).finally(() => clearTimeout(limit));
  finished.catch(() => {});
  return { base, updates, appDir, installerDir, exeDir, finished, helper, cancelPath };
}

const readText = (file) => fs.readFileSync(file, 'utf8').trim();

test('real cmd.exe: the helper waits for the client even when PATH offers other tools first, runs the installer with /S --updated /D=, logs its exit code and reopens',
  { skip: process.platform !== 'win32' }, async (t) => {
    if (!await standIn()) { t.skip('no C# compiler found'); return; }
    const client = nodeSpawn(process.execPath, ['-e', 'setTimeout(() => {}, 1800)'], { stdio: 'ignore', windowsHide: true });
    t.after(() => client.kill());
    await once(client, 'spawn');
    const clientGone = once(client, 'exit').then(() => Date.now());
    const run = await runHelper(t, { clientPid: client.pid, args: '--remote-debugging-port=23455', poisonPath: true });
    await new Promise((resolve) => { setTimeout(resolve, 700); });
    assert.equal(fs.existsSync(path.join(run.installerDir, 'installer-ran.txt')), false, 'the installer must not start while the client is alive');
    const exitedAt = await clientGone;
    await run.finished;
    const installerRanAt = fs.statSync(path.join(run.installerDir, 'installer-ran.txt')).mtimeMs;
    assert.ok(installerRanAt >= exitedAt - 250, 'the installer ran after the client exited');
    assert.equal(await waitFor(() => fs.existsSync(path.join(run.exeDir, 'relaunched.txt'))), true, 'the client is reopened');
    assert.equal(readText(path.join(run.installerDir, 'installer-args.txt')), `[/S --updated /D=${run.appDir}]`);
    assert.equal(readText(path.join(run.exeDir, 'relaunched.txt')), '[--remote-debugging-port=23455]');
    const log = fs.readFileSync(path.join(run.updates, 'update.log'), 'latin1');
    assert.match(log, /helper version=3\.0\.1 helper started/u);
    assert.match(log, /helper version=3\.0\.1 the client is running, watching it/u);
    assert.equal(log.match(/the client is running/gu).length, 1, 'said once, in the first round only');
    assert.match(log, /helper version=3\.0\.1 the client has exited/u);
    assert.match(log, /helper version=3\.0\.1 running the installer/u);
    assert.match(log, /helper version=3\.0\.1 installer exit code 5/u);
    assert.match(log, /helper version=3\.0\.1 reopening the client/u);
    assert.match(log, /helper version=3\.0\.1 helper finished/u);
    assert.match(log, /\r?\n$/u);
    assert.match(log, /^[\x20-\x7e\r\n]+$/u, 'the helper writes plain ASCII only');
  });

test('real cmd.exe: a failed or missing installer never stops the client from being reopened, and a formal run reopens with no arguments',
  { skip: process.platform !== 'win32' }, async (t) => {
    if (!await standIn()) { t.skip('no C# compiler found'); return; }
    const missing = await runHelper(t, { clientPid: 2147483000, installerExists: false });
    await missing.finished;
    assert.equal(await waitFor(() => fs.existsSync(path.join(missing.exeDir, 'relaunched.txt'))), true);
    assert.equal(readText(path.join(missing.exeDir, 'relaunched.txt')), '[]');
    const missingLog = fs.readFileSync(path.join(missing.updates, 'update.log'), 'latin1');
    assert.match(missingLog, /the installer file is missing, nothing was installed/u);
    assert.doesNotMatch(missingLog, /running the installer|installer exit code/u);
    assert.doesNotMatch(missingLog, /the client is running/u, 'a client that is already gone is never reported as running');
    assert.match(missingLog, /reopening the client/u);
    const failing = await runHelper(t, { clientPid: 2147483000, installerExit: 1603 });
    await failing.finished;
    assert.equal(await waitFor(() => fs.existsSync(path.join(failing.exeDir, 'relaunched.txt'))), true);
    assert.match(fs.readFileSync(path.join(failing.updates, 'update.log'), 'latin1'), /installer exit code 1603/u);
    assert.equal(readText(path.join(failing.exeDir, 'relaunched.txt')), '[]');
  });

const readLog = (run) => {
  const file = path.join(run.updates, 'update.log');
  return fs.existsSync(file) ? fs.readFileSync(file, 'latin1') : '';
};

test('real cmd.exe: a stand-down file makes the helper stand down, at once or while it waits; nothing is installed or reopened',
  { skip: process.platform !== 'win32' }, async (t) => {
    if (!await standIn()) { t.skip('no C# compiler found'); return; }
    // The file is there before the helper starts (and the client is already gone): the first thing the helper does is look.
    const early = await runHelper(t, { clientPid: 2147483000, cancel: true });
    await early.finished;
    const earlyLog = readLog(early);
    assert.match(earlyLog, /helper version=3\.0\.1 helper started/u);
    assert.match(earlyLog, /helper version=3\.0\.1 the client asked the helper to stand down, nothing was installed/u);
    assert.doesNotMatch(earlyLog, /the client has exited|running the installer|reopening the client|helper finished/u);
    assert.equal(fs.existsSync(path.join(early.installerDir, 'installer-ran.txt')), false, 'the installer was not run');
    assert.equal(fs.existsSync(path.join(early.exeDir, 'relaunched.txt')), false, 'the client was not reopened: it never closed');

    // The file appears while the helper waits for a client that is still alive: the next round sees it.
    const client = nodeSpawn(process.execPath, ['-e', 'setTimeout(() => {}, 8000)'], { stdio: 'ignore', windowsHide: true });
    t.after(() => client.kill());
    await once(client, 'spawn');
    const late = await runHelper(t, { clientPid: client.pid });
    assert.equal(await waitFor(() => /the client is running/u.test(readLog(late))), true, `the helper did not see the client:\n${readLog(late)}`);
    await fsp.writeFile(late.cancelPath, 'stand down\r\n', 'ascii');
    await late.finished;
    assert.equal(client.exitCode, null, 'the client was still alive when the helper stood down');
    const lateLog = readLog(late);
    assert.match(lateLog, /the client asked the helper to stand down, nothing was installed/u);
    assert.doesNotMatch(lateLog, /the client has exited|running the installer|reopening the client/u);
    assert.equal(fs.existsSync(path.join(late.installerDir, 'installer-ran.txt')), false);
    assert.equal(fs.existsSync(path.join(late.exeDir, 'relaunched.txt')), false);
  });

// ------------------------------------------------------------------------ starting the helper, and the proof

test('the launcher: one cmd that only runs start /b and exits; the script path travels in the environment, never on the command line', () => {
  const cmd = path.join('C:\\Windows', 'System32', 'cmd.exe');
  const launch = helperModule.helperLaunch('C:\\Windows');
  assert.equal(launch.command, cmd);
  assert.deepEqual(plain(launch.args), ['/d', '/v:off', '/s', '/c', `"start "" /b "${cmd}" /d /v:on /s /c ""!RINNE_UPDATE_SCRIPT!"""`]);
  assert.deepEqual(plain(launch.options), { stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true, argv0: `"${cmd}"` });
  assert.equal('detached' in launch.options, false);
  assert.doesNotMatch(launch.args.join(' '), /rinne-update\.cmd|[A-Za-z]:\\(?!Windows)/u, 'no path of the user is on the command line');
  assert.equal(helperModule.helperLaunch().command, 'cmd.exe', 'without a SystemRoot the plain name is used');
  assert.deepEqual(plain(helperModule.HELPER_LIMITS), { exitMs: 10_000, proofMs: 15_000, pollMs: 100 });
  assert.equal(helperModule.CANCEL_NAME, 'rinne-update.cancel');
});

const BOTH_LINES = ['helper started, waiting for the client to exit', 'the client is running, watching it'];

/** startHelper with a launcher double: it writes `lines` to the log as the helper would and then exits (or not). */
async function startWith(t, {
  before = '', lines = BOTH_LINES, lineVersion = '3.0.1', exitCode = 0, noExit = false, error = null, throwOnSpawn = null,
  staleMarker = false, cancelIsFolder = false, limits = { exitMs: 300, proofMs: 600, pollMs: 10 },
} = {}) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'rinne-start-'));
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));
  const logPath = path.join(dir, 'update.log');
  const cancelPath = path.join(dir, 'rinne-update.cancel');
  if (before) await fsp.writeFile(logPath, before);
  if (staleMarker) await fsp.writeFile(cancelPath, 'stand down\r\n');
  if (cancelIsFolder) { await fsp.mkdir(cancelPath); await fsp.writeFile(path.join(cancelPath, 'inside.txt'), 'x'); }
  const calls = [];
  const children = [];
  const spawn = (command, args, options) => {
    calls.push({ command, args: [...args], options: { ...options, env: { ...options.env } } });
    if (throwOnSpawn) throw throwOnSpawn;
    const child = new EventEmitter();
    child.unref = () => { child.unrefCalled = true; };
    children.push(child);
    setImmediate(() => {
      for (const text of lines) fs.appendFileSync(logPath, `12:00:00,00 helper version=${lineVersion} ${text}\r\n`);
      if (error) child.emit('error', error);
      else if (!noExit) child.emit('exit', exitCode, null);
    });
    return child;
  };
  const proof = plain(await helperModule.startHelper({ spawn, systemRoot: 'C:\\Windows', limits },
    { script: path.join(dir, 'rinne-update.cmd'), logPath, cancelPath, version: '3.0.1', env: { KEEP_ME: 'yes' } }));
  return { proof, calls, children, logPath, cancelPath, dir };
}

test('startHelper: the launcher must exit with 0 and the helper must write both lines; an old stand-down file is removed first', async (t) => {
  const run = await startWith(t, { staleMarker: true });
  assert.equal(run.proof.ok, true);
  assert.equal(run.proof.reason, 'ok');
  assert.ok(run.proof.exitMs >= 0 && run.proof.startedMs >= 0 && run.proof.watchingMs >= 0, JSON.stringify(run.proof));
  assert.equal(run.calls.length, 1);
  assert.equal(run.children[0].unrefCalled, true);
  assert.equal(fs.existsSync(run.cancelPath), false, 'no stand-down file after a good start');
  const { env } = run.calls[0].options;
  assert.equal(env.KEEP_ME, 'yes');
  assert.equal(env.RINNE_UPDATE_SCRIPT, path.join(run.dir, 'rinne-update.cmd'));
  assert.equal(env.RINNE_UPDATE_CANCEL, run.cancelPath);
  assert.equal(run.calls[0].command, path.join('C:\\Windows', 'System32', 'cmd.exe'));
});

for (const [name, options, reason] of [
  ['the launcher exits with a code other than 0', { exitCode: 3 }, 'the launcher exited with code 3'],
  ['the launcher does not finish', { noExit: true, lines: [] }, 'the launcher did not finish within 0.3 s'],
  ['the helper writes no line', { lines: [] }, 'the helper did not write its first line within 0.6 s'],
  ['the helper writes only the first line', { lines: BOTH_LINES.slice(0, 1) }, 'the helper did not show that it can see the client within 0.6 s'],
  ['the helper writes only the second line', { lines: BOTH_LINES.slice(1) }, 'the helper did not write its first line within 0.6 s'],
  ['the lines are those of another version', { lineVersion: '3.0.0' }, 'the helper did not write its first line within 0.6 s'],
  ['both lines are only left over from an earlier try', {
    before: BOTH_LINES.map((text) => `11:11:11,11 helper version=3.0.1 ${text}\r\n`).join(''), lines: [],
  }, 'the helper did not write its first line within 0.6 s'],
  ['the launcher reports an error', { error: new Error('boom'), lines: [] }, 'spawn failed: boom'],
  ['spawn itself throws', { throwOnSpawn: new Error('nope') }, 'spawn failed: nope'],
]) {
  test(`startHelper: ${name} -> not started, and a stand-down file is written`, async (t) => {
    const run = await startWith(t, options);
    assert.equal(run.proof.ok, false);
    assert.equal(run.proof.reason, reason);
    assert.equal(fs.readFileSync(run.cancelPath, 'ascii'), 'stand down\r\n');
  });
}

test('startHelper: a stand-down file that cannot be removed means no helper is started at all', async (t) => {
  const run = await startWith(t, { cancelIsFolder: true });
  assert.equal(run.proof.ok, false);
  assert.match(run.proof.reason, /^could not remove the old stand-down file: /u);
  assert.equal(run.calls.length, 0, 'a new helper would stand down at once, so it is not started');
});

// The helper the way production starts it: another Node process (the client) calls the production startHelper with the
// real child_process.spawn, is told that the helper runs, and exits at once like the client's quit(). The helper must go
// on to the end by itself. A test that starts the script directly cannot show that: it never closes the starter.
const CLIENT_SOURCE = `
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const helper = require('./release-update-helper.cjs');
const config = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
fs.writeFileSync(config.pidPath, String(process.pid));
(async () => {
  const proof = await helper.startHelper({ spawn, systemRoot: process.env.SystemRoot, limits: config.limits }, {
    script: config.script, logPath: config.logPath, cancelPath: config.cancelPath, version: '3.0.1',
    env: { ...process.env, RINNE_UPDATE_PID: String(process.pid), RINNE_UPDATE_INSTALLER: config.installer, RINNE_UPDATE_EXE: config.exe,
      RINNE_UPDATE_APPDIR: config.appDir, RINNE_UPDATE_LOG: config.logPath, RINNE_UPDATE_VERSION: '3.0.1', RINNE_UPDATE_ARGS: '' },
  });
  fs.writeFileSync(config.proofPath, JSON.stringify(proof));
  process.exit(proof.ok ? 0 : 3);
})();
`;

/** A helper that hangs (the failure this test exists for) leaves cmd + find + conhost behind; the cmd goes first. */
function stopStrays(clientPid) {
  if (!clientPid) return;
  const query = `Get-CimInstance Win32_Process -Filter "Name='find.exe'" | Where-Object { $_.CommandLine -like '*"""${clientPid}"""*' } | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId)" }`;
  const system = process.env.SystemRoot ?? 'C:\\Windows';
  let listing = '';
  try {
    listing = execFileSync(path.join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(query, 'utf16le').toString('base64')],
      { encoding: 'utf8', windowsHide: true, timeout: 30_000, env: { ...process.env, POWERSHELL_TELEMETRY_OPTOUT: '1' } });
  } catch { return; }
  for (const line of listing.split(/\r?\n/u)) {
    const [pid, parent] = line.trim().split(' ').map(Number);
    if (!pid || !parent) continue;
    for (const target of [parent, pid]) {
      try { execFileSync(path.join(system, 'System32', 'taskkill.exe'), ['/PID', String(target), '/F'], { stdio: 'ignore', windowsHide: true }); } catch { /* already gone */ }
    }
  }
}

async function prepareClient(t, { dirName, scriptExists = true, limits = { exitMs: 10_000, proofMs: 15_000, pollMs: 50 } }) {
  const tool = await standIn();
  const base = await fsp.mkdtemp(path.join(os.tmpdir(), 'rinne-client-'));
  const root = path.join(base, dirName);
  const updates = path.join(root, 'updates');
  const appDir = path.join(root, 'App Dir (x)');
  await Promise.all([updates, appDir].map((dir) => fsp.mkdir(dir, { recursive: true })));
  const installer = path.join(updates, 'open-llm-vtuber-3.0.1-setup.exe');
  const exe = path.join(appDir, 'open-llm-vtuber-electron.exe');
  await Promise.all([fsp.copyFile(tool.exe, installer), fsp.copyFile(tool.exe, exe)]);
  const compiled = ts.transpileModule(fs.readFileSync('src/main/release-update-helper.ts', 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  await fsp.writeFile(path.join(base, 'release-update-helper.cjs'), compiled);
  const script = path.join(updates, 'rinne-update.cmd');
  if (scriptExists) await fsp.writeFile(script, helperModule.buildUpdateScript(), 'ascii');
  const config = {
    script, logPath: path.join(updates, 'update.log'), cancelPath: path.join(updates, 'rinne-update.cancel'), installer, exe, appDir,
    proofPath: path.join(base, 'proof.json'), pidPath: path.join(base, 'client.pid'), limits,
  };
  await fsp.writeFile(config.logPath, '2026-12-09T00:00:00.000Z version=3.0.0 install starting the helper for 3.0.1\r\n');
  const clientJs = path.join(base, 'client.cjs');
  await fsp.writeFile(clientJs, CLIENT_SOURCE);
  const configJson = path.join(base, 'config.json');
  await fsp.writeFile(configJson, JSON.stringify(config));
  t.after(async () => {
    const text = fs.existsSync(config.logPath) ? fs.readFileSync(config.logPath, 'latin1') : '';
    if (!/helper finished|stand down/u.test(text) && fs.existsSync(config.pidPath)) stopStrays(Number(fs.readFileSync(config.pidPath, 'utf8')));
    await fsp.rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  });
  return { base, updates, appDir, exe, config, clientJs, configJson };
}

for (const [label, dirName] of [
  ['an ordinary folder name', 'Rinne apps'],
  ['every special character in the folder name', "Rinne & Co (凛祢) 50% a%TEMP%b Hello!World! it's ^a ,b ;c =d"],
]) {
  test(`real cmd.exe: the helper started the way the client starts it goes on by itself after the client has exited [${label}]`,
    { skip: process.platform !== 'win32' }, async (t) => {
      if (!await standIn()) { t.skip('no C# compiler found'); return; }
      const run = await prepareClient(t, { dirName });
      const client = nodeSpawn(process.execPath, [run.clientJs, run.configJson], { stdio: 'ignore', windowsHide: true });
      const [code] = await once(client, 'exit');
      const log = () => (fs.existsSync(run.config.logPath) ? fs.readFileSync(run.config.logPath, 'latin1') : '');
      const proofText = () => (fs.existsSync(run.config.proofPath) ? fs.readFileSync(run.config.proofPath, 'utf8') : 'no proof');
      assert.equal(code, 0, `the client did not get proof that the helper runs: ${proofText()}\n${log()}`);
      assert.equal(await waitFor(() => /helper finished/u.test(log()), 20_000), true, `the helper stopped after the client had exited:\n${log()}`);
      const text = log();
      const order = ['helper started', 'the client is running', 'the client has exited', 'running the installer', 'installer exit code 5',
        'reopening the client', 'helper finished'].map((line) => text.indexOf(`helper version=3.0.1 ${line}`));
      assert.ok(order.every((index) => index >= 0) && order.every((index, i) => i === 0 || index > order[i - 1]), `every helper line, in order:\n${text}`);
      assert.equal(fs.existsSync(path.join(run.updates, 'installer-ran.txt')), true, 'the installer ran');
      assert.equal(await waitFor(() => fs.existsSync(path.join(run.appDir, 'relaunched.txt')), 5000), true, 'the client was reopened');
      assert.equal(fs.existsSync(run.config.cancelPath), false, 'no stand-down file after a good start');
      const proof = JSON.parse(proofText());
      assert.equal(proof.ok, true);
      assert.ok(proof.exitMs < 10_000 && proof.startedMs <= proof.watchingMs, proofText());
      t.diagnostic(`launcher exit ${proof.exitMs} ms, first helper line ${proof.startedMs} ms, second ${proof.watchingMs} ms`);
    });
}

test('real cmd.exe: when the helper never starts the client is told, and the stand-down file is left',
  { skip: process.platform !== 'win32' }, async (t) => {
    if (!await standIn()) { t.skip('no C# compiler found'); return; }
    const run = await prepareClient(t, { dirName: 'Rinne apps', scriptExists: false, limits: { exitMs: 5000, proofMs: 2000, pollMs: 50 } });
    const client = nodeSpawn(process.execPath, [run.clientJs, run.configJson], { stdio: 'ignore', windowsHide: true });
    const [code] = await once(client, 'exit');
    assert.equal(code, 3, 'the client sees that there is no proof');
    const proof = JSON.parse(fs.readFileSync(run.config.proofPath, 'utf8'));
    assert.equal(proof.ok, false);
    assert.match(proof.reason, /^the helper did not write its first line within 2 s$/u);
    assert.equal(fs.readFileSync(run.config.cancelPath, 'ascii'), 'stand down\r\n');
    assert.equal(fs.existsSync(path.join(run.updates, 'installer-ran.txt')), false);
  });

// ------------------------------------------------------------------------------------- when nothing is checked

test('only an installed Windows build with an update address checks at all', async (t) => {
  for (const [name, options] of [
    ['not packaged', { packaged: false }],
    ['not Windows', { platform: 'linux' }],
  ]) {
    const w = await world(t, options);
    const stop = w.start();
    assert.equal(w.timers.length, 0, name);
    assert.equal(typeof stop, 'function');
    stop();
    assert.equal(fs.existsSync(w.updates), false, `${name}: nothing is written`);
    assert.equal(w.requests.length, 0, name);
  }
});

test('a start without an install location is not given up on: it looks again every 60 s and checks once the setup has saved the location', async (t) => {
  let known = false;
  const w = await world(t, { installRoot: (root) => (known ? root : null), route: routeFor({ feed: goodFeed('3.0.0') }) });
  w.start();
  assert.deepEqual(w.pending().map((timer) => timer.ms), [60_000], 'a timer is set although the location is not known yet');
  assert.equal(w.requests.length, 0);
  assert.equal(fs.existsSync(w.updates), false, 'nothing is written while there is no place to write it');
  await w.fire();
  await w.fire();
  assert.equal(w.requests.length, 0, 'still not known: nothing is asked of the network');
  assert.deepEqual(w.pending().map((timer) => timer.ms), [60_000], 'and the next look is in 60 s again');
  assert.equal(fs.existsSync(w.updates), false);
  known = true;
  await w.fire();
  assert.equal(w.requests.length, 1, 'the first check runs as soon as the location is known');
  assert.deepEqual(w.pending().map((timer) => timer.ms), [12 * 60 * 60 * 1000], 'and the usual 12 h interval takes over');
  const log = w.log();
  assert.match(log, /start sources=\S+ \(the install location became known after the start\)/u);
  assert.match(log, /feed host=raw\.githubusercontent\.com result=valid version=3\.0\.0/u);
  assert.match(log, /check up to date \(latest 3\.0\.0\)/u, 'the evidence of a finished check after the first setup');
  await w.fire();
  assert.equal(w.requests.length, 2);
  assert.doesNotMatch(w.log().replace(log, ''), /became known/u, 'the location is announced once');
});

test('while the setup runs and the location is not known, nothing happens; a location that cannot be read counts as not known', async (t) => {
  let busy = true;
  let state = 'throws';
  const w = await world(t, {
    isBusy: () => busy,
    installRoot: (root) => { if (state === 'throws') throw new Error('state file is being written'); return state === 'known' ? root : null; },
    route: routeFor({ feed: goodFeed('3.0.0') }),
  });
  w.start();
  assert.equal(w.pending().length, 1, 'start schedules even when reading the location throws');
  await w.fire();
  busy = false;
  await w.fire();
  state = 'unknown';
  await w.fire();
  assert.equal(w.requests.length, 0);
  assert.deepEqual(w.pending().map((timer) => timer.ms), [60_000]);
  state = 'known';
  await w.fire();
  assert.equal(w.requests.length, 1);
  assert.match(w.log(), /check up to date/u);
});

test('the test switches are announced in the log once the location is known; stop() ends the looking', async (t) => {
  let known = false;
  const w = await world(t, {
    installRoot: (root) => (known ? root : null),
    env: { RINNE_TEST_UPDATE_FEED: TEST_FEED_URL, RINNE_TEST_UPDATE_ANSWERS: 'later', RINNE_TEST_UPDATE_DELAY_MS: '5' },
    route: routeFor({ feed: { ...goodFeed('3.0.0'), installer: { ...goodFeed('3.0.0').installer, sources: [{ host: 'test', url: TEST_INSTALLER_URL }] } } }),
  });
  w.start();
  assert.deepEqual(w.pending().map((timer) => timer.ms), [5], 'the shortened wait applies to the looking too');
  await w.fire();
  assert.equal(fs.existsSync(w.updates), false);
  known = true;
  await w.fire();
  assert.match(w.log(), /start test feed active \(RINNE_TEST_UPDATE_FEED, RINNE_TEST_UPDATE_ANSWERS, RINNE_TEST_UPDATE_DELAY_MS\)/u);
  assert.match(w.log(), /start sources=test \(the install location became known after the start\)/u);
  assert.match(w.log(), /check up to date \(latest 3\.0\.0\)/u);

  const stopped = await world(t, { installRoot: () => null });
  const stop = stopped.start();
  assert.equal(stopped.pending().length, 1);
  stop();
  assert.equal(stopped.pending().length, 0, 'stopped while still looking: no further timer');
  assert.equal(stopped.requests.length, 0);
});

test('a start without an update address stays off even when the location is not known', async (t) => {
  const allNull = path.join(await fsp.mkdtemp(path.join(os.tmpdir(), 'rinne-manifest-')), 'manifest.json');
  t.after(() => fsp.rm(path.dirname(allNull), { recursive: true, force: true }));
  const data = JSON.parse(fs.readFileSync(REAL_MANIFEST, 'utf8'));
  data.update_feed.sources = data.update_feed.sources.map((source) => ({ ...source, url: null }));
  fs.writeFileSync(allNull, JSON.stringify(data));
  const w = await world(t, { manifestPath: allNull, installRoot: () => null });
  w.start();
  assert.equal(w.timers.length, 0, 'no address: nothing to look for, so nothing to wait for');
});

test('addresses that are all null mean no check; the shipped manifest asks ModelScope first for Chinese and GitHub first otherwise', async (t) => {
  const allNull = path.join(await fsp.mkdtemp(path.join(os.tmpdir(), 'rinne-manifest-')), 'manifest.json');
  t.after(() => fsp.rm(path.dirname(allNull), { recursive: true, force: true }));
  const data = JSON.parse(fs.readFileSync(REAL_MANIFEST, 'utf8'));
  data.update_feed.sources = data.update_feed.sources.map((source) => ({ ...source, url: null }));
  fs.writeFileSync(allNull, JSON.stringify(data));
  const none = await world(t, { manifestPath: allNull });
  none.start();
  assert.equal(none.timers.length, 0);
  await none.logged(/skip no update address in the manifest/u);

  const shippedModelscope = JSON.parse(fs.readFileSync(REAL_MANIFEST, 'utf8')).update_feed.sources.find((source) => source.host === 'modelscope').url;
  assert.match(shippedModelscope, /^https:\/\/www\.modelscope\.cn\//u);
  for (const [languages, asked] of [[['zh-CN'], [shippedModelscope, FEED_URL]], [['en-US'], [FEED_URL]]]) {
    const real = await world(t, { languages, manifestPath: REAL_MANIFEST });
    real.start();
    assert.equal(real.pending().length, 1, languages.join());
    await real.fire();
    assert.deepEqual(real.requests.map((request) => request.url), asked, 'ModelScope is asked first only for Chinese; the route does not know it, so GitHub answers');
  }
  const noFeedKey = path.join(path.dirname(allNull), 'no-feed.json');
  delete data.update_feed;
  fs.writeFileSync(noFeedKey, JSON.stringify(data));
  const old = await world(t, { manifestPath: noFeedKey });
  old.start();
  assert.equal(old.timers.length, 0, 'an older manifest without update_feed never checks');
});

test('a test runtime manifest alone never reaches a real address; only RINNE_TEST_UPDATE_FEED turns the check on', async (t) => {
  const w = await world(t, { env: { RINNE_TEST_RUNTIME_MANIFEST: TEST_RUNTIME_MANIFEST } });
  w.start();
  assert.equal(w.timers.length, 0);
  await w.logged(/skip test runtime manifest without a test update feed/u);
  const withFeed = await world(t, { env: { RINNE_TEST_RUNTIME_MANIFEST: TEST_RUNTIME_MANIFEST, RINNE_TEST_UPDATE_FEED: TEST_FEED_URL } });
  withFeed.start();
  assert.equal(withFeed.pending().length, 1);
});

test('RINNE_TEST_UPDATE_ANSWERS and RINNE_TEST_UPDATE_DELAY_MS do nothing without RINNE_TEST_UPDATE_FEED', async (t) => {
  const w = await world(t, {
    env: { RINNE_TEST_UPDATE_ANSWERS: 'update,install', RINNE_TEST_UPDATE_DELAY_MS: '5' },
    answers: [0],
  });
  w.start();
  assert.equal(w.pending()[0].ms, 60_000, 'the first check keeps its 60 s wait');
  await w.fire();
  assert.ok(w.transport.length > 0);
  assert.ok(w.transport.every((options) => options.httpsOnly === true && options.testMode === undefined));
  assert.equal(w.dialogs.length, 1, 'the real dialog was shown, the test answers were ignored');
  assert.equal(w.pending()[0].ms, 12 * 60 * 60 * 1000, 'the interval keeps its 12 h');
  assert.equal(w.spawns.length, 0);
});

test('invalid test options switch the check off and are logged by name only', async (t) => {
  for (const env of [
    { RINNE_TEST_UPDATE_FEED: 'https://example.com/rinne-update.json' },
    { RINNE_TEST_UPDATE_FEED: 'http://127.0.0.1:7897/rinne-update.json' },
    { RINNE_TEST_UPDATE_FEED: TEST_FEED_URL, RINNE_TEST_UPDATE_ANSWERS: 'update,maybe' },
    { RINNE_TEST_UPDATE_FEED: TEST_FEED_URL, RINNE_TEST_UPDATE_DELAY_MS: '0' },
    { RINNE_TEST_UPDATE_FEED: TEST_FEED_URL, RINNE_TEST_UPDATE_DELAY_MS: '99999999999' },
    { RINNE_TEST_UPDATE_FEED: TEST_FEED_URL, RINNE_TEST_UPDATE_DELAY_MS: 'fast' },
  ]) {
    const w = await world(t, { env });
    w.start();
    assert.equal(w.timers.length, 0, JSON.stringify(env));
    await w.logged(/skip could not set up the update check: RINNE_TEST_UPDATE_/u);
    assert.doesNotMatch(w.log(), /token|maybe|example\.com|7897/u, 'values stay out of the log');
  }
});

// ----------------------------------------------------------------------------------------------- scheduling

test('first check 60 s after the start, then every 12 h; the wizard or a repair postpones it without asking the network', async (t) => {
  let busy = true;
  const w = await world(t, { isBusy: () => busy, route: routeFor({ feed: goodFeed('3.0.0') }) });
  w.start();
  assert.deepEqual(w.pending().map((timer) => timer.ms), [60_000]);
  await w.fire();
  assert.equal(w.requests.length, 0, 'nothing is requested while the setup or a repair runs');
  assert.deepEqual(w.pending().map((timer) => timer.ms), [60_000], 'look again in 60 s');
  assert.match(w.log(), /skip the setup or a repair is running/u);
  busy = false;
  await w.fire();
  assert.equal(w.requests.length, 1);
  assert.deepEqual(w.pending().map((timer) => timer.ms), [12 * 60 * 60 * 1000]);
  await w.fire();
  assert.equal(w.requests.length, 2);
  assert.deepEqual(w.pending().map((timer) => timer.ms), [12 * 60 * 60 * 1000]);
});

test('stop() cancels the timer and aborts a request that is still open', async (t) => {
  const w = await world(t, { route: (url, headers, signal) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
  }) });
  const stop = w.start();
  const running = w.fire();
  assert.equal(await waitFor(() => w.requests.length === 1, 4000), true, 'the request is open');
  assert.equal(w.signals[0].aborted, false);
  stop();
  await running;
  assert.equal(w.signals[0].aborted, true);
  assert.equal(w.pending().length, 0, 'no further check is scheduled');
  assert.equal(w.dialogs.length, 0);
  const second = await world(t);
  const stopSecond = second.start();
  stopSecond();
  assert.equal(second.pending().length, 0, 'stopped before the first check');
});

// ------------------------------------------------------------------------------------- fetching the notice

test('addresses are tried in the download language order, the first valid notice wins, and a bad one falls through', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'rinne-manifest-'));
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));
  const data = JSON.parse(fs.readFileSync(REAL_MANIFEST, 'utf8'));
  data.update_feed.sources[0].url = MODELSCOPE_FEED_URL;
  const manifestPath = path.join(dir, 'manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(data));

  const chinese = await world(t, { manifestPath, languages: ['zh-CN'], route: routeFor({ feed: goodFeed('3.0.0') }) });
  chinese.start();
  await chinese.fire();
  assert.deepEqual(chinese.requests.map((request) => request.url), [MODELSCOPE_FEED_URL], 'ModelScope first, and it answered');

  const english = await world(t, { manifestPath, languages: ['en-US'], route: routeFor({ feed: goodFeed('3.0.0') }) });
  english.start();
  await english.fire();
  assert.deepEqual(english.requests.map((request) => request.url), [FEED_URL], 'GitHub first for other languages');

  const fallback = await world(t, { manifestPath, languages: ['zh-CN'], route: (url, headers) =>
    (url === MODELSCOPE_FEED_URL ? response(404, '') : routeFor({ feed: goodFeed('3.0.0') })(url, headers)) });
  fallback.start();
  await fallback.fire();
  assert.deepEqual(fallback.requests.map((request) => request.url), [MODELSCOPE_FEED_URL, FEED_URL]);
  assert.match(fallback.log(), /feed host=www\.modelscope\.cn result=HTTP 404/u);
  assert.match(fallback.log(), /feed host=raw\.githubusercontent\.com result=valid version=3\.0\.0/u);

  const invalidFirst = await world(t, { manifestPath, languages: ['zh-CN'], route: (url, headers) => {
    if (url === MODELSCOPE_FEED_URL) { const bad = goodFeed('3.0.0'); bad.installer.size = 0; return response(200, JSON.stringify(bad)); }
    return routeFor({ feed: goodFeed('3.0.0') })(url, headers);
  } });
  invalidFirst.start();
  await invalidFirst.fire();
  assert.deepEqual(invalidFirst.requests.map((request) => request.url), [MODELSCOPE_FEED_URL, FEED_URL]);
  assert.equal(invalidFirst.dialogs.length, 0);

  const notJson = await world(t, { route: () => response(200, '<html>not a notice</html>') });
  notJson.start();
  await notJson.fire();
  assert.equal(notJson.dialogs.length, 0);
  assert.equal(notJson.spawns.length, 0);
  assert.match(notJson.log(), /feed host=raw\.githubusercontent\.com result=/u);
});

test('an invalid notice means no dialog, no download and one log line with the reason', async (t) => {
  const feed = goodFeed();
  feed.installer.sources[1].url = 'https://evil.example.com/a.exe';
  const w = await world(t, { route: routeFor({ feed }) });
  w.start();
  await w.fire();
  assert.equal(w.dialogs.length, 0);
  assert.deepEqual(w.requests.map((request) => request.url), [FEED_URL]);
  const lines = w.log().split('\r\n').filter((line) => line.includes(' feed '));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /result=installer source url host is not allowed$/u);
  assert.equal(w.opened.length, 0);
});

test('the notice is read only up to 64 KB, by its declared length and by what actually arrives', async (t) => {
  const padded = (bytes) => {
    const empty = JSON.stringify({ ...goodFeed(), padding: '' });
    const text = JSON.stringify({ ...goodFeed(), padding: 'x'.repeat(bytes - Buffer.byteLength(empty)) });
    assert.equal(Buffer.byteLength(text), bytes);
    return text;
  };
  const exact = await world(t, { route: (url) => (url === FEED_URL ? response(200, padded(65_536)) : response(404, '')), answers: [0] });
  exact.start();
  await exact.fire();
  assert.deepEqual(exact.titles(), ['凛祢有新版本'], 'exactly 64 KB is still fine');

  const big = await world(t, { route: (url) => (url === FEED_URL ? response(200, padded(65_537)) : response(404, '')) });
  big.start();
  await big.fire();
  assert.equal(big.dialogs.length, 0);
  assert.match(big.log(), /result=the feed is larger than 64 KB/u);

  const declared = await world(t, { route: (url) => (url === FEED_URL
    ? response(200, JSON.stringify(goodFeed()), { 'content-length': '70000' }) : response(404, '')) });
  declared.start();
  await declared.fire();
  assert.equal(declared.dialogs.length, 0);
  assert.match(declared.log(), /result=the feed is larger than 64 KB/u);

  // A response that never says how long it is and goes on far past the cap: it is dropped after a few chunks.
  let served = 0;
  let closed = false;
  const endless = await world(t, { route: (url) => {
    if (url !== FEED_URL) return response(404, '');
    const stream = Readable.from((async function* chunks() {
      for (let index = 0; index < 600; index += 1) { served += 1; yield Buffer.alloc(16 * 1024, 32); }
    }()));
    stream.statusCode = 200; stream.headers = {};
    stream.on('close', () => { closed = true; });
    return stream;
  } });
  endless.start();
  await endless.fire();
  assert.equal(await waitFor(() => closed, 2000), true, 'the oversized response is dropped');
  assert.ok(served < 100, `only a few chunks are read before the cap stops it (read ${served})`);
  assert.match(endless.log(), /result=the feed is larger than 64 KB/u);
  assert.equal(endless.dialogs.length, 0);
});

test('addresses inside an error message never reach the log, and neither do non-ASCII characters', async (t) => {
  assert.equal(update.safeLogText('connect failed https://example.invalid/a?token=SECRET and then http://127.0.0.1:1/x?y=1'),
    'connect failed <address> and then <address>');
  assert.equal(update.safeLogText('凛祢 failed'), '?? failed');
  assert.equal(update.safeLogText('x'.repeat(500)).length, 200);
  const w = await world(t, { route: (url) => (url === FEED_URL
    ? Promise.reject(new Error(`ECONNRESET ${FEED_URL}?token=SECRET 凛祢`)) : response(404, '')) });
  w.start();
  await w.fire();
  assert.match(w.log(), /feed host=raw\.githubusercontent\.com result=ECONNRESET <address> \?\?\r\n/u);
  assert.doesNotMatch(w.log(), /SECRET|token|https?:/u);
});

test('a source that does not answer within the time limit is given up on, and the next one is tried', async (t) => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'rinne-manifest-'));
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));
  const data = JSON.parse(fs.readFileSync(REAL_MANIFEST, 'utf8'));
  data.update_feed.sources[0].url = MODELSCOPE_FEED_URL;
  const manifestPath = path.join(dir, 'manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(data));
  const w = await world(t, { manifestPath, feedTimeoutMs: 60, route: (url, headers, signal) => (url === MODELSCOPE_FEED_URL
    ? new Promise((resolve, reject) => { signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true }); })
    : routeFor({ feed: goodFeed('3.0.0') })(url, headers)) });
  w.start();
  await w.fire();
  assert.deepEqual(w.requests.map((request) => request.url), [MODELSCOPE_FEED_URL, FEED_URL]);
  assert.match(w.log(), /feed host=www\.modelscope\.cn result=timed out/u);
});

// ----------------------------------------------------------------- the real transport: https on every hop

test('a notice address that redirects to plain http is not followed, and nothing is asked or downloaded', async (t) => {
  const requests = [];
  class FakeRequest extends EventEmitter {
    constructor(options) { super(); this.options = options; this.followed = []; this.aborted = 0; }
    setHeader() {}
    end() {
      requests.push(this.options.url);
      setImmediate(() => { this.target = 'http://downloads.example.invalid/rinne-update.json'; this.emit('redirect', 302, 'GET', this.target, {}); });
    }
    followRedirect() { this.followed.push(this.target); }
    abort() { this.aborted += 1; this.emit('abort'); }
  }
  const instances = [];
  const electron = {
    net: { request(options) { const request = new FakeRequest(options); instances.push(request); return request; } },
    session: { get defaultSession() { assert.fail('unused'); }, fromPartition() { assert.fail('unused'); } },
  };
  const transport = compile('src/main/first-run/transport.ts', { electron, 'node:stream': { PassThrough }, './test-options': testOptions });
  const withTransport = loadUpdate(transport);
  const w = await world(t, { updateModule: withTransport, createRequest: (options) => transport.createRequestFile(options) });
  w.start();
  await w.fire();
  assert.deepEqual(requests, [FEED_URL]);
  assert.deepEqual(instances[0].followed, [], 'the http target was never followed');
  assert.equal(instances[0].aborted, 1);
  assert.equal(w.dialogs.length, 0);
  assert.match(w.log(), /feed host=raw\.githubusercontent\.com result=download URL must be https/u);
  assert.doesNotMatch(w.log(), /downloads\.example\.invalid/u, 'the redirect target is not logged either');
});

// -------------------------------------------------------------------------------------------------- the flow

test('older or equal versions do nothing; a newer one asks first, with the notes of the dialog language', async (t) => {
  for (const version of ['3.0.0', '2.9.9']) {
    const w = await world(t, { route: routeFor({ feed: goodFeed(version) }) });
    w.start();
    await w.fire();
    assert.equal(w.dialogs.length, 0, version);
    assert.match(w.log(), /check up to date \(latest/u);
  }
  const zh = await world(t, { answers: [0] });
  zh.start();
  await zh.fire();
  assert.equal(zh.dialogs.length, 1);
  assert.equal(zh.dialogs[0].title, '凛祢有新版本');
  assert.equal(zh.dialogs[0].message, '3.0.1 版发布了。修了几个小问题。更新要先下载安装包（约 0 MB），装好后会自己重新打开，聊天、日记和记忆都不受影响。');
  assert.deepEqual(plain(zh.dialogs[0].buttons), ['稍后', '更新']);
  assert.equal(zh.dialogs[0].defaultId, 0, 'Enter or Esc means later');
  assert.equal(zh.dialogs[0].cancelId, 0);
  assert.equal('parent' in zh.dialogs[0], false, 'not attached to the pet window');
  const en = await world(t, { languages: ['en-US', 'zh-CN'], answers: [0] });
  en.start();
  await en.fire();
  assert.match(en.dialogs[0].message, /^Version 3\.0\.1 is out\. Fixed a few small things\. /u);
  assert.deepEqual(plain(en.dialogs[0].buttons), ['Later', 'Update']);
  const noNotes = goodFeed();
  noNotes.notes = { en: 'English only.' };
  const bare = await world(t, { route: routeFor({ feed: noNotes }), answers: [0] });
  bare.start();
  await bare.fire();
  assert.match(bare.dialogs[0].message, /^3\.0\.1 版发布了。更新要先下载/u, 'no notes in this language: nothing is added');
});

test('the size in the first dialog is rounded to whole MB', async (t) => {
  const feed = goodFeed();
  feed.installer.size = 404_122_187;
  const w = await world(t, { route: routeFor({ feed }), answers: [0] });
  w.start();
  await w.fire();
  assert.match(w.dialogs[0].message, /约 385 MB/u);
});

test('"later" in the first dialog: nothing is downloaded and the same version is not asked again in this run', async (t) => {
  const w = await world(t, { answers: [0] });
  w.start();
  await w.fire();
  assert.equal(w.titles().length, 1);
  assert.ok(w.requests.every((request) => request.url === FEED_URL), 'only the notice was requested');
  await w.fire();
  await w.fire();
  assert.equal(w.titles().length, 1, 'same version, same run: not asked again');
  assert.match(w.log(), /later was chosen for 3\.0\.1 in this run/u);
  w.stop();
  assert.equal(fs.existsSync(w.installerPath), false);
});

test('a newer version than the one put off is asked about again', async (t) => {
  let feed = goodFeed('3.0.1');
  const w = await world(t, { route: (url, headers) => routeFor({ feed })(url, headers), answers: [0, 0] });
  w.start();
  await w.fire();
  await w.fire();
  assert.equal(w.dialogs.length, 1);
  feed = goodFeed('3.0.2');
  await w.fire();
  assert.equal(w.dialogs.length, 2);
  assert.match(w.dialogs[1].message, /^3\.0\.2 版发布了/u);
});

test('update, then install: downloads into <root>\\updates, shows progress in the tray, asks again, starts the helper and quits', async (t) => {
  const w = await world(t, { answers: [1, 1], argv: ['electron.exe', '--remote-debugging-port=23455', '--some-other-flag'] });
  w.start();
  await w.fire();
  assert.deepEqual(w.titles(), ['凛祢有新版本', '新版本下载好了']);
  assert.deepEqual(plain(w.dialogs[1].buttons), ['稍后', '现在更新']);
  assert.deepEqual(fs.readFileSync(w.installerPath), INSTALLER.bytes, 'the verified installer sits in updates\\ under the install root');
  assert.equal(fs.existsSync(`${w.installerPath}.part`), false);
  assert.deepEqual(w.requests.map((request) => request.url), [FEED_URL, MODELSCOPE_INSTALLER],
    'the feed, then the first download source');
  assert.ok(w.tooltips.includes('凛祢 - 更新下载中 100%'));
  assert.equal(w.tooltips.at(-1), null, 'the usual tooltip is put back');
  assert.ok(w.transport.every((options) => options.httpsOnly === true && !options.testMode), 'every hop must be https in a real run');

  assert.equal(w.spawns.length, 1);
  const spawned = w.spawns[0];
  const scriptPath = path.join(w.updates, 'rinne-update.cmd');
  const cmd = path.join('C:\\Windows', 'System32', 'cmd.exe');
  assert.equal(spawned.command, cmd);
  assert.deepEqual(spawned.args, ['/d', '/v:off', '/s', '/c', `"start "" /b "${cmd}" /d /v:on /s /c ""!RINNE_UPDATE_SCRIPT!"""`],
    'the launcher runs start /b and exits at once; no path of the user is on the command line');
  assert.equal('detached' in spawned.options, false, 'a detached child has no console and the helper would hang in its first tasklist | find');
  assert.equal(spawned.options.windowsHide, true);
  assert.equal(spawned.options.windowsVerbatimArguments, true);
  assert.equal(spawned.options.argv0, `"${cmd}"`);
  assert.equal(spawned.options.stdio, 'ignore');
  assert.equal(spawned.child.unrefCalled, true);
  assert.equal(w.quits, 1);
  const { env } = spawned.options;
  assert.equal(env.KEEP_ME, 'yes', "the client's own environment goes along");
  assert.equal(env.RINNE_UPDATE_SCRIPT, scriptPath, 'the script path travels in the environment');
  assert.equal(env.RINNE_UPDATE_CANCEL, path.join(w.updates, 'rinne-update.cancel'));
  assert.equal(env.RINNE_UPDATE_PID, '4242');
  assert.equal(env.RINNE_UPDATE_INSTALLER, w.installerPath);
  assert.equal(env.RINNE_UPDATE_EXE, w.execPath);
  assert.equal(env.RINNE_UPDATE_APPDIR, path.dirname(w.execPath));
  assert.equal(env.RINNE_UPDATE_LOG, path.join(w.updates, 'update.log'));
  assert.equal(env.RINNE_UPDATE_VERSION, '3.0.1');
  assert.equal(env.RINNE_UPDATE_ARGS, '', 'a real run reopens without arguments, whatever the old command line was');
  const written = fs.readFileSync(scriptPath);
  assert.ok(written.every((byte) => byte < 0x80), 'the script on disk is ASCII only');
  assert.equal(written.toString('latin1'), update.buildUpdateScript());
  assert.equal(w.opened.length, 0);
});

test('the log has the time, the version, the source host and the result, and no addresses or query strings', async (t) => {
  const w = await world(t, { answers: [1, 1] });
  w.start();
  await w.fire();
  const log = w.log();
  const all = log.split('\r\n').filter(Boolean);
  const lines = all.filter((line) => !line.includes(' helper version='));
  assert.equal(all.length - lines.length, 2, 'the only other lines are the two the helper writes as proof that it runs');
  assert.ok(lines.every((line) => /^2026-12-09T05:00:00\.000Z version=3\.0\.0 [a-z]+( |$)/u.test(line)), log);
  assert.match(log, /feed host=raw\.githubusercontent\.com result=valid version=3\.0\.1/u);
  assert.match(log, /download start open-llm-vtuber-3\.0\.1-setup\.exe size=\d+ hosts=www\.modelscope\.cn,github\.com/u);
  assert.match(log, /download finished host=www\.modelscope\.cn/u);
  assert.match(log, /install starting the helper for 3\.0\.1/u);
  assert.match(log, /install helper started, closing the client \(launcher exited after \d+ ms; helper lines after \d+ and \d+ ms\)/u);
  assert.doesNotMatch(log, /https?:|\?|=[^ ]*\/|token|download=/u);
  assert.match(log, /^[\x20-\x7e\r\n]+$/u);
  assert.doesNotMatch(log, new RegExp(INSTALLER.sha256, 'u'), 'no checksum or key material in the log');
});

test('already downloaded and verified: not downloaded again, the install question comes straight away', async (t) => {
  const w = await world(t, { answers: [1] });
  await fsp.mkdir(w.updates, { recursive: true });
  await fsp.writeFile(w.installerPath, INSTALLER.bytes);
  w.start();
  await w.fire();
  assert.deepEqual(w.requests.map((request) => request.url), [FEED_URL], 'only the notice; the installer address is never requested');
  assert.deepEqual(w.titles(), ['新版本下载好了']);
  assert.equal(w.spawns.length, 1);
  assert.equal(w.quits, 1);
  assert.equal(w.tooltips.length, 0);
  assert.match(w.log(), /download already downloaded and verified, not downloading again/u);
});

test('"later" in the second dialog: this run does not ask again, the next run asks that dialog straight away', async (t) => {
  const first = await world(t, { answers: [1, 0] });
  first.start();
  await first.fire();
  assert.deepEqual(first.titles(), ['凛祢有新版本', '新版本下载好了']);
  assert.equal(first.spawns.length, 0);
  assert.equal(first.quits, 0);
  await first.fire();
  assert.equal(first.dialogs.length, 2, 'not asked again in this run');
  assert.ok(fs.existsSync(first.installerPath), 'the downloaded installer stays for the next run');
  // Next run: a new updater on the same folder finds the verified file and asks the install question directly.
  const next = await world(t, { answers: [0] });
  await fsp.mkdir(next.updates, { recursive: true });
  await fsp.copyFile(first.installerPath, next.installerPath);
  next.start();
  await next.fire();
  assert.deepEqual(next.titles(), ['新版本下载好了']);
  assert.equal(next.requests.filter((request) => request.url !== FEED_URL).length, 0);
});

test('a wrong download is thrown away and never installed; the fourth dialog offers the download page', async (t) => {
  const wrong = Buffer.alloc(INSTALLER.size, 7);
  const w = await world(t, { route: routeFor({ bytes: wrong }), answers: [1, 1] });
  w.start();
  await w.fire();
  assert.deepEqual(w.titles(), ['凛祢有新版本', '这次更新没有安装']);
  assert.deepEqual(plain(w.dialogs[1].buttons), ['知道了', '打开下载页']);
  assert.equal(fs.existsSync(w.installerPath), false, 'the file is gone');
  assert.equal(fs.existsSync(`${w.installerPath}.part`), false);
  assert.equal(w.spawns.length, 0);
  assert.equal(w.quits, 0);
  assert.deepEqual(w.opened, [PAGE]);
  assert.match(w.log(), /download mismatch host=github\.com reason=size or sha256 mismatch/u);
  assert.equal(w.tooltips.at(-1), null);
  assert.ok(!fs.existsSync(path.join(w.updates, 'rinne-update.cmd')), 'no helper script was written');

  const dismissed = await world(t, { route: routeFor({ bytes: wrong }), answers: [1, 0] });
  dismissed.start();
  await dismissed.fire();
  assert.deepEqual(dismissed.opened, []);
  assert.equal(dismissed.spawns.length, 0);

  const shorter = await world(t, { route: routeFor({ bytes: INSTALLER.bytes.subarray(0, INSTALLER.size - 10) }), answers: [1, 0] });
  shorter.start();
  await shorter.fire();
  assert.deepEqual(shorter.titles(), ['凛祢有新版本', '这次更新没有安装']);
  assert.equal(fs.existsSync(shorter.installerPath), false);
});

test('a download that cannot finish keeps the part already received, says so, and the next check carries on from it', async (t) => {
  let calls = 0;
  let healthy = false;
  const w = await world(t, { answers: [1, 0, 1, 0], route: (url, headers, signal, self) => {
    if (url === FEED_URL) return response(200, JSON.stringify(goodFeed()));
    if (healthy) return serveBytes(INSTALLER.bytes, headers);
    calls += 1;
    if (calls === 1) {
      return Object.assign(Readable.from((async function* partial() { yield INSTALLER.bytes.subarray(0, 1000); throw new Error('connection reset'); }())),
        { statusCode: 200, headers: {} });
    }
    return Promise.reject(new Error(`network down ${self.root}`));
  } });
  w.start();
  await w.fire();
  assert.deepEqual(w.titles(), ['凛祢有新版本', '更新没下载下来']);
  assert.deepEqual(plain(w.dialogs[1].buttons), ['知道了', '打开下载页']);
  assert.equal(fs.existsSync(w.installerPath), false);
  assert.equal(fs.statSync(`${w.installerPath}.part`).size, 1000, 'the part already received is kept');
  assert.equal(w.spawns.length, 0);
  assert.match(w.log(), /download failed host=\S+ reason=network down/u);
  healthy = true;
  await w.fire();
  assert.deepEqual(w.titles(), ['凛祢有新版本', '更新没下载下来', '凛祢有新版本', '新版本下载好了']);
  const resumed = w.requests.filter((request) => request.url === MODELSCOPE_INSTALLER).at(-1);
  assert.equal(resumed.headers.Range, 'bytes=1000-', 'the download carried on from the part');
  assert.deepEqual(fs.readFileSync(w.installerPath), INSTALLER.bytes);
  assert.equal(w.spawns.length, 0, 'the second install question was answered with later');
});

test('when the helper cannot be started the client stays open, logs it, says so, and asks again next time', async (t) => {
  // answers: update, install now, then "OK" on the fifth dialog; at the next check: later
  const w = await world(t, { answers: [1, 1, 0, 0], spawnFails: true });
  w.start();
  await w.fire();
  assert.equal(w.spawns.length, 1);
  assert.equal(w.quits, 0, 'the client is not closed when nothing will reopen it');
  assert.match(w.log(), /install the helper did not start: spawn failed: spawn failed; will ask again next time/u);
  assert.deepEqual(w.titles(), ['凛祢有新版本', '新版本下载好了', '这次没能更新']);
  const fifth = w.dialogs[2];
  assert.equal(fifth.type, 'warning');
  assert.equal(fifth.message, '安装程序没能启动，这次没有更新，凛祢照常运行。下次会再提醒；也可以打开下载页自己下载安装。');
  assert.deepEqual(plain(fifth.buttons), ['知道了', '打开下载页']);
  assert.equal(fifth.defaultId, 0);
  assert.equal(fifth.cancelId, 0);
  assert.deepEqual(w.opened, [], 'OK opens nothing');
  await w.fire();
  assert.deepEqual(w.titles(), ['凛祢有新版本', '新版本下载好了', '这次没能更新', '新版本下载好了'],
    'no later was chosen: the install question comes back at the next check');
});

test('the fifth dialog: its second button opens the download page; the English text is used for English; nothing is snoozed', async (t) => {
  const w = await world(t, { languages: ['en-US'], answers: [1, 1, 1, 0], spawnFails: true });
  w.start();
  await w.fire();
  assert.deepEqual(w.titles(), ['Rinne has a new version', 'The new version is downloaded', 'The update did not start']);
  assert.equal(w.dialogs[2].message, 'The installer could not be started, so nothing was updated and Rinne keeps running. You will be reminded next time, or you can open the download page and install it yourself.');
  assert.deepEqual(plain(w.dialogs[2].buttons), ['OK', 'Open download page']);
  assert.equal(w.dialogs[2].type, 'warning');
  assert.deepEqual(w.opened, [PAGE], 'the release page of the new version is opened');
  assert.equal(w.quits, 0);
  await w.fire();
  assert.equal(w.titles().at(-1), 'The new version is downloaded', 'asked again at the next check; the installer is already there');
  assert.equal(w.requests.filter((request) => request.url === GITHUB_INSTALLER).length, 1, 'English asks GitHub first; not downloaded a second time');
});

for (const [mode, reason] of [
  ['no-lines', /the helper did not write its first line within 0\.6 s/u],
  ['first-line-only', /the helper did not show that it can see the client within 0\.6 s/u],
  ['exit-1', /the launcher exited with code 1/u],
  ['no-exit', /the launcher did not finish within 0\.3 s/u],
]) {
  test(`the helper does not show that it runs [${mode}]: the client stays open, a stand-down file is left, the fifth dialog is shown`, async (t) => {
    const w = await world(t, { answers: [1, 1, 0], helperMode: mode });
    w.start();
    await w.fire();
    assert.equal(w.spawns.length, 1);
    assert.equal(w.quits, 0, 'the client must not close behind a helper that is not known to run');
    assert.match(w.log(), new RegExp(`install the helper did not start: ${reason.source}; will ask again next time`, 'u'));
    assert.doesNotMatch(w.log(), /helper started, closing the client/u);
    assert.equal(fs.readFileSync(path.join(w.updates, 'rinne-update.cancel'), 'ascii'), 'stand down\r\n');
    assert.deepEqual(w.titles(), ['凛祢有新版本', '新版本下载好了', '这次没能更新']);
    assert.ok(fs.existsSync(w.installerPath), 'the verified installer stays for the next try');
  });
}

test('the helper shows that it runs: the client closes, and no stand-down file is left', async (t) => {
  const w = await world(t, { answers: [1, 1] });
  // A leftover from an earlier failed try is gone afterwards: the check's cleanup removes it, and so does startHelper
  // (the helper start alone is tested above, with its own stale file).
  await fsp.mkdir(w.updates, { recursive: true });
  await fsp.writeFile(path.join(w.updates, 'rinne-update.cancel'), 'stand down\r\n');
  w.start();
  await w.fire();
  assert.equal(w.quits, 1);
  assert.equal(fs.existsSync(path.join(w.updates, 'rinne-update.cancel')), false);
  assert.deepEqual(w.titles(), ['凛祢有新版本', '新版本下载好了'], 'no fifth dialog');
});

test('a fifth dialog in a test run is answered from RINNE_TEST_UPDATE_ANSWERS and never opens a page', async (t) => {
  const feed = { ...goodFeed(), installer: { ...goodFeed().installer, sources: [{ host: 'test', url: TEST_INSTALLER_URL }] } };
  const w = await world(t, { env: { RINNE_TEST_UPDATE_FEED: TEST_FEED_URL, RINNE_TEST_UPDATE_ANSWERS: 'update,install,page' },
    route: routeFor({ feed }), helperMode: 'no-lines' });
  w.start();
  await w.fire();
  assert.equal(w.quits, 0);
  assert.match(w.log(), /dialog notstarted: test answer page/u);
  assert.match(w.log(), /download page requested \(not opened in a test run\)/u);
  assert.deepEqual(w.opened, []);
  assert.equal(w.dialogs.length, 0, 'no real dialog');
});

test('installers of this version or older, the finished helper script and a stand-down file are cleaned up; anything else stays', async (t) => {
  const w = await world(t, { route: routeFor({ feed: goodFeed('3.0.0') }) });
  await fsp.mkdir(w.updates, { recursive: true });
  const keep = ['open-llm-vtuber-3.0.2-setup.exe', 'notes.txt', 'update.log', 'open-llm-vtuber-3.0.1-setup.exe.bak', 'sub'];
  const drop = ['open-llm-vtuber-2.2.0-setup.exe', 'open-llm-vtuber-3.0.0-setup.exe', 'open-llm-vtuber-3.0.0-setup.exe.part',
    'RinneEdenR3Test-1.0.0-setup.exe', 'rinne-update.cmd', 'rinne-update.cancel'];
  await Promise.all([...keep.filter((name) => name !== 'sub'), ...drop].map((name) => fsp.writeFile(path.join(w.updates, name), 'x')));
  await fsp.mkdir(path.join(w.updates, 'sub'));
  await fsp.writeFile(path.join(w.updates, 'sub', 'open-llm-vtuber-1.0.0-setup.exe'), 'x');
  w.start();
  await w.fire();
  const left = (await fsp.readdir(w.updates)).sort();
  assert.deepEqual(left, [...keep].sort());
  assert.deepEqual((await fsp.readdir(path.join(w.updates, 'sub'))), ['open-llm-vtuber-1.0.0-setup.exe']);
  assert.match(w.log(), /cleanup removed the installer of version 2\.2\.0/u);
  assert.match(w.log(), /cleanup removed the finished helper script/u);
  assert.match(w.log(), /cleanup removed the stand-down marker/u);
});

// --------------------------------------------------------------------------------------------- test switches

test('RINNE_TEST_UPDATE_FEED: the test address replaces the manifest, the transport is the loopback one, answers press the buttons', async (t) => {
  const w = await world(t, {
    env: { RINNE_TEST_UPDATE_FEED: TEST_FEED_URL, RINNE_TEST_UPDATE_ANSWERS: 'update, install', RINNE_TEST_UPDATE_DELAY_MS: '5' },
    route: routeFor({ feed: { ...goodFeed(), installer: { ...goodFeed().installer, sources: [{ host: 'test', url: TEST_INSTALLER_URL }] } } }),
  });
  w.start();
  assert.deepEqual(w.pending().map((timer) => timer.ms), [5], 'the first check waits the shortened time');
  await w.fire();
  assert.deepEqual(w.pending().map((timer) => timer.ms), [5], 'and so does the interval');
  assert.deepEqual(w.requests.map((request) => request.url), [TEST_FEED_URL, TEST_INSTALLER_URL]);
  assert.ok(w.transport.every((options) => options.testMode === true && options.httpsOnly === undefined));
  assert.equal(w.dialogs.length, 0, 'no real dialog is shown');
  assert.equal(w.spawns.length, 1);
  assert.equal(w.quits, 1);
  assert.equal(w.spawns[0].options.env.RINNE_UPDATE_ARGS, '--remote-debugging-port=23455',
    'a test run reopens with the debugging port it was started with, and nothing else');
  assert.deepEqual(fs.readFileSync(w.installerPath), INSTALLER.bytes);
  const log = w.log();
  assert.match(log, /dialog found: test answer update/u);
  assert.match(log, /dialog ready: test answer install/u);
  assert.match(log, /start test feed active \(RINNE_TEST_UPDATE_FEED, RINNE_TEST_UPDATE_ANSWERS, RINNE_TEST_UPDATE_DELAY_MS\)/u);
  assert.doesNotMatch(log, /token|abc123|download=|987|\?/u, 'query strings stay out of the log');
});

test('test answers: later, ok and page; a missing answer is the harmless first button; the page is never opened in a test run', async (t) => {
  const later = await world(t, { env: { RINNE_TEST_UPDATE_FEED: TEST_FEED_URL, RINNE_TEST_UPDATE_ANSWERS: 'later' },
    route: routeFor({ feed: { ...goodFeed(), installer: { ...goodFeed().installer, sources: [{ host: 'test', url: TEST_INSTALLER_URL }] } } }) });
  later.start();
  await later.fire();
  assert.equal(later.requests.length, 1, 'later: only the notice');
  assert.equal(later.spawns.length, 0);
  await later.fire();
  assert.equal(later.requests.length, 2);
  assert.match(later.log(), /later was chosen for 3\.0\.1 in this run/u);

  const wrong = Buffer.alloc(INSTALLER.size, 9);
  const feed = { ...goodFeed(), installer: { ...goodFeed().installer, sources: [{ host: 'test', url: TEST_INSTALLER_URL }] } };
  const mismatch = await world(t, { env: { RINNE_TEST_UPDATE_FEED: TEST_FEED_URL, RINNE_TEST_UPDATE_ANSWERS: 'update,page' },
    route: routeFor({ feed, bytes: wrong }) });
  mismatch.start();
  await mismatch.fire();
  assert.match(mismatch.log(), /dialog mismatch: test answer page/u);
  assert.match(mismatch.log(), /download page requested \(not opened in a test run\)/u);
  assert.deepEqual(mismatch.opened, []);
  assert.equal(mismatch.spawns.length, 0);

  const exhausted = await world(t, { env: { RINNE_TEST_UPDATE_FEED: TEST_FEED_URL, RINNE_TEST_UPDATE_ANSWERS: 'update' },
    route: routeFor({ feed }) });
  exhausted.start();
  await exhausted.fire();
  assert.match(exhausted.log(), /dialog ready: test answer none \(first button\)/u);
  assert.equal(exhausted.spawns.length, 0, 'with no answer left the install question is answered with later');
});

test('test mode: a feed that names a real installer address is invalid, and the real debugging-port rule is digits only', async (t) => {
  const real = await world(t, { env: { RINNE_TEST_UPDATE_FEED: TEST_FEED_URL, RINNE_TEST_UPDATE_ANSWERS: 'update' },
    route: routeFor() });
  real.start();
  await real.fire();
  assert.equal(real.dialogs.length, 0);
  assert.equal(real.requests.length, 1);
  assert.match(real.log(), /feed host=127\.0\.0\.1 result=installer source url must use <address> port>/u);

  const feed = { ...goodFeed(), installer: { ...goodFeed().installer, sources: [{ host: 'test', url: TEST_INSTALLER_URL }] } };
  for (const argv of [['x', '--remote-debugging-port=abc'], ['x', '--remote-debugging-port=23455;calc'], ['x', '--remote-debugging-port=123456'],
    ['x', '--remote-debugging-address=0.0.0.0'], ['x']]) {
    const w = await world(t, { argv, env: { RINNE_TEST_UPDATE_FEED: TEST_FEED_URL, RINNE_TEST_UPDATE_ANSWERS: 'update,install' }, route: routeFor({ feed }) });
    w.start();
    await w.fire();
    assert.equal(w.spawns[0].options.env.RINNE_UPDATE_ARGS, '', argv.join(' '));
  }
});

test('accepting an update with Smart App Control on warns before any installer download', async (t) => {
  let reads = 0;
  const w = await world(t, {
    answers: [1, 0],
    readSmartAppControl: async () => { reads += 1; return 1; },
  });
  w.start();
  await w.fire();
  assert.equal(reads, 1);
  assert.deepEqual(w.requests.map(({ url }) => url), [FEED_URL]);
  assert.equal(w.spawns.length, 0);
  assert.equal(fs.existsSync(w.installerPath), false);
  assert.equal(w.dialogs.length, 2);
  assert.match(w.dialogs[1].message, /智能应用控制.*选「关」/u);
  assert.match(w.log(), /policy Smart App Control state=1; blocked download \(3\.0\.1\)/u);
});

test('a verified cached installer is blocked with scripted answers and a logged Smart App Control state', async (t) => {
  const feed = goodFeed();
  feed.installer.sources = [{ host: 'test', url: TEST_INSTALLER_URL }];
  const w = await world(t, {
    env: { RINNE_TEST_UPDATE_FEED: TEST_FEED_URL, RINNE_TEST_UPDATE_ANSWERS: 'install,ok' },
    route: routeFor({ feed }),
    readSmartAppControl: async () => 1,
  });
  await fsp.mkdir(w.updates, { recursive: true });
  await fsp.writeFile(w.installerPath, INSTALLER.bytes);

  w.start();
  await w.fire();

  assert.deepEqual(w.requests.map(({ url }) => url), [TEST_FEED_URL]);
  assert.deepEqual(w.dialogs, [], 'the test answer dismisses the warning without a real dialog');
  assert.equal(w.spawns.length, 0);
  assert.equal(w.quits, 0);
  assert.deepEqual(await fsp.readFile(w.installerPath), INSTALLER.bytes);
  assert.match(w.log(), /policy Smart App Control state=1; blocked install \(3\.0\.1\)/u);
  assert.match(w.log(), /dialog smart-app-control: test answer ok/u);
});

test('an evaluating Smart App Control policy allows both download and installation', async (t) => {
  let reads = 0;
  const w = await world(t, {
    answers: [1, 1],
    readSmartAppControl: async () => { reads += 1; return 2; },
  });
  w.start();
  await w.fire();
  assert.equal(reads, 2);
  assert.deepEqual(w.titles(), ['凛祢有新版本', '新版本下载好了']);
  assert.equal(w.spawns.length, 1);
  assert.equal(w.quits, 1);
  assert.doesNotMatch(w.log(), /policy Smart App Control/u);
});
