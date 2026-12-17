import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

async function source(relativePath) {
  return readFile(new URL(`../${relativePath}`, import.meta.url), 'utf8');
}

test('Electron refresh validates the candidate before replacing the active source', async () => {
  const loader = await source('src/main/rinne-legacy-loader.ts');
  const candidateLoad = loader.indexOf(
    'const candidateSource = await createCandidateSource',
  );
  const activeCommit = loader.indexOf(
    'configuration = candidate;',
    candidateLoad,
  );

  assert.match(loader, /refresh: "rinne-legacy:refresh"/);
  assert.ok(candidateLoad >= 0);
  assert.ok(activeCommit > candidateLoad);
  assert.match(loader, /await source\.preflight\(emotion\)/);
});

test('outfit requests queue until speech playback is fully idle', async () => {
  const context = await source(
    'src/renderer/src/context/rinne-outfit-context.tsx',
  );

  assert.match(
    context,
    /aiState !== 'idle' \|\| backendSynthComplete \|\| audioTaskQueue\.hasTask\(\)/,
  );
  assert.match(context, /setPendingProfileId\(profileId\)/);
  assert.match(context, /type: 'switch-rinne-outfit'/);
  assert.match(context, /rinneLegacy\.refresh\(/);
  assert.match(context, /rollback: true/);
});

test('clothes precede raise hand on stage and interrupt in the pet panel', async () => {
  const pet = await source(
    'src/renderer/src/components/electron/input-subtitle.tsx',
  );
  const live = await source('src/renderer/src/components/canvas/stage-controls.tsx');

  assert.match(
    pet,
    /<OutfitPickerButton mode="pet" \/>\s*<IconButton\s*aria-label=\{t\('interfaceControls\.interrupt'\)\}/,
  );
  assert.match(
    live,
    /<OutfitPickerButton mode="window" \/>\s*<IconButton\s*aria-label=\{t\('interfaceControls\.raiseHand'\)\}/,
  );
});

test('renderer remount keeps the most recent Rinne expression', async () => {
  const bridge = await source(
    'src/renderer/src/services/rinne-legacy-renderer-bridge.ts',
  );
  const renderer = await source(
    'src/renderer/src/components/canvas/character-renderer.tsx',
  );

  assert.match(
    bridge,
    /lastSelectedEmotion = emotion\.trim\(\)\.toLowerCase\(\)/,
  );
  assert.match(bridge, /trackedDriver\.selectEmotion\(lastSelectedEmotion\)/);
  assert.match(renderer, /key=\{`rinne-\$\{renderer\.revision\}`\}/);
  assert.match(renderer, /key=\{`rinne-spirit-\$\{renderer\.revision\}`\}/);
});

test('Live Mode fits three controls by shrinking the existing action buttons', async () => {
  const styles = await source(
    'src/renderer/src/components/footer/footer-styles.tsx',
  );
  const picker = await source(
    'src/renderer/src/components/outfit/outfit-picker-button.tsx',
  );

  assert.match(
    styles,
    /width: '40px',[\s\S]*height: '40px',[\s\S]*minW: '40px'/,
  );
  assert.match(styles, /aiIndicator:[\s\S]*bg: 'rinne\.surface\/82'/);
  assert.match(
    picker,
    /color="rinne\.accent"/,
  );
  assert.match(picker, /_disabled=\{\{ opacity: 1, cursor: 'not-allowed' \}\}/);
});

test('Pet Mode outfit catalog scroll bar never starts dragging the input panel', async () => {
  const picker = await source(
    'src/renderer/src/components/outfit/outfit-picker-button.tsx',
  );
  const draggable = await source(
    'src/renderer/src/hooks/electron/use-draggable.ts',
  );

  assert.match(picker, /data-no-drag="true"/);
  assert.match(
    picker,
    /onPointerEnter=\{\(\) => updatePetPopoverInteraction\(true\)\}/,
  );
  assert.match(
    picker,
    /onPointerLeave=\{\(\) => updatePetPopoverInteraction\(false\)\}/,
  );
  assert.doesNotMatch(
    picker,
    /updateComponentHover\(PET_OUTFIT_POPOVER_COMPONENT_ID, open\)/,
  );
  assert.match(draggable, /'\[data-no-drag=true\]'/);
});

test('custom outfits drag as frozen 2D snapshots instead of moving masked WebGL layers', async () => {
  const component = await source(
    'src/renderer/src/components/canvas/rinne-legacy.tsx',
  );
  const draggable = await source(
    'src/renderer/src/hooks/electron/use-draggable.ts',
  );
  const runtime = await source(
    'src/renderer/src/vendor/rinne-legacy-runtime/desktop-runtime.mjs',
  );

  assert.match(draggable, /onDragStart\?: \(\) => void/);
  assert.match(draggable, /onDragEnd\?: \(\) => void/);
  assert.match(component, /primaryRuntime\.drawStillFrame\(\)/);
  assert.match(
    component,
    /context\.drawImage\(source, 0, 0, target\.width, target\.height\)/,
  );
  assert.match(component, /source\.style\.visibility = "hidden"/);
  assert.match(component, /onDragStart: beginCustomOutfitDragSnapshot/);
  assert.match(component, /onDragEnd: endCustomOutfitDragSnapshot/);
  assert.match(runtime, /drawStillFrame\(\)/);
});

test('dragging the desktop pet cannot select its frozen portrait layers', async () => {
  const component = await source(
    'src/renderer/src/components/canvas/rinne-legacy.tsx',
  );
  const avatar = component.slice(
    component.indexOf('data-testid="rinne-legacy-avatar"'),
    component.indexOf('onPointerDown={handlePointerDown}'),
  );
  assert.match(avatar, /userSelect: isPet \? "none" : undefined/);
});

test('selecting an outfit closes the Pet Mode popover before sending the request', async () => {
  const picker = await source(
    'src/renderer/src/components/outfit/outfit-picker-button.tsx',
  );

  assert.match(
    picker,
    /onClick=\{\(\) => \{[\s\S]*closePopover\(\);[\s\S]*requestSwitch\(profile\.profile_id\)/,
  );
  assert.match(picker, /open=\{open\}/);
  assert.match(picker, /const \[open, setOpen\] = useState\(false\)/);
});

test('Live Mode outfit picker stays open until an intentional close action', async () => {
  const picker = await source(
    'src/renderer/src/components/outfit/outfit-picker-button.tsx',
  );

  assert.match(picker, /open=\{open\}/);
  assert.match(
    picker,
    /onOpenChange=\{\(details\) => \{[\s\S]*setOpen\(details\.open\)/,
  );
  assert.doesNotMatch(picker, /mode !== 'pet' && open/);
});

test('Pet Mode outfit catalog is a compact portalled card with an internally scrolling list', async () => {
  const picker = await source(
    'src/renderer/src/components/outfit/outfit-picker-button.tsx',
  );

  assert.match(picker, /placement: mode === 'pet' \? 'top-end' : 'left-start'/);
  assert.match(picker, /<PopoverContent\s+portalled/);
  assert.match(picker, /w="310px"/);
  assert.match(picker, /maxW="calc\(100vw - 24px\)"/);
  assert.match(picker, /<PopoverBody[^>]*maxH="360px"/);
  assert.match(picker, /<Box minH="0" overflowY="auto" pr="1">/);
});

test('outfit labels stay visibly Rinne-pink even when the current item is disabled', async () => {
  const picker = await source(
    'src/renderer/src/components/outfit/outfit-picker-button.tsx',
  );

  assert.match(picker, /color="rinne\.accent"/);
  assert.match(picker, /_disabled=\{\{ opacity: 1, color: 'rinne\.accent'/);
});

test('both video controls use the shared plus menu with the same save modes', async () => {
  const pet = await source('src/renderer/src/components/electron/input-subtitle.tsx');
  const live = await source('src/renderer/src/components/footer/footer.tsx');
  const menu = await source('src/renderer/src/components/footer/input-plus-menu.tsx');
  assert.match(pet, /<InputPlusMenu mode="pet" \/>/);
  assert.match(live, /<InputPlusMenu mode="window" \/>/);
  // The words are in the locales (zh, en, ja); the Chinese ones stay as they were.
  const zh = JSON.parse(await source('src/renderer/src/locales/zh/translation.json'));
  assert.match(menu, /videoUploadMode === "normal" \? t\("footer\.videoCompressed"\) : t\("footer\.videoOriginal"\)/);
  assert.equal(zh.footer.videoCompressed, '压缩保存');
  assert.equal(zh.footer.videoOriginal, '原画保存');
  assert.equal(zh.footer.videoCompressedLabel, '压缩保存视频');
  assert.equal(zh.footer.videoOriginalLabel, '原画保存视频');
  assert.doesNotMatch(menu, /普通视频|原画质保存/);
});
