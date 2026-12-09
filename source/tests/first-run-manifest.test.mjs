import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import ts from 'typescript';

// No Electron, HTTP, child process, disk fixture writes or real environment in these modules.
function compile(file, modules = {}, globals = {}) {
  const module = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, {
    module, exports: module.exports, URL,
    process: { env: {}, platform: 'win32' },
    require: (name) => {
      assert.ok(name in modules, `Unexpected dependency: ${name}`);
      return modules[name];
    },
    ...globals,
  }, { filename: file });
  return module.exports;
}

const { parseManifest, orderedSources, orderedUpdateSources } = compile('src/main/first-run/manifest.ts');
const { readTestOptions } = compile('src/main/first-run/test-options.ts', { 'node:path': path });
const manifestBytes = fs.readFileSync('resources/rinne-runtime-manifest.json');
const raw = () => JSON.parse(manifestBytes.toString('utf8'));
const plain = (value) => JSON.parse(JSON.stringify(value));

test('bundled r3 is byte-for-byte the approved manifest and has exact stage byte totals', () => {
  assert.equal(createHash('sha256').update(manifestBytes).digest('hex'),
    '555c663e531f8b3807721fb764fd394738a5d2a71205ffe75c5a17825d2c714e');
  const input = raw();
  const manifest = parseManifest(input);
  assert.deepEqual(plain(manifest), input);
  assert.deepEqual(plain(parseManifest(manifestBytes.toString('utf8'))), input);
  assert.equal(manifest.pieces.length, 11);
  const sum = (stage) => manifest.pieces.filter((piece) => piece.stage === stage)
    .reduce((total, piece) => total + piece.files.reduce((bytes, file) => bytes + file.size, 0), 0);
  assert.equal(sum('first'), 3513003453);
  assert.equal(sum('background'), 1635818203);
  assert.equal(manifest.pieces.filter((piece) => piece.stage === 'first').length, 5);
  assert.equal(manifest.pieces.filter((piece) => piece.stage === 'background').length, 6);
  manifest.pieces[0].files[0].sources[0].host = 'changed';
  assert.equal(input.pieces[0].files[0].sources[0].host, 'modelscope');
});

test('unuploaded null sources are skipped and an empty usable list remains valid', () => {
  const manifest = parseManifest(raw());
  const python = manifest.pieces[0].files[0].sources;
  assert.deepEqual(plain(orderedSources(python, 'zh-CN')).map((source) => source.host), ['modelscope', 'github']);
  assert.deepEqual(plain(orderedSources(python.map((source) => ({ ...source, url: null })), 'zh-CN')), []);
  const file = manifest.pieces[2].files[0];
  file.sources.splice(1, 0, { host: 'unuploaded', url: null });
  assert.equal(orderedSources(file.sources, 'en-US').length, 3);
  assert.ok(orderedSources(file.sources, 'en-US').every((source) => typeof source.url === 'string'));
});

test('stage fallback preserves r1 behavior and ready_file rejects unsafe paths', () => {
  const input = raw();
  input.pieces.forEach(p => { delete p.stage; });
  const result = parseManifest(input);
  assert.ok(result.pieces.every(p => p.stage === (p.id.startsWith('bge-') ? 'background' : 'first')));
  for (const file of ['../escape', 'C:/escape', 'sub\\escape', 'NUL', '/absolute', '']) {
    const input = raw(); input.pieces[0].ready_file = file;
    assert.throws(() => parseManifest(input), /ready_file/);
  }
});

test('language ordering is stable, considers system preferences, and never mutates sources', () => {
  const sources = parseManifest(raw()).pieces[3].files[0].sources;
  const original = plain(sources);
  for (const languages of ['zh', 'zh-CN', 'ZH-TW', ['en-US', 'zh-HK']]) {
    assert.deepEqual(plain(orderedSources(sources, languages)).map((source) => source.host),
      ['modelscope', 'hf-mirror', 'huggingface']);
  }
  for (const languages of ['en-US', ['ja-JP', 'en-US'], []]) {
    assert.deepEqual(plain(orderedSources(sources, languages)).map((source) => source.host),
      ['hf-mirror', 'huggingface', 'modelscope']);
  }
  assert.deepEqual(plain(sources), original);
});

test('ASR members share the tar.bz2 URL and archive size but retain per-file hashes and sizes', () => {
  const asr = parseManifest(raw()).pieces[2];
  const members = asr.files.map((file) => file.sources.find((source) => source.form === 'tar.bz2'));
  assert.equal(members[0].url, members[1].url);
  assert.equal(members[0].archive_size, 1_047_870_769);
  assert.equal(members[1].archive_size, members[0].archive_size);
  assert.ok(members[0].member.endsWith('/model.onnx'));
  assert.ok(members[1].member.endsWith('/tokens.txt'));
  assert.notEqual(asr.files[0].sha256, asr.files[1].sha256);
  assert.equal(asr.files[1].size, 315_894);
});

const invalidManifests = [
  ['schema missing', (m) => { delete m.schema_version; }],
  ['schema string', (m) => { m.schema_version = '1'; }],
  ['schema unsupported', (m) => { m.schema_version = 2; }],
  ['release missing', (m) => { delete m.runtime_release; }],
  ['pieces missing', (m) => { delete m.pieces; }],
  ['pieces empty', (m) => { m.pieces = []; }],
  ['id empty', (m) => { m.pieces[0].id = ''; }],
  ['id path', (m) => { m.pieces[0].id = '../python'; }],
  ['id duplicate', (m) => { m.pieces[1].id = m.pieces[0].id; }],
  ['kind invalid', (m) => { m.pieces[0].kind = 'zip'; }],
  ['stage invalid', (m) => { m.pieces[0].stage = 'later'; }],
  ['version missing', (m) => { delete m.pieces[0].version; }],
  ['target duplicate ignoring case', (m) => { m.pieces[1].target = 'PYTHON'; }],
  ['maximum path invalid', (m) => { m.pieces[0].max_relative_path = 0; }],
  ['files absent', (m) => { delete m.pieces[0].files; }],
  ['files empty', (m) => { m.pieces[0].files = []; }],
  ['file null', (m) => { m.pieces[0].files[0] = null; }],
  ['name missing for archive', (m) => { delete m.pieces[0].files[0].name; }],
  ['archive name must be flat', (m) => { m.pieces[0].files[0].name = 'nested/a.7z'; }],
  ['path missing for loose file', (m) => { delete m.pieces[2].files[0].path; }],
  ['archive with both name and path', (m) => { m.pieces[0].files[0].path = 'a.7z'; }],
  ['loose file with both name and path', (m) => { m.pieces[2].files[0].name = 'a.onnx'; }],
  ['duplicate file ignoring case', (m) => { m.pieces[2].files[1].path = 'MODEL.ONNX'; }],
  ['size negative', (m) => { m.pieces[0].files[0].size = -1; }],
  ['size fraction', (m) => { m.pieces[0].files[0].size = 1.5; }],
  ['size unsafe', (m) => { m.pieces[0].files[0].size = Number.MAX_SAFE_INTEGER + 1; }],
  ['size string', (m) => { m.pieces[0].files[0].size = '123'; }],
  ['hash missing', (m) => { delete m.pieces[0].files[0].sha256; }],
  ['hash malformed', (m) => { m.pieces[0].files[0].sha256 = 'g'.repeat(64); }],
  ['sources missing', (m) => { delete m.pieces[0].files[0].sources; }],
  ['sources object', (m) => { m.pieces[0].files[0].sources = {}; }],
  ['source null object', (m) => { m.pieces[2].files[0].sources[0] = null; }],
  ['host missing', (m) => { delete m.pieces[2].files[0].sources[0].host; }],
  ['url missing', (m) => { delete m.pieces[2].files[0].sources[0].url; }],
  ['extracted missing', (m) => { delete m.pieces[0].extracted; }],
  ['extracted file count invalid', (m) => { m.pieces[0].extracted.files = 0; }],
  ['extracted byte count invalid', (m) => { m.pieces[0].extracted.bytes = -1; }],
  ['hub_ref outside target', (m) => { m.pieces[3].hub_ref.path = 'elsewhere/refs/main'; }],
  ['hub_ref empty value', (m) => { m.pieces[3].hub_ref.value = ''; }],
  ['hub_ref conflicts with file', (m) => {
    m.pieces[3].hub_ref.path = `${m.pieces[3].target}/${m.pieces[3].files[0].path}`;
  }],
  ['shared archive size disagrees', (m) => { m.pieces[2].files[1].sources[2].archive_size += 1; }],
];
test('malformed manifest fields are rejected', async (t) => {
  for (const [label, mutate] of invalidManifests) {
    await t.test(label, () => {
      const input = raw();
      mutate(input);
      assert.throws(() => parseManifest(input));
    });
  }
  for (const value of [null, [], true, 7, '{}', 'not JSON']) assert.throws(() => parseManifest(value));
});

test('every destination and tar member rejects unsafe Windows relative paths', async (t) => {
  const paths = ['', '/absolute', '//server/share', 'G:/absolute', 'G:relative',
    '\\rooted', '\\\\server\\share', '../escape', 'nested/../escape', './file', 'a//b',
    'a\\..\\b', 'a/', 'a/CON.txt', 'a/NUL', 'a/COM1.bin', 'a/LPT9', 'a/COM¹',
    'a/file:stream', 'a/space ', 'a/dot.', 'a/what?', 'a/a*b', 'a/a<b', 'a/a>b', 'a/a|b',
    'a/a"b', 'a/\u0000b', 'a/\nb', '%2e%2e/escape'];
  for (const unsafe of paths) {
    await t.test(JSON.stringify(unsafe), () => {
      const mutations = [
        (m) => { m.pieces[0].target = unsafe; },
        (m) => { m.pieces[0].files[0].name = unsafe; },
        (m) => { m.pieces[2].files[0].path = unsafe; },
        (m) => { m.pieces[2].files[0].sources[2].member = unsafe; },
        (m) => { m.pieces[3].hub_ref.path = unsafe; },
      ];
      for (const mutate of mutations) {
        const input = raw();
        mutate(input);
        assert.throws(() => parseManifest(input));
      }
    });
  }
});

test('source forms, URLs and required tar metadata are validated', async (t) => {
  for (const url of ['', 'relative/file', '//example.com/file', 'file:///G:/file', 'ftp://a/b',
    'https://user:pass@example.com/a', 'https://example.com/a#part', 'https://example.com/a b',
    'https://example.com\\file']) {
    await t.test(url || 'empty URL', () => {
      const input = raw();
      input.pieces[2].files[0].sources[0].url = url;
      assert.throws(() => parseManifest(input));
    });
  }
  const mutations = [
    (s) => { s.form = 'zip'; },
    (s) => { s.form = null; },
    (s) => { delete s.archive_size; },
    (s) => { s.archive_size = 0; },
    (s) => { s.archive_size = 1.5; },
    (s) => { delete s.member; },
    (s) => { delete s.form; },
  ];
  for (const mutate of mutations) {
    const input = raw();
    mutate(input.pieces[2].files[0].sources[2]);
    assert.throws(() => parseManifest(input));
  }
  const direct = raw();
  direct.pieces[2].files[0].sources[0].member = 'unexpected';
  assert.throws(() => parseManifest(direct));
});

const pathOptions = [
  ['RINNE_TEST_RUNTIME_MANIFEST', 'runtimeManifest'],
  ['RINNE_TEST_APP_SOURCE', 'appSource'],
  ['RINNE_TEST_DEFAULT_ROOT', 'defaultRoot'],
  ['RINNE_TEST_PICK_FOLDER', 'pickFolder'],
];

test('test options default to no overrides and do not log without active switches', () => {
  const logs = [];
  assert.deepEqual(plain(readTestOptions({}, (line) => logs.push(line))), {});
  assert.deepEqual(plain(readTestOptions()), {});
  assert.deepEqual(logs, []);
});

test('all test paths require an absolute path and failures do not invoke the log callback', async (t) => {
  for (const [name, key] of pathOptions) {
    await t.test(name, () => {
      for (const absolute of ['G:\\tmp\\first-run\\fixture', 'G:/tmp/first-run/fixture', '\\\\server\\share\\fixture']) {
        const logs = [];
        assert.equal(readTestOptions({ [name]: absolute }, (line) => logs.push(line))[key], absolute);
        assert.equal(logs.length, 1);
        assert.ok(logs[0].includes(name));
        assert.ok(!logs[0].includes(absolute));
      }
      for (const relative of ['', '.', '..', 'fixture.json', '../fixture', 'G:fixture',
        '\\fixture', '/fixture', ' G:\\tmp\\fixture', 'G:\\tmp\\bad\u0000path']) {
        const logs = [];
        assert.throws(() => readTestOptions({ [name]: relative }, (line) => logs.push(line)),
          new RegExp(name));
        assert.deepEqual(logs, []);
      }
    });
  }
});

test('test DeepSeek URL only allows an explicit safe loopback HTTP port', async (t) => {
  const name = 'RINNE_TEST_DEEPSEEK_BASE_URL';
  for (const port of [23453, 23456, 65535]) {
    const url = `http://127.0.0.1:${port}`;
    assert.equal(readTestOptions({ [name]: url }).deepseekBaseUrl, url);
    assert.equal(readTestOptions({ [name]: `${url}/` }).deepseekBaseUrl, url);
  }
  const forbidden = [12393, 12394, 12395, 9880, 6099, 6185, 26199, 22394, 22395, 26099, 26185, 7897, 40000];
  const invalid = forbidden.map((port) => `http://127.0.0.1:${port}`).concat([
    'https://api.deepseek.com', 'http://example.com:23453', 'http://localhost:23453',
    'http://[::1]:23453', 'https://127.0.0.1:23453', 'http://127.1:23453',
    'http://2130706433:23453', 'http://127.0.0.2:23453', 'http://127.0.0.1',
    'http://127.0.0.1:0', 'http://127.0.0.1:65536', 'http://127.0.0.1:023453',
    'http://user@127.0.0.1:23453', 'http://127.0.0.1:23453/models',
    'http://127.0.0.1:23453?url=http://example.com', 'http://127.0.0.1:23453#frag',
    'http://127.0.0.1:23453\\@example.com', ' http://127.0.0.1:23453', '',
  ]);
  for (const url of invalid) {
    await t.test(url || 'empty URL', () => {
      assert.throws(() => readTestOptions({ [name]: url }), new RegExp(name));
    });
  }
});

test('timeouts may only shorten production windows and reject malformed values', () => {
  for (const [name, key, maximum] of [
    ['RINNE_TEST_STALL_TIMEOUT_MS', 'stallTimeoutMs', 30_000],
    ['RINNE_TEST_SLOW_WINDOW_MS', 'slowWindowMs', 120_000],
  ]) {
    assert.equal(readTestOptions({ [name]: '25' })[key], 25);
    assert.equal(readTestOptions({ [name]: String(maximum) })[key], maximum);
    for (const value of ['', '0', '-1', '1.5', 'NaN', 'Infinity', '1e2', ' 25', String(maximum + 1)]) {
      assert.throws(() => readTestOptions({ [name]: value }), new RegExp(name));
    }
  }
});

test('active switches invoke one log callback containing only names, after complete validation', () => {
  const env = Object.fromEntries(pathOptions.map(([name]) => [name, 'G:\\tmp\\first-run\\fixture']));
  env.RINNE_TEST_DEEPSEEK_BASE_URL = 'http://127.0.0.1:23453';
  env.RINNE_TEST_STALL_TIMEOUT_MS = '10';
  env.RINNE_TEST_SLOW_WINDOW_MS = '20';
  env.UNRELATED_SECRET = 'must never appear';
  const logs = [];
  const result = readTestOptions(env, (line) => logs.push(line));
  assert.equal(Object.keys(result).length, 7);
  assert.equal(logs.length, 1);
  for (const name of Object.keys(env).filter((key) => key.startsWith('RINNE_TEST_'))) {
    assert.ok(logs[0].includes(name));
  }
  assert.ok(!logs[0].includes('fixture'));
  assert.ok(!logs[0].includes('http://'));
  assert.ok(!logs[0].includes(env.UNRELATED_SECRET));
  const rejectedLogs = [];
  assert.throws(() => readTestOptions({ ...env, RINNE_TEST_DEEPSEEK_BASE_URL: 'https://example.com' },
    (line) => rejectedLogs.push(line)));
  assert.deepEqual(rejectedLogs, []);
});

// ------------------------------------------------------ update feed (MON-269)

const FEED_URL = 'https://raw.githubusercontent.com/kaidongli30-cpu/Open-LLM-VTuber-Rinne-Frontend/main/rinne-update.json';

test('the bundled manifest names where the newest release notice lives: ModelScope first for Chinese, GitHub first otherwise', () => {
  const manifest = parseManifest(raw());
  assert.equal(manifest.schema_version, 1);
  const modelscope = plain(manifest.update_feed.sources[0]);
  assert.equal(modelscope.host, 'modelscope');
  assert.match(modelscope.url, /^https:\/\/www\.modelscope\.cn\/api\/v1\/models\/[^/]+\/rinne-desktop\/repo\?Revision=master&FilePath=rinne-update\.json$/);
  assert.deepEqual(plain(manifest.update_feed), { sources: [modelscope, { host: 'github', url: FEED_URL }] });
  assert.deepEqual(plain(orderedUpdateSources(manifest, 'zh-CN')), [modelscope, { host: 'github', url: FEED_URL }]);
  assert.deepEqual(plain(orderedUpdateSources(manifest, 'en-US')), [{ host: 'github', url: FEED_URL }, modelscope]);
});

test('update_feed is optional: without it nothing is parsed or ordered, and the input stays untouched', () => {
  const input = raw();
  delete input.update_feed;
  const manifest = parseManifest(input);
  assert.equal('update_feed' in manifest, false);
  assert.deepEqual(plain(orderedUpdateSources(manifest, 'zh-CN')), []);
  assert.deepEqual(plain(orderedUpdateSources({}, [])), []);
  const withFeed = parseManifest(raw());
  withFeed.update_feed.sources[1].host = 'changed';
  assert.equal(raw().update_feed.sources[1].host, 'github');
});

test('update_feed: an empty list is valid; every address gets the runtime source checks and must be https or null', () => {
  const feed = (sources) => Object.assign(raw(), { update_feed: { sources } });
  assert.deepEqual(plain(parseManifest(feed([])).update_feed), { sources: [] });
  assert.deepEqual(plain(parseManifest(feed([{ host: 'later', url: null }])).update_feed.sources), [{ host: 'later', url: null }]);
  for (const [name, input, pattern] of [
    ['feed is null', Object.assign(raw(), { update_feed: null }), /update_feed must be an object/],
    ['feed is a list', Object.assign(raw(), { update_feed: [] }), /update_feed must be an object/],
    ['no sources key', Object.assign(raw(), { update_feed: {} }), /update_feed\.sources must be an array/],
    ['sources is not a list', feed('x'), /sources must be an array/],
    ['source is not an object', feed(['x']), /sources\[0\] must be an object/],
    ['empty host', feed([{ host: '', url: null }]), /host must be a non-empty string/],
    ['missing url', feed([{ host: 'h' }]), /url must be a non-empty string/],
    ['plain http', feed([{ host: 'h', url: 'http://example.com/rinne-update.json' }]), /must be an https URL or null/],
    ['credentials', feed([{ host: 'h', url: 'https://user:pw@example.com/a' }]), /without credentials or fragment/],
    ['fragment', feed([{ host: 'h', url: 'https://example.com/a#x' }]), /without credentials or fragment/],
    ['not a URL', feed([{ host: 'h', url: 'example.com/a' }]), /absolute HTTP\(S\) URL/],
    ['archive form', feed([{ host: 'h', url: FEED_URL, form: 'tar.bz2', archive_size: 1, member: 'a' }]), /must only have host and url/],
    ['stray archive size', feed([{ host: 'h', url: FEED_URL, archive_size: 1 }]), /require form/],
  ]) assert.throws(() => parseManifest(input), pattern, name);
});

test('update addresses follow the language rule of runtime downloads, and unuploaded ones are skipped', () => {
  const manifest = parseManifest(raw());
  manifest.update_feed.sources[0].url = 'https://www.modelscope.cn/models/example/resolve/master/rinne-update.json';
  const hosts = (languages) => plain(orderedUpdateSources(manifest, languages).map((item) => item.host));
  assert.deepEqual(hosts('zh-CN'), ['modelscope', 'github']);
  assert.deepEqual(hosts(['en-US', 'zh-Hans']), ['modelscope', 'github']);
  assert.deepEqual(hosts('en-US'), ['github', 'modelscope']);
  assert.deepEqual(hosts([]), ['github', 'modelscope']);
  manifest.update_feed.sources[0].url = null;
  assert.deepEqual(hosts('zh-CN'), ['github']);
});
