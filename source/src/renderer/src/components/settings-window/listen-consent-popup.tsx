import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Box, Button, Flex, Text } from '@chakra-ui/react';
import { useTranslation } from 'react-i18next';

/** Says what 陪听 does before it is turned on; 「不再提示」 counts only with a yes. */
export function ListenConsentPopup({ onAccept, onDecline }: {
  onAccept: (noPrompt: boolean) => void; onDecline: () => void;
}) {
  const { t } = useTranslation();
  const [noPrompt, setNoPrompt] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const decline = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const previous = document.activeElement;
    decline.current?.focus();
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, []);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') { event.preventDefault(); onDecline(); return; }
    if (event.key !== 'Tab') return;
    const controls = [...(root.current?.querySelectorAll<HTMLElement>('input, button') ?? [])];
    const next = controls.indexOf(document.activeElement as HTMLElement) + (event.shiftKey ? -1 : 1);
    event.preventDefault();
    controls[(next + controls.length) % controls.length]?.focus();
  };
  // Outside the settings pages, whose container would otherwise hold a fixed box in.
  return createPortal(
    <Box data-settings-popup="true" data-listen-consent="true" position="fixed" inset="0" zIndex={950}
      display="flex" alignItems="center" justifyContent="center" p="6" bg="blackAlpha.500"
      fontFamily="var(--rinne-quote-prefix,) 'LXGW WenKai Screen', serif" onKeyDown={onKeyDown}>
      <Box ref={root} role="alertdialog" aria-modal="true" aria-label={t('settings.models.listen')}
        aria-describedby="listen-consent-text" bg="rinne.surface" color="rinne.ink"
        borderRadius="rinne.card" p="24px" w="100%" maxW="460px">
        <Text id="listen-consent-text" fontSize="15px" lineHeight="1.8">{t('settings.companion.listenConsent.text')}</Text>
        <Box as="label" display="flex" alignItems="center" gap="8px" mt="16px" fontSize="13px" color="rinne.muted" cursor="pointer">
          <input type="checkbox" checked={noPrompt} data-listen-no-prompt
            onChange={(event) => setNoPrompt(event.target.checked)}
            style={{ width: '16px', height: '16px', accentColor: 'var(--chakra-colors-rinne-accent)' }} />
          {t('settings.companion.listenConsent.noPrompt')}
        </Box>
        <Flex justify="flex-end" gap="3" mt="20px" flexWrap="wrap">
          <Button type="button" data-listen-accept onClick={() => onAccept(noPrompt)} h="44px" px="6"
            border="none" fontFamily="inherit" borderRadius="rinne.control" bg="rinne.accent" color="rinne.surface"
            _hover={{ bg: 'rinne.accentHover' }}>{t('settings.companion.listenConsent.accept')}</Button>
          <Button ref={decline} type="button" data-listen-decline onClick={onDecline} h="44px" px="6"
            border="none" fontFamily="inherit" borderRadius="rinne.control" bg="rinne.panel" color="rinne.accent"
            _hover={{ bg: 'rinne.blush' }}>{t('settings.companion.listenConsent.decline')}</Button>
        </Flex>
      </Box>
    </Box>,
    document.body,
  );
}
