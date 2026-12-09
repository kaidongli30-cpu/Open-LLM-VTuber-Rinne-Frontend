const ALIGNMENT_MS = 1000;
const DEGREES_TO_RADIANS = Math.PI / 180;
const HAIR_DELAY_DEGREES = 25;
const GAIN_PERIOD_MS = (360 * 30 * 1.2999999523162842) / 3.5;
const SETTINGS_KEY = "rinne-mp-idle-motion";

export const RINNE_IDLE_PERIOD_MS = GAIN_PERIOD_MS;

const TIERS = {
  light: { pixelsUp: 3, pixelsSide: 5 },
  medium: { pixelsUp: 6, pixelsSide: 10 },
  strong: { pixelsUp: 10, pixelsSide: 16 },
};

const VERIFIED_OFFICIAL_HAIR = [
  [
    [5, 12, 17],
    [0.245, 0.408, 1],
  ],
  [
    [18, 19, 23],
    [0.235, 0.408, 0.72],
  ],
  [[21], [0.244, 0.307, 0.11]],
];

// Each official pack was reviewed separately and has matching hair layers.
const HAIR_GROUPS = {
  60100: VERIFIED_OFFICIAL_HAIR,
  60200: VERIFIED_OFFICIAL_HAIR,
  60300: VERIFIED_OFFICIAL_HAIR,
  60400: VERIFIED_OFFICIAL_HAIR,
  160100: [
    [
      [5, 17, 42],
      [0.47, 0.92, 1],
    ],
    [
      [18, 20, 43, 44],
      [0.49, 0.78, 0.72],
    ],
    [
      [10, 13, 21],
      [0.49, 0.591, 0.11],
    ],
    // Each piece of the long braid samples the same field in canvas space.
    [
      [4, 6, 46],
      [0.505, 1.0, 1],
    ],
  ],
};

const HEAD_TOP = { legacy: 0.13, spirit: 0.36 };

function smoothStep(unit) {
  const t = Math.max(0, Math.min(1, unit));
  return t * t * (3 - 2 * t);
}

function wrapAngle(degrees) {
  return ((degrees % 360) + 360) % 360;
}

function angleDifference(target, from) {
  return wrapAngle(target - from + 180) - 180;
}

export function resolveRinneIdleTier(value) {
  return value === "off" || Object.hasOwn(TIERS, value) ? value : "medium";
}

export function readRinneIdleTier(value) {
  if (value !== undefined) return resolveRinneIdleTier(value);
  try {
    return resolveRinneIdleTier(globalThis.localStorage?.getItem(SETTINGS_KEY));
  } catch {
    return "medium";
  }
}

export function rinneHairBundleForPortrait(portraitId) {
  if (!Number.isSafeInteger(portraitId)) return null;
  const suffix = portraitId % 100;
  const bundle = portraitId - suffix;
  const maximumSuffix = bundle === 160100 ? 7 : 15;
  return Object.hasOwn(HAIR_GROUPS, bundle) &&
    suffix >= 1 &&
    suffix <= maximumSuffix
    ? bundle
    : null;
}

// A flattened outfit already contains fixed hair under the native head mask.
export function canSwayRinneOutfitHair(composition) {
  return (
    composition === null || Array.isArray(composition.native_hidden_draw_types)
  );
}

export function rinneHairProfile(bundle, type) {
  return (
    HAIR_GROUPS[bundle]?.find(([types]) => types.includes(type))?.[1] ?? null
  );
}

// The shader uses GLSL smoothstep with the same root, tip and amplitude.
export function rinneHairWeight(profile, topY) {
  if (profile === null) return 0;
  const [root, tip, strength] = profile;
  return strength * smoothStep((topY - root) / (tip - root));
}

export function advanceRinneIdlePhase(
  previous,
  nativePhase,
  deltaMs,
  sourceChanged = false,
  periodMs = GAIN_PERIOD_MS,
) {
  const deltaDegrees = (deltaMs * 360) / periodMs;
  const rawPhase = wrapAngle(nativePhase);
  if (previous === null) return { phase: rawPhase, rawPhase, alignment: null };

  const nativeDelta = angleDifference(rawPhase, previous.rawPhase);
  let alignment = previous.alignment;
  // The raw sampler is one frame behind its accumulator, so allow one
  // ordinary frame's difference before treating a jump as a clock reset.
  if (sourceChanged || Math.abs(nativeDelta - deltaDegrees) > 20) {
    const phase = previous.phase + deltaDegrees;
    return {
      phase: wrapAngle(phase),
      rawPhase,
      alignment: {
        origin: phase,
        target: phase + angleDifference(rawPhase, phase),
        elapsed: 0,
      },
    };
  }
  if (alignment === null) return { phase: rawPhase, rawPhase, alignment };

  const elapsed = alignment.elapsed + deltaMs;
  if (elapsed >= ALIGNMENT_MS)
    return { phase: rawPhase, rawPhase, alignment: null };

  const nominal = alignment.origin + (elapsed * 360) / periodMs;
  const target = alignment.target + nativeDelta;
  const mix = smoothStep(elapsed / ALIGNMENT_MS);
  return {
    phase: wrapAngle(nominal + (target - nominal) * mix),
    rawPhase,
    alignment: { origin: alignment.origin, target, elapsed },
  };
}

function gainAtPhase(phase) {
  return (Math.sin(phase * DEGREES_TO_RADIANS) + 1) * 0.5;
}

export function sampleRinneIdleMotion(
  tier,
  family,
  phase,
  breathGain = gainAtPhase(phase),
) {
  const preset = TIERS[tier];
  if (preset === undefined) return { phase, sway: 0, scaleY: 1 };
  const rise = preset.pixelsUp * breathGain;
  return {
    phase,
    sway:
      preset.pixelsSide *
      Math.sin((phase - HAIR_DELAY_DEGREES) * DEGREES_TO_RADIANS),
    scaleY: 1 + rise / (2048 * (1 - HEAD_TOP[family])),
  };
}

export function createRinneIdleMotion(tier, family, hairSwayEnabled = true) {
  if (tier === "off") return null;
  let lastTimeline = null;
  let lastPhase = null;
  let restartPending = false;
  return {
    frame: null,
    markTimelineRestart() {
      restartPending = true;
    },
    sample(timeline, nativeBreath, deltaMs) {
      const periodMs = (360 * 30 * timeline.breathState.durationFactor) / 3.5;
      lastPhase = advanceRinneIdlePhase(
        lastPhase,
        nativeBreath.sampledPhase,
        deltaMs,
        restartPending || timeline !== lastTimeline,
        periodMs,
      );
      lastTimeline = timeline;
      restartPending = false;
      const aligning = lastPhase.alignment !== null;
      const breathGain = aligning
        ? Math.fround(gainAtPhase(lastPhase.phase))
        : nativeBreath.gain;
      const motion = sampleRinneIdleMotion(
        tier,
        family,
        lastPhase.phase,
        breathGain,
      );
      if (!hairSwayEnabled) motion.sway = 0;
      this.frame = {
        ...motion,
        nativeGain: nativeBreath.gain,
        breathGain,
        aligning,
      };
      return breathGain;
    },
  };
}
