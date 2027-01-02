import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import { createInstance } from 'i18next';

// Everything here uses invented data and test doubles; no real files or backend.
function compile(file, modules = {}, globals = {}) {
  const module = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  vm.runInNewContext(code, {
    module, exports: module.exports,
    require: (name) => { if (!(name in modules)) throw new Error('Unexpected dependency ' + name); return modules[name]; },
    ...globals,
  }, { filename: file });
  return module.exports;
}
const plain = (value) => JSON.parse(JSON.stringify(value));

function stateFixture({ state = 'OPEN' } = {}) {
  const requests = [];
  const settingsApi = {
    requestSettings(_transport, message, reply, _timeout, callback) {
      const entry = { message: plain(message), reply, callback, cancelled: false };
      requests.push(entry);
      return () => { entry.cancelled = true; };
    },
  };
  const files = compile('src/renderer/src/utils/client-files-state.ts', { './settings-api-state': settingsApi });
  let changes = 0;
  const transport = { getCurrentState: () => state };
  const store = new files.ClientFilesStore(transport, () => { changes += 1; });
  store.start();
  const answer = async (body) => {
    const entry = requests.find((item) => !item.done && !item.cancelled);
    assert.ok(entry, 'a request is waiting');
    entry.done = true;
    entry.callback(body);
    await new Promise((resolve) => setImmediate(resolve));
    return entry;
  };
  return { files, store, requests, answer, changes: () => changes };
}

const overview = [
  '### 用户是什么样的人', '- 喜欢安静的早晨', '- 会做咖喱', '  而且很好吃',
  '### 他最近的生活', '- 在写一个客户端', '',
].join('\n');
const aliases = { 他最近的生活: '用户最近的生活' };
// What the backend's diff_overviews sends for this text: a removed line, an
// added two-line item, the old heading under its new name, and a block that
// only the previous day had.
const blocks = [
  { title: '用户是什么样的人', lines: [
    { text: '喜欢安静的早晨', change: 'same' },
    { text: '不爱吃香菜', change: 'removed' },
    { text: '会做咖喱 而且很好吃', change: 'added' },
  ] },
  { title: '用户最近的生活', lines: [{ text: '在写一个客户端', change: 'same' }] },
  { title: '想一起做的事', lines: [{ text: '去看海', change: 'removed' }] },
];

function memorySnapshot(day = '2026-11-09') {
  return {
    type: 'settings-memory-snapshot', ok: true, root: 'X:/invented/chat_history', days: ['2026-11-09', '2026-11-08'], day,
    compaction: {
      state: 'ok', path: 'x', items: ['早上一起喝了咖啡', '晚上散步'], editable: true, sha256: 'c'.repeat(64),
      limits: { max_items: 15, min_item_chars: 4, max_item_chars: 520, max_total_chars: 1800 },
    },
    layer2: {
      state: 'ok', path: 'y', editable: true, is_current: true, before_date: '2026-11-08', overview, sha256: 'l'.repeat(64),
      blocks, title_aliases: aliases,
    },
    events: {
      state: 'current', editable: true, dir: 'z', digest: 'd'.repeat(64),
      items: [
        { file: '散步.txt', title: '散步', type: '事件', description: '一起去河边散步', sha256: 'e'.repeat(64) },
        { file: '咖啡.txt', title: '咖啡', type: '瞬间', description: '第一口很苦', sha256: 'f'.repeat(64) },
      ],
    },
  };
}

test('helpers: the shown lines must line up with the text before anything can be edited', () => {
  const { files } = stateFixture();
  assert.equal(files.layer2RowKey(0, 2), '0:2');
  assert.equal(files.layer2BlockEndKey(1), '1:end');
  assert.equal(files.layer2LinesMatch(overview, blocks, aliases), true);
  // Without the alias the old heading is a block the page doesn't show.
  assert.equal(files.layer2LinesMatch(overview, blocks), false);
  const wrongText = plain(blocks);
  wrongText[0].lines[0].text = '喜欢热闹的早晨';
  assert.equal(files.layer2LinesMatch(overview, wrongText, aliases), false);
  assert.equal(files.layer2LinesMatch(overview, [...blocks, blocks[1]], aliases), false, 'a title shown twice');
  assert.equal(files.applyLayer2Edits(overview, wrongText, { '0:0': { deleted: true } }, [], aliases), null);
});

test('helpers: an edited line replaces only itself, and untouched lines stay byte for byte', () => {
  const { files } = stateFixture();
  const result = files.applyLayer2Edits(overview, blocks, { '0:0': { text: '  喜欢   安静的早晨和热咖啡 ' } }, [], aliases);
  assert.equal(result, [
    '### 用户是什么样的人', '- 喜欢 安静的早晨和热咖啡', '- 会做咖喱', '  而且很好吃', '### 他最近的生活', '- 在写一个客户端',
  ].join('\n'));
  // Editing a two-line item writes it back as one line.
  const joined = files.applyLayer2Edits(overview, blocks, { '0:2': { text: '会做咖喱，而且很好吃' } }, [], aliases);
  assert.equal(joined, ['### 用户是什么样的人', '- 喜欢安静的早晨', '- 会做咖喱，而且很好吃', '### 他最近的生活', '- 在写一个客户端'].join('\n'));
  // The same text again, or only extra spaces, is no change.
  assert.equal(files.applyLayer2Edits(overview, blocks, { '0:0': { text: ' 喜欢安静的早晨 ' } }, [], aliases), overview.trim());
  assert.equal(files.layer2RowChanged(blocks[0].lines[0], { text: '喜欢安静的早晨 ' }), false);
  assert.equal(files.layer2RowChanged(blocks[0].lines[0], { text: '喜欢安静的晚上' }), true);
});

test('helpers: a folded heading in the full view tells what changed under it', () => {
  const { files } = stateFixture();
  assert.deepEqual(plain(files.layer2BlockMarks(blocks[0], 0, {}, [])), { added: 1, removed: 1, pending: false });
  assert.deepEqual(plain(files.layer2BlockMarks(blocks[1], 1, {}, [])), { added: 0, removed: 0, pending: false });
  assert.deepEqual(plain(files.layer2BlockMarks(blocks[2], 2, {}, [])), { added: 0, removed: 1, pending: false });
  // Only a real edit counts: the same text with other spaces, or an empty new line, is none.
  assert.equal(files.layer2BlockMarks(blocks[1], 1, { '1:0': { text: ' 在写一个客户端 ' } }, []).pending, false);
  assert.equal(files.layer2BlockMarks(blocks[1], 1, {}, [{ id: 'n1', anchor: '1:end', text: '   ' }]).pending, false);
  assert.equal(files.layer2BlockMarks(blocks[1], 1, { '1:0': { text: '在写两个客户端' } }, []).pending, true);
  assert.equal(files.layer2BlockMarks(blocks[1], 1, {}, [{ id: 'n1', anchor: '1:0', text: '周末去书店' }]).pending, true);
  assert.equal(files.layer2BlockMarks(blocks[2], 2, { '2:0': { restored: true } }, []).pending, true);
  // Edits under another part stay there, and part 10 is not part 1.
  assert.equal(files.layer2BlockMarks(blocks[1], 1, { '0:0': { deleted: true } }, [
    { id: 'n2', anchor: '10:end', text: '别的部分' }, { id: 'n3', anchor: '0:end', text: '也是别的' },
  ]).pending, false);
});

test('helpers: a deleted or emptied line goes with its continuation lines', () => {
  const { files } = stateFixture();
  const deleted = files.applyLayer2Edits(overview, blocks, { '0:2': { deleted: true }, '1:0': { text: '   ' } }, [], aliases);
  assert.equal(deleted, ['### 用户是什么样的人', '- 喜欢安静的早晨', '### 他最近的生活'].join('\n'));
  assert.equal(files.layer2RowChanged(blocks[0].lines[2], { deleted: true }), true);
});

test('helpers: a restored line comes back where it was, and new lines follow the line they were typed under', () => {
  const { files } = stateFixture();
  const result = files.applyLayer2Edits(overview, blocks, {
    '0:1': { restored: true },
    '2:0': { restored: true, text: '去看海，捡贝壳' },
  }, [
    { id: 'n1', anchor: '0:1', text: '早上会先开窗' },
    { id: 'n2', anchor: '0:end', text: '  周末   去书店 ' },
    { id: 'n3', anchor: '1:end', text: '' },
    { id: 'n4', anchor: '1:0', text: '快做完了' },
  ], aliases);
  assert.equal(result, [
    '### 用户是什么样的人', '- 喜欢安静的早晨', '- 不爱吃香菜', '- 早上会先开窗', '- 会做咖喱', '  而且很好吃', '- 周末 去书店',
    '### 他最近的生活', '- 在写一个客户端', '- 快做完了',
    '', '### 想一起做的事', '- 去看海，捡贝壳',
  ].join('\n'));
  assert.equal(files.layer2RowChanged(blocks[0].lines[1], { restored: true }), true);
  assert.equal(files.layer2RowChanged(blocks[0].lines[1], {}), false);
  assert.deepEqual(
    plain([...files.layer2NewRowsByAnchor([{ id: 'a', anchor: 'x', text: '' }, { id: 'b', anchor: 'y', text: '' }, { id: 'c', anchor: 'x', text: '' }])]
      .map(([anchor, rows]) => [anchor, rows.map((row) => row.id)])),
    [['x', ['a', 'c']], ['y', ['b']]],
  );
});

test('helpers: text before the first heading keeps its place', () => {
  const { files } = stateFixture();
  const loose = '一句没有标题的话\n### 甲\n- 一';
  const looseBlocks = [
    { title: '', lines: [{ text: '一句没有标题的话', change: 'same' }] },
    { title: '甲', lines: [{ text: '一', change: 'same' }] },
  ];
  assert.equal(
    files.applyLayer2Edits(loose, looseBlocks, {}, [{ id: 'n1', anchor: '0:end', text: '补一句' }, { id: 'n2', anchor: '1:0', text: '二' }]),
    '一句没有标题的话\n- 补一句\n### 甲\n- 一\n- 二',
  );
});

test('helpers: only real changes become a save request', () => {
  const { files } = stateFixture();
  const snapshot = files.normalizeMemorySnapshot(memorySnapshot());
  assert.equal(files.memoryChanges(snapshot, {}), null);
  assert.equal(files.memoryChanges(snapshot, { events: { '散步.txt': { title: '散步 ', type: '事件', description: '一起去河边散步\n' } } }), null);
  const body = plain(files.memoryChanges(snapshot, {
    layer2Rows: { '0:0': { deleted: true } },
    events: {
      '散步.txt': { title: '河边散步', type: '瞬间', description: '一起去河边散步\n\n风很大' },
      '咖啡.txt': { title: '咖啡', type: '瞬间', description: '第一口很苦', deleted: true },
    },
  }));
  assert.equal('compaction' in body, false);
  assert.equal(body.layer2.sha256, 'l'.repeat(64));
  assert.equal(body.layer2.overview.includes('喜欢安静的早晨'), false);
  // Staged edits that come to nothing send no background at all.
  assert.equal(files.memoryChanges(snapshot, { layer2Rows: { '0:0': { text: '喜欢安静的早晨' } }, layer2New: [{ id: 'n1', anchor: '0:0', text: ' ' }] }), null);
  // A background the page can't line up stays as it is.
  const misaligned = files.normalizeMemorySnapshot({ ...memorySnapshot(), layer2: { ...memorySnapshot().layer2, blocks: [] } });
  assert.equal(files.memoryChanges(misaligned, { layer2Rows: { '0:0': { deleted: true } } }), null);
  assert.deepEqual(body.events, {
    digest: 'd'.repeat(64),
    ops: [
      { file: '散步.txt', action: 'edit', title: '河边散步', type: '瞬间', description: '一起去河边散步\n风很大' },
      { file: '咖啡.txt', action: 'delete' },
    ],
  });
  assert.equal(body.day, '2026-11-09');
});

test('helpers: library names follow the backend rules and folders come first', () => {
  const { files } = stateFixture();
  for (const name of ['旅行.jpg', 'a b.png', '东京 2026.mp4']) assert.equal(files.libraryNameProblem(name), null, name);
  for (const name of ['', '   ', '.hidden', 'end.', 'a?.jpg', 'a/b.jpg', 'a\\b.jpg', 'CON.txt', 'nul', 'COM3.png', 'tab\there.jpg']) {
    assert.equal(files.libraryNameProblem(name), 'name_invalid', JSON.stringify(name));
  }
  assert.equal(files.libraryNameProblem('长'.repeat(117) + '.jpg'), 'name_too_long');
  assert.equal(files.libraryNameProblem('长'.repeat(116) + '.jpg'), null);
  assert.equal(files.folderLabel('images', 'images'), '');
  assert.equal(files.folderLabel('images/旅行/东京', 'images'), '旅行 / 东京');
  const ops = plain(files.libraryOperations(
    { 'images/待整理/a.jpg': { name: 'b.jpg', folder: 'images/旅行' }, 'images/待整理/c.jpg': { deleted: true } },
    [{ parent: 'images', name: '旅行' }],
  ));
  assert.deepEqual(ops, [
    { action: 'mkdir', parent: 'images', name: '旅行' },
    { action: 'update', path: 'images/待整理/a.jpg', name: 'b.jpg', folder: 'images/旅行' },
    { action: 'delete', path: 'images/待整理/c.jpg' },
  ]);
});

test('helpers: folder renames go last, inboxes and tabs keep their names, and paths read renamed', () => {
  const { files } = stateFixture();
  const ops = plain(files.libraryOperations(
    { 'images/旅行/a.jpg': { deleted: true } },
    [{ parent: 'images', name: '新的' }],
    { 'images/旅行': '日本' },
  ));
  assert.deepEqual(ops, [
    { action: 'mkdir', parent: 'images', name: '新的' },
    { action: 'delete', path: 'images/旅行/a.jpg' },
    { action: 'rename_folder', path: 'images/旅行', name: '日本' },
  ]);
  assert.equal(files.folderRenameBlocked('images'), 'top');
  assert.equal(files.folderRenameBlocked('images/待整理'), 'inbox');
  assert.equal(files.folderRenameBlocked('videos/QQ收件箱'), 'inbox');
  assert.equal(files.folderRenameBlocked('images/qq收件箱'), 'inbox');
  assert.equal(files.folderRenameBlocked('images/旅行/待整理'), null, 'only the inbox right under a tab');
  assert.equal(files.folderRenameBlocked('images/旅行'), null);
  const renames = { 'images/旅行': '日本', 'images/旅行/东京': '东京站' };
  assert.equal(files.renamedLibraryPath('images/旅行/东京/a.jpg', renames), 'images/日本/东京站/a.jpg');
  assert.equal(files.renamedLibraryPath('images/旅行', renames), 'images/日本');
  assert.equal(files.renamedLibraryPath('images/旅行2/b.jpg', renames), 'images/旅行2/b.jpg');
  assert.equal(files.renamedLibraryPath('images/待整理/c.jpg', {}), 'images/待整理/c.jpg');
});

test('store: a folder rename is staged, undone by its own name, and cleared by refreshing', () => {
  const f = stateFixture();
  f.store.stageFolderRename('images/旅行', ' 日本 ');
  assert.deepEqual(plain(f.store.folderRenames), { 'images/旅行': '日本' });
  assert.equal(f.store.shownPath('images/旅行/a.jpg'), 'images/日本/a.jpg');
  assert.equal(f.store.libraryChangeCount(), 1);
  assert.equal(f.store.hasChanges(), true);
  f.store.stageFolderRename('images/旅行', '旅行');
  assert.deepEqual(plain(f.store.folderRenames), {});
  f.store.stageFolderRename('images/旅行', '日本');
  f.store.stageFolderRename('images/旅行', null);
  assert.equal(f.store.libraryChangeCount(), 0);
  f.store.stageFolderRename('images/旅行', '日本');
  f.store.refreshLibrary();
  assert.deepEqual(plain(f.store.folderRenames), {});
});

test('store: new background lines are kept in the order they were typed', async () => {
  const f = stateFixture();
  f.store.ensureMemory();
  await f.answer(memorySnapshot());
  const [first] = f.store.insertLayer2Rows('0:0', ['甲']);
  // Enter on the line itself puts the new line right under it, above older ones.
  const [second] = f.store.insertLayer2Rows('0:0', ['乙']);
  // Enter on a new line puts the next one under that new line.
  const [third, fourth] = f.store.insertLayer2Rows('0:0', ['丙', '丁'], { afterId: second });
  const [last] = f.store.insertLayer2Rows('0:end', [''], { atEnd: true });
  const draft = () => f.store.memoryDrafts['2026-11-09'];
  assert.deepEqual(plain(draft().layer2New.map((row) => row.text)), ['乙', '丙', '丁', '甲', '']);
  assert.equal(new Set([first, second, third, fourth, last]).size, 5, 'every new line has its own id');
  f.store.setLayer2NewRow(last, '最后一句');
  f.store.removeLayer2NewRow(first);
  f.store.setLayer2Row('0:1', { restored: true });
  const body = plain(f.files.memoryChanges(f.store.memoryCache['2026-11-09'], draft()));
  assert.equal(body.layer2.overview, [
    '### 用户是什么样的人', '- 喜欢安静的早晨', '- 乙', '- 丙', '- 丁', '- 不爱吃香菜', '- 会做咖喱', '  而且很好吃', '- 最后一句',
    '### 他最近的生活', '- 在写一个客户端',
  ].join('\n'));
  f.store.setLayer2Row('0:1', null);
  assert.equal(draft().layer2Rows?.['0:1'], undefined);
  f.store.resetLayer2();
  assert.equal(draft().layer2New, undefined);
  assert.equal(f.store.memoryChangeCount(), 0);
});

test('store: an older backend and a closed connection show a reason instead of a blank page', async () => {
  const legacy = stateFixture();
  legacy.store.ensureMemory();
  legacy.store.ensureMemory();
  assert.equal(legacy.requests.length, 1, 'the page asks once');
  await legacy.answer({ type: 'settings-error', code: 'invalid_value', field: null });
  assert.equal(legacy.store.memoryProblem, 'legacy');
  const closed = stateFixture({ state: 'CLOSED' });
  closed.store.ensureLibrary();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(closed.store.libraryProblem, 'disconnected');
  assert.equal(closed.requests.length, 0);
});

test('store: saving checks every change first, and one refusal writes nothing', async () => {
  const f = stateFixture();
  f.store.ensureMemory();
  await f.answer(memorySnapshot());
  f.store.setLayer2Row('0:0', { text: '喜欢晴朗的早晨' });
  f.store.stageFile('images/待整理/a.jpg', { name: 'b.jpg' });
  const check = f.store.verify();
  assert.equal(f.store.saving, true);
  const first = await f.answer({ type: 'settings-memory-applied', ok: true, dry_run: true });
  assert.equal(first.message.type, 'settings-memory-apply');
  assert.equal(first.message.dry_run, true);
  assert.equal('compaction' in first.message, false);
  const second = await f.answer({
    type: 'settings-library-applied', ok: false, error: { code: 'name_taken', target: 'library', name: 'b.jpg', path: 'images/待整理/a.jpg' },
  });
  assert.equal(second.message.type, 'settings-library-apply');
  assert.equal(second.message.dry_run, true);
  assert.equal(await check, false);
  assert.deepEqual(plain(f.store.libraryError), { code: 'name_taken', target: 'library', name: 'b.jpg', path: 'images/待整理/a.jpg' });
  assert.deepEqual(plain(f.store.saveProblem), { section: 'library', stage: 'check' });
  assert.equal(f.requests.some((entry) => entry.message.dry_run === false), false, 'nothing was written');
  assert.equal(f.store.saving, false);
});

test('store: a memory refusal is shown on the part it belongs to', async () => {
  const f = stateFixture();
  f.store.ensureMemory();
  await f.answer(memorySnapshot());
  f.store.setEvent('散步.txt', { title: '', type: '事件', description: '一起去河边散步' });
  const check = f.store.verify();
  await f.answer({ type: 'settings-memory-applied', ok: false, error: { code: 'event_invalid', target: 'events', reason: 'title_empty', file: '散步.txt' } });
  assert.equal(await check, false);
  assert.deepEqual(plain(f.store.memoryErrors['2026-11-09'].events), { code: 'event_invalid', target: 'events', reason: 'title_empty', file: '散步.txt' });
  // Editing that part again clears its refusal.
  f.store.setEvent('散步.txt', { title: '河边', type: '事件', description: '一起去河边散步' });
  assert.equal(f.store.memoryErrors['2026-11-09'].events, undefined);
});

test('store: a passed check is followed by the real save, which clears the staged changes', async () => {
  const f = stateFixture();
  f.store.ensureMemory();
  await f.answer(memorySnapshot());
  f.store.setLayer2Row('0:0', { deleted: true });
  f.store.planFolder('images', '旅行');
  f.store.stageFolderRename('images/屏幕截图', '截图');
  assert.equal(f.store.hasChanges(), true);
  const check = f.store.verify();
  await f.answer({ type: 'settings-memory-applied', ok: true, dry_run: true });
  await f.answer({ type: 'settings-library-applied', ok: true, dry_run: true });
  assert.equal(await check, true);
  const write = f.store.apply();
  const memory = await f.answer({ type: 'settings-memory-applied', ok: true, written: ['layer2'] });
  const library = await f.answer({ type: 'settings-library-applied', ok: true, created: 1, moved: 0, renamed_folders: 1, deleted: 0 });
  assert.equal(await write, true);
  assert.equal(memory.message.dry_run, false);
  assert.equal('compaction' in memory.message, false);
  assert.equal(memory.message.layer2.overview.includes('喜欢安静的早晨'), false);
  assert.equal(library.message.dry_run, false);
  assert.deepEqual(library.message.ops, [
    { action: 'mkdir', parent: 'images', name: '旅行' },
    { action: 'rename_folder', path: 'images/屏幕截图', name: '截图' },
  ]);
  assert.equal(f.store.hasChanges(), false);
  assert.deepEqual(plain(f.store.folderRenames), {});
  assert.equal(f.store.saveProblem, null);
});

test('store: a day opened from the reminder is the day the page loads', async () => {
  const f = stateFixture();
  f.store.focusDay('2026-11-08');
  f.store.ensureMemory();
  assert.equal(f.requests[0].message.day, '2026-11-08');
  f.store.focusDay('2026-11-08');
  assert.equal(f.requests.length, 1, 'no second request while that day is loading');
  await f.answer(memorySnapshot('2026-11-08'));
  assert.equal(f.store.memoryDay, '2026-11-08');
});

test('store: closing the window cancels what is still waiting', () => {
  const f = stateFixture();
  f.store.ensureMemory();
  f.store.ensureLibrary();
  f.store.dispose();
  assert.equal(f.requests.every((entry) => entry.cancelled), true);
});

// ------------------------------------------- custom instructions (MON-134)

const rules = (fields = {}) => ({
  path: 'X:/invented/layer2/rules.md', status: 'loaded', text: '1. 先说早安\n', sha256: 'a'.repeat(64), max_bytes: 32768, ...fields,
});

test('helpers: custom instructions are compared the way the backend writes them', () => {
  const { files } = stateFixture();
  const view = files.normalizeCustomRules(rules({ text: '1. 先说早安\r\n7. 说短句\n' }));
  assert.deepEqual(plain(view), {
    path: 'X:/invented/layer2/rules.md', status: 'loaded', text: '1. 先说早安\r\n7. 说短句\n', sha256: 'a'.repeat(64), maxBytes: 32768,
  });
  assert.equal(files.normalizeCustomRules(undefined), null, 'an older backend sends none');
  assert.equal(files.normalizeCustomRules({ status: 'odd' }).status, 'invalid');
  assert.equal(files.normalizeCustomRules({ status: 'missing' }).maxBytes, 32768);
  assert.equal(files.cleanCustomRules('  a\r\nb\r\n\n'), 'a\nb');
  assert.deepEqual([files.customRulesBytes(' '), files.customRulesBytes('ab'), files.customRulesBytes('凛'), files.customRulesBytes('a\r\nb')], [0, 3, 4, 4]);
  assert.equal(files.customRulesHasReminder('1. 先说早安\n7. 说短句'), true);
  assert.equal(files.customRulesHasReminder('1. 先说早安\r\n7. 说短句'), true);
  for (const text of [' 7. 缩进了', '17. 第十七条', '7.没有空格', '第 7 条']) assert.equal(files.customRulesHasReminder(text), false, text);
  const draft = (text, sha256 = 'a'.repeat(64)) => ({ text, sha256 });
  assert.equal(files.customRulesChange(view, null), null);
  assert.equal(files.customRulesChange(view, draft('1. 先说早安\n7. 说短句')), null, 'only line endings differ');
  assert.deepEqual(plain(files.customRulesChange(view, draft(' 1. 先说早安\n7. 说短句\n8. 新的 '))), {
    text: '1. 先说早安\n7. 说短句\n8. 新的', sha256: 'a'.repeat(64),
  });
  assert.equal(files.customRulesChange({ ...view, status: 'invalid' }, draft('x')), null, 'an unreadable file is never overwritten');
  const missing = files.normalizeCustomRules(rules({ status: 'missing', text: '', sha256: null }));
  assert.deepEqual(plain(files.customRulesChange(missing, draft('1. 新的', null))), { text: '1. 新的', sha256: null });
  assert.equal(files.customRulesChange(missing, draft('  ', null)), null, 'nothing typed where there is no file writes nothing');
});

test('store: custom instructions show without any diary, and are checked and saved on their own', async () => {
  const f = stateFixture();
  f.store.ensureMemory();
  await f.answer({
    type: 'settings-memory-snapshot', ok: true, root: 'X:/invented', days: [], day: null, compaction: null, layer2: null, events: null,
    custom_rules: rules({ status: 'empty', text: '', sha256: 'b'.repeat(64) }),
  });
  assert.equal(f.store.customRules.status, 'empty');
  assert.equal(f.store.hasChanges(), false);
  f.store.setCustomRules('1. 早点睡\n7. 说话短一点');
  f.store.setCustomRules('1. 早点睡\n7. 说话短一点\n- 不超过三句');
  assert.equal(f.store.customRulesDraft.sha256, 'b'.repeat(64), 'the first edit remembers the version it changes');
  assert.equal(f.store.hasChanges(), true);
  const check = f.store.verify();
  const dry = await f.answer({ type: 'settings-memory-applied', ok: true, day: null, dry_run: true });
  assert.equal(await check, true);
  assert.deepEqual(dry.message, {
    type: 'settings-memory-apply', dry_run: true, custom_rules: { text: '1. 早点睡\n7. 说话短一点\n- 不超过三句', sha256: 'b'.repeat(64) },
  });
  const write = f.store.apply();
  const real = await f.answer({ type: 'settings-memory-applied', ok: true, day: null, written: ['custom_rules'] });
  assert.equal(await write, true);
  assert.equal(real.message.dry_run, false);
  assert.equal('day' in real.message, false);
  assert.equal(f.store.customRulesDraft, null);
  assert.equal(f.store.hasChanges(), false);
  assert.equal(f.requests.filter((entry) => entry.message.type === 'settings-memory-read').length, 1, 'no extra read when all went well');
});

test('store: a custom instructions refusal stays on its card, and a file changed elsewhere is read again', async () => {
  const f = stateFixture();
  f.store.ensureMemory();
  await f.answer({ ...memorySnapshot(), custom_rules: rules() });
  f.store.setLayer2Row('0:0', { text: '喜欢晴朗的早晨' });
  f.store.setCustomRules('1. 新的');
  const check = f.store.verify();
  const day = await f.answer({ type: 'settings-memory-applied', ok: true, dry_run: true });
  assert.equal(day.message.day, '2026-11-09');
  assert.equal('custom_rules' in day.message, false, 'the day goes in its own message');
  const refused = await f.answer({ type: 'settings-memory-applied', ok: false, error: { code: 'changed_on_disk', target: 'custom_rules' } });
  assert.deepEqual(plain(refused.message.custom_rules), { text: '1. 新的', sha256: 'a'.repeat(64) });
  assert.equal(await check, false);
  assert.deepEqual(plain(f.store.customRulesError), { code: 'changed_on_disk', target: 'custom_rules' });
  assert.deepEqual(plain(f.store.saveProblem), { section: 'memory', stage: 'check' });
  assert.deepEqual(plain(f.store.memoryErrors['2026-11-09'] ?? {}), {}, 'nothing is marked on the day');
  assert.equal(f.requests.some((entry) => entry.message.dry_run === false), false, 'nothing was written');
  // The file is read again; the draft still names the version it was written against.
  const reread = await f.answer({ ...memorySnapshot(), custom_rules: rules({ text: '1. 别处改的\n', sha256: 'c'.repeat(64) }) });
  assert.equal(reread.message.type, 'settings-memory-read');
  assert.equal(f.store.customRules.text, '1. 别处改的\n');
  assert.equal(f.store.customRulesDraft.sha256, 'a'.repeat(64));
  assert.equal(f.store.memoryDay, '2026-11-09', 'the shown day stays');
  // Undo shows what is there now; a new edit is written against the new version.
  f.store.resetCustomRules();
  assert.equal(f.store.customRulesError, null);
  assert.equal(f.store.customRulesDraft, null);
  f.store.setCustomRules('1. 别处改的\n2. 我加的');
  assert.equal(f.store.customRulesDraft.sha256, 'c'.repeat(64));
});

test('store: an older backend or an unreadable file leaves the custom instructions alone', async () => {
  const older = stateFixture();
  older.store.ensureMemory();
  await older.answer(memorySnapshot());
  assert.equal(older.store.customRules, null);
  older.store.setCustomRules('1. x');
  assert.equal(older.store.customRulesDraft, null);
  const broken = stateFixture();
  broken.store.ensureMemory();
  await broken.answer({ ...memorySnapshot(), custom_rules: rules({ status: 'invalid', text: '', sha256: null }) });
  broken.store.setCustomRules('1. x');
  assert.equal(broken.store.customRulesDraft, null);
  assert.equal(broken.store.hasChanges(), false);
});

test('store: when the library save fails after the custom instructions were written, they are read again', async () => {
  const f = stateFixture();
  f.store.ensureMemory();
  await f.answer({ ...memorySnapshot(), custom_rules: rules() });
  f.store.setCustomRules('1. 新的');
  f.store.planFolder('images', '旅行');
  const write = f.store.apply();
  const written = await f.answer({ type: 'settings-memory-applied', ok: true, day: null, written: ['custom_rules'] });
  assert.deepEqual(plain(written.message.custom_rules), { text: '1. 新的', sha256: 'a'.repeat(64) });
  await f.answer({ type: 'settings-library-applied', ok: false, error: { code: 'write_failed', target: 'library' } });
  assert.equal(await write, false);
  assert.equal(f.store.customRulesDraft, null);
  const waiting = f.requests.filter((entry) => !entry.done && !entry.cancelled).map((entry) => entry.message.type).sort();
  assert.deepEqual(waiting, ['settings-library-read', 'settings-memory-read']);
});

test('open-settings event: opens named settings pages and validates the day format', () => {
  const events = compile('src/renderer/src/utils/open-settings-event.ts');
  const read = (detail) => plain(events.readOpenSettingsDetail({ detail }));
  assert.deepEqual(read({ page: 'memory', day: '2026-11-09' }), { page: 'memory', day: '2026-11-09' });
  assert.deepEqual(read({ page: 'library' }), { page: 'library' });
  assert.deepEqual(read({ page: 'memory', day: '../../x' }), { page: 'memory' });
  assert.deepEqual(read({ page: 'models' }), { page: 'models' });
  assert.deepEqual(read({ page: 'support' }), { page: 'support' });
  assert.equal(read({ page: 'unknown' }), null);
  assert.equal(read(null), null);
});

// ------------------------------------------------------------ main process

function mainFixture({ entries = {}, openResult = '', thumbnail, full } = {}) {
  const calls = [];
  const handlers = new Map();
  const image = (data, size = { width: 400, height: 200 }) => ({
    isEmpty: () => !data, toDataURL: () => `data:image/png;base64,${data}`, getSize: () => size,
    resize: (options) => { calls.push(['resize', options]); return image(`${data}-small`); },
  });
  const electron = {
    ipcMain: {
      handle: (channel, handler) => { handlers.set(channel, handler); },
      removeHandler: (channel) => { handlers.delete(channel); },
    },
    shell: {
      openPath: async (target) => { calls.push(['openPath', target]); return openResult; },
      showItemInFolder: (target) => { calls.push(['showItemInFolder', target]); },
    },
    nativeImage: {
      createThumbnailFromPath: async (target, size) => {
        calls.push(['thumbnail', target, size]);
        if (thumbnail instanceof Error) throw thumbnail;
        return image(thumbnail ?? 'thumb');
      },
      createFromPath: (target) => { calls.push(['createFromPath', target]); return image(full ?? ''); },
    },
  };
  const statSync = (target) => {
    const entry = entries[target];
    if (!entry) throw new Error('ENOENT');
    return { isFile: () => entry === 'file', isDirectory: () => entry === 'dir' };
  };
  const ipc = compile('src/main/client-files-ipc.ts', { electron, 'node:fs': { statSync }, 'node:path': path.win32 });
  return { ipc, calls, handlers };
}

test('main: only local, existing library files and folders can be opened', async () => {
  const photo = 'D:\\invented\\images\\a.jpg';
  const folder = 'D:\\invented\\images';
  const program = 'D:\\invented\\tool.exe';
  const f = mainFixture({ entries: { [photo]: 'file', [folder]: 'dir', [program]: 'file' } });
  const check = (value, allowDirectory = true) => plain(f.ipc.checkLocalPath(value, allowDirectory, f.ipc.OPEN_EXTENSIONS, (target) => {
    const entry = { [photo]: 'file', [folder]: 'dir', [program]: 'file' }[target];
    if (!entry) throw new Error('ENOENT');
    return { isFile: () => entry === 'file', isDirectory: () => entry === 'dir' };
  }));
  assert.deepEqual(check(photo), { ok: true, path: photo, directory: false });
  assert.deepEqual(check(folder), { ok: true, path: folder, directory: true });
  assert.deepEqual(check(folder, false), { ok: false, error: 'invalid' });
  assert.deepEqual(check(program), { ok: false, error: 'type' });
  assert.deepEqual(check('images\\a.jpg'), { ok: false, error: 'invalid' });
  assert.deepEqual(check('\\\\server\\share\\a.jpg'), { ok: false, error: 'invalid' });
  assert.deepEqual(check('D:\\invented\\a\u0000.jpg'), { ok: false, error: 'invalid' });
  assert.deepEqual(check('D:\\' + 'a'.repeat(1100) + '.jpg'), { ok: false, error: 'invalid' });
  assert.deepEqual(check('D:\\invented\\missing.jpg'), { ok: false, error: 'missing' });
  assert.deepEqual(check(42), { ok: false, error: 'invalid' });
});

test('main: opening uses the default program, and shows the file when there is none', async () => {
  const photo = 'D:\\invented\\notes.md';
  const opened = mainFixture({ entries: { [photo]: 'file' } });
  assert.deepEqual(plain(await opened.ipc.openLocalFile(photo)), { ok: true });
  assert.deepEqual(plain(opened.calls), [['openPath', photo]]);
  const missingProgram = mainFixture({ entries: { [photo]: 'file' }, openResult: 'No application is associated' });
  assert.deepEqual(plain(await missingProgram.ipc.openLocalFile(photo)), { ok: false, error: 'no_app', shownInFolder: true });
  assert.deepEqual(plain(missingProgram.calls), [['openPath', photo], ['showItemInFolder', photo]]);
  const refused = mainFixture({ entries: {} });
  assert.deepEqual(plain(await refused.ipc.openLocalFile('D:\\invented\\gone.jpg')), { ok: false, error: 'missing' });
  assert.deepEqual(plain(refused.calls), []);
});

test('main: thumbnails are small pictures of photos and videos only', async () => {
  const photo = 'D:\\invented\\a.PNG';
  const video = 'D:\\invented\\b.mp4';
  const doc = 'D:\\invented\\c.pdf';
  const f = mainFixture({ entries: { [photo]: 'file', [video]: 'file', [doc]: 'file' } });
  assert.deepEqual(plain(await f.ipc.localThumbnail(video, 9999)), { ok: true, dataUrl: 'data:image/png;base64,thumb' });
  assert.deepEqual(plain(f.calls[0]), ['thumbnail', video, { width: 512, height: 512 }]);
  assert.deepEqual(plain(await f.ipc.localThumbnail(doc, 160)), { ok: false, error: 'type' });
  assert.equal(f.ipc.thumbnailEdge(4), 32);
  assert.equal(f.ipc.thumbnailEdge('big'), 160);
  const fallback = mainFixture({ entries: { [photo]: 'file' }, thumbnail: new Error('no shell thumbnails'), full: 'full' });
  assert.deepEqual(plain(await fallback.ipc.localThumbnail(photo, 192)), { ok: true, dataUrl: 'data:image/png;base64,full-small' });
  assert.deepEqual(plain(fallback.calls.at(-1)), ['resize', { width: 192 }]);
  const empty = mainFixture({ entries: { [video]: 'file' }, thumbnail: new Error('no codec') });
  assert.deepEqual(plain(await empty.ipc.localThumbnail(video, 192)), { ok: false, error: 'empty' });
});

test('main: the two handlers register and unregister together', () => {
  const f = mainFixture();
  const unregister = f.ipc.registerClientFilesIpc();
  assert.deepEqual([...f.handlers.keys()].sort(), ['rinne-files:open', 'rinne-files:thumbnail']);
  unregister();
  assert.equal(f.handlers.size, 0);
});

// MON-134 round 2 (2026-11-11): 记忆 links to the day's diary instead of showing its text.
test('diary link: the day\'s diary under the memory folder, which the main process lets open', async () => {
  const files = compile('src/renderer/src/utils/client-files-state.ts', { './settings-api-state': {} });
  const diary = 'D:\\invented\\chat_history\\rinne_01\\diaries\\diary_2026-11-09.txt';
  assert.equal(files.diaryPath('D:\\invented\\chat_history\\rinne_01', '2026-11-09'), diary);
  assert.equal(files.diaryPath('D:\\invented\\chat_history\\rinne_01\\', '2026-11-09'), diary);
  assert.equal(files.diaryPath('/invented/chat_history/rinne_01', '2026-11-09'), '/invented/chat_history/rinne_01/diaries/diary_2026-11-09.txt');
  for (const day of ['', '2026-11-9', '../2026-11-09', '2026-11-09\\..', null, undefined, 20261109]) {
    assert.equal(files.diaryPath('D:\\invented', day), '', String(day));
  }
  assert.equal(files.diaryPath('', '2026-11-09'), '');
  const f = mainFixture({ entries: { [diary]: 'file' } });
  assert.deepEqual(plain(await f.ipc.openLocalFile(diary)), { ok: true });
  assert.deepEqual(plain(f.calls), [['openPath', diary]]);
});

function memoryRenderer(f, { i18n = { language: 'zh', t: (key) => key }, showFull = false, settings = { snapshot: null, value: () => undefined } } = {}) {
  const jsx = (type, props) => ({ type, props });
  const fragment = Symbol('fragment');
  const widgets = Object.fromEntries(['Box', 'Button', 'Flex', 'Input', 'Stack', 'Text', 'Textarea'].map((name) => [name, name]));
  const components = 'src/renderer/src/components/settings-window/';
  const modules = {
    'react': {
      useEffect: () => {}, useLayoutEffect: () => {}, useMemo: (fn) => fn(), useRef: (value) => ({ current: value }),
      useState: (value) => {
        const initial = typeof value === 'function' ? value() : value;
        return [initial === false && showFull ? true : initial, () => {}];
      },
    },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: fragment },
    '@chakra-ui/react': widgets,
    'react-i18next': { useTranslation: () => ({ i18n, t: i18n.t }) },
    '@/context/client-files-context': { useClientFiles: () => f.store },
    '@/utils/client-files-state': f.files,
    '../../../../shared/ui-language': compile('src/shared/ui-language.ts'),
    './settings-window-state': { scrollSettingsToTop: () => {} },
  };
  modules['./files-settings-shared'] = compile(components + 'files-settings-shared.tsx', modules);
  modules['./legacy-import-card'] = { LegacyImportCard: 'legacy-import' };
  modules['./move-location-card'] = { MoveLocationCard: 'move-location' };
  modules['@/context/settings-api-context'] = { useSettingsApi: () => settings };
  modules['./settings-fields'] = { SettingsCard: 'settings-card', SettingsSwitch: 'settings-switch' };
  modules['./calendar-card'] = compile(components + 'calendar-card.tsx', modules);
  modules['./layer2-section'] = compile(components + 'layer2-section.tsx', modules);
  const memoryPage = () => compile(components + 'memory-settings-page.tsx', modules).MemorySettingsPage;
  function* walk(node) {
    if (Array.isArray(node)) {
      for (const item of node) yield* walk(item);
    } else if (node?.props) {
      if (typeof node.type === 'function') yield* walk(node.type(node.props));
      else {
        yield node.props;
        yield* walk(node.props.children);
      }
    }
  }
  return { memoryPage, Layer2Section: modules['./layer2-section'].Layer2Section, walk };
}

test('memory page: a backend snapshot with a summary still shows only the diary, background and events for that day', async () => {
  const f = stateFixture();
  f.store.ensureMemory();
  await f.answer(memorySnapshot());
  assert.equal('compaction' in f.store.memory, false);
  const { memoryPage, walk } = memoryRenderer(f);
  const MemorySettingsPage = memoryPage();
  const rendered = [...walk(MemorySettingsPage({ active: true }))];
  assert.deepEqual(rendered.map((p) => p['data-files-card']).filter(Boolean), ['layer2', 'events']);
  assert.ok(rendered.some((p) => p['data-memory-diary'] === '2026-11-09'));
  assert.ok(rendered.some((p) => p['data-event-file'] === '散步.txt'));
  assert.ok(rendered.some((p) => p.children === '喜欢安静的早晨' || p['data-layer2-view']));
  assert.ok(rendered.some((p) => p.compact === true));

  // The first real entry is compared to itself by the server, so it must
  // still show the full text when every row is marked "same".
  f.store.memory.layer2.beforeDate = '';
  const first = [...walk(MemorySettingsPage({ active: true }))];
  assert.ok(first.some((p) => p['data-layer2-view'] === 'all'));
  assert.ok(first.some((p) => p.children === '喜欢安静的早晨' || p.value === '喜欢安静的早晨'));
  assert.ok(first.some((p) => p.children === 'settings.memory.layer2.firstOne'));
  assert.equal(first.some((p) => p.children === 'settings.memory.layer2.noChanges'), false);
  assert.equal(first.some((p) => p['data-layer2-toggle']), false);
});

test('memory page: her calendar has a switch, hidden while the backend does not know it', async () => {
  const f = stateFixture();
  const set = [];
  const settings = {
    snapshot: {}, phase: 'ready', saving: false, value: () => null, setField: (...args) => set.push(args),
  };
  const { memoryPage, walk } = memoryRenderer(f, { settings });
  const page = memoryPage();
  const calendar = () => [...walk(page({ active: true }))].find((p) => p.labelKey === 'settings.memory.calendar');
  assert.equal(calendar(), undefined);
  settings.value = (name) => name === 'own_calendar_enabled' && false;
  assert.equal(calendar().checked, false);
  assert.equal(calendar().disabled, false);
  calendar().onChange(true);
  assert.deepEqual(set, [['own_calendar_enabled', true]]);
  settings.saving = true;
  assert.equal(calendar().disabled, true);
});

const headingSamples = [
  ['用户是什么样的人', 'About the user', 'ユーザーについて'],
  ['用户最近的生活', "The user's recent life", 'ユーザーの最近の暮らし'],
  ['用户和凛祢现在的关系', 'The user and Rinne now', 'ユーザーと凜祢の今の関係'],
  ['两人重要的回忆', 'Important memories', '二人の大切な思い出'],
  ['以后的计划和约定', 'Plans and promises', 'これからの予定と約束'],
  ['不要假设的事', 'Things not to assume', '思い込まないこと'],
];

async function memoryI18n(language) {
  const i18n = createInstance();
  const resources = Object.fromEntries(['zh', 'en', 'ja'].map((locale) => [
    locale, { translation: JSON.parse(fs.readFileSync(`src/renderer/src/locales/${locale}/translation.json`, 'utf8')) },
  ]));
  await i18n.init({ resources, lng: language, fallbackLng: 'en', supportedLngs: ['zh', 'en', 'ja'] });
  return i18n;
}

['zh-TW', 'en-US', 'ja-JP'].forEach((language, column) => {
  test(`memory headings: ${language} renders standard headings and aliases with the original block identity`, async () => {
    const f = stateFixture();
    const i18n = await memoryI18n(language);
    const day = '2026-11-09';
    const snapshot = memorySnapshot(day);
    const publicTitles = headingSamples.map(([title]) => title);
    const privateTitles = publicTitles.slice(0, 3).map((title) => title.replace('用户', 'Darling'));
    const localizedTitles = headingSamples.flatMap(([, english, japanese]) => [english, japanese]);
    const originalTitles = [...publicTitles, ...privateTitles, '他最近的生活', '旧的相处方式', '自定栏目'];
    const titles = [...originalTitles, ...localizedTitles];
    const translated = headingSamples.map((row) => row[column]);
    const expected = [
      ...(column === 0 ? originalTitles : [
        ...translated, ...translated.slice(0, 3), translated[1], translated[2], '自定栏目',
      ]),
      ...translated.flatMap((title) => [title, title]),
    ];
    snapshot.layer2.blocks = titles.map((title) => ({ title, lines: [{ text: '示例', change: 'added' }] }));
    snapshot.layer2.title_aliases = { ...aliases, 旧的相处方式: privateTitles[2] };
    f.store.ensureMemory();
    await f.answer(snapshot);
    const { Layer2Section, walk } = memoryRenderer(f, { i18n, showFull: true });
    [snapshot.layer2.before_date, null].forEach((beforeDate) => {
      f.store.memory.layer2.beforeDate = beforeDate;
      const rendered = [...walk(Layer2Section({ day }))];
      const renderedBlocks = rendered.filter((props) => props['data-layer2-block']);
      assert.deepEqual(renderedBlocks.map((props) => props['data-layer2-block']), titles);
      assert.deepEqual(renderedBlocks.map((props) => [...walk(props.children)]
        .find((child) => child.mb === '4px' || (child.as === 'span' && child.flex === '1')).children), expected);
      assert.equal(rendered.filter((props) => props['data-layer2-heading'] !== undefined).length, beforeDate ? titles.length : 0);
    });
  });

  test(`memory save: ${language} sends the original heading bytes and only the intended edit`, async () => {
    const f = stateFixture();
    const day = '2026-11-09';
    const snapshot = memorySnapshot(day);
    snapshot.layer2.before_date = null;
    snapshot.layer2.overview = overview.replace('用户是什么样的人', 'Darling是什么样的人');
    snapshot.layer2.blocks = [{ ...blocks[0], title: 'Darling是什么样的人' }, ...blocks.slice(1)];
    f.store.ensureMemory();
    await f.answer(snapshot);
    const { Layer2Section, walk } = memoryRenderer(f, { i18n: await memoryI18n(language) });
    const rendered = [...walk(Layer2Section({ day }))];
    assert.equal(f.store.hasChanges(), false);
    const field = rendered.find((props) => props['data-layer2-field'] === '0:0');
    assert.equal(field.value, '喜欢安静的早晨');
    field.onChange({ target: { value: '喜欢晴朗的早晨' } });
    const check = f.store.verify();
    const checked = await f.answer({ type: 'settings-memory-applied', ok: true, dry_run: true });
    assert.equal(await check, true);
    const save = f.store.apply();
    const saved = await f.answer({ type: 'settings-memory-applied', ok: true, written: ['layer2'] });
    assert.equal(await save, true);
    const originalFormat = Buffer.from(snapshot.layer2.overview.replace('喜欢安静的早晨', '喜欢晴朗的早晨').trimEnd());
    assert.deepEqual(Buffer.from(checked.message.layer2.overview), originalFormat);
    assert.deepEqual(Buffer.from(saved.message.layer2.overview), originalFormat);
  });
});
