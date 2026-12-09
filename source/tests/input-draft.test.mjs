import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const source = await readFile(new URL('../src/renderer/src/context/input-draft-store.ts', import.meta.url), 'utf8');
function freshDraft() {
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  const module = { exports: {} };
  new Function('module', 'exports', 'require', outputText)(module, module.exports, require);
  return module.exports.useInputDraft;
}

test('draft survives either mode consumer unsubscribing and the other subscribing', () => {
  for (const [from, to] of [['pet', 'live'], ['live', 'pet']]) {
    const draft = freshDraft();
    const text = `  ${from} -> ${to}：还没发出的消息\n第二行 💕  `;
    const unmountFirstInput = draft.subscribe(() => {});
    draft.getState().setInputText(text);
    unmountFirstInput();
    const unmountOtherInput = draft.subscribe(() => {});
    assert.equal(draft.getState().inputText, text);
    draft.getState().setInputText((current) => `${current}继续写`);
    unmountOtherInput();
    assert.equal(draft.getState().inputText, `${text}继续写`);
  }
});

test('sending the current draft clears it for both modes', () => {
  const draft = freshDraft();
  draft.getState().setInputText('发给凛祢');
  const sent = draft.getState().revision;
  draft.getState().clearSubmittedDraft(sent);
  assert.equal(draft.getState().inputText, '');
});

test('an older asynchronous send cannot erase text entered after a mode change', () => {
  const draft = freshDraft();
  draft.getState().setInputText('已发送的这句');
  const sent = draft.getState().revision;
  draft.getState().setInputText('换模式以后继续写的新消息');
  draft.getState().clearSubmittedDraft(sent);
  assert.equal(draft.getState().inputText, '换模式以后继续写的新消息');
  // Changing back to the same text is still a newer draft.
  draft.getState().setInputText('已发送的这句');
  draft.getState().clearSubmittedDraft(sent);
  assert.equal(draft.getState().inputText, '已发送的这句');
});

test('functional dictation updates append to the current shared draft', () => {
  const draft = freshDraft();
  draft.getState().setInputText('已打好的文字');
  const receiveDictation = draft.getState().setInputText;
  draft.getState().setInputText('切换后新增的文字');
  receiveDictation((current) => `${current}，听写文字`);
  assert.equal(draft.getState().inputText, '切换后新增的文字，听写文字');
});

test('both real input hooks share the draft instead of component-local text state', async () => {
  const hook = await readFile(new URL('../src/renderer/src/hooks/footer/use-text-input.tsx', import.meta.url), 'utf8');
  assert.match(hook, /useInputDraft\(\)/);
  assert.doesNotMatch(hook, /\[inputText,\s*setInputText\]\s*=\s*useState/);
  assert.match(hook, /await submitTextInput\(inputText\)/);
  assert.match(hook, /clearSubmittedDraft\(revision\)/);
  for (const file of ['hooks/footer/use-footer.ts', 'hooks/electron/use-input-subtitle.ts']) {
    const consumer = await readFile(new URL(`../src/renderer/src/${file}`, import.meta.url), 'utf8');
    assert.match(consumer, /useTextInput\(/);
  }
  assert.doesNotMatch(source, /localStorage|sessionStorage|persist\(/);
});
