import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { existsSync, openSync, closeSync, readFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

// What the installer does with 7-Zip's output: it reads it in the right code page, and names the cause in a
// way the setup page can put into plain words. The real 7z.exe of the client runs here, on Windows only.
const require = createRequire(import.meta.url);
const project = fileURLToPath(new URL('../', import.meta.url));
const seven = path.join(project, 'resources', '7zip', '7z.exe');
const windowsOnly = { skip: process.platform === 'win32' ? false : 'the bundled 7z.exe runs on Windows only' };

function load(overrides = {}) {
  const module = { exports: {} };
  const read = (name) => readFileSync(path.join(project, 'src/main/first-run', `${name}.ts`), 'utf8');
  const run = (name, scope) => vm.runInNewContext(ts.transpileModule(read(name), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, scope);
  const location = { exports: {} };
  run('location', {
    module: location, exports: location.exports, process, Buffer, require: (id) => require(id),
  });
  run('installer', {
    module, exports: module.exports, process, Buffer, AbortController,
    require: (id) => (id in overrides ? overrides[id] : id === './location' ? location.exports : require(id)),
  });
  return module.exports;
}

const installer = load();

test('what 7-Zip printed is turned into one cause', () => {
  // The installer runs in its own context, so what it returns is compared by value.
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const diagnose = (...lines) => plain(installer.diagnoseSevenZip(2, lines));
  // The lines of a real run on Chinese Windows with a file held by another program (decoded as UTF-8).
  assert.deepEqual(diagnose(
    'ERROR: Cannot delete output file : 另一个程序正在使用此文件，进程无法访问。 : G:\\RinneEden\\runtime\\python.partial\\python310.dll',
    'Sub items Errors: 1'), { problem: 'busy', file: 'python310.dll' });
  assert.deepEqual(diagnose('ERROR: Cannot open output file : Access is denied. : C:\\Rinne\\a\\b\\msvcp140.dll'), { problem: 'busy', file: 'msvcp140.dll' });
  assert.deepEqual(diagnose('ERROR: Cannot open output file : 拒绝访问。 : C:\\Rinne\\a\\c.pyd'), { problem: 'busy', file: 'c.pyd' });
  assert.deepEqual(diagnose('ERROR: Cannot create output file : being used by another process.'), { problem: 'busy' });
  assert.deepEqual(diagnose('ERROR: G:\\Rinne\\x.bin : There is not enough space on the disk.'), { problem: 'full' });
  assert.deepEqual(diagnose('ERROR: G:\\Rinne\\x.bin : 磁盘空间不足。'), { problem: 'full' });
  assert.deepEqual(diagnose('ERROR: CRC Failed : x/y.bin'), { problem: 'bad' });
  assert.deepEqual(diagnose('ERROR: Data Error : x/y.bin'), { problem: 'bad' });
  assert.deepEqual(diagnose('ERROR: C:\\d\\a.7z', 'C:\\d\\a.7z', 'Cannot open the file as archive'), { problem: 'bad' });
  assert.deepEqual(diagnose('ERROR: Unexpected end of archive'), { problem: 'bad' });
  assert.deepEqual(plain(installer.diagnoseSevenZip(8, [])), { problem: 'memory' });
  assert.deepEqual(plain(installer.diagnoseSevenZip(null, [], true)), { problem: 'unavailable' });
  assert.deepEqual(diagnose('something nobody has seen'), { problem: 'other' });
  assert.deepEqual(diagnose(), { problem: 'other' });
  // "open the file as archive" is a damaged package, never a held file.
  assert.equal(diagnose('Cannot open the file as archive').problem, 'bad');
  // A file name is only taken from a path, never from the sentence.
  assert.deepEqual(diagnose('ERROR: Cannot open output file : Access is denied.'), { problem: 'busy' });
});

test('a failed run carries the cause and the file on the error, and the decoder is told what 7-Zip prints', windowsOnly, async (t) => {
  assert.ok(existsSync(seven), 'the bundled 7z.exe is part of the project');
  const seen = [];
  const spy = { spawn: (...args) => { seen.push(args[1]); return spawn(...args); }, spawnSync };
  const spied = load({ 'node:child_process': spy });
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'rinne-7z-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const source = path.join(base, 'source');
  await fs.mkdir(source);
  await fs.writeFile(path.join(source, 'data.txt'), 'new content '.repeat(200));
  const archive = path.join(base, 'a.7z');
  assert.equal(spawnSync(seven, ['a', archive, path.join(source, 'data.txt'), '-bso0']).status, 0);
  const output = path.join(base, 'out');
  await fs.mkdir(output);
  const target = path.join(output, 'data.txt');
  await fs.writeFile(target, 'old');
  // 0x10000000 is libuv's exclusive-lock flag: no other program may open or delete the file while it is held.
  const held = openSync(target, 0x10000000);
  let error;
  try { await spied.extract7z({ sevenZipPath: seven, archive, output }); } catch (caught) { error = caught; } finally { closeSync(held); }
  assert.ok(error, 'extraction into a held file fails');
  assert.equal(error.name, 'SevenZipError');
  assert.equal(error.problem, 'busy');
  assert.equal(error.file, 'data.txt');
  // Garbled text shows as U+FFFD once GBK bytes are read as UTF-8; with the right code page there is none.
  assert.ok(!error.message.includes('\ufffd'), `no garbled characters in: ${error.message}`);
  assert.ok(error.outputTail.every((line) => !line.includes('\ufffd')));
  assert.ok(seen[0].includes('-sccUTF-8'), 'the output is asked for in UTF-8');
  assert.equal(await fs.readFile(target, 'utf8'), 'old', 'the held file was left alone');
  // Once it is let go, the same extraction goes through.
  await spied.extract7z({ sevenZipPath: seven, archive, output });
  assert.equal(await fs.readFile(target, 'utf8'), 'new content '.repeat(200));
});

test('a damaged or cut-off package is named as such', windowsOnly, async (t) => {
  assert.ok(existsSync(seven), 'the bundled 7z.exe is part of the project');
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'rinne-7z-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const source = path.join(base, 'source');
  await fs.mkdir(source);
  await fs.writeFile(path.join(source, 'data.bin'), Buffer.from(Array.from({ length: 200000 }, (_, i) => (i * 7919) % 251)));
  const good = path.join(base, 'good.7z');
  assert.equal(spawnSync(seven, ['a', good, path.join(source, 'data.bin'), '-bso0', '-mx0']).status, 0);
  const bytes = await fs.readFile(good);
  const garbage = path.join(base, 'garbage.7z');
  const cut = path.join(base, 'cut.7z');
  await fs.writeFile(garbage, Buffer.from('this is not an archive at all '.repeat(50)));
  await fs.writeFile(cut, bytes.subarray(0, Math.floor(bytes.length / 2)));
  for (const archive of [garbage, cut]) {
    const output = path.join(base, `out-${path.basename(archive, '.7z')}`);
    await fs.mkdir(output);
    await assert.rejects(installer.extract7z({ sevenZipPath: seven, archive, output }), (error) => {
      assert.equal(error.name, 'SevenZipError');
      assert.equal(error.problem, 'bad', `${path.basename(archive)}: ${error.message}`);
      return true;
    });
  }
});

test('an unrecognised failure with room on the drive is the general one, and the original text stays on the error for the log', windowsOnly, async (t) => {
  assert.ok(existsSync(seven), 'the bundled 7z.exe is part of the project');
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'rinne-7z-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const source = path.join(base, 'source');
  await fs.mkdir(source);
  await fs.writeFile(path.join(source, 'data.txt'), 'x'.repeat(1000));
  const archive = path.join(base, 'a.7z');
  assert.equal(spawnSync(seven, ['a', archive, path.join(source, 'data.txt'), '-bso0']).status, 0);
  const output = path.join(base, 'out');
  await fs.mkdir(output);
  // A switch 7-Zip does not know is a command-line error: nothing in its words says why, and the drive has room.
  await assert.rejects(installer.extract7z({ sevenZipPath: seven, archive, output, members: ['-zzz'] }), (error) => {
    assert.equal(error.name, 'SevenZipError');
    assert.equal(error.problem, 'other');
    assert.equal(error.exitCode, 7);
    assert.match(error.message, /7z 解压失败（退出码 7）/);
    return true;
  });
});

test('a 7z.exe that cannot start is a cause of its own', async (t) => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'rinne-7z-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const output = path.join(base, 'out');
  await fs.mkdir(output);
  await assert.rejects(installer.extract7z({ sevenZipPath: path.join(base, 'missing', '7z.exe'), archive: path.join(base, 'a.7z'), output }),
    (error) => error.name === 'SevenZipError' && error.problem === 'unavailable');
});
