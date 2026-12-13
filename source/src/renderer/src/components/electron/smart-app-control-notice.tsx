import { useEffect, useState } from 'react';
import { Button, Flex, Text } from '@chakra-ui/react';
import { useTranslation } from 'react-i18next';
import { smartAppControlNotice } from '../../../../shared/smart-app-control';

export function SmartAppControlNotice() {
  const { t, i18n } = useTranslation();
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    let active = true;
    void window.api?.shouldShowSmartAppControlNotice?.().then((show) => {
      if (active) setVisible(show);
    }, () => {});
    return () => { active = false; };
  }, []);

  if (!visible) return null;
  const language = i18n.language.startsWith('zh') ? 'zh' : 'en';
  const close = () => {
    setVisible(false);
    window.api?.dismissSmartAppControlNotice?.();
  };
  return (
    <Flex role="status" position="absolute" top="60px" left="12px" right="12px" zIndex={11}
      bg="rinne.surface" color="rinne.ink" borderRadius="rinne.card" p="3"
      align="start" gap="3" boxShadow="sm">
      <Text flex="1" minW="0" fontSize="13px" lineHeight="1.5">{smartAppControlNotice[language]}</Text>
      <Button type="button" size="sm" variant="plain" color="rinne.accent" onClick={close}>
        {t('common.close')}
      </Button>
    </Flex>
  );
}
