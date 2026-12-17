import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { outfitLabel } from "@/utils/outfit-label";
import { Live2D } from "@/components/canvas/live2d";
import { RinneLegacy } from "@/components/canvas/rinne-legacy";
import { RinneSpiritDress } from "@/components/canvas/rinne-spirit-dress";
import { useIpcHandlers } from "@/hooks/utils/use-ipc-handlers";
import { useInterrupt } from "@/hooks/utils/use-interrupt";
import { useAudioTask } from "@/hooks/utils/use-audio-task";
import { useRinneOutfits } from "@/context/rinne-outfit-context";
import { setStageRendererMode } from "@/utils/stage-renderer-mode";
import { useMode } from "@/context/mode-context";
import { PortraitHitHandoff } from "./portrait-hit-handoff";
import { isCurrentRendererRevision, shouldMountRenderer } from "./renderer-revision";

interface CharacterRendererProps {
  showSidebar?: boolean;
}

type RendererState = { revision: number } & (
  | { mode: "checking" }
  | { mode: "live2d"; reason: string }
  | {
      mode: "rinne";
      canvasSize: number;
      defaultPortraitId: number;
      outfitDisplayName: string;
      offlineAcceptance: boolean;
      outfitNumber?: number;
    }
  | {
      mode: "rinne-spirit";
      canvasSize: number;
      outfitDisplayName: string;
    }
);

export function CharacterRenderer({ showSidebar }: CharacterRendererProps) {
  const { rendererRevision, currentProfileId } = useRinneOutfits();
  const { t, i18n } = useTranslation();
  const zhSummerOutfitName = t("outfitNames.mp_summer_uniform", { lng: "zh" });
  const zhSpiritOutfitName = t("outfitNames.mp_spirit_dress", { lng: "zh" });
  const { mode } = useMode();
  const [renderer, setRenderer] = useState<RendererState>({
    mode: "checking",
    revision: rendererRevision,
  });
  const committedRevision = useRef(rendererRevision);
  const hitHandoff = useRef(new PortraitHitHandoff());
  const keepHitArea = mode === "pet" &&
    (renderer.mode === "rinne" || renderer.mode === "rinne-spirit");

  useLayoutEffect(() => {
    committedRevision.current = rendererRevision;
    if (keepHitArea) hitHandoff.current.begin(rendererRevision, performance.now());
    else hitHandoff.current.reset();
  }, [rendererRevision, keepHitArea]);

  useIpcHandlers();
  useInterrupt();
  useAudioTask();

  useEffect(() => {
    setStageRendererMode(renderer.mode);
  }, [renderer.mode]);

  useEffect(() => {
    let cancelled = false;
    const api = window.api?.rinneLegacy;
    if (!api) {
      setRenderer({
        mode: "live2d",
        revision: rendererRevision,
        reason: "Electron bridge unavailable",
      });
      return undefined;
    }
    void api
      .getStatus()
      .then((status) => {
        if (cancelled || !isCurrentRendererRevision(rendererRevision, committedRevision.current)) return;
        if (status.available) {
          if (status.runtimeKind === "spirit") {
            setRenderer({
              mode: "rinne-spirit",
              revision: rendererRevision,
              canvasSize: status.canvasSize ?? 2048,
              outfitDisplayName:
                status.outfitDisplayName ?? zhSpiritOutfitName,
            });
            return;
          }
          setRenderer({
            mode: "rinne",
            revision: rendererRevision,
            canvasSize: status.canvasSize ?? 2048,
            defaultPortraitId: status.defaultPortraitId ?? 60102,
            outfitDisplayName: status.outfitDisplayName ?? zhSummerOutfitName,
            outfitNumber: status.outfitNumber,
            offlineAcceptance: status.offlineAcceptance === true,
          });
        } else {
          setRenderer({ mode: "live2d", revision: rendererRevision, reason: status.reason });
        }
      })
      .catch((error) => {
        if (!cancelled && isCurrentRendererRevision(rendererRevision, committedRevision.current)) {
          setRenderer({ mode: "live2d", revision: rendererRevision, reason: String(error) });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [rendererRevision, zhSpiritOutfitName, zhSummerOutfitName]);

  const fallbackToLive2D = useCallback((error: Error) => {
    if (!isCurrentRendererRevision(renderer.revision, committedRevision.current)) return;
    console.error("Rinne legacy renderer failed; restoring Live2D:", error);
    setRenderer({ mode: "live2d", revision: renderer.revision, reason: error.message });
  }, [renderer.revision]);

  if (renderer.mode === "checking" ||
      !shouldMountRenderer(renderer.mode, renderer.revision, rendererRevision)) return null;
  if (renderer.mode === "live2d") {
    return <Live2D showSidebar={showSidebar} />;
  }
  const hitTransition = keepHitArea
    ? { handoff: hitHandoff.current, revision: renderer.revision }
    : undefined;
  if (renderer.mode === "rinne-spirit") {
    return (
      <RinneSpiritDress
        key={`rinne-spirit-${renderer.revision}`}
        canvasSize={renderer.canvasSize}
        outfitDisplayName={outfitLabel(t, i18n.language, "mp_spirit_dress", renderer.outfitDisplayName)}
        onFatal={fallbackToLive2D}
        hitTransition={hitTransition}
      />
    );
  }
  const profilesByNumber = ['mp_summer_uniform', 'mp_red_white_ruffled_casual',
    'mp_red_cardigan_brown_skirt', 'mp_dark_navy_winter_uniform'];
  const profileId = currentProfileId ?? profilesByNumber[(renderer.outfitNumber ?? 1) - 1];
  return (
    <RinneLegacy
      key={`rinne-${renderer.revision}`}
      canvasSize={renderer.canvasSize}
      defaultPortraitId={renderer.defaultPortraitId}
      outfitDisplayName={outfitLabel(t, i18n.language, profileId, renderer.outfitDisplayName)}
      offlineAcceptance={renderer.offlineAcceptance}
      onFatal={fallbackToLive2D}
      hitTransition={hitTransition}
    />
  );
}
