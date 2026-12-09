import { Box, Button, Flex, Stack, Text } from '@chakra-ui/react';
import { useTranslation } from 'react-i18next';
import type { FirstRunState } from '../../../../shared/first-run';
import { SettingsCard } from '../settings-window/settings-fields';
import { firstRunPickerLocked } from './first-run-settings';
import { remainingMinutes, showDownloadRate } from './first-run-progress';

export function firstRunPercent(done: number, total: number) {
  return total > 0 ? Math.min(100, Math.max(0, Math.floor((done / total) * 100))) : 0;
}

function bytes(value: number) {
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  const units = ['B', 'KiB', 'MiB', 'GiB'];
  const index = Math.min(3, Math.floor(Math.log(value) / Math.log(1024)));
  return `${(value / (1024 ** index)).toFixed(index ? 1 : 0)} ${units[index]}`;
}

const actionStyle = {
  h: '40px', px: '16px', border: '0', borderRadius: 'rinne.control',
  bg: 'rinne.panel', color: 'rinne.accent', _hover: { bg: 'rinne.blush' },
} as const;

export function FirstRunCard({ state, busy, failed, onPickFolder, onRetry, onMeet }: {
  state: FirstRunState | null; busy: boolean; failed: boolean;
  onPickFolder: () => void; onRetry: () => void; onMeet: () => void;
}) {
  const { t } = useTranslation();
  const percent = state ? firstRunPercent(state.progress.done, state.progress.total) : 0;
  const waking = state && ['initializing', 'launching'].includes(state.phase);
  const ready = state?.phase === 'ready';
  const error = state?.error;
  let errorText = '';
  const repairLimit = error?.kind === 'repairLimit';
  if (error?.kind === 'space') errorText = t('firstRun.spaceError', { need: bytes(error.need ?? 0), free: bytes(error.free ?? 0) });
  else if (repairLimit && state?.item) {
    errorText = t('firstRun.repairLimit', { item: t('firstRun.items.' + state.item, { defaultValue: state.item }) });
  }
  else if (error?.kind === 'location') errorText = t('firstRun.locationError', { reason: error.reason || t('firstRun.unknownReason') });
  else if (error?.kind === 'download') errorText = t('firstRun.downloadError', { reason: error.reason === 'source_unavailable' ? t('firstRun.sourceUnavailable') : error.reason || t('firstRun.unknownReason') });
  else if (error?.kind === 'operation' && error.reason) errorText = t('firstRun.operationErrorReason', { reason: error.reason });
  else if (error || state?.phase === 'error' || failed) errorText = t('firstRun.operationError');
  return (
    <SettingsCard>
      <Stack gap="12px" py="16px" data-first-run-card="true" data-first-run-phase={state?.phase ?? 'loading'}>
        <Text as="h3" fontSize="18px" color="rinne.ink">{t(ready ? 'firstRun.ready' : 'firstRun.title')}</Text>
        <Flex align="center" gap="12px" wrap="wrap">
          <Text flex="1" minW="0" overflowWrap="anywhere" fontSize="13px" color="rinne.muted" data-first-run-root="true">
            {state?.root ? t('firstRun.location', { path: state.root }) : t('firstRun.loading')}
          </Text>
          <Button type="button" {...actionStyle} disabled={busy || firstRunPickerLocked(state)} onClick={onPickFolder} data-first-run-pick="true">{t('firstRun.pickFolder')}</Button>
        </Flex>
        {state?.existingConfig && <Text fontSize="13px" color="rinne.muted" data-first-run-existing="true">{t('firstRun.existingData', { path: state.root })}</Text>}
        {state?.repairing && <Text fontSize="13px" color="rinne.muted">{t('firstRun.repairing')}</Text>}
        <Box role="progressbar" aria-label={t('firstRun.title')} aria-valuemin={0} aria-valuemax={100}
          aria-valuenow={percent} aria-valuetext={`${percent}%`} h="8px" bg="rinne.panel" borderRadius="rinne.pill" overflow="hidden">
          <Box w={`${percent}%`} h="100%" bg="rinne.accent" borderRadius="rinne.pill" />
        </Box>
        <Text fontSize="13px" color="rinne.muted" data-first-run-progress="true">{percent}%{state && ` · ${t(showDownloadRate(state) ? 'firstRun.progress' : 'firstRun.progressBytes', {
          done: bytes(state.progress.done), total: bytes(state.progress.total), speed: `${bytes(state.progress.speed)}/s`,
          eta: state.progress.eta === null ? '—' : t('firstRun.minutes', { count: remainingMinutes(state.progress.eta) }),
        })}`}</Text>
        {!repairLimit && <Box role="status" aria-live="polite">
          <Text fontSize="14px" color="rinne.ink">
            {ready ? t('firstRun.ready') : waking ? t('firstRun.waking') : state?.phase === 'awaiting-key' ? t('firstRun.awaitingKey')
              : state?.activity && state.item ? t(`firstRun.activities.${state.activity}`, { item: t(`firstRun.items.${state.item}`) }) : t('firstRun.loading')}
            {state?.activity === 'extracting' && typeof state.extractionPercent === 'number' ? ` ${state.extractionPercent}%` : ''}
          </Text>
        </Box>}
        {errorText && <Box role="alert" color="rinne.warn" fontSize="13px" data-first-run-error="true">{errorText}</Box>}
        {repairLimit && (
          <Button type="button" {...actionStyle} alignSelf="start" onClick={() => { void window.api?.rinneLauncher?.openLogs(); }}>
            {t('launcher.openLogs')}
          </Button>
        )}
        {!repairLimit && (errorText || failed) && <Button type="button" {...actionStyle} alignSelf="start" disabled={busy} onClick={onRetry} data-first-run-retry="true">{t('firstRun.retry')}</Button>}
        {ready && <Button type="button" {...actionStyle} bg="rinne.accent" color="rinne.surface" _hover={{ bg: 'rinne.accentHover' }} alignSelf="start" disabled={busy} onClick={onMeet} data-first-run-meet="true">{t('firstRun.meet')}</Button>}
        {state?.background && <Text fontSize="13px" color="rinne.muted" data-first-run-background="true">{t('firstRun.background', { percent: `${firstRunPercent(state.background.done, state.background.total)}%` })}</Text>}
        {!ready && !waking && <Text fontSize="12px" color="rinne.muted">{t('firstRun.resumeHint')}</Text>}
      </Stack>
    </SettingsCard>
  );
}
