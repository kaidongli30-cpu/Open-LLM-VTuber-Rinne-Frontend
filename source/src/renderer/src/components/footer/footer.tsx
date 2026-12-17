/* eslint-disable react/require-default-props */
import { Box, Flex, IconButton, Textarea } from "@chakra-ui/react";
import { FiChevronDown } from "react-icons/fi";
import { LuArrowUp } from "react-icons/lu";
import { useTranslation } from "react-i18next";
import { footerStyles } from "./footer-styles";
import { DictationButton } from "./dictation-button";
import { RecordingWaveform } from "./recording-waveform";
import { AttachmentChips, InputPlusMenu } from "./input-plus-menu";
import { useFooter } from "@/hooks/footer/use-footer";
import { useAutosizeInput } from "@/hooks/footer/use-autosize-input";
import { useVAD } from "@/context/vad-context";
import { useClipboardImagePaste } from "@/hooks/utils/use-clipboard-image-paste";

interface FooterProps {
  isCollapsed?: boolean;
  onToggle?: () => void;
}

function Footer({ isCollapsed = false, onToggle }: FooterProps): JSX.Element {
  const { t } = useTranslation();
  const {
    inputValue, inputRef, handleInputChange, handleKeyPress,
    handleCompositionStart, handleCompositionEnd, handleSend,
  } = useFooter();
  const { manualCaptureActive } = useVAD();
  const handleClipboardImagePaste = useClipboardImagePaste();
  useAutosizeInput(inputRef, inputValue, 6, manualCaptureActive);

  return (
    <Box {...footerStyles.footer.container(isCollapsed)}>
      <Box
        {...footerStyles.footer.toggleButton}
        onClick={onToggle}
        style={{ transform: isCollapsed ? "rotate(180deg)" : "rotate(0deg)" }}
      >
        <FiChevronDown />
      </Box>
      <Box px="4" pb="3" display={isCollapsed ? "none" : "block"}>
        <Box mb="2" css={{ '&:empty': { display: 'none' } }}><AttachmentChips /></Box>
        <Box display="flex" {...footerStyles.footer.capsule} data-input-bar="window">
          <InputPlusMenu mode="window" />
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
            <IconButton aria-label={t('interfaceControls.send')} onClick={handleSend} {...footerStyles.footer.sendButton}>
              <LuArrowUp size={20} />
            </IconButton>
          )}
        </Box>
      </Box>
    </Box>
  );
}

export default Footer;
