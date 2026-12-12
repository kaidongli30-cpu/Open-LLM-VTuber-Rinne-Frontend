import { useEffect, useState } from 'react';
import { Button, Flex, Stack, Text } from '@chakra-ui/react';
import { useTranslation } from 'react-i18next';
import { SettingsCard, SettingsRow } from './settings-fields';

const buttonStyle = {
  fontFamily: 'inherit', h: '40px', px: '16px', border: '0', flexShrink: 0,
  borderRadius: 'rinne.control', bg: 'rinne.panel', color: 'rinne.accent',
  _hover: { bg: 'rinne.blush' },
} as const;

/**
 * Settings → General → Advanced: bring an older installation into this one.
 * The client restarts and the import runs before Rinne starts (MON-276).
 */
export function LegacyImportCard({ compact = false }: { compact?: boolean } = {}) {
  const { t } = useTranslation();
  const api = window.api?.rinneImport;
  const [available, setAvailable] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [starting, setStarting] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api?.available().then((value) => { if (!cancelled) setAvailable(value === true); }).catch(() => {});
    return () => { cancelled = true; };
  }, [api]);

  if (!compact && !available) return null;
  const start = async () => {
    setStarting(true);
    setFailed(false);
    try {
      if (!(await api?.start())?.ok) { setFailed(true); setStarting(false); }
    } catch {
      setFailed(true);
      setStarting(false);
    }
  };

  const openButton = !confirming && (
    <Button type="button" {...buttonStyle} h={compact ? '32px' : buttonStyle.h} disabled={!available}
      onClick={() => setConfirming(true)} data-legacy-import-open="true">{t('settings.general.legacyImportButton')}</Button>
  );
  return (
    <SettingsCard>
      {compact ? (
        <Flex gap="12px" align="center" justify="space-between" wrap="wrap" py="6px">
          <Text fontSize="13px" color="rinne.muted">{t('settings.memory.legacyImportDescription')}</Text>
          {openButton}
        </Flex>
      ) : (
        <SettingsRow labelKey="settings.general.legacyImport" descriptionKey="settings.general.legacyImportDescription">
          {openButton}
        </SettingsRow>
      )}
      {confirming && (
        <Stack gap="10px" pb="14px">
          <Text fontSize="13px" lineHeight="1.6" color="rinne.ink">{t('settings.general.legacyImportConfirm')}</Text>
          <Flex gap="12px" wrap="wrap">
            <Button type="button" {...buttonStyle} disabled={starting} onClick={() => { void start(); }} data-legacy-import-restart="true">{t('settings.general.legacyImportRestart')}</Button>
            <Button type="button" {...buttonStyle} disabled={starting} onClick={() => setConfirming(false)}>{t('common.cancel')}</Button>
          </Flex>
          {failed && <Text role="alert" fontSize="13px" color="rinne.warn">{t('settings.general.legacyImportFailed')}</Text>}
        </Stack>
      )}
    </SettingsCard>
  );
}
