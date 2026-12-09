import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';

// Compile only these pure modules. No Electron, sockets, file writes or real environment.
function compile(file, modules = {}) {
  const module = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, {
    module, exports: module.exports, URL, process: { platform: 'win32', env: {} },
    require: (name) => {
      assert.ok(name in modules, `Unexpected dependency: ${name}`);
      return modules[name];
    },
  }, { filename: file });
  return module.exports;
}

const { parseManifest } = compile('src/main/first-run/manifest.ts');
const { assertTestUrl, validateTestManifestSources, readTestOptions } = compile(
  'src/main/first-run/test-options.ts', { 'node:path': path },
);
const raw = () => JSON.parse(fs.readFileSync('resources/rinne-runtime-manifest.json', 'utf8'));
const options = readTestOptions({ RINNE_TEST_RUNTIME_MANIFEST: 'G:\\tmp\\test-manifest.json' });
const forbiddenPorts = [12393, 12394, 12395, 9880, 6099, 6185, 26199, 22394, 22395, 26099, 26185, 7897, 40000];
const rejectedUrls = [
  ...forbiddenPorts.map((port) => `http://127.0.0.1:${port}/file`),
  'https://example.com/file', 'http://example.com:23454/file', 'http://localhost:23454/file',
  'https://127.0.0.1:23454/file', 'http://127.1:23454/file', 'http://2130706433:23454/file',
  'http://0x7f000001:23454/file', 'http://127.0.0.2:23454/file', 'http://[::1]:23454/file',
  'http://127.0.0.1:023454/file', 'http://127.0.0.1:0/file', 'http://127.0.0.1:65536/file',
  'http://127.0.0.1/file', 'http://user:pass@127.0.0.1:23454/file',
  'http://127.0.0.1:23454@outside.invalid/file', 'http://127.0.0.1:23454/file#fragment',
  'http://127.0.0.1:23454\\@outside.invalid/file', ' http://127.0.0.1:23454/file',
  'http://127.0.0.1:23454/file\n', 'http://127.0.0.1:23454/file\u0000', '//127.0.0.1:23454/file',
];

function loopbackManifest() {
  const manifest = raw();
  manifest.pieces.forEach((piece) => piece.files.forEach((file) => file.sources.forEach((source) => {
    if (source.url !== null) {
      source.url = `http://127.0.0.1:23454/${piece.id}/${source.form ? 'asr.tar.bz2' : file.path ?? file.name}`;
    }
  })));
  return parseManifest(manifest);
}

test('source validation is enabled only by the explicit test manifest override', () => {
  const production = parseManifest(raw());
  assert.doesNotThrow(() => validateTestManifestSources(production, {}));
  const otherOptions = readTestOptions({ RINNE_TEST_DEFAULT_ROOT: 'G:\\tmp\\test-root' });
  assert.doesNotThrow(() => validateTestManifestSources(production, otherOptions));
  assert.throws(() => validateTestManifestSources(production, options), /test manifest source/);
});

test('loopback manifest validates without mutation, preserves null sources and tar members', () => {
  const manifest = loopbackManifest();
  const before = JSON.stringify(manifest);
  validateTestManifestSources(manifest, options);
  assert.equal(JSON.stringify(manifest), before);
  const nulls = (input) => input.pieces.flatMap((piece, i) => piece.files.flatMap((file, j) => file.sources
    .flatMap((source, k) => (source.url === null ? [[i, j, k]] : []))));
  assert.deepEqual(nulls(manifest), nulls(raw()));
  const asr = manifest.pieces[2];
  assert.equal(asr.files[0].sources[2].url, asr.files[1].sources[2].url);
  assert.notEqual(asr.files[0].sources[2].member, asr.files[1].sources[2].member);
});

test('all source positions, including background and shared tar fallback, are checked', () => {
  const baseline = loopbackManifest();
  baseline.pieces.forEach((piece, i) => piece.files.forEach((file, j) => file.sources.forEach((_source, k) => {
    const manifest = loopbackManifest();
    manifest.pieces[i].files[j].sources[k].url = 'https://outside.invalid/should-not-request';
    assert.throws(() => validateTestManifestSources(manifest, options), /test manifest source/);
  })));
});

test('test URLs allow paths and queries but reject external hosts, aliases and protected ports', async (t) => {
  for (const url of ['http://127.0.0.1:23454', 'http://127.0.0.1:23454/a/b?part=1',
    'http://127.0.0.1:65535/file', 'http://127.0.0.1:80/file']) {
    assert.doesNotThrow(() => assertTestUrl(url));
  }
  for (const url of rejectedUrls) {
    await t.test(JSON.stringify(url), () => {
      assert.throws(() => assertTestUrl(url), /allowed port/);
      const manifest = loopbackManifest();
      manifest.pieces[4].files[0].sources[0].url = url;
      assert.throws(() => validateTestManifestSources(manifest, options), /allowed port/);
    });
  }
});

test('the approved manifest is kept binary under autocrlf', () => {
  assert.match(fs.readFileSync('.gitattributes', 'utf8'),
    /^\/resources\/rinne-runtime-manifest\.json\s+-text\s*$/m);
  assert.equal(createHash('sha256').update(fs.readFileSync('resources/rinne-runtime-manifest.json')).digest('hex'),
    '555c663e531f8b3807721fb764fd394738a5d2a71205ffe75c5a17825d2c714e');
});
