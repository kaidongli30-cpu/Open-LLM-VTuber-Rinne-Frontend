import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';

function compile(file, modules = {}) {
  const module = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, {
    module, exports: module.exports, URL, process: { env: {}, platform: 'win32' },
    require: (name) => { assert.ok(name in modules, `Unexpected dependency: ${name}`); return modules[name]; },
  }, { filename: file });
  return module.exports;
}
const { parseManifest } = compile('src/main/first-run/manifest.ts');
const { pieceSpace, remainingSpaceNeed, SPACE_MARGIN_BYTES } = compile('src/main/first-run/space.ts');
const { MIN_FREE_BYTES } = compile('src/main/first-run/location.ts', {
  'node:fs/promises': {}, 'node:path': path.win32, 'node:child_process': {}, 'node:crypto': {},
});
const manifest = parseManifest(fs.readFileSync('resources/rinne-runtime-manifest.json', 'utf8'));
const GiB = 1024 ** 3;
// The program copied from the installer into runtime/app, measured for 3.0.0.
const APP_BYTES = 333_539_415;
const download = (piece) => piece.files.reduce((sum, file) => sum + file.size, 0);

test('the new-installation threshold covers the installed runtime, the largest download and the margin', () => {
  const installed = APP_BYTES + manifest.pieces.reduce((sum, piece) => sum + pieceSpace(piece).installed, 0);
  const largestDownload = Math.max(...manifest.pieces.map(download));
  assert.ok(MIN_FREE_BYTES >= installed + largestDownload + SPACE_MARGIN_BYTES,
    `the manifest needs ${((installed + largestDownload + SPACE_MARGIN_BYTES) / GiB).toFixed(2)} GiB`);
});

test('continuing with nothing installed yet never asks for more than a new installation', () => {
  const everything = [{ installed: APP_BYTES, temporary: 0 }, ...manifest.pieces.map(pieceSpace)];
  assert.ok(remainingSpaceNeed(everything) <= MIN_FREE_BYTES);
});

test('piece sizes: archives use the unpacked size, loose files their own size, the tarball fallback keeps three copies', () => {
  const python = manifest.pieces.find((piece) => piece.id === 'python');
  assert.deepEqual({ ...pieceSpace(python) }, { installed: python.extracted.bytes, temporary: download(python) });
  const bge = manifest.pieces.find((piece) => piece.id === 'bge-reranker');
  assert.deepEqual({ ...pieceSpace(bge) }, { installed: download(bge), temporary: download(bge) });
  const asr = manifest.pieces.find((piece) => piece.id === 'asr');
  const tarball = asr.files[0].sources.find((source) => source.form === 'tar.bz2').archive_size;
  assert.deepEqual({ ...pieceSpace(asr) }, { installed: download(asr), temporary: tarball + 2 * download(asr) });
});

test('space still needed is what remains installed plus one temporary peak, less what is already written', () => {
  assert.equal(remainingSpaceNeed([]), 0);
  const pending = [{ installed: 5 * GiB, temporary: 2 * GiB }, { installed: GiB, temporary: 3 * GiB }];
  assert.equal(remainingSpaceNeed(pending), 6 * GiB + 3 * GiB + SPACE_MARGIN_BYTES);
  assert.equal(remainingSpaceNeed(pending, 4 * GiB), 5 * GiB + SPACE_MARGIN_BYTES);
  assert.equal(remainingSpaceNeed(pending, 100 * GiB), SPACE_MARGIN_BYTES);
});
