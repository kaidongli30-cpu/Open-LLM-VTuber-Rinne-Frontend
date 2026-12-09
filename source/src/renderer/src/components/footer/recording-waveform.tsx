import { Box } from "@chakra-ui/react";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useVAD } from "@/context/vad-context";

const HEIGHT = 32;
const BAR_WIDTH = 2;
const BAR_SPACING = 5;
const BAR_INTERVAL_MS = 50;

export function RecordingWaveform({ active }: { active: boolean }) {
  const { t } = useTranslation();
  const { subscribeAudioLevel } = useVAD();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const levelRef = useRef(0);
  const historyRef = useRef<number[]>([]);

  useEffect(() => {
    levelRef.current = 0;
    historyRef.current = [];
    if (!active) return undefined;
    return subscribeAudioLevel((level) => {
      levelRef.current = Number.isFinite(level)
        ? Math.min(1, Math.max(0, level))
        : 0;
    });
  }, [active, subscribeAudioLevel]);

  useEffect(() => {
    if (!active) return undefined;
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return undefined;

    let animationFrame = 0;
    let width = 0;
    let sampleTime = performance.now();
    let color = getComputedStyle(canvas).color;
    const resize = () => {
      width = canvas.getBoundingClientRect().width;
      const ratio = window.devicePixelRatio || 1;
      canvas.width = Math.max(1, Math.round(width * ratio));
      canvas.height = Math.round(HEIGHT * ratio);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      color = getComputedStyle(canvas).color;
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);

    const draw = (now: number) => {
      const history = historyRef.current;
      const capacity = Math.ceil(width / BAR_SPACING) + 2;
      if (now - sampleTime >= BAR_INTERVAL_MS) {
        // Skip catch-up bursts when a hidden window resumes.
        sampleTime = now;
        const level = levelRef.current;
        history.push(level < 0.06 ? 0 : Math.min(1, level * 1.4));
      }
      if (history.length > capacity)
        history.splice(0, history.length - capacity);
      const offset =
        Math.min(1, (now - sampleTime) / BAR_INTERVAL_MS) * BAR_SPACING;
      context.clearRect(0, 0, width, HEIGHT);
      context.fillStyle = color;
      // New bars enter at the right; silence stays a thin, even baseline.
      for (let index = 0; index < capacity; index++) {
        const level = history[history.length - 1 - index] ?? 0;
        const height = Math.max(2, level * (HEIGHT - 4));
        const x = width - BAR_WIDTH - index * BAR_SPACING - offset;
        context.fillRect(x, (HEIGHT - height) / 2, BAR_WIDTH, height);
      }
      animationFrame = requestAnimationFrame(draw);
    };
    animationFrame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(animationFrame);
      observer.disconnect();
      context.clearRect(0, 0, width, HEIGHT);
    };
  }, [active]);

  return (
    <Box
      hidden={!active}
      height="32px"
      width="100%"
      minW="0"
      color="rinne.accent"
    >
      <canvas
        ref={canvasRef}
        role="img"
        aria-label={t("footer.recordingWaveform")}
        style={{
          display: "block",
          width: "100%",
          height: "32px",
          color: "inherit",
        }}
      />
    </Box>
  );
}
