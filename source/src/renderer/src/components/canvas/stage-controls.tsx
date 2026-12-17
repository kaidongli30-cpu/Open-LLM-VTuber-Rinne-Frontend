import { useTranslation } from 'react-i18next';
import { Flex, IconButton } from '@chakra-ui/react';
import { LuHand } from 'react-icons/lu';
import { OutfitPickerButton } from '@/components/outfit/outfit-picker-button';
import { useRaiseHand } from '@/hooks/utils/use-raise-hand';

export function StageControls() {
  const { t } = useTranslation();
  const handleInterrupt = useRaiseHand();
  return (
    <Flex data-stage-controls="true" position="absolute" top="96px" right="20px" direction="column" gap="3" zIndex={12}>
      <OutfitPickerButton mode="window" />
      <IconButton
        aria-label={t('interfaceControls.raiseHand')}
        onClick={handleInterrupt}
        width="44px" height="44px" minW="44px"
        bg="rinne.surface/82" color="rinne.accent"
        border="1px solid" borderColor="rinne.line" borderRadius="rinne.pill"
        _hover={{ bg: 'rinne.blush' }}
      >
        <LuHand size={21} />
      </IconButton>
    </Flex>
  );
}
