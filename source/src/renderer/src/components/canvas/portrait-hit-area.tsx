import {
  useCallback, useLayoutEffect, useRef, type PointerEventHandler, type RefObject,
} from "react";
import type { PortraitHitTransition } from "./portrait-hit-handoff";

const MASK_SIZE = 192;
const SAMPLE_INTERVAL_MS = 160;
const MIN_HIT_ALPHA = 48;

type PortraitLayer = HTMLCanvasElement | HTMLImageElement;
type Bounds = Pick<DOMRect, "left" | "top" | "width" | "height">;

// Measuring in the same coordinate space cancels the common translate/scale
// while keeping each layer's own offset, body extension and breathing.
export function layerBoundsInMask(layer: Bounds, surface: Bounds, size: number) {
  const sx = size / surface.width;
  const sy = size / surface.height;
  return [
    (layer.left - surface.left) * sx,
    (layer.top - surface.top) * sy,
    layer.width * sx,
    layer.height * sy,
  ] as const;
}

export function alphaToHitPath(rgba: Uint8ClampedArray, width: number, height: number) {
  const rows: Array<readonly [number, number] | null> = [];
  for (let y = 0; y < height; y += 1) {
    let first = width;
    let last = -1;
    for (let x = 0; x < width; x += 1) {
      if (rgba[(y * width + x) * 4 + 3] <= MIN_HIT_ALPHA) continue;
      first = Math.min(first, x);
      last = x;
    }
    rows.push(last < 0 ? null : [first, last]);
  }

  const path: string[] = [];
  for (let y = 0; y < height; y += 1) {
    let first = width;
    let last = -1;
    // Fill interior gaps on each row and leave a small allowance for motion.
    for (let row = Math.max(0, y - 1); row <= Math.min(height - 1, y + 1); row += 1) {
      const span = rows[row];
      if (!span) continue;
      first = Math.min(first, span[0]);
      last = Math.max(last, span[1]);
    }
    if (last < 0) continue;
    const start = Math.max(0, first - 1);
    const end = Math.min(width, last + 2);
    path.push(`M${start} ${y}h${end - start}v1H${start}Z`);
  }
  return path.join("");
}

function maskCanvas(willReadFrequently: boolean): CanvasRenderingContext2D | null {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = MASK_SIZE;
  return canvas.getContext("2d", { willReadFrequently });
}

class PortraitHitSampler {
  // Downsample the WebGL layers before moving pixels to the readback canvas.
  // Only the final small canvas is optimized for CPU reads.
  private readonly composite = maskCanvas(false);
  private readonly maskedLayer = maskCanvas(false);
  private readonly readback = maskCanvas(true);
  private path: SVGPathElement | null = null;
  private sampledAt = -Infinity;
  private mask: HTMLImageElement | null = null;
  private maskUrl: string | null = null;

  update(path: SVGPathElement, layers: readonly (PortraitLayer | null)[], now: number) {
    if (path === this.path && now - this.sampledAt < SAMPLE_INTERVAL_MS) return;
    const surface = path.ownerSVGElement?.getBoundingClientRect();
    if (!surface?.width || !surface.height || !this.composite || !this.readback) return;
    this.path = path;
    this.sampledAt = now;
    const composite = this.composite;
    composite.clearRect(0, 0, MASK_SIZE, MASK_SIZE);
    for (const layer of layers) {
      if (!layer || ("naturalWidth" in layer && !layer.naturalWidth)) continue;
      const style = getComputedStyle(layer);
      if (style.display === "none" || style.visibility !== "visible" || Number(style.opacity) === 0) continue;
      const rect = layer.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      const bounds = layerBoundsInMask(rect, surface, MASK_SIZE);
      if (style.maskImage && style.maskImage !== "none") {
        // Legacy flattened custom outfits use a blob URL as a full head mask.
        const url = /^url\("(blob:[^"]+)"\)$/.exec(style.maskImage)?.[1];
        if (!url || !this.maskedLayer) continue;
        if (this.maskUrl !== url) {
          this.maskUrl = url;
          const mask = new Image();
          mask.src = url;
          this.mask = mask;
        }
        if (!this.mask?.naturalWidth) continue;
        const scratch = this.maskedLayer;
        scratch.clearRect(0, 0, MASK_SIZE, MASK_SIZE);
        scratch.drawImage(layer, ...bounds);
        scratch.globalCompositeOperation = "destination-in";
        scratch.drawImage(this.mask, ...bounds);
        scratch.globalCompositeOperation = "source-over";
        composite.drawImage(scratch.canvas, 0, 0);
      } else {
        composite.drawImage(layer, ...bounds);
      }
    }
    const readback = this.readback;
    readback.clearRect(0, 0, MASK_SIZE, MASK_SIZE);
    readback.drawImage(composite.canvas, 0, 0);
    const rgba = readback.getImageData(0, 0, MASK_SIZE, MASK_SIZE).data;
    return alphaToHitPath(rgba, MASK_SIZE, MASK_SIZE);
  }
}

export function usePortraitHitArea(enabled: boolean, transition?: PortraitHitTransition) {
  const hitAreaRef = useRef<SVGPathElement>(null);
  const sampler = useRef<PortraitHitSampler | null>(null);
  const heldTimer = useRef<number | undefined>(undefined);
  const enabledRef = useRef(enabled);
  const transitionRef = useRef(transition);
  enabledRef.current = enabled;
  transitionRef.current = transition;
  const handoff = transition?.handoff;
  const revision = transition?.revision;

  useLayoutEffect(() => {
    const path = hitAreaRef.current;
    if (!enabled || !path || !handoff || revision === undefined) return;
    const held = handoff.begin(revision, performance.now());
    if (!held) return;
    path.setAttribute("d", held.d);
    path.setAttribute("data-portrait-hit-handoff", "true");
    const clearHeld = () => {
      if (heldTimer.current === undefined) return;
      window.clearTimeout(heldTimer.current);
      heldTimer.current = undefined;
      path.removeAttribute("data-portrait-hit-handoff");
      path.removeAttribute("d");
    };
    heldTimer.current = window.setTimeout(() => {
      handoff.expire();
      clearHeld();
    }, Math.max(0, held.expiresAt - performance.now()));
    return clearHeld;
  }, [enabled, handoff, revision]);

  const updateHitArea = useCallback((...layers: (PortraitLayer | null)[]) => {
    const path = hitAreaRef.current;
    if (!enabledRef.current || !path) return;
    try {
      sampler.current ??= new PortraitHitSampler();
      const d = sampler.current.update(path, layers, performance.now());
      if (d === undefined) return;
      if (heldTimer.current !== undefined) {
        if (!d) return;
        window.clearTimeout(heldTimer.current);
        heldTimer.current = undefined;
        path.removeAttribute("data-portrait-hit-handoff");
      }
      if (path.getAttribute("d") !== d) path.setAttribute("d", d);
      const current = transitionRef.current;
      if (d && current) current.handoff.sample(current.revision, d);
    } catch {
      // Sampling is optional. A bad sample must not stop the active renderer.
    }
  }, []);
  return { hitAreaRef, updateHitArea };
}

export function PortraitHitArea({
  hitAreaRef, height = "100%", disabled, onEnter, onLeave,
}: {
  hitAreaRef: RefObject<SVGPathElement>;
  height?: string;
  disabled: boolean;
  onEnter: PointerEventHandler<SVGPathElement>;
  onLeave: PointerEventHandler<SVGPathElement>;
}) {
  return (
    <svg
      aria-hidden="true"
      viewBox={"0 0 " + MASK_SIZE + " " + MASK_SIZE}
      preserveAspectRatio="none"
      style={{ position: "absolute", inset: 0, width: "100%", height, zIndex: 5, pointerEvents: "none" }}
    >
      <path
        ref={hitAreaRef}
        data-portrait-hit-area
        fill="transparent"
        pointerEvents={disabled ? "none" : "fill"}
        onPointerEnter={onEnter}
        onPointerLeave={onLeave}
      />
    </svg>
  );
}
