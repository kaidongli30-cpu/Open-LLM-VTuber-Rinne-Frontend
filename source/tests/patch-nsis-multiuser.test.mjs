import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  PATCHED_BLOCK, STOCK_BLOCK, classify, patch, run, templatePath,
} from '../build/patch-nsis-multiuser.mjs';

// The installer template is only ever copied here: these tests never write to node_modules.
const real = fs.readFileSync(templatePath());
const stock = classify(real) === 'patched'
  ? Buffer.concat([real.subarray(0, real.indexOf(PATCHED_BLOCK)), STOCK_BLOCK, real.subarray(real.indexOf(PATCHED_BLOCK) + PATCHED_BLOCK.length)])
  : real;

function copy(t, bytes) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rinne-nsis-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'multiUser.nsh');
  fs.writeFileSync(file, bytes);
  return file;
}

function runQuietly(mode, file) {
  const out = []; const err = [];
  const code = run(mode, file, (line) => out.push(line), (line) => err.push(line));
  return { code, out, err };
}

test('the template that electron-builder ships here is the stock one or the patched one', () => {
  assert.ok(['stock', 'patched'].includes(classify(real)), 'update the patch for the new electron-builder template');
  assert.equal(classify(stock), 'stock');
  assert.match(path.basename(path.dirname(path.dirname(templatePath()))), /^templates$/);
  assert.equal(path.basename(templatePath()), 'multiUser.nsh');
});

test('stock template: check reports it, apply patches it to the one known result', (t) => {
  const file = copy(t, stock);
  const checked = runQuietly('check', file);
  assert.equal(checked.code, 0);
  assert.match(checked.out.join('\n'), /check: stock/);
  assert.deepEqual(fs.readFileSync(file), stock, 'check never writes');

  const applied = runQuietly('apply', file);
  assert.equal(applied.code, 0);
  assert.match(applied.out.join('\n'), /stock -> patched/);
  const after = fs.readFileSync(file);
  assert.equal(classify(after), 'patched');
  assert.deepEqual(after, patch(stock));
  // The crash was the 16 KB read: it must be gone, and each path lookup must copy at most NSIS_MAX_STRLEN characters.
  assert.equal(after.includes(Buffer.from('*$2(&w')), false);
  assert.equal(after.includes(Buffer.from('KERNEL32::lstrcpynW(w .r0, p r2, i ${NSIS_MAX_STRLEN})p')), true);
});

test('patched template: apply leaves it alone and succeeds', (t) => {
  const file = copy(t, patch(stock));
  const before = fs.statSync(file).mtimeMs;
  const applied = runQuietly('apply', file);
  assert.equal(applied.code, 0);
  assert.match(applied.out.join('\n'), /patched, nothing to do/);
  assert.equal(fs.statSync(file).mtimeMs, before, 'not rewritten');
  assert.equal(classify(fs.readFileSync(file)), 'patched');
  assert.equal(runQuietly('check', file).code, 0);
});

test('an unknown template is never written: apply and check both fail', (t) => {
  for (const [name, bytes] of [
    ['one more byte', Buffer.concat([stock, Buffer.from('\n')])],
    ['one changed byte', Buffer.concat([stock.subarray(0, 100), Buffer.from('X'), stock.subarray(101)])],
    ['empty', Buffer.alloc(0)],
    ['a patched copy with an edit', Buffer.concat([patch(stock), Buffer.from('; edited\n')])],
  ]) {
    const file = copy(t, bytes);
    for (const mode of ['apply', 'check']) {
      const result = runQuietly(mode, file);
      assert.equal(result.code, 1, `${name} / ${mode}`);
      assert.match(result.err.join('\n'), /neither the stock one nor the patched one/);
      assert.deepEqual(fs.readFileSync(file), bytes, `${name} / ${mode} left the file alone`);
    }
  }
});

test('a missing template or a wrong mode fails without writing', (t) => {
  const file = copy(t, stock);
  const missing = runQuietly('apply', `${file}.missing`);
  assert.equal(missing.code, 1);
  assert.match(missing.err.join('\n'), /cannot read/);
  assert.equal(runQuietly('rewrite', file).code, 2);
  assert.equal(runQuietly(undefined, file).code, 2);
  assert.deepEqual(fs.readFileSync(file), stock);
});

test('every script that builds a Windows installer applies the fix first', () => {
  const { scripts } = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  for (const name of ['build:win', 'build:unpack']) {
    assert.match(scripts[name], /^node build\/patch-nsis-multiuser\.mjs apply && npm run build && electron-builder /, name);
  }
});
