import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  RINNE_DESKTOP_MOUTH_GAIN_SCALE,
  RINNE_DESKTOP_REDUCED_MOUTH_PORTRAIT_IDS,
  resolveRinneDesktopMouthGainScale,
  resolveRinneMouthGains,
  resolveRinnePortraitIdByEmotion,
  sampleRinneSpeechVolume,
} from "../src/renderer/src/vendor/rinne-legacy-runtime/desktop-runtime.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const VENDOR = join(
  ROOT,
  "src",
  "renderer",
  "src",
  "vendor",
  "rinne-legacy-runtime",
);

test("vendored runtime matches its independent SDK checkpoint", async () => {
  const manifest = JSON.parse(
    await readFile(join(VENDOR, "vendor-manifest.json"), "utf8"),
  );
  const declarations = await readFile(
    join(VENDOR, "desktop-runtime.d.mts"),
    "utf8",
  );
  assert.equal(manifest.sdk_commit, "cff54a2");
  assert.equal(manifest.contains_game_assets, false);
  for (const [name, expected] of Object.entries(manifest.files)) {
    const actual = createHash("sha256")
      .update(await readFile(join(VENDOR, name)))
      .digest("hex");
    assert.equal(actual, expected, name);
  }
  const names = await readdir(VENDOR);
  assert.equal(
    names.some((name) => /\.(rgba8|rgba32f|bin|pck|tex|amb)$/i.test(name)),
    false,
  );
  assert.ok(declarations.includes("preverifiedAssetSource?: boolean"));
  assert.ok(declarations.includes("mouthGainScaleForPortrait?:"));
  assert.ok(declarations.includes("hiddenDrawTypes?:"));
  assert.ok(declarations.includes("underlayCanvas?:"));
  assert.ok(declarations.includes("underlayVisibleDrawTypes?:"));
  assert.ok(declarations.includes("onFrame?:"));
  assert.ok(declarations.includes("restartMotion(): void"));
});

test("accepted custom pajamas use layered native-head desktop rendering", async () => {
  const customSource = await readFile(
    join(ROOT, "src", "main", "rinne-custom-outfit-asset-source.ts"),
    "utf8",
  );
  const mainLoader = await readFile(
    join(ROOT, "src", "main", "rinne-legacy-loader.ts"),
    "utf8",
  );
  const preload = await readFile(
    join(ROOT, "src", "preload", "index.ts"),
    "utf8",
  );
  const component = await readFile(
    join(
      ROOT,
      "src",
      "renderer",
      "src",
      "components",
      "canvas",
      "rinne-legacy.tsx",
    ),
    "utf8",
  );
  const runtime = await readFile(join(VENDOR, "desktop-runtime.mjs"), "utf8");

  for (const requirement of [
    'const MANIFEST_FORMAT = "rinne-custom-outfit-layered-preview"',
    'body: "layers/body.png"',
    'native_head_mask: "layers/native-head-mask.png"',
    "donor?.default_portrait_id !== 60102",
    "donor?.shy_mouth_portrait_id !== 60104",
    "composition?.mouth_gain_percent?.neutral !== 68",
    "composition?.mouth_gain_percent?.happy !== 68",
    "composition?.mouth_gain_percent?.default !== 100",
    "composition?.native_hidden_draw_types !== undefined",
    "composition?.native_head_translation_pixels",
    "composition?.body_translation_pixels",
    "policy?.uses_prerendered_frame_sequence !== false",
    "policy?.uses_video_playback !== false",
    "assertPng2048(payload, `custom outfit ${asset.role}`)",
  ]) {
    assert.ok(customSource.includes(requirement), requirement);
  }
  assert.ok(mainLoader.includes("RINNE_LEGACY_CUSTOM_OUTFIT_DIR"));
  assert.ok(mainLoader.includes("custom_outfit_dir"));
  assert.ok(
    mainLoader.includes('customOutfit: "rinne-legacy:load-custom-outfit"'),
  );
  assert.ok(mainLoader.includes("RinneCustomOutfitAssetSource.create"));
  assert.ok(preload.includes("rinne-legacy:load-custom-outfit"));
  assert.ok(component.includes("configureCustomOutfitLayers"));
  assert.ok(component.includes("customBodyRef"));
  assert.ok(component.includes("resolveCustomOutfitMouthGainScale"));
  assert.ok(component.includes("suffix === 2 || suffix === 6 ? 0.68 : 1"));
  assert.ok(component.includes("mouthGainScaleForPortrait:"));
  assert.ok(component.includes("hiddenDrawTypes:"));
  assert.ok(component.includes("underlayCanvas:"));
  assert.ok(component.includes("CUSTOM_OUTFIT_REAR_HAIR_DRAW_TYPES"));
  assert.ok(component.includes("rearHairCanvasRef"));
  assert.ok(component.includes("native_hidden_draw_types"));
  assert.ok(component.includes("native_head_translation_pixels"));
  assert.ok(component.includes("body_translation_pixels"));
  assert.ok(component.includes("nativeHeadTransform"));
  assert.ok(component.includes('? "none"'));
  assert.ok(component.includes("applyCustomBodyBreath"));
  assert.ok(component.includes("translate(${horizontalPercent}%, ${verticalPercent}%)"));
  assert.ok(component.includes('canvas.style.maskSize = "100% 100%"'));
  assert.ok(
    runtime.includes("this.mouthGainScaleForPortrait(this.currentPortraitId)"),
  );
  assert.ok(runtime.includes("breathGain: applied.breath.gain"));
  assert.ok(runtime.includes("nextRenderer.setHiddenDrawTypes"));
  assert.ok(runtime.includes("nextUnderlayRenderer.setVisibleDrawTypes"));
  assert.ok(runtime.includes("this.underlayRenderer.draw()"));
});

test("desktop labels, neutral fallback, and speech interpolation stay deterministic", () => {
  const firstOutfit = {
    byId: new Map([
      [60102, { portrait_id: 60102, tags: ["neutral"] }],
      [60106, { portrait_id: 60106, tags: ["happy"] }],
      [60108, { portrait_id: 60108, tags: ["surprised", "surprise"] }],
    ]),
    manifest: { default_portrait_id: 60102 },
  };
  assert.equal(resolveRinnePortraitIdByEmotion(firstOutfit, "happy"), 60106);
  assert.equal(resolveRinnePortraitIdByEmotion(firstOutfit, "surprise"), 60108);
  assert.equal(
    resolveRinnePortraitIdByEmotion(firstOutfit, "ambitious"),
    60102,
  );
  assert.equal(sampleRinneSpeechVolume([0, 0.5, 1], 20, 30), 0.75);
  assert.deepEqual([...resolveRinneMouthGains(0)], [0, 0, 0]);
  assert.equal(RINNE_DESKTOP_MOUTH_GAIN_SCALE, 0.68);
  assert.deepEqual(
    RINNE_DESKTOP_REDUCED_MOUTH_PORTRAIT_IDS,
    [60102, 60105, 60106, 60112],
  );
  assert.equal(resolveRinneDesktopMouthGainScale(60102), 0.68);
  assert.equal(resolveRinneDesktopMouthGainScale(60106), 0.68);
  assert.equal(resolveRinneDesktopMouthGainScale(60302), 0.68);
  assert.equal(resolveRinneDesktopMouthGainScale(60305), 0.68);
  assert.equal(resolveRinneDesktopMouthGainScale(60306), 0.68);
  assert.equal(resolveRinneDesktopMouthGainScale(60312), 0.68);
  assert.equal(resolveRinneDesktopMouthGainScale(60304), 1);
  assert.equal(resolveRinneDesktopMouthGainScale(60310), 1);
  assert.equal(resolveRinneDesktopMouthGainScale(60402), 0.68);
  assert.equal(resolveRinneDesktopMouthGainScale(60405), 0.68);
  assert.equal(resolveRinneDesktopMouthGainScale(60406), 0.68);
  assert.equal(resolveRinneDesktopMouthGainScale(60412), 0.68);
  assert.equal(resolveRinneDesktopMouthGainScale(60404), 1);
  assert.equal(resolveRinneDesktopMouthGainScale(60410), 1);
  assert.ok(Math.abs(resolveRinneMouthGains(1)[2] - 1) < 0.000001);
  assert.ok(
    Math.abs(
      resolveRinneMouthGains(1, resolveRinneDesktopMouthGainScale(60106))[2] -
        0.68,
    ) < 0.000001,
  );
});

test("host integration keeps one whole-model Live2D fallback", async () => {
  const mainLoader = await readFile(
    join(ROOT, "src", "main", "rinne-legacy-loader.ts"),
    "utf8",
  );
  const settingsPath = await readFile(
    join(ROOT, "src", "main", "renderer-settings-path.ts"),
    "utf8",
  );
  assert.ok(settingsPath.includes("RINNE_LEGACY_SETTINGS_PATH"));
  assert.ok(settingsPath.includes("rinne-legacy-renderer.json"));
  const characterRenderer = await readFile(
    join(
      ROOT,
      "src",
      "renderer",
      "src",
      "components",
      "canvas",
      "character-renderer.tsx",
    ),
    "utf8",
  );
  const audioTask = await readFile(
    join(ROOT, "src", "renderer", "src", "hooks", "utils", "use-audio-task.ts"),
    "utf8",
  );
  const rinneComponent = await readFile(
    join(
      ROOT,
      "src",
      "renderer",
      "src",
      "components",
      "canvas",
      "rinne-legacy.tsx",
    ),
    "utf8",
  );
  const acceptancePanel = await readFile(
    join(
      ROOT,
      "src",
      "renderer",
      "src",
      "components",
      "canvas",
      "rinne-legacy-acceptance.tsx",
    ),
    "utf8",
  );
  for (const requirement of [
    "RINNE_LEGACY_RENDERER",
    "RINNE_LEGACY_OUTFIT_DIR",
    "RINNE_LEGACY_FIRST_OUTFIT_DIR",
    "resolveRendererSettingsPath",
    "RINNE_LEGACY_OFFLINE_ACCEPTANCE",
    "--rinne-legacy-renderer=",
    'createHash("sha256")',
    "unexpected renderer requested Rinne legacy assets",
  ]) {
    assert.ok(mainLoader.includes(requirement), requirement);
  }
  assert.ok(mainLoader.includes("!app.isPackaged"));
  assert.ok(
    mainLoader.includes('outfitId: "rinne_mp0603_red_cardigan_casual"'),
  );
  assert.ok(
    mainLoader.includes(
      'menuDisplayName: "游戏原画：红色开衫与棕色半身裙便装"',
    ),
  );
  assert.ok(mainLoader.includes("portraitIdRange: [60301, 60315]"));
  assert.ok(
    mainLoader.includes('outfitId: "rinne_mp0604_dark_navy_winter_uniform"'),
  );
  assert.ok(mainLoader.includes('menuDisplayName: "游戏原画：深蓝色冬季校服"'));
  assert.ok(mainLoader.includes("portraitIdRange: [60401, 60415]"));
  assert.ok(
    mainLoader.includes('createHash("sha256").update(payload).digest("hex")'),
  );
  assert.ok(
    mainLoader.includes(
      "result[FILE_BINDINGS[file.name]] = Uint8Array.from(payload)",
    ),
  );
  assert.ok(characterRenderer.includes("<Live2D showSidebar={showSidebar} />"));
  assert.ok(
    characterRenderer.includes(
      "Rinne legacy renderer failed; restoring Live2D",
    ),
  );
  assert.ok(
    audioTask.includes("legacyDriver.startSpeech(audio, volumes, sliceLength)"),
  );
  assert.ok(audioTask.includes("resolveRinneEmotionFromExpression"));
  assert.ok(audioTask.includes("const expressionReady = applyExpression()"));
  assert.ok(audioTask.includes("await expressionReady"));
  assert.ok(
    audioTask.indexOf("await expressionReady") <
      audioTask.indexOf("publishDisplay();"),
  );
  assert.ok(
    audioTask.indexOf("publishDisplay();") <
      audioTask.indexOf("audio.play().catch"),
  );
  assert.ok(audioTask.includes("updateSubtitle(displayText.text)"));
  assert.ok(rinneComponent.includes('addEventListener("wheel", handleWheel'));
  assert.ok(rinneComponent.includes("{ passive: false }"));
  assert.ok(rinneComponent.includes("modelInfo?.scrollToResize === false"));
  assert.ok(rinneComponent.includes('transformOrigin: `50% ${100 + bodyExtensionPercent}%`'));
  assert.ok(rinneComponent.includes('translateY(-${bodyExtensionPercent}%) scale(${displayScale})'));
  assert.ok(
    rinneComponent.includes(
      'const INTERACTION_CLIP_PATH = "inset(10% 24% 0 24%)"',
    ),
  );
  assert.ok(rinneComponent.includes('pointerEvents: "none"'));
  assert.ok(rinneComponent.includes("bodyExtensionPercent + 0.2"));
  assert.ok(rinneComponent.includes(": INTERACTION_CLIP_PATH"));
  assert.ok(rinneComponent.includes("offlineAcceptance &&"));
  assert.ok(rinneComponent.includes("preverifiedAssetSource: true"));
  assert.ok(rinneComponent.includes("runtime.startSpeech("));
  assert.ok(rinneComponent.includes("formalShyMouthPortraitId"));
  assert.ok(rinneComponent.includes("portraitFamily + 4"));
  assert.ok(rinneComponent.includes("shyRuntime.restartMotion()"));
  assert.ok(rinneComponent.includes("shyRuntime.startSpeech("));
  assert.ok(rinneComponent.includes("radial-gradient(ellipse 5.7% 3%"));
  assert.ok(rinneComponent.includes("preserves the original shy blush"));
  assert.ok(rinneComponent.includes("const shouldShowMouthOverlay ="));
  assert.ok(
    rinneComponent.includes("semanticLayeredOutfit || shouldUseFormalShy"),
  );
  assert.ok(
    rinneComponent.includes(": snapshot.portraitId"),
  );
  assert.ok(rinneComponent.includes("warm native"));
  assert.ok(rinneComponent.includes('aria-label="Rinne native mouth overlay"'));
  assert.equal(acceptancePanel.includes("onSelectShySmileCandidate"), false);
  assert.ok(acceptancePanel.includes("createPortal"));
  assert.ok(acceptancePanel.includes('t("offlinePreview.shyTitle", { portrait: shyPortraitId, mouth: shyMouthPortraitId })'));
  assert.ok(acceptancePanel.includes('t("offlinePreview.shyDetail", { portrait: shyPortraitId, mouth: shyMouthPortraitId })'));
  const acceptedLabels = [
    "thinking",
    "neutral",
    "confused",
    "gentle",
    "awkward",
    "happy",
    "worried",
    "surprised",
    "dissatisfaction",
    "flustered",
    "sad",
    "embarrassed",
    "shy",
    "uneasy",
    "angry",
  ];
  for (const label of acceptedLabels) {
    assert.ok(acceptancePanel.includes(`label: "${label}"`), label);
  }
  assert.equal(acceptancePanel.includes("embarressed"), false);
  assert.ok(acceptancePanel.includes('t("offlinePreview.intro")'));
});

test("accepted spirit dress is a sixth isolated renderer with fifteen approved labels", async () => {
  const bundleLoader = await readFile(
    join(VENDOR, "bundle-loader.mjs"),
    "utf8",
  );
  const spiritSource = await readFile(
    join(ROOT, "src", "main", "rinne-spirit-asset-source.ts"),
    "utf8",
  );
  const mainLoader = await readFile(
    join(ROOT, "src", "main", "rinne-legacy-loader.ts"),
    "utf8",
  );
  const characterRenderer = await readFile(
    join(
      ROOT,
      "src",
      "renderer",
      "src",
      "components",
      "canvas",
      "character-renderer.tsx",
    ),
    "utf8",
  );
  const spiritComponent = await readFile(
    join(
      ROOT,
      "src",
      "renderer",
      "src",
      "components",
      "canvas",
      "rinne-spirit-dress.tsx",
    ),
    "utf8",
  );
  const spiritRuntime = await readFile(
    join(VENDOR, "spirit-desktop-runtime.mjs"),
    "utf8",
  );
  const spiritManifestLoader = await readFile(
    join(VENDOR, "spirit-expression-loader.mjs"),
    "utf8",
  );
  const declarations = await readFile(
    join(VENDOR, "spirit-desktop-runtime.d.mts"),
    "utf8",
  );

  for (const requirement of [
    'runtimeKind: "spirit"',
    'outfitDisplayName: "游戏原画：灵装凛祢"',
    "source_policy?.uses_first_outfit_face_transplant !== false",
    "source_policy?.approved_local_cues_only !== true",
    '"awkward-embarrassed-sweat"',
    '"flustered-blush"',
    '"shy-blush"',
    "loadOverlay(overlayId: string)",
  ]) {
    assert.ok(spiritSource.includes(requirement), requirement);
  }
  assert.ok(mainLoader.includes('overlay: "rinne-legacy:load-overlay"'));
  assert.ok(mainLoader.includes("RinneSpiritAssetSource.createIfPresent"));
  assert.ok(characterRenderer.includes('mode: "rinne-spirit"'));
  assert.ok(characterRenderer.includes("<RinneSpiritDress"));
  assert.ok(spiritComponent.includes("api.loadOverlay"));
  assert.ok(spiritComponent.includes('addEventListener("wheel", handleWheel'));
  assert.ok(spiritComponent.includes("registerRinneLegacyRendererDriver"));
  assert.ok(
    spiritComponent.includes(
      'const INTERACTION_CLIP_PATH = "inset(32% 8% 0 8%)"',
    ),
  );
  assert.equal(spiritSource.includes(", 68]"), false);
  assert.ok(spiritRuntime.includes("stabilizeRinneDesktopStep(step, true)"));
  assert.ok(spiritRuntime.includes("expression.mouth_gain_percent / 100"));
  assert.ok(
    spiritRuntime.includes("this.approvedOverlay(expression.overlay_id)"),
  );
  assert.ok(spiritRuntime.includes("this.switchQueue"));
  assert.ok(spiritRuntime.includes("previousBaseRuntime"));
  assert.ok(bundleLoader.includes("family === 1601"));
  assert.ok(bundleLoader.includes("suffix >= 1 && suffix <= 7"));
  assert.ok(declarations.includes("loadOverlay: (overlayId: string)"));

  const acceptedLabels = [
    "thinking",
    "neutral",
    "confused",
    "gentle",
    "awkward",
    "happy",
    "worried",
    "surprised",
    "dissatisfaction",
    "flustered",
    "sad",
    "embarrassed",
    "shy",
    "uneasy",
    "angry",
  ];
  for (const label of acceptedLabels) {
    assert.ok(spiritManifestLoader.includes(`"${label}"`), label);
  }
  assert.equal(spiritManifestLoader.includes(", 68]"), false);
  assert.equal(spiritManifestLoader.includes("embarressed"), false);
});

test("desktop host reuses one Rinne process and recalls its existing window", async () => {
  const main = await readFile(join(ROOT, "src", "main", "index.ts"), "utf8");

  for (const requirement of [
    "app.requestSingleInstanceLock()",
    // How a second copy quits is run for real in public-client-parity.test.mjs.
    "if (!singleInstanceLockAcquired",
    'app.on("second-instance", showExistingWindow)',
    "window.isMinimized()",
    "window.restore()",
    "window.show()",
    "window.focus()",
    "app.whenReady().then(startPrimaryApplication)",
  ]) {
    assert.ok(main.includes(requirement), requirement);
  }
});
