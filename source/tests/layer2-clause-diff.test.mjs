import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const file = 'src/renderer/src/utils/client-files-state.ts';
const module = { exports: {} };
const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
vm.runInNewContext(code, {
  module, exports: module.exports,
  require: (name) => {
    assert.equal(name, './settings-api-state');
    return {};
  },
}, { filename: file });
const files = module.exports;
const plain = (value) => JSON.parse(JSON.stringify(value));
const line = (change, text) => ({ change, text });
const block = (lines) => ({ title: '他最近的生活', lines });
const replacement = (old, next) => block([
  ...old.map((text) => line('removed', text)), ...next.map((text) => line('added', text)),
]);

const firstOld = '用户每周二、四上午有课，下午去实验室，晚上一般十点后才回宿舍。';
const firstNew = '用户每周二、四上午有课，下午去实验室，最近晚上十一点后才回宿舍。';
const secondOld = '两人约好周末一起去看海，用户说到时候要带相机，还说要早点出门。';
const secondNew = '两人约好周末一起去看海，用户说到时候要带相机。';
const x = '每周二上课，晚上九点回宿舍。';
const x2 = '每周二上课，晚上十点回宿舍。';
const y = '周末去看海，要带相机，还要早点出门。';
const y2 = '周末去看海，要带相机。';

test('approved example splits the changed clause and keeps the final period', () => {
  assert.deepEqual(plain(files.layer2ClauseDiff(firstOld, firstNew)), [
    line('same', '用户每周二、四上午有课，下午去实验室，'),
    line('removed', '晚上一般十点后才回宿舍'),
    line('added', '最近晚上十一点后才回宿舍'),
    line('same', '。'),
  ]);
});

test('approved example removes the preceding comma with the last clause', () => {
  assert.deepEqual(plain(files.layer2ClauseDiff(secondOld, secondNew)), [
    line('same', '两人约好周末一起去看海，用户说到时候要带相机'),
    line('removed', '，还说要早点出门'),
    line('same', '。'),
  ]);
});

test('punctuation groups and conditional English periods preserve exact text', () => {
  const text = 'e.g 3.5... "Hi?!", (ok) [there] 『好！』 下一句.';
  const expected = ['e.g 3.5..', '.', ' ', '"', 'Hi', '?!",', ' ', '(', 'ok', ')',
    ' ', '[', 'there', ']', ' ', '『', '好', '！』', ' 下一句', '.'];
  const fragments = plain(files.layer2Fragments(text));
  assert.deepEqual(fragments, expected.map((part, index) => ({ text: part, punctuation: index % 2 === 1 })));
  const punctuation = `，。、；：！？…—～“”‘’「」『』（）《》〈〉【】〔〕［］,;:!?()[]"'`;
  assert.deepEqual(plain(files.layer2Fragments(punctuation)), [{ text: punctuation, punctuation: true }]);
});

const examples = [
  [firstOld, firstNew], [secondOld, secondNew], [x, x2], [y, y2],
  ['', ''], ['', '新增'], ['删除。', ''], ['完全一样，保持原样。', '完全一样，保持原样。'],
  ['甲，乙。', '丙！丁？'], ['First sentence. Second.', 'First sentence. Third.'],
  ['值是 3.5，继续。', '值是 3.6，继续。'], ['Use e.g a pen.', 'Use e.g a pencil.'],
  ['「好」(确认)。', '「行」(确认)。'], ['[one] "two"', '[two] "one"'],
  ['旧……', '新？！'], ['；！？', '——'], [' A\t, B ', ' A,  B '],
  ['a!.?', 'a .'], ['a,b,c', 'b,a,c'], ['甲，甲，甲。', '甲，乙，甲。'],
  ['🌓，今晚晴。', '🌙，今晚晴。'], ["Don't go. Stay.", "Don't go. Wait."],
  ['同一句。', '前面一句。同一句。'], ['首句，末句。', '首句，补充，末句。'],
];
for (const [index, [old, next]] of examples.entries()) {
  test(`round trip ${index + 1} preserves both lines and merges adjacent spans`, () => {
    const spans = files.layer2ClauseDiff(old, next);
    assert.equal(spans.filter(({ change }) => change !== 'added').map(({ text }) => text).join(''), old);
    assert.equal(spans.filter(({ change }) => change !== 'removed').map(({ text }) => text).join(''), next);
    spans.forEach((span, at) => {
      assert.notEqual(span.text, '');
      assert.notEqual(span.change, spans[at - 1]?.change);
    });
  });
}

const scores = [
  [firstOld, firstNew, '0.909', true],
  [secondOld, secondNew, '0.857', true],
  [x, x2, '0.917', true],
  ['用户每周二上课，晚上十点回宿舍。', '用户每周三上课，晚上十点回宿舍。', '0.929', true],
  ['那天晚上，两人一起看了电影。', '那天晚上，他加班到很晚。', '0.364', false],
  ['用户喜欢吃咖喱，尤其是凛祢做的。', '用户喜欢喝奶茶，尤其是三分糖的。', '0.571', false],
  ['用户晚上一般十点后才回宿舍。', '用户晚上一般十一点后才回宿舍。', '0.963', false],
  ['不爱吃香菜', '会做咖喱 而且很好吃', '0.133', false],
  ['甲，乙。', '甲，丙。', '0.500', true],
  ['', '甲。', '0.000', false],
  ['，。', '，。', '0.000', false],
  ['😀，甲。', '😀，乙。', '0.500', true],
];
for (const [old, next, score, canPair] of scores) {
  test(`pair decision for ${JSON.stringify(old)} → ${JSON.stringify(next)}`, () => {
    const comparison = files.compareLayer2Lines(old, next);
    assert.equal(comparison.similarity.toFixed(3), score);
    assert.equal(comparison.canPair, canPair);
    assert.equal(files.layer2DisplayRows(replacement([old], [next]), 0).some(({ pair }) => pair), canPair);
  });
}

test('line pairing permits 400 fragments and rejects 401 on either side', () => {
  const limit = '甲，'.repeat(200);
  const over = limit + '乙';
  assert.equal(files.layer2Fragments(limit).length, 400);
  assert.equal(files.compareLayer2Lines(limit, limit).canPair, true);
  assert.equal(files.compareLayer2Lines(limit, over).canPair, false);
  assert.equal(files.compareLayer2Lines(over, limit).canPair, false);
});

const rowKeys = (rows) => Array.from(rows, ({ key, pair }) => [key, pair?.key ?? null]);

test('approved group renders two pairs and a new line and counts those three rows', () => {
  const background = replacement([firstOld, secondOld], [firstNew, secondNew, '窗边摆了一盆薄荷。']);
  assert.deepEqual(rowKeys(files.layer2DisplayRows(background, 4)), [
    ['4:2', '4:0'], ['4:3', '4:1'], ['4:4', null],
  ]);
  assert.deepEqual(plain(files.layer2BlockMarks(background, 4, {}, [])),
    { changed: 2, added: 1, removed: 0, pending: false });
  assert.deepEqual(plain(files.layer2BlockMarks(background, 4, { '4:3': { text: secondOld } }, [])),
    { changed: 2, added: 1, removed: 0, pending: true });
});

test('crossing candidates keep the higher score and show the unmatched removal first', () => {
  const background = replacement([x, y], [y2, x2]);
  assert.ok(files.compareLayer2Lines(x, x2).similarity > files.compareLayer2Lines(y, y2).similarity);
  assert.deepEqual(rowKeys(files.layer2DisplayRows(background, 0)), [
    ['0:1', null], ['0:2', null], ['0:3', '0:0'],
  ]);
});

test('two non-crossing pairs can beat the strongest individual candidate', () => {
  const old = ['每天起床，骑车。', '每天起床，做饭。'];
  const next = ['每天起床，吃饭。', '每天起床，去骑车。'];
  assert.ok(files.compareLayer2Lines(old[0], next[1]).similarity
    > files.compareLayer2Lines(old[0], next[0]).similarity);
  assert.deepEqual(rowKeys(files.layer2DisplayRows(replacement(old, next), 0)), [
    ['0:2', '0:0'], ['0:3', '0:1'],
  ]);
});

test('equal totals prefer the earliest old row, then the earliest new row', () => {
  const oldTie = replacement(['起床，甲。', '起床，乙。'], ['起床，丙。']);
  const newTie = replacement(['起床，甲。'], ['起床，乙。', '起床，丙。']);
  assert.deepEqual(rowKeys(files.layer2DisplayRows(oldTie, 0)), [['0:1', null], ['0:2', '0:0']]);
  assert.deepEqual(rowKeys(files.layer2DisplayRows(newTie, 0)), [['0:1', '0:0'], ['0:2', null]]);
});

test('same rows, headings and unexpected backend ordering prevent pairing', () => {
  const removed = line('removed', x);
  const added = line('added', x2);
  const middle = line('same', '照常去实验室。');
  for (const lines of [[removed, middle, added], [added, removed], [removed, added, removed]]) {
    assert.deepEqual(rowKeys(files.layer2DisplayRows(block(lines), 1)),
      lines.map((_, index) => [`1:${index}`, null]));
  }
  assert.deepEqual(rowKeys(files.layer2DisplayRows(block([removed]), 0)), [['0:0', null]]);
  assert.deepEqual(rowKeys(files.layer2DisplayRows({ title: '另一个标题', lines: [added] }, 1)), [['1:0', null]]);
});

function saveFixture(background) {
  const overview = [`### ${background.title}`, ...background.lines
    .filter(({ change }) => change !== 'removed').map(({ text }) => `- ${text}`)].join('\n');
  const blocks = [background];
  const snapshot = { day: '2026-11-28', layer2: { editable: true, overview, blocks, sha256: 'fixture' } };
  const pairs = files.layer2DisplayRows(background, 0).filter(({ pair }) => pair);
  const save = (rows, added = []) => {
    const applied = files.applyLayer2Edits(overview, blocks, rows, added);
    const changes = files.memoryChanges(snapshot, { layer2Rows: rows, layer2New: added });
    if (applied === overview) assert.equal(changes, null);
    else {
      assert.ok(changes?.layer2);
      assert.deepEqual(Buffer.from(changes.layer2.overview), Buffer.from(applied));
    }
    return applied;
  };
  return { pairs, overview, save };
}

function stage(row, action, edits = {}) {
  const { key, edit } = files.layer2PairEdit(row, action, edits[row.key]);
  assert.equal(key, row.key);
  const next = { ...edits };
  if (edit === null) delete next[key];
  else next[key] = plain(edit);
  assert.equal(Object.hasOwn(next, row.pair.key), false);
  return next;
}

test('viewing a pair stages nothing, and reverting the only pair matches the old two clicks byte for byte', () => {
  const { pairs: [pair], overview, save } = saveFixture(replacement([x], [x2]));
  assert.equal(save({}), overview);
  const edits = stage(pair, { type: 'revert' });
  assert.deepEqual(edits, { '0:1': { text: x } });
  assert.deepEqual(Buffer.from(save(edits)),
    Buffer.from(save({ '0:0': { restored: true }, '0:1': { deleted: true } })));
  assert.equal(save(edits), `### 他最近的生活\n- ${x}`);
});

test('reverting either of two neighbouring pairs writes the old text in place', () => {
  const background = replacement([x, y], [x2, y2]);
  background.lines.push(line('same', '喜欢咖喱。'));
  const { pairs: [first, second], save } = saveFixture(background);
  const expected = (a, b) => `### 他最近的生活\n- ${a}\n- ${b}\n- 喜欢咖喱。`;
  assert.equal(save(stage(second, { type: 'revert' })), expected(x2, y));
  assert.equal(save(stage(first, { type: 'revert' })), expected(x, y2));
  assert.equal(save({ '0:1': { restored: true }, '0:3': { deleted: true } }), expected(y, x2));
});

test('remove, edit and undo operate on the new row key only', () => {
  const { pairs: [pair], overview, save } = saveFixture(replacement([x], [x2, '喜欢咖喱。']));
  const current = '每周二上课，晚上十一点回宿舍。';
  const removed = stage(pair, { type: 'remove' });
  const edited = stage(pair, { type: 'text', text: current });
  assert.deepEqual(removed, { '0:1': { deleted: true } });
  assert.deepEqual(edited, { '0:1': { text: current } });
  assert.deepEqual(Buffer.from(save(removed)), Buffer.from(save({ '0:1': { deleted: true } })));
  assert.deepEqual(Buffer.from(save(edited)), Buffer.from(save({ '0:1': { text: current } })));
  assert.equal(save(removed), '### 他最近的生活\n- 喜欢咖喱。');
  assert.equal(save(edited), `### 他最近的生活\n- ${current}\n- 喜欢咖喱。`);
  assert.deepEqual(stage(pair, { type: 'remove' }, edited), { '0:1': { text: current, deleted: true } });
  assert.deepEqual(stage(pair, { type: 'text', text: `  ${x2} ` }, edited), {});
  const undone = stage(pair, { type: 'undo' }, stage(pair, { type: 'revert' }));
  assert.deepEqual(undone, {});
  assert.equal(save(undone), overview);
  assert.equal(save({}, [{ id: 'n1', anchor: pair.key, text: '带伞。' }]),
    `### 他最近的生活\n- ${x2}\n- 带伞。\n- 喜欢咖喱。`);
});
