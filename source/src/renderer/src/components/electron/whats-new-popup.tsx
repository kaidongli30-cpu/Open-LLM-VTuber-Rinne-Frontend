import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Box, Button, Flex, Text } from '@chakra-ui/react';
import { useTranslation } from 'react-i18next';
import { normalizeUiLanguage } from '../../../../shared/ui-language';
import type { WhatsNew } from '../../../../shared/whats-new';

/** Anything else that asks for an answer goes first. */
const OTHER_DIALOGS = '[role="dialog"]:not([hidden]), [role="alertdialog"]:not([hidden])';
const LOOK_AGAIN_MS = 1000;

/** What this update brought, once.  `blocked` while the settings window is open. */
export function WhatsNewPopup({ blocked }: { blocked: boolean }) {
  const { i18n } = useTranslation();
  const [notes, setNotes] = useState<WhatsNew | null>(null);
  const [shown, setShown] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const open = notes !== null && shown && !blocked;

  useEffect(() => {
    let active = true;
    void window.api?.getWhatsNew?.().then((next) => { if (active) setNotes(next ?? null); }, () => {});
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!notes || shown || blocked) return undefined;
    const timer = setInterval(() => { if (!document.querySelector(OTHER_DIALOGS)) setShown(true); }, LOOK_AGAIN_MS);
    return () => clearInterval(timer);
  }, [notes, shown, blocked]);
  useEffect(() => {
    if (!open) return undefined;
    const previous = document.activeElement;
    button.current?.focus();
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, [open]);

  if (!notes || !open) return null;
  const text = notes.text[normalizeUiLanguage(i18n.resolvedLanguage ?? i18n.language) ?? 'en'];
  const close = () => {
    setNotes(null);
    window.api?.dismissWhatsNew?.();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') { event.preventDefault(); close(); return; }
    if (event.key === 'Tab') { event.preventDefault(); button.current?.focus(); }
  };
  return createPortal(
    <Box data-whats-new="true" position="fixed" inset="0" zIndex={950} display="flex" alignItems="center"
      justifyContent="center" p="6" bg="blackAlpha.500"
      fontFamily="var(--rinne-quote-prefix,) 'LXGW WenKai Screen', serif" onKeyDown={onKeyDown}>
      <Box role="alertdialog" aria-modal="true" aria-labelledby="whats-new-title" aria-describedby="whats-new-text"
        bg="rinne.surface" color="rinne.ink" borderRadius="rinne.card" p="24px" w="100%" maxW="460px"
        maxH="100%" overflowY="auto">
        <Text id="whats-new-title" fontSize="18px" fontWeight="600" lineHeight="1.6">{text.title}</Text>
        <Box id="whats-new-text">
          {text.body.map((line) => <Text key={line} mt="12px" fontSize="15px" lineHeight="1.8">{line}</Text>)}
        </Box>
        <Flex justify="flex-end" mt="20px">
          <Button ref={button} type="button" data-whats-new-close onClick={close} h="44px" px="6"
            border="none" fontFamily="inherit" borderRadius="rinne.control" bg="rinne.accent" color="rinne.surface"
            _hover={{ bg: 'rinne.accentHover' }}>{text.button}</Button>
        </Flex>
      </Box>
    </Box>,
    document.body,
  );
}
