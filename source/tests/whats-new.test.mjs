import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';

// The pop-up after an update, against made-up userData folders in the temp directory.
function compile(file, modules = {}) {
  const module = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, {
    module, exports: module.exports, console: { warn() {} },
    require: (name) => { assert.ok(name in modules, `unexpected dependency ${name}`); return modules[name]; },
  }, { filename: file });
  return module.exports;
}
const storage = compile('src/main/first-run/storage.ts', { electron: {}, 'node:fs': fs, 'node:path': path });
const shared = compile('src/shared/whats-new.ts');
const { createWhatsNew, registerWhatsNewIpc } = compile('src/main/whats-new.ts', {
  'node:fs': fs, 'node:path': path, './first-run/storage': storage, '../shared/whats-new': shared,
});
const notes = (version) => ({ version, text: shared.WHATS_NEW.text });

function userData(t, files = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rinne-whats-new-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  for (const [name, value] of Object.entries(files)) fs.writeFileSync(path.join(folder, name), JSON.stringify(value));
  return folder;
}
const state = (extra) => ({ root: 'G:\\Rinne', createdPaths: [], pieces: {}, startedAt: 1, ...extra });
// What a 3.1.2 installation leaves behind: no record of any notes.
const setUp = { 'rinne-first-run.json': state({ initStarted: true }), 'rinne-launch.json': {} };

test('an installation from 3.1.2 is shown the notes until the user closes them, then never again', (t) => {
  const folder = userData(t, setUp);
  assert.equal(createWhatsNew(folder, '3.2.0', notes('3.2.0')).pending().version, '3.2.0');
  // Closed with the program, not with the button: still owed.
  const second = createWhatsNew(folder, '3.2.0', notes('3.2.0'));
  assert.notEqual(second.pending(), null);
  second.dismiss();
  assert.equal(second.pending(), null);
  assert.equal(createWhatsNew(folder, '3.2.0', notes('3.2.0')).pending(), null);
});

test('either trace of a finished setup counts as an installation from before', (t) => {
  for (const files of [{ 'rinne-launch.json': {} }, { 'rinne-first-run.json': state({ initStarted: true }) }]) {
    assert.notEqual(createWhatsNew(userData(t, files), '3.2.0', notes('3.2.0')).pending(), null);
  }
});

test('a new installation is shown nothing, also after its setup has written its files', (t) => {
  const folder = userData(t);
  assert.equal(createWhatsNew(folder, '3.2.0', notes('3.2.0')).pending(), null);
  for (const [name, value] of Object.entries(setUp)) fs.writeFileSync(path.join(folder, name), JSON.stringify(value));
  assert.equal(createWhatsNew(folder, '3.2.0', notes('3.2.0')).pending(), null);
  // The update after that one is shown.
  assert.notEqual(createWhatsNew(folder, '3.3.0', notes('3.3.0')).pending(), null);
});

test('a setup that an older version only began is still a new installation', (t) => {
  const folder = userData(t, { 'rinne-first-run.json': state({ initStarted: false }) });
  assert.equal(createWhatsNew(folder, '3.2.0', notes('3.2.0')).pending(), null);
});

test('skipping versions shows only what the running one says', (t) => {
  const folder = userData(t, { ...setUp, 'rinne-whats-new.json': { seen: '3.1.3' } });
  assert.equal(createWhatsNew(folder, '3.4.0', notes('3.4.0')).pending().version, '3.4.0');
});

test('notes of another version, or none, show nothing and leave the record for a later release', (t) => {
  for (const other of [notes('3.1.0'), notes(shared.NEXT_RELEASE), null]) {
    const folder = userData(t, setUp);
    const whatsNew = createWhatsNew(folder, '3.2.0', other);
    assert.equal(whatsNew.pending(), null);
    whatsNew.dismiss();
    assert.equal(fs.existsSync(path.join(folder, 'rinne-whats-new.json')), false);
    assert.notEqual(createWhatsNew(folder, '3.3.0', notes('3.3.0')).pending(), null);
  }
});

test('only an allowed window can read the notes or close them', (t) => {
  const whatsNew = createWhatsNew(userData(t, setUp), '3.2.0', notes('3.2.0'));
  const handlers = {};
  let busy = true;
  registerWhatsNewIpc({ handle: (name, run) => { handlers[name] = run; }, on: (name, run) => { handlers[name] = run; } },
    whatsNew, () => !busy);
  const event = { sender: {} };
  assert.equal(handlers['rinne-whats-new:get'](event), null);
  handlers['rinne-whats-new:dismiss'](event);
  busy = false;
  assert.equal(handlers['rinne-whats-new:get'](event).version, '3.2.0');
  handlers['rinne-whats-new:dismiss'](event);
  assert.equal(handlers['rinne-whats-new:get'](event), null);
});

test('the notes come in every window language', () => {
  if (shared.WHATS_NEW === null) return;
  assert.deepEqual(Object.keys(shared.WHATS_NEW.text).sort(), ['en', 'ja', 'zh']);
  for (const text of Object.values(shared.WHATS_NEW.text)) {
    assert.ok(text.title.trim() && text.button.trim());
    assert.ok(text.body.length > 0 && text.body.every((line) => line.trim()));
  }
});

// Fails when a release gets its number and this file was not touched.
test('the notes belong to the version being built, or the release says nothing', () => {
  if (shared.WHATS_NEW === null) return;
  const { version } = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  const waiting = version === '3.1.2' && shared.WHATS_NEW.version === shared.NEXT_RELEASE;
  assert.ok(waiting || shared.WHATS_NEW.version === version,
    `src/shared/whats-new.ts is for ${shared.WHATS_NEW.version}, the build is ${version}`);
});
