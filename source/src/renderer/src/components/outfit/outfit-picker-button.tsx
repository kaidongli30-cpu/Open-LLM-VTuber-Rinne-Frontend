import { Box, Button, IconButton, Text, VStack } from '@chakra-ui/react';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { LuShirt } from 'react-icons/lu';
import { outfitLabel } from '@/utils/outfit-label';
import { outfitReady, outfitVisible } from '@/utils/outfit-ready';
import {
  PopoverBody,
  PopoverContent,
  PopoverRoot,
  PopoverTrigger,
} from '@/components/ui/popover';
import { useRinneOutfits } from '@/context/rinne-outfit-context';
import { footerStyles } from '@/components/footer/footer-styles';
import { inputSubtitleStyles } from '@/components/electron/electron-style';

interface OutfitPickerButtonProps {
  mode: 'window' | 'pet';
}

const PET_OUTFIT_POPOVER_COMPONENT_ID = 'outfit-picker-popover';

export function OutfitPickerButton({ mode }: OutfitPickerButtonProps) {
  const { t, i18n } = useTranslation();
  const {
    available,
    profiles,
    currentProfileId,
    pendingProfileId,
    isSwitching,
    refreshCatalog,
    requestSwitch,
  } = useRinneOutfits();
  const [open, setOpen] = useState(false);
  const groups = [
    { id: 'game', label: t('outfit.groupGame') },
    { id: 'custom', label: t('outfit.groupCustom') },
  ] as const;

  const updatePetPopoverInteraction = useCallback((isHovering: boolean) => {
    if (mode === 'pet') {
      (window.api as any)?.updateComponentHover(
        PET_OUTFIT_POPOVER_COMPONENT_ID,
        isHovering,
      );
    }
  }, [mode]);

  const closePopover = useCallback(() => {
    setOpen(false);
    updatePetPopoverInteraction(false);
  }, [updatePetPopoverInteraction]);

  useEffect(() => () => {
    updatePetPopoverInteraction(false);
  }, [updatePetPopoverInteraction]);

  useEffect(() => {
    if (isSwitching && open) closePopover();
  }, [closePopover, isSwitching, open]);

  return (
    <PopoverRoot
      open={open}
      positioning={{ placement: mode === 'pet' ? 'top-end' : 'left-start' }}
      onOpenChange={(details) => {
        setOpen(details.open);
        if (details.open) refreshCatalog();
        if (!details.open) updatePetPopoverInteraction(false);
      }}
    >
      <PopoverTrigger asChild>
        <IconButton
          aria-label={t('outfit.pickerTitle')}
          title={t('outfit.pickerTitle')}
          disabled={!available || isSwitching}
          {...(mode === 'pet'
            ? inputSubtitleStyles.iconButton
            : footerStyles.footer.actionButton)}
          width={mode === 'window' ? '44px' : undefined}
          height={mode === 'window' ? '44px' : undefined}
          minW={mode === 'window' ? '44px' : undefined}
          bg="rinne.surface/82"
          borderRadius="rinne.pill"
          boxShadow="inset 0 0 0 1px var(--chakra-colors-rinne-line)"
          _hover={{ bg: 'rinne.blush', color: 'rinne.accentHover' }}
          color="rinne.accent"
          _disabled={{ opacity: 1, cursor: 'not-allowed' }}
        >
          <LuShirt size={mode === 'window' ? 21 : 16} />
        </IconButton>
      </PopoverTrigger>
      <PopoverContent
        portalled
        data-no-drag="true"
        onPointerEnter={() => updatePetPopoverInteraction(true)}
        onPointerLeave={() => updatePetPopoverInteraction(false)}
        w="310px"
        maxW="calc(100vw - 24px)"
        overflow="hidden"
        bg="rinne.surface"
        borderRadius="rinne.card"
        color="rinne.ink"
        borderColor="rinne.line"
        zIndex={1500}
      >
        <PopoverBody p="3" display="flex" flexDirection="column" maxH="360px">
          <Text fontFamily="heading" fontWeight="600" mb="2">{t('outfit.pickerTitle')}</Text>
          {!available && (
            <Text fontSize="sm" color="rinne.muted">{t('outfit.needsBackend')}</Text>
          )}
          <Box minH="0" overflowY="auto" pr="1">
            {groups.map((group) => {
              const items = profiles.filter((profile) => profile.group === group.id && outfitVisible(profile));
              if (items.length === 0) return null;
              return (
                <Box key={group.id} mb="3">
                  <Text fontSize="xs" color="rinne.muted" mb="1">
                    {group.label}
                  </Text>
                  <VStack align="stretch" gap="1">
                    {items.map((profile) => {
                      const current = profile.profile_id === currentProfileId;
                      const ready = outfitReady(profile);
                      const pending = profile.profile_id === pendingProfileId;
                      return (
                        <Button
                          key={profile.profile_id}
                          size="xs"
                          variant={current || pending ? 'solid' : 'ghost'}
                          colorPalette="accent"
                          bg={pending ? 'rinne.cream' : current ? 'rinne.blush' : 'transparent'}
                          borderRadius="rinne.control"
                          color="rinne.accent"
                          justifyContent="flex-start"
                          whiteSpace="normal"
                          height="auto"
                          minH="8"
                          py="1.5"
                          disabled={current || isSwitching || !ready}
                          _hover={{ bg: 'rinne.blush', color: 'rinne.accentHover' }}
                          _disabled={{ opacity: 1, color: 'rinne.accent', cursor: 'default',
                            ...(!ready && !current ? { color: 'rinne.muted', cursor: 'not-allowed' } : {}) }}
                          onClick={() => {
                            closePopover();
                            requestSwitch(profile.profile_id);
                          }}
                        >
                          {outfitLabel(t, i18n?.resolvedLanguage ?? i18n?.language, profile.profile_id, profile.menu_label)}
                          {!ready ? t('outfit.notReady') : ''}
                          {current ? t('outfit.current') : pending ? t('outfit.queued') : ''}
                        </Button>
                      );
                    })}
                  </VStack>
                </Box>
              );
            })}
          </Box>
        </PopoverBody>
      </PopoverContent>
    </PopoverRoot>
  );
}
