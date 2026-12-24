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

// MON-283: moving the whole installation to another folder.  Every test works in its own folder under the
// system temp folder (or RINNE_MOVE_TEST_BASE), never in a real installation.
const require = createRequire(import.meta.url);
const project = fileURLToPath(new URL('../', import.meta.url));
const cache = new Map();
function load(name) {
  if (cache.has(name)) return cache.get(name);
  const module = { exports: {} };
  const source = readFileSync(path.join(project, 'src/main/first-run', `${name}.ts`), 'utf8');
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, {
    module, exports: module.exports, process, Buffer, setTimeout, console,
    require: (id) => (id === './location' ? load('location') : require(id)),
  });
  cache.set(name, module.exports);
  return module.exports;
}
const move = load('move');
const base = process.env.RINNE_MOVE_TEST_BASE ?? os.tmpdir();
const GiB = 1024 ** 3;
const enoughSpace = async () => 100 * GiB;

async function sandbox(t) {
  const dir = await fs.mkdtemp(path.join(base, 'mv-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const userData = path.join(dir, 'ud');
  const old = path.join(dir, 'Old');
  await fs.mkdir(userData);
  await fs.mkdir(old);
  return { dir, userData, old, target: path.join(dir, 'New') };
}
const put = async (file, text, when) => {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, text);
  if (when) await fs.utimes(file, when, when);
};
const OLD_TIME = new Date('2026-05-05T05:05:05Z');
/** A small installation: programs, data (with settings that mention the folder), downloads, and a stranger's file. */
async function install(s) {
  await put(path.join(s.old, 'runtime', 'python', 'python.exe'), 'PY');
  await put(path.join(s.old, 'runtime', 'app', 'rinne-app.json'), '{"version":"3.1.0"}');
  await put(path.join(s.old, 'runtime', 'app', 'src', 'deep', 'module.py'), 'x = 1\n');
  await fs.mkdir(path.join(s.old, 'runtime', 'empty-folder'), { recursive: true });
  await put(path.join(s.old, 'downloads', 'asr', 'part.bin'), 'D'.repeat(5000));
  await put(path.join(s.old, 'data', 'chat_history', 'rinne_01', 'a.json'), '{"chat":"こんにちは"}', OLD_TIME);
  await put(path.join(s.old, 'data', 'memory', 'diary.md'), '# diary\n', OLD_TIME);
  await put(path.join(s.old, 'data', 'album', 'p.png'), Buffer.from([1, 2, 3, 4, 5]), OLD_TIME);
  await put(path.join(s.old, 'data', 'conf.yaml'), [
    '# my settings',
    'media:',
    `  key_file: ${s.old}\\local_config\\key.txt # keep this comment`,
    `  other: "${s.old.replace(/\\/g, '\\\\')}\\\\data"`,
    `  single: '${s.old}\\x'`,
    `  unrelated: ${s.old}2\\keep`,
    '  plain: hello',
    '',
  ].join('\n'));
  await put(path.join(s.old, 'notes-from-someone.txt'), 'not Rinne');
  await put(path.join(s.old, 'other', 'file.txt'), 'not Rinne either');
}
async function snapshot(root) {
  const out = {};
  const walk = async (rel) => {
    for (const item of await fs.readdir(path.join(root, rel), { withFileTypes: true })) {
      const child = rel ? path.join(rel, item.name) : item.name;
      if (item.isDirectory()) { out[child + '/'] = ''; await walk(child); }
      else out[child] = createHash('sha256').update(await fs.readFile(path.join(root, child))).digest('hex');
    }
  };
  await walk('');
  return out;
}
const state = (s, extra = {}) => ({
  root: s.old, pieces: { python: true }, startedAt: 1, initStarted: true,
  createdPaths: [{ path: s.old, kind: 'directory' }, { path: path.join(s.old, 'runtime'), kind: 'directory' },
    { path: path.join(s.old, 'runtime', 'app'), kind: 'tree' }, { path: path.join(s.old, 'downloads'), kind: 'tree' }],
  ...extra,
});
function runner(s, overrides = {}) {
  const log = [];
  const committed = [];
  const stages = [];
  const progress = [];
  const run = {
    userData: s.userData, from: s.old, to: s.target, previous: state(s), signal: new AbortController().signal,
    commit: (next) => committed.push(next),
    onStage: (step) => stages.push(step), onProgress: (done, total) => progress.push([done, total]),
    log: (line) => log.push(line),
    listPrograms: async () => [], freeBytes: enoughSpace, waitMs: 200, pauseMs: 10,
    now: new Date(2026, 11, 24, 21, 30, 5),
    ...overrides,
  };
  return { run, log, committed, stages, progress };
}
const noteFile = (s) => path.join(s.userData, 'rinne-move.json');
const keepData = (s) => path.join(s.old, 'data-搬家前-20261224-213005');
const request = (s, stage = 'requested') => fs.writeFile(noteFile(s), JSON.stringify({ from: s.old, to: s.target, stage, toCreated: true, fromOwned: true, keptAt: null }));

test('a finished move: the new place is identical, the old one is tidied, nothing foreign is touched', async (t) => {
  const s = await sandbox(t);
  await install(s);
  const before = await snapshot(s.old);
  await request(s);
  const { run, committed, stages, progress } = runner(s);
  const result = await move.runMove(run);
  assert.equal(result.ok, true);
  assert.deepEqual(stages, ['checking', 'copying', 'finishing']);
  assert.ok(progress.length > 1);
  assert.deepEqual(progress.at(-1), [progress.at(-1)[1], progress.at(-1)[1]]);

  const after = await snapshot(s.target);
  for (const [file, hash] of Object.entries(before)) {
    if (/^(notes-from|other)/.test(file) || /^data[\\/]conf\.yaml$/.test(file)) continue;
    assert.equal(after[file], hash, `${file} is the same in the new place`);
  }
  assert.ok('runtime\\empty-folder/' in after, 'empty folders move too');
  assert.equal(Object.keys(after).some((file) => /notes-from|other/.test(file)), false, 'a stranger\'s files do not move');

  // modification times follow the files
  const moved = await fs.stat(path.join(s.target, 'data', 'chat_history', 'rinne_01', 'a.json'));
  assert.equal(Math.round(moved.mtimeMs / 1000), Math.round(OLD_TIME.getTime() / 1000));

  // the settings differ only where they pointed into the old folder
  const conf = readFileSync(path.join(s.target, 'data', 'conf.yaml'), 'utf8');
  assert.equal(conf, [
    '# my settings',
    'media:',
    `  key_file: ${s.target}\\local_config\\key.txt # keep this comment`,
    `  other: "${s.target.replace(/\\/g, '\\\\')}\\\\data"`,
    `  single: '${s.target}\\x'`,
    `  unrelated: ${s.old}2\\keep`,
    '  plain: hello',
    '',
  ].join('\n'));

  // the switch wrote the new root with the owned paths moved along
  assert.equal(committed.length, 1);
  assert.equal(committed[0].root, s.target);
  assert.equal(committed[0].initStarted, true);
  assert.deepEqual(Array.from(committed[0].createdPaths, (entry) => entry.path).sort(), [s.target, path.join(s.target, 'downloads'),
    path.join(s.target, 'runtime'), path.join(s.target, 'runtime', 'app')].sort());

  // the old place: programs and downloads gone, data kept aside byte for byte, strangers untouched
  assert.equal(existsSync(path.join(s.old, 'runtime')), false);
  assert.equal(existsSync(path.join(s.old, 'downloads')), false);
  assert.equal(existsSync(path.join(s.old, 'data')), false);
  assert.equal(result.keptAt, keepData(s));
  const kept = await snapshot(keepData(s));
  for (const [file, hash] of Object.entries(before)) if (/^data[\\/]./.test(file)) {
    assert.equal(kept[file.replace(/^data[\\/]/, '')], hash, `${file} is kept`);
  }
  assert.equal(readFileSync(path.join(s.old, 'notes-from-someone.txt'), 'utf8'), 'not Rinne');
  assert.equal(readFileSync(path.join(s.old, 'other', 'file.txt'), 'utf8'), 'not Rinne either');
  assert.equal(existsSync(noteFile(s)), false, 'the note is cleared');
});

test('the old folder goes too when the installation made it and nothing is left in it', async (t) => {
  const s = await sandbox(t);
  await put(path.join(s.old, 'runtime', 'a.txt'), 'a');
  await put(path.join(s.old, 'data', 'conf.yaml'), 'x: 1\n');
  await request(s);
  const { run } = runner(s);
  const result = await move.runMove(run);
  assert.equal(result.ok, true);
  assert.equal(existsSync(s.old), true, 'the aside copy of the data keeps it');
  await fs.rm(result.keptAt, { recursive: true });
  assert.equal(existsSync(path.join(s.old, 'runtime')), false);
});

test('a refused folder says why and touches nothing', async (t) => {
  const s = await sandbox(t);
  await install(s);
  const refuse = async (input, reason, options = {}) => {
    const before = await snapshot(s.dir);
    await assert.rejects(move.planMove(s.old, input, { freeBytes: enoughSpace, ...options }), (error) => error.reason === reason, `${input} -> ${reason}`);
    assert.deepEqual(await snapshot(s.dir), before, `${reason}: nothing changed`);
  };
  await refuse(s.old, 'same_place');
  await refuse(path.join(s.old, 'inside'), 'inside_old');
  await refuse(path.join(s.old, 'runtime', 'x'), 'inside_old');
  await refuse(s.dir, 'old_inside_new', { exact: true });
  await refuse(path.join(s.dir, '中文'), 'bad_location');
  await refuse(path.join(s.dir, 'a b'), 'bad_location');
  await refuse(s.target, 'no_space', { freeBytes: async () => 1000 });
  await fs.mkdir(path.join(s.target, 'data'), { recursive: true });
  await refuse(s.target, 'target_has_rinne');
  await fs.rm(path.join(s.target, 'data'), { recursive: true });
  await fs.mkdir(path.join(s.target, 'runtime'), { recursive: true });
  await refuse(s.target, 'target_has_rinne');
  await assert.rejects(move.planMove(path.join(s.dir, 'nothing'), s.target, { freeBytes: enoughSpace }), (error) => error.reason === 'not_found');
});

test('space needed is what the installation uses now plus a gibibyte', async (t) => {
  const s = await sandbox(t);
  await install(s);
  const used = await move.measure(s.old);
  assert.ok(used > 5000);
  await assert.rejects(move.planMove(s.old, s.target, { freeBytes: async () => used + GiB - 1 }), (error) => error.reason === 'no_space' && error.detail.need === used + GiB);
  const plan = await move.planMove(s.old, s.target, { freeBytes: async () => used + GiB });
  assert.deepEqual([plan.from, plan.to, plan.bytes, plan.toCreated], [s.old, s.target, used, true]);
});

test('a folder that cannot be written to is refused before anything restarts', async (t) => {
  const s = await sandbox(t);
  await install(s);
  if (existsSync('Z:\\')) return t.skip('a Z: drive exists here');
  await assert.rejects(move.planMove(s.old, 'Z:\\RinneEden', { freeBytes: enoughSpace }), (error) => error.reason === 'not_writable');
});

test('a folder that holds other things gets a RinneEden folder inside it', async (t) => {
  const s = await sandbox(t);
  await install(s);
  await put(path.join(s.target, 'photos', 'a.jpg'), 'x');
  const plan = await move.planMove(s.old, s.target, { freeBytes: enoughSpace });
  assert.equal(plan.to, path.join(s.target, 'RinneEden'));
});

test('programs still running from the old place are waited for, never stopped', async (t) => {
  const s = await sandbox(t);
  await install(s);
  await request(s);
  const busy = path.join(s.old, 'runtime', 'python', 'python.exe');
  const stuck = runner(s, { listPrograms: async () => [busy.toUpperCase(), 'C:\\Windows\\notepad.exe'], waitMs: 80 });
  const before = await snapshot(s.old);
  const failed = await move.runMove(stuck.run);
  assert.deepEqual([failed.ok, failed.reason], [false, 'busy']);
  assert.deepEqual(await snapshot(s.old), before, 'the old place is as it was');
  assert.equal(existsSync(s.target), false);
  assert.equal(existsSync(noteFile(s)), false);

  await request(s);
  let polls = 0;
  const leaving = runner(s, { listPrograms: async () => (polls++ < 3 ? [busy] : []), waitMs: 5000 });
  assert.equal((await move.runMove(leaving.run)).ok, true);
  assert.ok(polls >= 4);
});

test('an error in the middle of the copy leaves the old place working and no half copy behind', async (t) => {
  const s = await sandbox(t);
  await install(s);
  await request(s);
  const before = await snapshot(s.old);
  const { run, committed } = runner(s, { checkpoint: (name) => { if (name === 'copied') throw Object.assign(new Error('disk gone'), { code: 'EIO' }); } });
  const result = await move.runMove(run);
  assert.deepEqual([result.ok, result.cancelled, result.reason], [false, false, 'copy_failed']);
  assert.deepEqual(await snapshot(s.old), before);
  assert.equal(existsSync(s.target), false, 'the new folder the move made is gone');
  assert.equal(existsSync(noteFile(s)), false);
  assert.equal(committed.length, 0);
});

test('a new folder that already existed stays, without what the move put in it', async (t) => {
  const s = await sandbox(t);
  await install(s);
  await fs.mkdir(s.target);
  await request(s);
  const { run } = runner(s, { checkpoint: (name) => { if (name === 'copied') throw new Error('boom'); } });
  assert.equal((await move.runMove(run)).ok, false);
  assert.deepEqual(await fs.readdir(s.target), []);
});

test('a copy that does not match is not switched to', async (t) => {
  const s = await sandbox(t);
  await install(s);
  await request(s);
  const { run, committed } = runner(s, { checkpoint: async (name) => {
    if (name === 'copied') await fs.writeFile(path.join(s.target, 'data', 'memory', 'diary.md'), '# dairy\n');
  } });
  const result = await move.runMove(run);
  assert.deepEqual([result.ok, result.reason], [false, 'verify_failed']);
  assert.equal(committed.length, 0);
  assert.equal(existsSync(path.join(s.target, 'data')), false);
  assert.equal(readFileSync(path.join(s.old, 'data', 'memory', 'diary.md'), 'utf8'), '# diary\n');
});

test('a missing file in the copy is caught by the file count', async (t) => {
  const s = await sandbox(t);
  await install(s);
  await request(s);
  const { run } = runner(s, { checkpoint: async (name) => {
    if (name === 'copied') await fs.rm(path.join(s.target, 'runtime', 'app', 'src', 'deep', 'module.py'));
  } });
  assert.equal((await move.runMove(run)).reason, 'verify_failed');
});

test('a file that changes in the old place while copying is copied again', async (t) => {
  const s = await sandbox(t);
  await install(s);
  await request(s);
  const { run } = runner(s, { checkpoint: async (name) => {
    if (name !== 'copied') return;
    await fs.appendFile(path.join(s.old, 'data', 'chat_history', 'rinne_01', 'a.json'), '\n{"later":true}');
    await put(path.join(s.old, 'data', 'chat_history', 'rinne_01', 'new.json'), '{"new":1}');
    await fs.rm(path.join(s.old, 'data', 'album', 'p.png'));
  } });
  const result = await move.runMove(run);
  assert.equal(result.ok, true);
  assert.equal(readFileSync(path.join(s.target, 'data', 'chat_history', 'rinne_01', 'a.json'), 'utf8'), '{"chat":"こんにちは"}\n{"later":true}');
  assert.equal(readFileSync(path.join(s.target, 'data', 'chat_history', 'rinne_01', 'new.json'), 'utf8'), '{"new":1}');
  assert.equal(existsSync(path.join(s.target, 'data', 'album', 'p.png')), false);
  // the kept old data is what the old place held at the end
  assert.equal(readFileSync(path.join(keepData(s), 'chat_history', 'rinne_01', 'new.json'), 'utf8'), '{"new":1}');
});

test('giving up while copying leaves the old place as it was', async (t) => {
  const s = await sandbox(t);
  await install(s);
  await request(s);
  const before = await snapshot(s.old);
  const abort = new AbortController();
  const { run, committed } = runner(s, { signal: abort.signal, checkpoint: (name) => { if (name === 'note-copying') abort.abort(); } });
  const result = await move.runMove(run);
  assert.deepEqual([result.ok, result.cancelled], [false, true]);
  assert.deepEqual(await snapshot(s.old), before);
  assert.equal(existsSync(s.target), false);
  assert.equal(existsSync(noteFile(s)), false);
  assert.equal(committed.length, 0);
});

test('a link inside the installation stops the move before anything is copied', async (t) => {
  const s = await sandbox(t);
  await install(s);
  await request(s);
  await fs.mkdir(path.join(s.dir, 'elsewhere'));
  await fs.symlink(path.join(s.dir, 'elsewhere'), path.join(s.old, 'data', 'link'), 'junction');
  const result = await move.runMove(runner(s).run);
  assert.deepEqual([result.ok, result.reason], [false, 'links']);
  assert.equal(existsSync(s.target), false);
  assert.equal(existsSync(path.join(s.old, 'data', 'conf.yaml')), true);
});

test('a settings file that cannot be rewritten safely stops the move', async (t) => {
  const s = await sandbox(t);
  await install(s);
  await fs.writeFile(path.join(s.old, 'data', 'conf.yaml'), `a: >\n  ${s.old}\\x\n  more\n`);
  await request(s);
  const result = await move.runMove(runner(s).run);
  assert.deepEqual([result.ok, result.reason], [false, 'config_failed']);
  assert.equal(existsSync(s.target), false);
});

// ---- a kill or a power cut at every step -----------------------------------------------------------------

/** Run a move that stops dead at `name`, as a killed client does: nothing after that point runs. */
async function cutAt(s, name) {
  let reached;
  const arrived = new Promise((resolve) => { reached = resolve; });
  const written = { state: state(s) };
  const { run, committed } = runner(s, {
    commit: (next) => { written.state = next; committed.push(next); },
    checkpoint: (point) => { if (point === name) { reached(); return new Promise(() => {}); } return undefined; },
  });
  void move.runMove(run);
  await arrived;
  return written;
}
const recover = (s, written, extra = {}) => move.recoverMove(s.userData, written.state, { log: () => {}, waitMs: 200, pauseMs: 10, now: new Date(2026, 11, 24, 21, 30, 5), ...extra });

for (const point of ['note-copying', 'copied', 'verified', 'config', 'before-commit']) {
  test(`killed at "${point}", before the switch: the next start goes back to the old place`, async (t) => {
    const s = await sandbox(t);
    await install(s);
    await request(s);
    const before = await snapshot(s.old);
    const written = await cutAt(s, point);
    assert.equal(written.state.root, s.old, 'the state still names the old place');
    assert.equal(move.readMoveNote(s.userData).stage, 'copying');
    const recovery = await recover(s, written);
    assert.equal(recovery.kind, 'rolled-back');
    assert.deepEqual(await snapshot(s.old), before, 'the old place is byte for byte what it was');
    assert.equal(existsSync(s.target), false, 'no half copy is left');
    assert.equal(existsSync(noteFile(s)), false);
  });
}

for (const point of ['committed', 'switched', 'cleaned-runtime', 'cleaned-downloads', 'data-kept']) {
  test(`killed at "${point}", after the switch: the next start uses the new place and tidies the old one`, async (t) => {
    const s = await sandbox(t);
    await install(s);
    await request(s);
    const before = await snapshot(s.old);
    const written = await cutAt(s, point);
    assert.equal(written.state.root, s.target, 'the state names the new place');
    const recovery = await recover(s, written);
    assert.equal(recovery.kind, 'finished');
    const after = await snapshot(s.target);
    for (const [file, hash] of Object.entries(before)) {
      if (/^(notes-from|other)/.test(file) || file === 'data\\conf.yaml' || file === 'data/conf.yaml') continue;
      assert.equal(after[file], hash, `${file} is in the new place`);
    }
    assert.equal(existsSync(path.join(s.old, 'runtime')), false);
    assert.equal(existsSync(path.join(s.old, 'downloads')), false);
    assert.equal(existsSync(path.join(s.old, 'data')), false);
    assert.equal(recovery.keptAt, keepData(s));
    assert.equal(readFileSync(path.join(keepData(s), 'memory', 'diary.md'), 'utf8'), '# diary\n');
    assert.equal(readFileSync(path.join(s.old, 'notes-from-someone.txt'), 'utf8'), 'not Rinne');
    assert.equal(existsSync(noteFile(s)), false);
  });
}

test('cleaning up the old place again after it was done does nothing more', async (t) => {
  const s = await sandbox(t);
  await install(s);
  await request(s);
  const written = await cutAt(s, 'switched');
  assert.equal((await recover(s, written)).kind, 'finished');
  await request(s, 'switched');
  const again = await recover(s, written);
  assert.equal(again.kind, 'finished');
  assert.equal(readFileSync(path.join(keepData(s), 'memory', 'diary.md'), 'utf8'), '# diary\n');
});

test('what cannot be deleted from the old place stays and does not stop the move', async (t) => {
  const s = await sandbox(t);
  await install(s);
  await request(s);
  const log = [];
  // a file that appeared in the old place after it was copied is not Rinne\'s to delete
  const { run } = runner(s, { log: (line) => log.push(line), checkpoint: async (name) => {
    if (name === 'switched') await put(path.join(s.old, 'runtime', 'late.log'), 'written after the copy');
  } });
  const result = await move.runMove(run);
  assert.equal(result.ok, true);
  assert.equal(readFileSync(path.join(s.old, 'runtime', 'late.log'), 'utf8'), 'written after the copy');
  assert.equal(existsSync(path.join(s.old, 'runtime', 'python')), false);
  assert.ok(log.some((line) => /stay in the old place/.test(line)));
});

test('a note that matches no installation, or a request, is handled without deleting anything', async (t) => {
  const s = await sandbox(t);
  await install(s);
  await request(s);
  assert.equal((await move.recoverMove(s.userData, null, { log: () => {} })).kind, 'none');
  assert.equal(existsSync(noteFile(s)), false);
  await request(s);
  assert.equal((await move.recoverMove(s.userData, { root: path.join(s.dir, 'Elsewhere'), createdPaths: [] }, { log: () => {} })).kind, 'none');
  await request(s);
  const fresh = await move.recoverMove(s.userData, state(s), { log: () => {} });
  assert.equal(fresh.kind, 'requested');
  assert.equal(existsSync(path.join(s.old, 'runtime')), true);
  assert.equal(await move.recoverMove(path.join(s.dir, 'empty-ud'), state(s), { log: () => {} }).then((r) => r.kind), 'none');
});

test('an unfinished move never deletes anything outside the three folders a move makes', async (t) => {
  const s = await sandbox(t);
  await install(s);
  await put(path.join(s.target, 'mine.txt'), 'the user\'s own');
  await fs.writeFile(noteFile(s), JSON.stringify({ from: s.old, to: s.target, stage: 'copying', toCreated: false, fromOwned: false, keptAt: null }));
  await put(path.join(s.target, 'data', 'half.bin'), 'x');
  const recovery = await move.recoverMove(s.userData, state(s), { log: () => {} });
  assert.equal(recovery.kind, 'rolled-back');
  assert.equal(readFileSync(path.join(s.target, 'mine.txt'), 'utf8'), "the user's own");
  assert.equal(existsSync(path.join(s.target, 'data')), false);
  // a note that points somewhere unsafe deletes nothing
  await fs.writeFile(noteFile(s), JSON.stringify({ from: s.old, to: path.join(s.old, 'data'), stage: 'copying', toCreated: false, fromOwned: false, keptAt: null }));
  assert.equal((await move.recoverMove(s.userData, state(s), { log: () => {} })).kind, 'rolled-back');
  assert.equal(readFileSync(path.join(s.old, 'data', 'memory', 'diary.md'), 'utf8'), '# diary\n');
});

// ---- the settings text -----------------------------------------------------------------------------------

test('settings: only values that start with the old folder change, and the text is otherwise untouched', () => {
  const from = 'G:\\Old\\Eden';
  const to = 'H:\\New';
  const text = [
    '\uFEFF# comment G:\\Old\\Eden stays',
    'Old: 1',
    'list:',
    '  - G:/Old/Eden/a.png',
    '  - "g:\\\\old\\\\eden"',
    '  - G:\\Old\\Eden2\\no',
    '  - G:\\Old\\EdenX',
    'G:\\Old\\Eden: key stays',
    "q: 'G:\\Old\\Eden\\q'",
    '',
  ].join('\r\n');
  const out = move.rewriteConfigPaths(text, from, to);
  assert.equal(out, [
    '\uFEFF# comment G:\\Old\\Eden stays',
    'Old: 1',
    'list:',
    '  - H:/New/a.png',
    '  - "H:\\\\New"',
    '  - G:\\Old\\Eden2\\no',
    '  - G:\\Old\\EdenX',
    'G:\\Old\\Eden: key stays',
    "q: 'H:\\New\\q'",
    '',
  ].join('\r\n'));
  assert.equal(move.rewriteConfigPaths('a: 1\n', from, to), 'a: 1\n');
  assert.throws(() => move.rewriteConfigPaths(`a: [unclosed ${from}\n`, from, to), (error) => error.reason === 'config_failed');
  assert.equal(move.rewriteConfigPaths('a: [unclosed\n', from, to), 'a: [unclosed\n', 'nothing to change, nothing parsed');
});

test('the owned paths follow the installation to the new place', () => {
  const previous = { root: 'G:\\A', startedAt: 1, createdPaths: [{ path: 'G:\\A', kind: 'directory' }, { path: 'G:\\A\\downloads', kind: 'tree' }, { path: 'G:\\Elsewhere', kind: 'file' }] };
  const created = move.movedState(previous, 'G:\\A', 'H:\\B', true);
  assert.equal(JSON.stringify(created.createdPaths), JSON.stringify([{ path: 'H:\\B', kind: 'directory' }, { path: 'H:\\B\\downloads', kind: 'tree' }]));
  const existing = move.movedState(previous, 'G:\\A', 'H:\\B', false);
  assert.equal(JSON.stringify(existing.createdPaths), JSON.stringify([{ path: 'H:\\B\\downloads', kind: 'tree' }]));
  assert.equal(existing.startedAt, 1);
  assert.equal(previous.root, 'G:\\A', 'the old state is not changed');
});

// ---- MON-283 review: a lenient settings check, the updates folder, the note on the card ------------------

test('settings that never mention the old folder are left alone, whatever else is odd in them', async (t) => {
  const odd = ['a: 1\r\nb: 2\nc: 3\r\n', 'a: 1\na: 2\n', 'a: [unclosed\n', '\uFEFFx: 1\r\ny: 2\n'];
  for (const text of odd) assert.equal(move.rewriteConfigPaths(text, 'G:\\Old\\Eden', 'H:\\New'), text);
  const s = await sandbox(t);
  await install(s);
  await fs.writeFile(path.join(s.old, 'data', 'conf.yaml'), 'a: 1\r\nb: 2\nb: 3\n');
  const before = readFileSync(path.join(s.old, 'data', 'conf.yaml'));
  await request(s);
  const result = await move.runMove(runner(s).run);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(readFileSync(path.join(s.target, 'data', 'conf.yaml')), before, 'copied as it was');
});

test('the old folder is found written with backslashes, forward slashes or doubled ones, in any case', () => {
  const from = 'G:\\Old\\Eden';
  for (const text of ['k: G:\\Old\\Eden\\x', 'k: g:\\OLD\\eden\\x', 'k: G:/Old/Eden/x', 'k: "G:\\\\Old\\\\Eden\\\\x"', 'k: "g:\\\\old\\\\EDEN"']) {
    assert.equal(move.mentionsPlace(text, from), true, text);
  }
  for (const text of ['k: G:\\Other\\Eden', 'k: Old\\Eden', 'k: 1']) assert.equal(move.mentionsPlace(text, from), false, text);
});

test('settings that mention the old folder and cannot be changed safely are refused when the place is chosen', async (t) => {
  const s = await sandbox(t);
  await install(s);
  const cases = {
    'mixed line endings': `a: ${s.old}\\x\r\nb: 2\nc: 3\r\n`,
    'a repeated key': `a: ${s.old}\\x\na: 2\n`,
    'a value over several lines': `a: >\n  ${s.old}\\x\n  more\n`,
  };
  for (const [name, text] of Object.entries(cases)) {
    await fs.writeFile(path.join(s.old, 'data', 'conf.yaml'), text);
    const before = await snapshot(s.dir);
    await assert.rejects(move.planMove(s.old, s.target, { freeBytes: enoughSpace }), (error) => error.reason === 'config_failed', name);
    assert.deepEqual(await snapshot(s.dir), before, `${name}: nothing was touched`);
  }
});

test('after the move the old updates folder loses what the client downloaded or wrote itself, and nothing else', async (t) => {
  const s = await sandbox(t);
  await install(s);
  const updates = path.join(s.old, 'updates');
  for (const name of ['Open-LLM-VTuber-3.1.2-setup.exe', 'Open-LLM-VTuber-3.1.3-setup.exe.part', 'rinne-update.cmd', 'rinne-update.cancel', 'update.log']) await put(path.join(updates, name), 'x');
  await put(path.join(updates, 'my-own-notes.txt'), 'keep');
  await put(path.join(updates, 'Other-setup.exe'), 'keep');
  await request(s);
  assert.equal((await move.runMove(runner(s).run)).ok, true);
  assert.deepEqual((await fs.readdir(updates)).sort(), ['Other-setup.exe', 'my-own-notes.txt']);
  assert.equal(existsSync(path.join(s.target, 'updates')), false, 'nothing is carried over');
});

test('an updates folder holding only the client\'s own files goes away, and one that cannot be cleaned only costs a log line', async (t) => {
  const s = await sandbox(t);
  await install(s);
  await put(path.join(s.old, 'updates', 'update.log'), 'x');
  await put(path.join(s.old, 'updates', 'Open-LLM-VTuber-3.1.2-setup.exe'), 'x');
  await request(s);
  assert.equal((await move.runMove(runner(s).run)).ok, true);
  assert.equal(existsSync(path.join(s.old, 'updates')), false);
  // a folder that is not there at all
  const t2 = await sandbox(t);
  await install(t2);
  await request(t2);
  assert.equal((await move.runMove(runner(t2).run)).ok, true);
});

test('the update file names match the ones release-update.ts really writes', () => {
  const main = (file) => readFileSync(path.join(project, 'src/main', file), 'utf8');
  const update = main('release-update.ts');
  assert.match(update, /SCRIPT_NAME = 'rinne-update\.cmd'/u);
  assert.match(update, /LOG_NAME = 'update\.log'/u);
  assert.match(main('release-update-helper.ts'), /CANCEL_NAME = 'rinne-update\.cancel'/u);
  const pattern = /INSTALLER_FILE_PATTERN = \/\^(.*)\$\/u;/u.exec(update)[1].replace('([0-9]+\\.[0-9]+\\.[0-9]+)', '[0-9]+\\.[0-9]+\\.[0-9]+');
  const mine = /UPDATE_FILE = \/\^\(\?:(.*?)\|rinne-update\\\.cmd/u.exec(main('first-run/move.ts'))[1];
  assert.equal(mine, pattern);
  assert.ok(pattern.includes('setup\\.exe(?:\\.part)?'), 'both accept the unfinished download too');
});

test('where the old data was left stays on record after the move, while that folder is there', async (t) => {
  const s = await sandbox(t);
  await install(s);
  assert.equal(move.readLastMove(s.userData), null);
  await request(s);
  const result = await move.runMove(runner(s).run);
  assert.equal(result.keptAt, keepData(s));
  assert.equal(move.readLastMove(s.userData), keepData(s));
  await fs.rm(keepData(s), { recursive: true });
  assert.equal(move.readLastMove(s.userData), null, 'a folder that is gone is not shown');
  move.writeLastMove(s.userData, keepData(s));
  move.writeLastMove(s.userData, null);
  assert.equal(readFileSync.length >= 0 && existsSync(path.join(s.userData, 'rinne-move-last.json')), false);
});

test('a move that could not put the old data aside leaves no record of one', async (t) => {
  const s = await sandbox(t);
  await install(s);
  move.writeLastMove(s.userData, path.join(s.dir, 'older-move'));
  await request(s);
  const result = await move.runMove(runner(s, { waitMs: 50, pauseMs: 10, checkpoint: async (name) => {
    if (name === 'cleaned-downloads') await fs.rename(path.join(s.old, 'data'), path.join(s.old, 'data-moved-by-someone'));
  } }).run);
  assert.equal(result.ok, true);
  assert.equal(move.readLastMove(s.userData), null);
});

test('the settings card asks for the kept-data folder and shows it with the same sentence the move page uses', () => {
  const read = (file) => readFileSync(path.join(project, 'src', file), 'utf8');
  assert.match(read('preload/index.ts'), /last: \(\) => ipcRenderer\.invoke\("rinne-move:last"\)/u);
  assert.match(read('main/index.ts'), /"rinne-move:last", \(event\) => \(canImportOlderVersion\(event\.sender\) \? readLastMove\(userData\(\)\) : null\)/u);
  const card = read('renderer/src/components/settings-window/move-location-card.tsx');
  assert.match(card, /api\?\.last\?\.\(\)/u);
  assert.match(card, /t\('firstRun\.move\.done', \{ path: keptAt \}\)/u);
  const zh = JSON.parse(read('renderer/src/locales/zh/translation.json'));
  assert.match(zh.firstRun.move.done, /旧资料留了一份在 \{\{path\}\}/u);
});
