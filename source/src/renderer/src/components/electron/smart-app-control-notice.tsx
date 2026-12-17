import { useEffect, useState } from 'react';
import { Button, Flex, Text } from '@chakra-ui/react';
import { useTranslation } from 'react-i18next';
import {
  smartAppControlEvaluationNotice, smartAppControlNotice, type SmartAppControlState,
} from '../../../../shared/smart-app-control';
import { pickUiLanguage } from '../../../../shared/ui-language';

export function SmartAppControlNotice() {
  const { t, i18n } = useTranslation();
  const [state, setState] = useState<SmartAppControlState>(0);

  useEffect(() => {
    let active = true;
    void window.api?.getSmartAppControlNotice?.().then((notice) => {
      if (active) setState(notice);
    }, () => {});
    return () => { active = false; };
  }, []);

  if (state === 0) return null;
  const language = pickUiLanguage([i18n.language]);
  const message = state === 2 ? smartAppControlEvaluationNotice[language] : smartAppControlNotice[language];
  const close = () => {
    setState(0);
    window.api?.dismissSmartAppControlNotice?.();
  };
  return (
    <Flex role="status" position="absolute" top="60px" left="12px" right="12px" zIndex={11}
      bg="rinne.surface" color="rinne.ink" borderRadius="rinne.card" p="3"
      align="start" gap="3" boxShadow="sm">
      <Text flex="1" minW="0" fontSize="13px" lineHeight="1.5">{message}</Text>
      <Button type="button" size="sm" variant="plain" color="rinne.accent" onClick={close}>
        {t('common.close')}
      </Button>
    </Flex>
  );
}
