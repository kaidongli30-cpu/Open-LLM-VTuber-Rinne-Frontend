import { Flex, Button, Text } from '@chakra-ui/react';
import { useTranslation } from 'react-i18next';
import { normalizeUiLanguage, UI_LANGUAGE_LABEL_KEYS, UI_LANGUAGES } from '../../../../shared/ui-language';
import { actionStyle, mainActionStyle } from './first-run-styles';

/**
 * Each language option uses its own name so it can be found from any starting language.
 */
export function FirstRunLanguagePicker() {
  const { t, i18n } = useTranslation();
  const current = normalizeUiLanguage(i18n.language);
  return (
    <Flex align="center" gap="8px" wrap="wrap" data-first-run-language="true">
      <Text flex="1" minW="0" fontSize="13px" color="rinne.muted">{t('firstRun.languageLabel')}</Text>
      {UI_LANGUAGES.map((language) => (
        <Button
          key={language}
          type="button"
          lang={language}
          {...(language === current ? mainActionStyle : actionStyle)}
          aria-pressed={language === current}
          data-first-run-language-option={language}
          onClick={() => {
            window.api?.uiLanguage?.set(language);
            if (language !== current) i18n.changeLanguage(language);
          }}
        >
          {t(UI_LANGUAGE_LABEL_KEYS[language])}
        </Button>
      ))}
    </Flex>
  );
}
