import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

async function source(relativePath) {
  return readFile(new URL(`../${relativePath}`, import.meta.url), 'utf8');
}

test('clipboard image paste preserves ordinary text paste', async () => {
  const hook = await source('src/renderer/src/hooks/utils/use-clipboard-image-paste.ts');

  assert.match(hook, /if \(images\.length === 0\) return;/);
  assert.match(hook, /event\.preventDefault\(\);\s*void addClipboardImages\(images\);/);
});

test('pet and live-mode inputs both accept clipboard images', async () => {
  const petInput = await source('src/renderer/src/components/electron/input-subtitle.tsx');
  const liveInput = await source('src/renderer/src/components/footer/footer.tsx');

  for (const input of [petInput, liveInput]) {
    assert.match(input, /useClipboardImagePaste\(\)/);
    assert.match(input, /onPaste=\{handleClipboardImagePaste\}/);
  }
});

test('clipboard screenshots are uploaded to the dedicated library folder', async () => {
  const attachments = await source('src/renderer/src/context/attachment-context.tsx');

  assert.match(attachments, /CLIPBOARD_SCREENSHOT_SUBDIR = ["']屏幕截图["']/);
  assert.match(attachments, /readFileAsDataUrl\(file\)/);
  assert.match(
    attachments,
    /uploadFiles\(\s*\[file\],\s*CLIPBOARD_SCREENSHOT_SUBDIR,?\s*\)/,
  );
  assert.match(attachments, /Unsupported clipboard image format/);
});

test('image-only turns send the pasted image directly without saving it twice', async () => {
  const textSubmit = await source('src/renderer/src/hooks/utils/use-submit-text-input.tsx');
  const audioSubmit = await source('src/renderer/src/hooks/utils/use-send-audio.tsx');

  assert.match(
    textSubmit,
    /if \(!trimmedText && attachments\.length === 0 && clipboardImages\.length === 0\) return;/,
  );
  for (const submit of [textSubmit, audioSubmit]) {
    assert.match(submit, /source: 'clipboard' as const/);
    assert.match(submit, /persist: false/);
  }
});
