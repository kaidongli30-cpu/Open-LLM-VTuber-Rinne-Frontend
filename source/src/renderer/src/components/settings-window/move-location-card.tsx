import { useEffect, useState } from 'react';
import { Button, Flex, Stack, Text } from '@chakra-ui/react';
import { useTranslation } from 'react-i18next';
import { SettingsCard, SettingsRow } from './settings-fields';
import { moveReasonText } from '../first-run/first-run-move';
import { bytes } from '../first-run/first-run-progress';
import type { MoveChoice } from '../../../../shared/first-run';

const buttonStyle = {
  fontFamily: 'inherit', h: '40px', px: '16px', border: '0', flexShrink: 0,
  borderRadius: 'rinne.control', bg: 'rinne.panel', color: 'rinne.accent',
  _hover: { bg: 'rinne.blush' },
} as const;

/**
 * Settings → General → Advanced: move all of Rinne to another folder (MON-283).  The folder is checked here;
 * the client restarts and the copy runs before Rinne starts, on the preparation page.
 */
export function MoveLocationCard() {
  const { t } = useTranslation();
  const api = window.api?.rinneMove;
  const [available, setAvailable] = useState(false);
  const [checking, setChecking] = useState(false);
  const [choice, setChoice] = useState<Extract<MoveChoice, { ok: true }> | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [failed, setFailed] = useState(false);
  const [keptAt, setKeptAt] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api?.available().then((value) => { if (!cancelled) setAvailable(value === true); }).catch(() => {});
    api?.last?.().then((value) => { if (!cancelled && typeof value === 'string') setKeptAt(value); }).catch(() => {});
    return () => { cancelled = true; };
  }, [api]);

  if (!available) return null;
  const choose = async () => {
    setChecking(true);
    setRefusal(null);
    setFailed(false);
    setChoice(null);
    try {
      const result = await api?.choose();
      if (result?.ok) setChoice(result);
      else if (result && !result.cancelled && result.reason) {
        setRefusal(t('settings.general.moveLocationRefused', { reason: moveReasonText(t as never, result.reason, result.need, result.free) }));
      } else if (result && !result.cancelled) setFailed(true);
    } catch { setFailed(true); } finally { setChecking(false); }
  };
  const start = async () => {
    if (!choice) return;
    setStarting(true);
    setFailed(false);
    try {
      if (!(await api?.start(choice.to))?.ok) { setFailed(true); setStarting(false); }
    } catch {
      setFailed(true);
      setStarting(false);
    }
  };

  return (
    <SettingsCard>
      <SettingsRow labelKey="settings.general.moveLocation" descriptionKey="settings.general.moveLocationDescription">
        <Button type="button" {...buttonStyle} disabled={checking || starting} onClick={() => { void choose(); }} data-move-location-open="true">
          {t('settings.general.moveLocationButton')}
        </Button>
      </SettingsRow>
      {keptAt && !choice && <Text fontSize="13px" lineHeight="1.6" color="rinne.muted" pb="14px" overflowWrap="anywhere" data-move-location-kept="true">{t('firstRun.move.done', { path: keptAt })}</Text>}
      {checking && <Text role="status" fontSize="13px" color="rinne.muted" pb="14px">{t('settings.general.moveLocationChecking')}</Text>}
      {refusal && <Text role="alert" fontSize="13px" color="rinne.warn" pb="14px" overflowWrap="anywhere" data-move-location-refused="true">{refusal}</Text>}
      {choice && (
        <Stack gap="10px" pb="14px">
          <Text fontSize="13px" lineHeight="1.6" color="rinne.ink" overflowWrap="anywhere" data-move-location-confirm="true">
            {t('settings.general.moveLocationConfirm', { from: choice.from, to: choice.to, size: bytes(choice.bytes) })}
          </Text>
          <Flex gap="12px" wrap="wrap">
            <Button type="button" {...buttonStyle} disabled={starting} onClick={() => { void start(); }} data-move-location-restart="true">{t('settings.general.moveLocationRestart')}</Button>
            <Button type="button" {...buttonStyle} disabled={starting} onClick={() => setChoice(null)}>{t('common.cancel')}</Button>
          </Flex>
        </Stack>
      )}
      {failed && <Text role="alert" fontSize="13px" color="rinne.warn" pb="14px">{t('settings.general.moveLocationFailed')}</Text>}
    </SettingsCard>
  );
}
