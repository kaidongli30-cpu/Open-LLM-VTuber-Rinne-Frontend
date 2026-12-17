import { Box, Button, Flex, IconButton, Input, Text } from "@chakra-ui/react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { LuImageDown, LuPaperclip, LuPlus, LuVideo } from "react-icons/lu";
import {
  PopoverBody,
  PopoverContent,
  PopoverRoot,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  DEFAULT_LIBRARY_SUBDIR,
  useAttachments,
  uploadWithNotice,
} from "@/context/attachment-context";
import { footerStyles } from "./footer-styles";

const POPOVER_ID = "input-plus-popover";

export function InputPlusMenu({ mode }: { mode: "window" | "pet" }) {
  const { t } = useTranslation();
  const {
    libraryFolders,
    uploadFiles,
    requestSaveNextScreenCapture,
    saveNextScreenCapture,
    videoUploadMode,
    setVideoUploadMode,
  } = useAttachments();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [uploadSubdir, setUploadSubdir] = useState<string | null>(null);
  const folderListId = useId();
  const updateHover = useCallback(
    (hovering: boolean) => {
      if (mode === "pet")
        (window.api as any)?.updateComponentHover(POPOVER_ID, hovering);
    },
    [mode],
  );
  const close = useCallback(() => {
    setOpen(false);
    updateHover(false);
  }, [updateHover]);

  useEffect(() => () => updateHover(false), [updateHover]);

  return (
    <>
      {/* Keep the chooser mounted when the popover closes or unmounts its content. */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".txt,.md,.pdf,.docx,.png,.jpg,.jpeg,.webp,.gif,.mp4,.mov,.avi,.webm,.mpeg,.mpg"
        hidden
        aria-label={t('interfaceControls.attach')}
        onChange={(event) => {
          if (event.target.files?.length) {
            void uploadWithNotice(
              uploadFiles,
              event.target.files,
              mode === "window" ? uploadSubdir ?? DEFAULT_LIBRARY_SUBDIR : DEFAULT_LIBRARY_SUBDIR,
            );
            event.target.value = "";
          }
        }}
      />
      <PopoverRoot
        open={open}
        positioning={{ placement: mode === "pet" ? "top-end" : "top-start" }}
        onOpenChange={(details) => {
          setOpen(details.open);
          if (!details.open) updateHover(false);
        }}
      >
        <PopoverTrigger asChild>
          <IconButton
            {...footerStyles.footer.actionButton}
            type="button"
            aria-label={t("footer.inputPlusMenu")}
            title={t("footer.inputPlusMenu")}
            data-no-drag="true"
            width="40px"
            height="40px"
            minW="40px"
            flexShrink={0}
            variant="ghost"
            bg="transparent"
            color="rinne.accent"
            _hover={{ bg: "rinne.blush" }}
          >
            <LuPlus size={20} />
          </IconButton>
        </PopoverTrigger>
        <PopoverContent
          portalled
          id={POPOVER_ID}
          data-no-drag="true"
          aria-label={t("footer.inputPlusMenu")}
          onPointerEnter={() => updateHover(true)}
          onPointerLeave={() => updateHover(false)}
          width="280px"
          maxW="calc(100vw - 24px)"
          maxH="calc(100vh - 24px)"
          overflowY="auto"
          bg="rinne.surface"
          color="rinne.ink"
          border="1px solid"
          borderColor="rinne.line"
          borderRadius="rinne.card"
          boxShadow="0 8px 28px rgba(0, 0, 0, 0.12)"
          zIndex={1500}
        >
          <PopoverBody p="2" display="flex" flexDirection="column" gap="1">
            <Button
              type="button"
              aria-label={t('interfaceControls.attach')}
              variant="ghost"
              justifyContent="flex-start"
              color="rinne.ink"
              borderRadius="rinne.control"
              _hover={{ bg: "rinne.blush" }}
              onClick={() => {
                fileInputRef.current?.click();
                close();
              }}
            >
              <LuPaperclip size={18} />
              {t("footer.uploadFile")}
            </Button>
            <Button
              type="button"
              aria-label={t("footer.saveNextScreenCapture")}
              aria-pressed={saveNextScreenCapture}
              variant="ghost"
              justifyContent="flex-start"
              bg={saveNextScreenCapture ? "rinne.blush" : "transparent"}
              color={saveNextScreenCapture ? "rinne.accent" : "rinne.ink"}
              borderRadius="rinne.control"
              _hover={{ bg: "rinne.blush" }}
              onClick={() => {
                requestSaveNextScreenCapture();
                close();
              }}
            >
              <LuImageDown size={18} />
              {t("footer.saveNextScreenCapture")}
            </Button>
            <Button
              type="button"
              aria-label={
                videoUploadMode === "normal" ? t("footer.videoCompressedLabel") : t("footer.videoOriginalLabel")
              }
              title={
                videoUploadMode === "normal"
                  ? t("footer.videoCompressedHint")
                  : t("footer.videoOriginalHint")
              }
              variant="ghost"
              justifyContent="flex-start"
              color="rinne.ink"
              borderRadius="rinne.control"
              _hover={{ bg: "rinne.blush" }}
              onClick={() =>
                setVideoUploadMode(
                  videoUploadMode === "normal" ? "original" : "normal",
                )
              }
            >
              <LuVideo size={18} />
              {t("footer.videoMode", {
                mode: videoUploadMode === "normal" ? t("footer.videoCompressed") : t("footer.videoOriginal"),
              })}
            </Button>
            {mode === "window" && (
              <Box borderTop="1px solid" borderColor="rinne.line" mt="1" p="2">
                <label htmlFor={`${folderListId}-input`}>
                  <Text
                    as="span"
                    display="block"
                    fontSize="xs"
                    color="rinne.muted"
                    mb="1"
                  >
                    {t("footer.saveTo")}
                  </Text>
                </label>
                <Input
                  id={`${folderListId}-input`}
                  list={folderListId}
                  value={uploadSubdir ?? t("interfaceControls.defaultInbox")}
                  onChange={(event) => setUploadSubdir(event.target.value)}
                  placeholder={t("interfaceControls.defaultInbox")}
                  aria-label={t('interfaceControls.libraryFolder')}
                  size="sm"
                  bg="rinne.surface"
                  color="rinne.ink"
                  borderColor="rinne.line"
                  borderRadius="rinne.control"
                  _placeholder={{ color: "rinne.muted" }}
                />
                <datalist id={folderListId}>
                  {libraryFolders.filter((folder) => folder !== DEFAULT_LIBRARY_SUBDIR).map((folder) => (
                    <option key={folder} value={folder} />
                  ))}
                </datalist>
              </Box>
            )}
          </PopoverBody>
        </PopoverContent>
      </PopoverRoot>
    </>
  );
}

export function AttachmentChips() {
  const { t } = useTranslation();
  const { attachments, removeAttachment } = useAttachments();
  if (!attachments.length) return null;
  return (
    <Flex
      role="group"
      aria-label={t("footer.attachments")}
      gap="1"
      flexWrap="wrap"
      minW="0"
    >
      {attachments.map((attachment) => (
        <Flex
          key={attachment.file_id}
          align="center"
          gap="1"
          bg="rinne.blush"
          color="rinne.ink"
          px="2"
          py="1"
          borderRadius="rinne.control"
          maxW="180px"
          minW="0"
        >
          <Text fontSize="xs" truncate title={attachment.name}>
            {attachment.name}
          </Text>
          <IconButton
            type="button"
            aria-label={t('interfaceControls.removeAttachment', { name: attachment.name })}
            onClick={() => removeAttachment(attachment.file_id)}
            data-no-drag="true"
            variant="ghost"
            color="rinne.accent"
            size="2xs"
            minW="6"
            flexShrink={0}
          >
            ×
          </IconButton>
        </Flex>
      ))}
    </Flex>
  );
}
