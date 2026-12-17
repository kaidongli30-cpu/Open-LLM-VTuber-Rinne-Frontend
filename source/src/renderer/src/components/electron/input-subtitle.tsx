import { LuArrowUp, LuBell, LuHand, LuX } from "react-icons/lu";
import { Box, Flex, IconButton, Text, Textarea, VStack } from "@chakra-ui/react";
import { useState, useEffect, useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useInputSubtitle } from "@/hooks/electron/use-input-subtitle";
import { useDraggable } from "@/hooks/electron/use-draggable";
import { useAutosizeInput } from "@/hooks/footer/use-autosize-input";
import { inputSubtitleStyles } from "./electron-style";
import { useMode } from "@/context/mode-context";
import { useVAD } from "@/context/vad-context";
import { useClipboardImagePaste } from "@/hooks/utils/use-clipboard-image-paste";
import { OutfitPickerButton } from "@/components/outfit/outfit-picker-button";
import { DictationButton } from "@/components/footer/dictation-button";
import { RecordingWaveform } from "@/components/footer/recording-waveform";
import { AttachmentChips, InputPlusMenu } from "@/components/footer/input-plus-menu";
import { footerStyles } from "@/components/footer/footer-styles";
import { useUsageToday } from "@/context/usage-today-context";

export function InputSubtitle() {
  const [isVisible, setIsVisible] = useState(true);
  const { t } = useTranslation();
  const { petReminder } = useUsageToday();
  const {
    inputValue, inputRef, handleInputChange, handleKeyPress,
    handleCompositionStart, handleCompositionEnd, handleInterrupt, handleSend,
    lastAIMessage, hasAIMessages, aiState,
  } = useInputSubtitle(isVisible);
  const { mode } = useMode();
  const isPet = mode === "pet";
  const { manualCaptureActive, manualCaptureQueued } = useVAD();
  const handleClipboardImagePaste = useClipboardImagePaste();
  useAutosizeInput(inputRef, inputValue, 4, manualCaptureActive);
  const { elementRef, isDragging, handlePointerDown, handlePointerEnter, handlePointerLeave } = useDraggable({ componentId: "input-subtitle" });
  const handleClose = useCallback(() => {
    if (isPet) (window.api as any)?.updateComponentHover("input-subtitle", false);
    setIsVisible(false);
  }, [isPet]);
  const handleOpen = useCallback(() => setIsVisible(true), []);

  useEffect(() => {
    if (!isPet) return undefined;
    const cleanup = (window.api as any)?.onToggleInputSubtitle(() => {
      if (isVisible) handleClose();
      else handleOpen();
    });
    return () => cleanup?.();
  }, [handleClose, handleOpen, isPet, isVisible]);
  useEffect(() => {
    (window as any).inputSubtitle = { open: handleOpen, close: handleClose };
    return () => { delete (window as any).inputSubtitle; };
  }, [handleClose, handleOpen]);

  if (!isVisible) return null;
  const stateKey = aiState === "recognizing" && manualCaptureQueued
    ? "aiState.recognizingQueued" : `aiState.${aiState}`;
  return (
    <Box ref={elementRef} {...inputSubtitleStyles.container} {...inputSubtitleStyles.draggableContainer(isDragging)}
      onPointerDown={handlePointerDown} onPointerEnter={handlePointerEnter} onPointerLeave={handlePointerLeave}>
      <Box {...inputSubtitleStyles.box}>
        <IconButton aria-label={t('interfaceControls.closeSubtitle')} onClick={handleClose} {...inputSubtitleStyles.closeButton}><LuX size={12} /></IconButton>
        {hasAIMessages && (
          <VStack minH={lastAIMessage ? "32px" : "0px"} {...inputSubtitleStyles.messageStack}>
            {lastAIMessage && <Text {...inputSubtitleStyles.messageText}>{lastAIMessage}</Text>}
          </VStack>
        )}
        <Box {...inputSubtitleStyles.statusBox}>
          <Flex align="center" justify="space-between">
            <Flex align="center" gap="2" minW="0" flex="1" color={petReminder ? "rinne.warn" : aiState === "listening" || aiState === "recognizing" ? "rinne.accent" : "rinne.ink"}>
              <LuBell size={16} /><Text {...inputSubtitleStyles.statusText} role="status" data-usage-reminder={petReminder ? "true" : undefined}>{petReminder || t(stateKey)}</Text>
            </Flex>
            <Flex gap="2">
              <OutfitPickerButton mode="pet" />
              <IconButton aria-label={t('interfaceControls.interrupt')} onClick={handleInterrupt} {...inputSubtitleStyles.iconButton} bg="rinne.surface">
                <LuHand size={16} />
              </IconButton>
            </Flex>
          </Flex>
        </Box>
        <Box {...inputSubtitleStyles.inputBox} p="2">
          <Box mb="2" css={{ '&:empty': { display: 'none' } }}><AttachmentChips /></Box>
          <Box display="flex" {...footerStyles.footer.capsule} data-input-bar="pet">
            <InputPlusMenu mode="pet" />
            <Textarea
              ref={inputRef}
              value={inputValue}
              onChange={handleInputChange}
              onPaste={handleClipboardImagePaste}
              onKeyDown={handleKeyPress}
              onCompositionStart={handleCompositionStart}
              onCompositionEnd={handleCompositionEnd}
              placeholder={t("footer.typeYourMessage")}
              aria-label={t("footer.typeYourMessage")}
              rows={1}
              display={manualCaptureActive ? "none" : "block"}
              {...footerStyles.footer.input}
            />
            <Flex flex="1" minW="0" height="40px" align="center" display={manualCaptureActive ? "flex" : "none"}>
              <RecordingWaveform active={manualCaptureActive} />
            </Flex>
            <DictationButton />
            {!!inputValue.trim() && !manualCaptureActive && (
              <IconButton aria-label={t('interfaceControls.send')} onClick={handleSend} {...footerStyles.footer.sendButton}><LuArrowUp size={20} /></IconButton>
            )}
          </Box>
        </Box>
      </Box>
    </Box>
  );
}
