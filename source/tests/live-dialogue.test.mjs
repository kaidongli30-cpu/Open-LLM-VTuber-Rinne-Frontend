import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

const source = await readFile(new URL('../src/renderer/src/components/canvas/subtitle-text.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } });
const { splitDialogueByEmotion } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);
const emotions = ['gentle', 'happy', 'shy'];

test('emotion boundaries retain every spoken sentence and action in a reply', () => {
  const chunks = ['[gentle]（靠近了一点）欢迎回来。', '今天也辛苦了。', '[happy]（笑着挥手）来这里坐吧。'];
  assert.deepEqual(splitDialogueByEmotion(chunks.join(''), emotions), [
    '（靠近了一点）欢迎回来。今天也辛苦了。',
    '（笑着挥手）来这里坐吧。',
  ]);
});

test('labels across chunks and consecutive labels do not create empty paragraphs', () => {
  const chunks = ['[ha', 'ppy][shy]', '（轻轻点头）好。'];
  assert.deepEqual(splitDialogueByEmotion(chunks.join(''), emotions), ['（轻轻点头）好。']);
});

test('ordinary bracketed text survives and actions use the same paragraph content', () => {
  assert.deepEqual(splitDialogueByEmotion('[HAPPY]请看[附件1]。（把书递过来）', emotions), ['请看[附件1]。（把书递过来）']);
  assert.deepEqual(splitDialogueByEmotion('[shy]（轻轻点头）', emotions), ['（轻轻点头）']);
});

test('leading paragraph indentation and label-only content are absent', () => {
  assert.deepEqual(splitDialogueByEmotion('　　[gentle]　　你好。\n[happy]  欢迎回来。', emotions), ['你好。', '欢迎回来。']);
  assert.deepEqual(splitDialogueByEmotion('[happy][shy]', emotions), []);
  assert.deepEqual(splitDialogueByEmotion('[happy]　　你好。\n　　（轻轻点头）', emotions), ['你好。\n（轻轻点头）']);
});
