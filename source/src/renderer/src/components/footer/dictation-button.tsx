import { IconButton, Spinner } from "@chakra-ui/react";
import { useTranslation } from "react-i18next";
import { LuCheck, LuMic } from "react-icons/lu";
import { useVAD } from "@/context/vad-context";
import { footerStyles } from "./footer-styles";

export function DictationButton() {
  const { t } = useTranslation();
  const {
    manualCaptureActive,
    manualCaptureStarting,
    manualTranscriptionInFlight,
    manualCaptureQueued,
    toggleDictation,
  } = useVAD();
  const busy = manualCaptureStarting || manualTranscriptionInFlight;
  const label = manualCaptureStarting
    ? t("footer.dictationStarting")
    : manualCaptureActive
      ? t("footer.dictationFinish")
      : manualTranscriptionInFlight
        ? t(
            manualCaptureQueued
              ? "footer.dictationQueued"
              : "footer.dictationQueue",
          )
        : t("footer.dictationStart");

  return (
    <IconButton
      {...footerStyles.footer.actionButton}
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={manualCaptureActive || manualCaptureQueued}
      aria-busy={busy}
      disabled={manualCaptureStarting}
      data-no-drag="true"
      onClick={() => {
        void toggleDictation();
      }}
      width="40px"
      height="40px"
      minW="40px"
      flexShrink={0}
      variant="ghost"
      bg={manualCaptureActive ? "rinne.accent" : "transparent"}
      color={manualCaptureActive ? "rinne.surface" : "rinne.accent"}
      _hover={{ bg: manualCaptureActive ? "rinne.accentHover" : "rinne.blush" }}
      _disabled={{ opacity: 1, cursor: "wait" }}
    >
      {busy ? (
        <Spinner size="sm" aria-hidden="true" />
      ) : manualCaptureActive ? (
        <LuCheck size={20} />
      ) : (
        <LuMic size={20} />
      )}
    </IconButton>
  );
}
