import { useCallback, useEffect, useRef, useState } from "react";
import { useLive2DConfig } from "@/context/live2d-config-context";
import { useMode } from "@/context/mode-context";
import { useDraggable } from "@/hooks/electron/use-draggable";
import { PortraitHitArea, usePortraitHitArea } from "./portrait-hit-area";
import type { PortraitHitTransition } from "./portrait-hit-handoff";
import { useForceIgnoreMouse } from "@/hooks/utils/use-force-ignore-mouse";
import { registerRinneLegacyRendererDriver } from "@/services/rinne-legacy-renderer-bridge";
import { RinneSpiritDressDesktopRuntime } from "@/vendor/rinne-legacy-runtime/spirit-desktop-runtime.mjs";

interface RinneSpiritDressProps {
  canvasSize: number;
  outfitDisplayName: string;
  onFatal: (error: Error) => void;
  hitTransition?: PortraitHitTransition;
}

const MIN_DISPLAY_SCALE = 0.25;
const MAX_DISPLAY_SCALE = 3;
const WHEEL_SCALE_STEP = 0.08;
// The accepted 2048 render starts at y=709 (34.6% of the square canvas).
// Keep roughly 2.5% of vertical motion headroom while letting the otherwise
// empty upper third pass desktop clicks through to applications underneath.
const INTERACTION_CLIP_PATH = "inset(32% 8% 0 8%)";

export function RinneSpiritDress({
  canvasSize,
  outfitDisplayName,
  onFatal,
  hitTransition,
}: RinneSpiritDressProps) {
  const idleMotionGroupRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement>(null);
  const mouthCanvasRef = useRef<HTMLCanvasElement>(null);
  const runtimeRef = useRef<RinneSpiritDressDesktopRuntime | null>(null);
  const scaleRef = useRef(1);
  const [displayScale, setDisplayScale] = useState(1);
  const { mode } = useMode();
  const isPet = mode === "pet";
  const { hitAreaRef, updateHitArea } = usePortraitHitArea(isPet, hitTransition);
  const { modelInfo } = useLive2DConfig();
  const { forceIgnoreMouse } = useForceIgnoreMouse();
  const {
    elementRef,
    isDragging,
    handlePointerDown,
    handlePointerEnter,
    handlePointerLeave,
  } = useDraggable({ componentId: "rinne-spirit-dress-avatar", hitAreaRef });

  useEffect(() => {
    const idleMotionGroup = idleMotionGroupRef.current;
    const canvas = canvasRef.current;
    const mouthCanvas = mouthCanvasRef.current;
    const overlayCanvas = overlayCanvasRef.current;
    const api = window.api?.rinneLegacy;
    if (
      !idleMotionGroup ||
      !canvas ||
      !mouthCanvas ||
      !overlayCanvas ||
      !api
    ) {
      onFatal(new Error("Rinne spirit Electron bridge is unavailable"));
      return undefined;
    }
    let cancelled = false;
    let unregisterDriver = () => {};
    const runtime = new RinneSpiritDressDesktopRuntime({
      canvas,
      mouthCanvas,
      overlayCanvas,
      loadCatalog: api.loadCatalog,
      loadPortrait: api.loadPortrait,
      loadOverlay: api.loadOverlay,
      width: canvasSize,
      height: canvasSize,
      // The main process verifies all 7 portrait bundles and 3 accepted
      // overlays against the approved manifest before returning their bytes.
      preverifiedAssetSource: true,
      onIdleMotion: (scaleY) => {
        if (cancelled) return;
        idleMotionGroup.style.transform =
          scaleY === 1 ? "" : `scaleY(${scaleY})`;
      },
      onFrame: () => {
        if (!cancelled) updateHitArea(canvas, overlayCanvas);
      },
      onFatal: (error) => {
        if (!cancelled) onFatal(error);
      },
    });
    runtimeRef.current = runtime;
    void runtime
      .initialize()
      .then(() => {
        if (cancelled) return;
        unregisterDriver = registerRinneLegacyRendererDriver({
          selectEmotion: (emotion) => runtime.selectEmotion(emotion),
          startSpeech: (audio, volumes, sliceLength) => {
            if (volumes.length === 0 || sliceLength <= 0) {
              runtime.setMouthLevel(0);
              return;
            }
            runtime.startSpeech(
              volumes,
              sliceLength,
              () => audio.currentTime * 1000,
            );
          },
          stopSpeech: () => runtime.stopSpeech(),
          fail: (error) => runtime.fail(error),
        });
      })
      .catch((error) => runtime.fail(error));

    return () => {
      cancelled = true;
      idleMotionGroup.style.transform = "";
      unregisterDriver();
      runtime.dispose();
      runtimeRef.current = null;
    };
  }, [canvasSize, onFatal, updateHitArea]);

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    runtimeRef.current?.setPointer(
      ((event.clientX - bounds.left) / bounds.width - 0.5) * 0.7,
      (0.5 - (event.clientY - bounds.top) / bounds.height) * 0.7,
    );
  };

  const handleContextMenu = (event: React.MouseEvent) => {
    if (!isPet) return;
    event.preventDefault();
    window.api?.showContextMenu?.();
  };

  const handleWheel = useCallback(
    (event: WheelEvent) => {
      event.preventDefault();
      if (modelInfo?.scrollToResize === false || event.deltaY === 0) return;
      const direction = event.deltaY > 0 ? -1 : 1;
      const nextScale = Math.max(
        MIN_DISPLAY_SCALE,
        Math.min(
          MAX_DISPLAY_SCALE,
          scaleRef.current + WHEEL_SCALE_STEP * direction,
        ),
      );
      scaleRef.current = nextScale;
      setDisplayScale(nextScale);
    },
    [modelInfo?.scrollToResize],
  );

  useEffect(() => {
    const element = elementRef.current;
    if (!element) return undefined;
    element.addEventListener("wheel", handleWheel, { passive: false });
    return () => element.removeEventListener("wheel", handleWheel);
  }, [elementRef, handleWheel]);

  const leavePortrait = () => {
    runtimeRef.current?.setPointer(0, 0);
    handlePointerLeave();
  };

  return (
    <div
      ref={elementRef}
      data-testid="rinne-spirit-dress-avatar"
      aria-label={outfitDisplayName}
      style={{
        position: "absolute",
        bottom: 0,
        left: "50%",
        height: "100%",
        maxWidth: "100%",
        aspectRatio: "1 / 1",
        transform: "translateX(-50%)",
        pointerEvents: "none",
        cursor: isDragging ? "grabbing" : "grab",
      }}
      onPointerDown={handlePointerDown}
      onPointerEnter={isPet ? undefined : handlePointerEnter}
      onPointerLeave={isPet ? undefined : leavePortrait}
      onPointerMove={handlePointerMove}
      onContextMenu={handleContextMenu}
    >
      <div
        style={{
          position: "relative",
          width: "100%",
          height: "100%",
          transform: `scale(${displayScale})`,
          transformOrigin: "50% 100%",
          transition: "transform 120ms ease-out",
          clipPath: INTERACTION_CLIP_PATH,
          pointerEvents: isPet ? "none" : "auto",
          cursor: isDragging ? "grabbing" : "grab",
        }}
      >
        <div
          ref={idleMotionGroupRef}
          style={{
            position: "relative",
            width: "100%",
            height: "100%",
            transformOrigin: "50% 100%",
          }}
        >
          <canvas
            ref={canvasRef}
            width={canvasSize}
            height={canvasSize}
            style={{ display: "block", width: "100%", height: "100%" }}
          />
          <canvas
            ref={overlayCanvasRef}
            width={canvasSize}
            height={canvasSize}
            aria-label="Rinne spirit approved expression overlay"
            style={{
              position: "absolute",
              inset: 0,
              display: "none",
              width: "100%",
              height: "100%",
              pointerEvents: "none",
            }}
          />
          <canvas
            ref={mouthCanvasRef}
            width={canvasSize}
            height={canvasSize}
            aria-label="Rinne spirit approved mouth override"
            style={{
              position: "absolute",
              inset: 0,
              display: "none",
              width: "100%",
              height: "100%",
              pointerEvents: "none",
            }}
          />
          {isPet && (
            <PortraitHitArea
              hitAreaRef={hitAreaRef}
              disabled={forceIgnoreMouse}
              onEnter={handlePointerEnter}
              onLeave={leavePortrait}
            />
          )}
        </div>
      </div>
    </div>
  );
}
