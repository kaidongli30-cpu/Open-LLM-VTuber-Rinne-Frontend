import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

// The Microsoft C++ runtime files the client puts beside each bundled python.exe (MON-293): only what is missing,
// never over a file that is already there, and a copy that fails is reported instead of stopping anything.
const project = fileURLToPath(new URL('../', import.meta.url));
const bundleDir = path.join(project, 'resources', 'vc-runtime');

function load(fsOverride = {}) {
  const module = { exports: {} };
  const source = fs.readFileSync(path.join(project, 'src/main/launcher/runtime-libs.ts'), 'utf8');
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInNewContext(js, {
    module, exports: module.exports,
    require: (id) => {
      if (id === 'node:fs') return { ...fs, ...fsOverride };
      if (id === 'node:path') return path;
      assert.fail(`runtime-libs.ts asked for ${id}`);
    },
  });
  return module.exports;
}

const plain = (value) => JSON.parse(JSON.stringify(value));
const mod = load();
const NAMES = plain(mod.RUNTIME_LIBRARY_FILES);

/** A bundle of ten small files, and two folders that each hold a python.exe, as in the installed runtime. */
function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'rinne-vc-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const bundle = path.join(base, 'resources', 'vc-runtime');
  fs.mkdirSync(bundle, { recursive: true });
  for (const name of NAMES) fs.writeFileSync(path.join(bundle, name), `bundled ${name}`);
  const backend = path.join(base, 'runtime', 'python');
  const voice = path.join(base, 'runtime', 'voice');
  for (const folder of [backend, voice]) {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'python.exe'), 'exe');
  }
  return { base, bundle, backend, voice, backendExe: path.join(backend, 'python.exe'), voiceExe: path.join(voice, 'python.exe') };
}

const filesIn = (folder) => fs.readdirSync(folder).sort();

test('the ten files of one set are what the client carries, and they are the ones listed with their checksums', () => {
  assert.deepEqual(NAMES, [
    'concrt140.dll', 'msvcp140.dll', 'msvcp140_1.dll', 'msvcp140_2.dll', 'msvcp140_atomic_wait.dll',
    'msvcp140_codecvt_ids.dll', 'vcomp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll', 'vcruntime140_threads.dll',
  ]);
  assert.deepEqual(filesIn(bundleDir).filter((name) => name.endsWith('.dll')), [...NAMES].sort(), 'no file more or less than the list');
  const listed = new Map(fs.readFileSync(path.join(bundleDir, 'README.txt'), 'utf8').split(/\r?\n/)
    .map((line) => line.match(/^([0-9a-f]{64})\s+(\S+\.dll)$/)).filter(Boolean).map((match) => [match[2], match[1]]));
  assert.deepEqual([...listed.keys()].sort(), [...NAMES].sort());
  for (const name of NAMES) {
    const bytes = fs.readFileSync(path.join(bundleDir, name));
    assert.equal(bytes.subarray(0, 2).toString('latin1'), 'MZ', `${name} is a program file`);
    assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), listed.get(name), `${name} is the file that was checked`);
  }
});

test('the files travel with the installer, unchanged by line-ending rules', () => {
  const builder = fs.readFileSync(path.join(project, 'electron-builder.yml'), 'utf8');
  assert.match(builder, /from:\s*resources\/vc-runtime\s*\r?\n\s*to:\s*vc-runtime\b/);
  const attributes = fs.readFileSync(path.join(project, '.gitattributes'), 'utf8');
  assert.match(attributes, /\/resources\/vc-runtime\/\*\.dll\s+-text/);
  // Both places that start the Python programs look for the files in the same folder of the installed client.
  for (const file of ['src/main/index.ts', 'src/main/first-run/controller.ts']) {
    assert.match(fs.readFileSync(path.join(project, file), 'utf8'), /'vc-runtime'|"vc-runtime"/, file);
  }
});

test('what is missing beside each python.exe is copied, once, and nothing else is written', (t) => {
  const f = fixture(t);
  const lines = [];
  const before = filesIn(f.backend);
  const result = plain(mod.ensureRuntimeLibraries(f.bundle, [f.backendExe, f.voiceExe], (line) => lines.push(line)));
  assert.deepEqual(result.problems, []);
  assert.equal(result.copied.length, 20);
  for (const folder of [f.backend, f.voice]) {
    assert.deepEqual(filesIn(folder), ['python.exe', ...NAMES].sort());
    for (const name of NAMES) assert.equal(fs.readFileSync(path.join(folder, name), 'utf8'), `bundled ${name}`);
  }
  assert.deepEqual(before, ['python.exe']);
  assert.equal(lines.filter((line) => line.startsWith('runtime library added: ')).length, 20, 'each copy is in the log');
  assert.deepEqual(filesIn(path.join(f.base, 'runtime')), ['python', 'voice'], 'no other folder was touched');
  assert.deepEqual(filesIn(f.bundle), [...NAMES].sort(), 'the bundle itself is left as it was');
  // A second start finds everything in place and does nothing at all.
  const again = plain(mod.ensureRuntimeLibraries(f.bundle, [f.backendExe, f.voiceExe]));
  assert.deepEqual(again, { copied: [], problems: [] });
});

test('a file that is already there is never replaced, newer or not, and the rest are still added', (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.backend, 'msvcp140.dll'), 'a newer copy that came with the program');
  fs.writeFileSync(path.join(f.backend, 'vcruntime140.dll'), 'the program\'s own runtime');
  const modified = fs.statSync(path.join(f.backend, 'msvcp140.dll')).mtimeMs;
  const result = plain(mod.ensureRuntimeLibraries(f.bundle, [f.backendExe]));
  assert.equal(fs.readFileSync(path.join(f.backend, 'msvcp140.dll'), 'utf8'), 'a newer copy that came with the program');
  assert.equal(fs.readFileSync(path.join(f.backend, 'vcruntime140.dll'), 'utf8'), 'the program\'s own runtime');
  assert.equal(fs.statSync(path.join(f.backend, 'msvcp140.dll')).mtimeMs, modified);
  assert.equal(result.copied.length, 8);
  assert.ok(!result.copied.some((file) => file.endsWith('msvcp140.dll') && !file.endsWith('_1.dll') && !file.endsWith('_2.dll')));
  assert.equal(fs.readFileSync(path.join(f.backend, 'msvcp140_1.dll'), 'utf8'), 'bundled msvcp140_1.dll');
  assert.deepEqual(result.problems, []);
});

test('a copy that appears between the look and the copy is not overwritten either', (t) => {
  const f = fixture(t);
  const raced = load({
    copyFileSync: (from, to, flags) => {
      // Another program wins the race for this one file; the exclusive flag makes the copy refuse.
      if (path.basename(to) === 'msvcp140.dll' && !fs.existsSync(to)) fs.writeFileSync(to, 'written by someone else');
      return fs.copyFileSync(from, to, flags);
    },
  });
  const result = plain(raced.ensureRuntimeLibraries(f.bundle, [f.backendExe]));
  assert.equal(fs.readFileSync(path.join(f.backend, 'msvcp140.dll'), 'utf8'), 'written by someone else');
  assert.deepEqual(result.problems, [], 'losing the race is not a problem');
  assert.equal(result.copied.length, 9);
});

test('a python.exe that is not there is skipped, and one folder is filled only once', (t) => {
  const f = fixture(t);
  const result = plain(mod.ensureRuntimeLibraries(f.bundle, [path.join(f.base, 'runtime', 'nowhere', 'python.exe'), f.backendExe, f.backendExe]));
  assert.equal(result.copied.length, 10);
  assert.ok(!fs.existsSync(path.join(f.base, 'runtime', 'nowhere')), 'no folder is made for a program that is not installed');
  assert.deepEqual(filesIn(f.voice), ['python.exe']);
  assert.deepEqual(plain(mod.ensureRuntimeLibraries(f.bundle, [])), { copied: [], problems: [] });
});

test('a copy that fails is named with its cause and never stops the others or throws', (t) => {
  const causes = [['EACCES', 'denied'], ['EPERM', 'denied'], ['EBUSY', 'denied'], ['ENOSPC', 'full'], ['ENOENT', 'missing'], ['EIO', 'other'], [undefined, 'other']];
  for (const [code, reason] of causes) {
    const f = fixture(t);
    const lines = [];
    const failing = load({
      copyFileSync: (from, to, flags) => {
        if (path.basename(to) === 'msvcp140.dll') throw Object.assign(new Error(`${code}: copy failed, copyfile '${from}' -> '${to}'`), code ? { code } : {});
        return fs.copyFileSync(from, to, flags);
      },
    });
    const result = plain(failing.ensureRuntimeLibraries(f.bundle, [f.backendExe, f.voiceExe], (line) => lines.push(line)));
    assert.deepEqual(result.problems, [
      { file: 'msvcp140.dll', folder: f.backend, reason },
      { file: 'msvcp140.dll', folder: f.voice, reason },
    ], String(code));
    assert.equal(result.copied.length, 18, 'the other nine files in each folder were still added');
    assert.ok(lines.some((line) => line.startsWith('runtime library could not be added') && line.includes('msvcp140.dll') && line.includes(reason)), 'the cause is in the log');
    assert.ok(!fs.existsSync(path.join(f.backend, 'msvcp140.dll')));
  }
});

test('a file missing from the bundle itself is a problem, not a crash', (t) => {
  const f = fixture(t);
  fs.rmSync(path.join(f.bundle, 'vcomp140.dll'));
  const result = plain(mod.ensureRuntimeLibraries(f.bundle, [f.backendExe]));
  assert.deepEqual(result.problems, [{ file: 'vcomp140.dll', folder: f.backend, reason: 'missing' }]);
  assert.equal(result.copied.length, 9);
});

test('a client that has no runtime folder says so once in the log: no problem, no file written, no line for each file', (t) => {
  const f = fixture(t);
  const notThere = path.join(f.base, 'resources', 'not-there');
  const aFile = path.join(f.bundle, 'msvcp140.dll');
  for (const bundle of [notThere, aFile]) {
    const lines = [];
    const result = plain(mod.ensureRuntimeLibraries(bundle, [f.backendExe], (line) => lines.push(line)));
    assert.deepEqual(result, { copied: [], problems: [] }, bundle);
    assert.equal(lines.length, 1, `one line, not one for each of the ten files: ${lines.join(' | ')}`);
    assert.ok(lines[0].includes(bundle) && !/ENOENT|could not be added/.test(lines[0]), lines[0]);
  }
  assert.deepEqual(filesIn(f.backend), ['python.exe']);
  assert.deepEqual(filesIn(f.voice), ['python.exe']);
  // Each program is asked about on its own, so each start gives one line per program.
  const lines = [];
  mod.ensureRuntimeLibraries(notThere, [f.backendExe], (line) => lines.push(line));
  mod.ensureRuntimeLibraries(notThere, [f.voiceExe], (line) => lines.push(line));
  assert.equal(lines.length, 2);
  // With no python.exe there is nothing to fill and nothing to say; the folder being there again fills as before.
  const quiet = [];
  assert.deepEqual(plain(mod.ensureRuntimeLibraries(notThere, [path.join(f.base, 'runtime', 'nowhere', 'python.exe')], (line) => quiet.push(line))), { copied: [], problems: [] });
  assert.deepEqual(quiet, []);
  assert.equal(plain(mod.ensureRuntimeLibraries(f.bundle, [f.backendExe])).copied.length, 10);
});

test('no sentence that mentions a runtime file shows more than the file, the part and the address of the installer', () => {
  for (const language of ['zh', 'en']) {
    const words = JSON.parse(fs.readFileSync(path.join(project, `src/renderer/src/locales/${language}/translation.json`), 'utf8')).launcher.errors;
    for (const key of ['runtimeDllFailed', 'runtimeDllCopyFailed']) {
      const params = [...words[key].matchAll(/\{\{(\w+)\}\}/g)].map((match) => match[1]);
      assert.ok(params.every((name) => ['part', 'file'].includes(name)), `${language} ${key}: ${params}`);
      assert.ok(words[key].includes('https://aka.ms/vc14/vc_redist.x64.exe'), `${language} ${key} names where to get it`);
      assert.ok(!/0x[0-9a-f]{4,}|exit code|退出码|DLL load failed|ImportError/i.test(words[key]), `${language} ${key} shows no raw error`);
    }
  }
});
