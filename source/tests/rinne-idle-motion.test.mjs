import assert from "node:assert/strict";
import test from "node:test";
import {
  advanceRinneIdlePhase,
  canSwayRinneOutfitHair,
  rinneHairBundleForPortrait,
  createRinneIdleMotion,
  resolveRinneIdleTier,
  rinneHairProfile,
  rinneHairWeight,
  RINNE_IDLE_PERIOD_MS,
  sampleRinneIdleMotion,
} from "../src/renderer/src/vendor/rinne-legacy-runtime/idle-motion.mjs";

const close = (actual, expected, tolerance = 1e-10) => {
  assert.ok(
    Math.abs(actual - expected) < tolerance,
    actual + " differs from " + expected,
  );
};

test("only known settings are used, including off", () => {
  for (const key of ["off", "light", "medium", "strong"]) {
    assert.equal(resolveRinneIdleTier(key), key);
  }
  for (const key of [null, "auto", "toString", ""]) {
    assert.equal(resolveRinneIdleTier(key), "medium");
  }
  assert.equal(createRinneIdleMotion("off", "legacy"), null);
});

test("hair roots are stationary and tip displacement is bounded", () => {
  for (const [family, types] of [
    [60100, [5, 12, 17, 18, 19, 21, 23]],
    [160100, [4, 5, 6, 10, 13, 17, 18, 20, 21, 42, 43, 44, 46]],
  ]) {
    for (const type of types) {
      const profile = rinneHairProfile(family, type);
      const [root, tip, strength] = profile;
      assert.equal(rinneHairWeight(profile, 0), 0);
      assert.equal(rinneHairWeight(profile, root), 0);
      close(rinneHairWeight(profile, (root + tip) / 2), strength / 2);
      assert.equal(rinneHairWeight(profile, tip), strength);
      assert.equal(rinneHairWeight(profile, 1.2), strength);
      assert.ok(strength <= 1);
    }
    assert.equal(rinneHairProfile(family, 7), null);
    assert.equal(rinneHairProfile(family, 0), null);
    assert.ok(
      rinneHairProfile(family, 21)[2] <= rinneHairProfile(family, 18)[2] / 3,
    );
  }
  assert.equal(rinneHairProfile(160100, 12), null);
  const braid = rinneHairProfile(160100, 4);
  assert.equal(rinneHairProfile(160100, 6), braid);
  assert.equal(rinneHairProfile(160100, 46), braid);
});

test("motion repeats in one native breath cycle and stays within preset amplitudes", () => {
  close(RINNE_IDLE_PERIOD_MS, 4011.428424290248, 0.001);
  for (const family of ["legacy", "spirit"]) {
    for (const [tier, peak] of [
      ["light", 5],
      ["medium", 10],
      ["strong", 16],
    ]) {
      const start = sampleRinneIdleMotion(tier, family, 115);
      const next = sampleRinneIdleMotion(tier, family, 475);
      close(start.sway, peak);
      close(next.sway, start.sway);
      close(next.scaleY, start.scaleY);
      close(sampleRinneIdleMotion(tier, family, 270).scaleY, 1);
      for (let phase = 0; phase < 360; phase += 5) {
        const frame = sampleRinneIdleMotion(tier, family, phase);
        assert.ok(Math.abs(frame.sway) <= peak);
        assert.ok(frame.scaleY >= 1);
      }
    }
  }
});

test("a portrait swap holds the current phase and returns to the native phase in one second", () => {
  let state = advanceRinneIdlePhase(null, 92, 0);
  const before = sampleRinneIdleMotion("medium", "legacy", state.phase);
  state = advanceRinneIdlePhase(state, -90, 0, true);
  assert.deepEqual(
    sampleRinneIdleMotion("medium", "legacy", state.phase),
    before,
  );
  assert.notEqual(state.alignment, null);
  const degreesPerMs = 360 / RINNE_IDLE_PERIOD_MS;
  for (let elapsed = 10; elapsed <= 1000; elapsed += 10) {
    const oldPhase = state.phase;
    state = advanceRinneIdlePhase(state, -90 + elapsed * degreesPerMs, 10);
    const distance = Math.abs(((state.phase - oldPhase + 540) % 360) - 180);
    assert.ok(distance < 4);
    if (elapsed < 1000) assert.notEqual(state.alignment, null);
  }
  assert.equal(state.alignment, null);
  close(state.phase, state.rawPhase);
});

test("without a reset the native breath gain is passed through exactly", () => {
  const motion = createRinneIdleMotion("medium", "legacy");
  const timeline = { breathState: { durationFactor: 1.2999999523162842 } };
  const first = { sampledPhase: -90, gain: 0 };
  const second = { sampledPhase: -88.5, gain: 0.00017133355140686035 };
  assert.equal(motion.sample(timeline, first, 0), first.gain);
  assert.equal(motion.sample(timeline, second, 17), second.gain);
  assert.equal(motion.frame.aligning, false);
});

test("hair is selected by each supported portrait bundle", () => {
  const legacyDrawTypes = [5, 12, 17, 18, 19, 21, 23];
  for (const bundle of [60100, 60200, 60300, 60400]) {
    for (const suffix of [1, 2, 15])
      assert.equal(rinneHairBundleForPortrait(bundle + suffix), bundle);
    assert.equal(rinneHairBundleForPortrait(bundle + 16), null);
    assert.deepEqual(
      Array.from({ length: 50 }, (_, type) => type).filter(
        (type) => rinneHairProfile(bundle, type) !== null,
      ),
      legacyDrawTypes,
    );
  }
  assert.equal(rinneHairBundleForPortrait(160107), 160100);
  assert.equal(rinneHairBundleForPortrait(160108), null);
  assert.equal(rinneHairBundleForPortrait(60502), null);
  assert.equal(rinneHairProfile(60500, 12), null);
  assert.equal(rinneHairProfile(160100, 12), null);
  assert.notEqual(rinneHairProfile(160100, 4), null);
});

test("a masked outfit disables hair movement and preserves the breathing scale", () => {
  assert.equal(canSwayRinneOutfitHair(null), true);
  assert.equal(
    canSwayRinneOutfitHair({ native_hidden_draw_types: [3, 4] }),
    true,
  );
  const timeline = { breathState: { durationFactor: 1.2999999523162842 } };
  const breath = { gain: 0.75, sampledPhase: 115 };
  const enabled = createRinneIdleMotion("medium", "legacy");
  enabled.sample(timeline, breath, 0);
  assert.notEqual(enabled.frame.sway, 0);
  for (const composition of [{}, { native_hidden_draw_types: null }]) {
    const allowed = canSwayRinneOutfitHair(composition);
    assert.equal(allowed, false);
    const idle = createRinneIdleMotion("medium", "legacy", allowed);
    assert.equal(idle.sample(timeline, breath, 0), breath.gain);
    assert.equal(idle.frame.sway, 0);
    assert.equal(idle.frame.scaleY, enabled.frame.scaleY);
    assert.ok(idle.frame.scaleY > 1);
  }
});
