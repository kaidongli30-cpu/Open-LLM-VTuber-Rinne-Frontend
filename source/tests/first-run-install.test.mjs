import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const project = fileURLToPath(new URL('../', import.meta.url));
const cache = new Map();
function load(name, overrides) {
  if (!overrides && cache.has(name)) return cache.get(name);
  const module = { exports: {} };
  const source = readFileSync(path.join(project, 'src/main/first-run', `${name}.ts`), 'utf8');
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, {
    module, exports: module.exports, process, Buffer,
    require: (id) => overrides?.[id] || (id === './location' ? load('location') : require(id)),
  });
  if (!overrides) cache.set(name, module.exports);
  return module.exports;
}
const location = load('location');
const installer = load('installer');
const fixtureBase = os.tmpdir();
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(fixtureBase, 'install-'));
  t.after(async () => {
    const resolved = path.resolve(root);
    assert.ok(resolved.startsWith(`${path.resolve(fixtureBase)}${path.sep}`));
    await fs.rm(resolved, { recursive: true, force: true });
  });
  const ownership = { root, createdPaths: [] };
  return { root, ownership };
}
const hash = (text) => createHash('sha256').update(text).digest('hex');
async function download(context, name, text) {
  const directory = path.join(context.root, 'downloads');
  await location.ensureOwnedDirectory(context.ownership, directory, undefined, 'tree');
  const file = path.join(directory, name);
  await fs.writeFile(file, text);
  return file;
}
const release = 'test-r1';

test('root rules and fixed drive selection', () => {
  for (const value of ['G:\\' + 'a'.repeat(61), 'G:\\中文', 'G:\\a b', 'C:\\Windows\\test', 'G:\\..\\test', '\\\\host\\share']) {
    assert.throws(() => location.validateRootPath(value));
  }
  assert.equal(location.validateRootPath('G:\\' + 'a'.repeat(60)).length, 63);
  assert.equal(location.selectDefaultRoot([
    { root: 'C:\\', driveType: 3, freeBytes: 100 },
    { root: 'G:\\', driveType: 3, freeBytes: 200 },
    { root: 'U:\\', driveType: 2, freeBytes: 1000 },
    { root: 'N:\\', driveType: 4, freeBytes: 2000 },
  ]), 'G:\\RinneEden');
});

test('whole-drive selections and resumes validate the RinneEden child, never the drive root', async () => {
  const calls = [];
  const final = 'D:\\RinneEden';
  const stat = { isSymbolicLink: () => false };
  const fakeFs = {
    lstat: async (file) => {
      if (file === final) return stat;
      throw Object.assign(new Error('fixture missing'), { code: 'ENOENT' });
    },
    readdir: async (file) => { assert.equal(file, final); return []; },
    open: async (file, flags) => {
      assert.equal(path.win32.dirname(file), final);
      assert.equal(flags, 'wx');
      calls.push(file);
      return { close: async () => {} };
    },
    unlink: async () => {},
  };
  const checked = load('location', { 'node:fs/promises': fakeFs });
  for (const form of ['D:\\', 'D:', 'D:/', final]) {
    for (const resume of [false, true]) {
      const result = await checked.inspectLocation(form, { resume, freeBytes: async (base) => {
        assert.equal(base, final);
        return checked.MIN_FREE_BYTES;
      } });
      assert.equal(result.root, final);
    }
  }
  assert.equal(calls.length, 8);
  for (const form of ['D:\\', 'D:', 'D:/']) {
    assert.equal(checked.selectDefaultRoot([], form), final);
    assert.throws(() => checked.validateRootPath(form), /不能使用整个磁盘作为安装目录/);
  }
  for (const form of ['D:\\中文', 'D:\\a b']) {
    assert.throws(() => checked.validateRootPath(form), /有中文或空格/);
  }
  const limit = 'D:\\' + 'a'.repeat(60);
  assert.equal(checked.validateRootPath(limit).length, 63);
  await assert.rejects(checked.inspectLocation(limit + 'a'), /路径太长/);
  await assert.rejects(checked.inspectLocation('D:', { freeBytes: async () => 0 }), /空间不足/);
  const linked = load('location', { 'node:fs/promises': { ...fakeFs, lstat: async () => ({ isSymbolicLink: () => true }) } });
  await assert.rejects(linked.inspectLocation('D:/'), /符号链接/);
});

test('nonempty locations append RinneEden; old runtime/data are reused; space is checked', async (t) => {
  const context = await fixture(t);
  // The mandated evidence directory exceeds 63 chars. Map a virtual short root to it;
  // every actual read/write still stays in unit-fixtures.
  const short = 'G:\\Unit';
  const mapped = (value) => typeof value === 'string' && value.startsWith(short)
    ? context.root + value.slice(short.length) : value;
  const fakeFs = Object.fromEntries(['lstat', 'readdir', 'open', 'unlink'].map((name) =>
    [name, (first, ...args) => fs[name](mapped(first), ...args)]));
  const checkedLocation = load('location', { 'node:fs/promises': fakeFs });
  await fs.writeFile(path.join(context.root, 'user.txt'), 'keep');
  const enough = { freeBytes: async () => location.MIN_FREE_BYTES };
  assert.equal((await checkedLocation.inspectLocation(short, enough)).root, path.win32.join(short, 'RinneEden'));
  await fs.mkdir(path.join(context.root, 'data'));
  await fs.writeFile(path.join(context.root, 'data', 'conf.yaml'), 'fixture');
  const info = await checkedLocation.inspectLocation(short, enough);
  assert.equal(info.existingConfig, true);
  assert.equal(info.root, short);
  await assert.rejects(checkedLocation.inspectLocation(short, { freeBytes: async () => location.MIN_FREE_BYTES - 1 }), /空间不足/);
});

test('a new location asks for the full threshold; a continuing one only for what it still needs', async (t) => {
  const context = await fixture(t);
  const short = 'G:\\Unit';
  const mapped = (value) => typeof value === 'string' && value.startsWith(short)
    ? context.root + value.slice(short.length) : value;
  const fakeFs = Object.fromEntries(['lstat', 'readdir', 'open', 'unlink'].map((name) =>
    [name, (first, ...args) => fs[name](mapped(first), ...args)]));
  const checked = load('location', { 'node:fs/promises': fakeFs });
  const need = 3 * 1024 ** 3;
  const inspect = (free, needBytes) => checked.inspectLocation(short, { freeBytes: async () => free, needBytes });
  const asked = [];
  const continuing = async (root) => { asked.push(root); return need; };
  assert.equal((await inspect(need, continuing)).root, short);
  await assert.rejects(inspect(need - 1, continuing), (error) => error.need === need && error.free === need - 1);
  assert.deepEqual(asked, [short, short]);
  const elsewhere = async () => undefined;
  assert.equal(location.MIN_FREE_BYTES, 17 * 1024 ** 3);
  await assert.rejects(inspect(location.MIN_FREE_BYTES - 1, elsewhere), (error) => error.need === location.MIN_FREE_BYTES);
  assert.equal((await inspect(location.MIN_FREE_BYTES, elsewhere)).root, short);
  assert.equal((await inspect(0, async () => 0)).root, short);
});

test('archive stages, counts bytes, commits marker, skips completed marker, and removes owned download', async (t) => {
  const context = await fixture(t);
  const archive = await download(context, 'python.7z', 'archive');
  const piece = { id: 'python', version: 'r1', target: 'python',
    files: [{ name: 'python.7z', size: 7, sha256: hash('archive') }], extracted: { files: 1, bytes: 3 } };
  const options = { ...context, piece, manifestRelease: release, archives: [archive], sevenZip: 'unused',
    extract: async ({ output }) => { await fs.writeFile(path.join(output, 'python.exe'), 'abc'); } };
  const result = await installer.installArchive(options);
  assert.equal(result.skipped, false);
  assert.equal(await installer.markerMatches(context.root, piece, release), true);
  assert.equal(existsSync(archive), false);
  assert.equal((await installer.installArchive(options)).skipped, true);
});

test('bad extracted counts keep archive and registered partial for retry', async (t) => {
  const context = await fixture(t);
  const archive = await download(context, 'voice.001', 'a');
  const piece = { id: 'voice', version: 'r1', target: 'voice',
    files: [{ name: 'voice.001', size: 1, sha256: hash('a') }], extracted: { files: 1, bytes: 2 } };
  const options = { ...context, piece, manifestRelease: release, archives: [archive], sevenZip: 'unused' };
  await assert.rejects(installer.installArchive({ ...options,
    extract: async ({ output }) => { await fs.writeFile(path.join(output, 'bad'), 'x'); } }), /文件数或总字节/);
  assert.equal(existsSync(archive), true);
  await installer.installArchive({ ...options, extract: async ({ output }) => {
    assert.equal(existsSync(path.join(output, 'bad')), false);
    await fs.writeFile(path.join(output, 'good'), 'ok');
  } });
});

test('loose files commit bge refs without BOM/newline only after hashes match', async (t) => {
  const context = await fixture(t);
  const version = 'a'.repeat(40);
  const relative = `snapshots/${version}/model.bin`;
  const source = await download(context, 'model', 'model');
  const piece = { id: 'bge', version, target: 'models/bge',
    files: [{ path: relative, size: 5, sha256: hash('model') }], hub_ref: { path: 'models/bge/refs/main', value: version } };
  await installer.installFiles({ ...context, piece, manifestRelease: release, files: { [relative]: source } });
  const ref = await fs.readFile(path.join(context.root, 'runtime/models/bge/refs/main'));
  assert.equal(ref.length, 40);
  assert.equal(ref.toString(), version);
});

test('bad hashes and pre-aborted signal never create a final marker', async (t) => {
  const context = await fixture(t);
  const source = await download(context, 'tokens', 'bad');
  const piece = { id: 'asr', version: 'r1', target: 'models/asr', files: [{ path: 'tokens.txt', size: 3, sha256: hash('yes') }] };
  const options = { ...context, piece, manifestRelease: release, files: { 'tokens.txt': source } };
  await assert.rejects(installer.installFiles(options), /SHA256/);
  assert.equal(await installer.markerMatches(context.root, piece, release), false);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(installer.installFiles({ ...options, signal: controller.signal }), { name: 'AbortError' });
});

test('app copies only on version change and preserves source', async (t) => {
  const context = await fixture(t);
  const source = path.join(context.root, 'source');
  await fs.mkdir(source);
  await fs.writeFile(path.join(source, 'rinne-app.json'), JSON.stringify({ version: '1' }));
  await fs.writeFile(path.join(source, 'app.txt'), 'one');
  // What still has to leave is asked only when an installed program is about to be replaced.
  const asked = [];
  const options = { ...context, source, beforeReplace: async () => { asked.push(await fs.readFile(path.join(context.root, 'runtime/app/app.txt'), 'utf8')); } };
  assert.equal((await installer.installApp(options)).skipped, false);
  await fs.writeFile(path.join(source, 'app.txt'), 'two');
  assert.equal((await installer.installApp(options)).skipped, true);
  assert.deepEqual(asked, []);
  assert.equal(await fs.readFile(path.join(context.root, 'runtime/app/app.txt'), 'utf8'), 'one');
  await fs.writeFile(path.join(source, 'rinne-app.json'), JSON.stringify({ version: '2' }));
  assert.equal((await installer.installApp(options)).skipped, false);
  assert.equal(await fs.readFile(path.join(context.root, 'runtime/app/app.txt'), 'utf8'), 'two');
  assert.deepEqual(asked, ['one']);
});

test('location change waits cancellation, deletes only owned trees and preserves user data', async (t) => {
  const context = await fixture(t);
  await fs.mkdir(path.join(context.root, 'runtime'));
  await fs.mkdir(path.join(context.root, 'runtime', 'old'));
  await fs.mkdir(path.join(context.root, 'data'));
  await fs.writeFile(path.join(context.root, 'data', 'keep'), 'keep');
  const archive = await download(context, 'pending', 'download');
  let releaseCancel;
  const cancelled = new Promise((resolve) => { releaseCancel = resolve; });
  const changing = location.changeLocation({ ownership: context.ownership, nextRoot: context.root + '-next', initStarted: false,
    inspect: async (root) => ({ root, freeBytes: location.MIN_FREE_BYTES, existingConfig: false }),
    cancelAndWait: () => cancelled });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(existsSync(archive), true);
  releaseCancel();
  const next = await changing;
  assert.equal(next.createdPaths.length, 0);
  assert.equal(existsSync(archive), false);
  assert.equal(existsSync(path.join(context.root, 'runtime', 'old')), true);
  assert.equal(existsSync(path.join(context.root, 'data', 'keep')), true);
});

test('outside ownership and init gate reject cleanup', async (t) => {
  const context = await fixture(t);
  await download(context, 'keep', 'x');
  context.ownership.createdPaths.push({ path: path.resolve(context.root, '..'), kind: 'tree' });
  await assert.rejects(location.cleanupOwnedPaths(context.ownership), /根目录/);
  assert.equal(existsSync(path.join(context.root, 'downloads/keep')), true);
  await assert.rejects(location.changeLocation({ ownership: context.ownership, nextRoot: 'G:\\next', initStarted: true,
    cancelAndWait: async () => { throw new Error('must not run'); } }), /init/);
});

test('resuming a recorded root keeps downloads-only installation in the same location', async (t) => {
  const context = await fixture(t);
  await download(context, 'pending.part', 'partial');
  const short = 'G:\\Resume';
  const mapped = (value) => typeof value === 'string' && value.startsWith(short)
    ? context.root + value.slice(short.length) : value;
  const fakeFs = Object.fromEntries(['lstat', 'readdir', 'open', 'unlink'].map((name) =>
    [name, (first, ...args) => fs[name](mapped(first), ...args)]));
  const checkedLocation = load('location', { 'node:fs/promises': fakeFs });
  const info = await checkedLocation.inspectLocation(short, { resume: true,
    freeBytes: async () => location.MIN_FREE_BYTES * 2 });
  assert.equal(info.root, short);
  assert.equal(await fs.readFile(path.join(context.root, 'downloads', 'pending.part'), 'utf8'), 'partial');
});
