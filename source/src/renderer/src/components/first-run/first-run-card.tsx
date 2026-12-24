import { useEffect, useRef } from 'react';
import { Box, Button, Flex, Stack, Text } from '@chakra-ui/react';
import { useTranslation } from 'react-i18next';
import type { FirstRunState, LegacyAction } from '../../../../shared/first-run';
import { SettingsCard } from '../settings-window/settings-fields';
import { firstRunPickerLocked, firstRunScrollKey } from './first-run-settings';
import { bytes, remainingMinutes, showDownloadRate } from './first-run-progress';
import { actionStyle } from './first-run-styles';
import { FirstRunLegacyStep } from './first-run-legacy';
import { FirstRunMoveStep, moveDoneText } from './first-run-move';
import { firstRunReasonKey } from './first-run-errors';
import { FirstRunLanguagePicker } from './first-run-language';

export function firstRunPercent(done: number, total: number) {
  return total > 0 ? Math.min(100, Math.max(0, Math.floor((done / total) * 100))) : 0;
}

export function FirstRunCard({ state, busy, failed, onPickFolder, onRetry, onMeet, onLegacy, onShowDiary, onMoveCancel, onMoveContinue }: {
  state: FirstRunState | null; busy: boolean; failed: boolean;
  onPickFolder: () => void; onRetry: () => void; onMeet: () => void; onLegacy: (action: LegacyAction) => void;
  onShowDiary: () => void; onMoveCancel?: () => void; onMoveContinue?: () => void;
}) {
  const { t } = useTranslation();
  const percent = state ? firstRunPercent(state.progress.done, state.progress.total) : 0;
  const waking = state && ['initializing', 'launching'].includes(state.phase);
  const ready = state?.phase === 'ready';
  const diary = state?.phase === 'launching' ? state.diary : null;
  const error = state?.error;
  const card = useRef<HTMLDivElement>(null);
  const follow = firstRunScrollKey(state);
  useEffect(() => { if (follow) card.current?.scrollIntoView({ block: 'end' }); }, [follow]);
  let errorText = '';
  const repairLimit = error?.kind === 'repairLimit';
  // The reason is a code from the main process; the sentence says what happened and what to do.
  const why = () => t(firstRunReasonKey(error?.reason, error?.file), { file: error?.file ?? '', path: state?.root ?? '' });
  if (error?.reason === 'file_in_use') errorText = t('firstRun.fileInUse');
  else if (error?.kind === 'space') errorText = t('firstRun.spaceError', { need: bytes(error.need ?? 0), free: bytes(error.free ?? 0) });
  else if (repairLimit && state?.item) {
    errorText = t('firstRun.repairLimit', { item: t('firstRun.items.' + state.item, { defaultValue: state.item }) });
  }
  else if (error?.kind === 'location') errorText = t('firstRun.locationError', { reason: why() });
  else if (error?.kind === 'download' && error.reason === 'network') errorText = t('firstRun.downloadNetworkError');
  else if (error?.kind === 'download') errorText = t('firstRun.downloadError', { reason: why() });
  else if (error?.kind === 'operation' && error.reason) errorText = t('firstRun.operationErrorReason', { reason: why() });
  else if (error || state?.phase === 'error' || failed) errorText = t('firstRun.operationError');
  // Moving Rinne to another folder (MON-283) is all the page shows until it is over.
  if (state?.move && state.move.step !== 'done') {
    return (
      <SettingsCard>
        <Stack ref={card} gap="12px" py="16px" data-first-run-card="true" data-first-run-phase="move">
          <Text as="h3" fontSize="18px" color="rinne.ink">{t('firstRun.title')}</Text>
          <FirstRunMoveStep move={state.move} busy={busy} onCancel={() => onMoveCancel?.()} onContinue={() => onMoveContinue?.()} />
        </Stack>
      </SettingsCard>
    );
  }
  return (
    <SettingsCard>
      <Stack ref={card} scrollMarginBottom="24px" gap="12px" py="16px" data-first-run-card="true" data-first-run-phase={state?.phase ?? 'loading'}>
        <Text as="h3" fontSize="18px" color="rinne.ink">{t(ready ? 'firstRun.ready' : 'firstRun.title')}</Text>
        {state?.move?.step === 'done' && <Text fontSize="13px" color="rinne.muted" overflowWrap="anywhere" role="status" data-move-done="true">{moveDoneText(t as never, state.move)}</Text>}
        {state && !state.existingConfig && !state.initStarted && !state.updating && !state.repairing && <FirstRunLanguagePicker />}
        <Flex align="center" gap="12px" wrap="wrap">
          <Text flex="1" minW="0" overflowWrap="anywhere" fontSize="13px" color="rinne.muted" data-first-run-root="true">
            {state?.root ? t('firstRun.location', { path: state.root }) : t('firstRun.loading')}
          </Text>
          <Button type="button" {...actionStyle} disabled={busy || firstRunPickerLocked(state)} onClick={onPickFolder} data-first-run-pick="true">{t('firstRun.pickFolder')}</Button>
        </Flex>
        {state?.existingConfig && !state.legacy && <Text fontSize="13px" color="rinne.muted" data-first-run-existing="true">{t('firstRun.existingData', { path: state.root })}</Text>}
        {state?.repairing && <Text fontSize="13px" color="rinne.muted">{t(state.updating ? 'firstRun.updating' : 'firstRun.repairing')}</Text>}
        <Box role="progressbar" aria-label={t('firstRun.title')} aria-valuemin={0} aria-valuemax={100}
          aria-valuenow={percent} aria-valuetext={`${percent}%`} h="8px" bg="rinne.panel" borderRadius="rinne.pill" overflow="hidden">
          <Box w={`${percent}%`} h="100%" bg="rinne.accent" borderRadius="rinne.pill" />
        </Box>
        <Text fontSize="13px" color="rinne.muted" data-first-run-progress="true">{percent}%{state && ` · ${t(showDownloadRate(state) ? 'firstRun.progress' : 'firstRun.progressBytes', {
          done: bytes(state.progress.done), total: bytes(state.progress.total), speed: `${bytes(state.progress.speed)}/s`,
          eta: state.progress.eta === null ? '—' : t('firstRun.minutes', { count: remainingMinutes(state.progress.eta) }),
        })}`}</Text>
        {state?.legacy && (state.phase === 'legacy' || state.legacy.step === 'done')
          && <FirstRunLegacyStep state={state} busy={busy} onAction={onLegacy} />}
        {!repairLimit && state?.phase !== 'legacy' && <Box role="status" aria-live="polite">
          <Text fontSize="14px" color="rinne.ink">
            {ready ? t('firstRun.ready') : waking ? t('firstRun.waking') : state?.phase === 'awaiting-key' ? t('firstRun.awaitingKey')
              : state?.activity && state.item ? t(`firstRun.activities.${state.activity}`, { item: t(`firstRun.items.${state.item}`) }) : t('firstRun.loading')}
            {state?.activity === 'extracting' && typeof state.extractionPercent === 'number' ? ` ${state.extractionPercent}%` : ''}
          </Text>
        </Box>}
        {diary && (
          <Flex align="center" gap="12px" wrap="wrap" data-first-run-diary="true">
            <Text flex="1" minW="0" fontSize="14px" color="rinne.accent">
              {diary.index && diary.total && diary.total > 1
                ? t('firstRun.diaryWaitingOf', { index: diary.index, total: diary.total }) : t('firstRun.diaryWaiting')}
            </Text>
            <Button type="button" {...actionStyle} onClick={onShowDiary} data-first-run-diary-open="true">{t('firstRun.diaryOpen')}</Button>
          </Flex>
        )}
        {state?.keyNotSaved && <Box role="alert" color="rinne.warn" fontSize="13px" data-first-run-key-not-saved="true">{t('firstRun.keyNotSaved')}</Box>}
        {errorText && <Box role="alert" color="rinne.warn" fontSize="13px" data-first-run-error="true">{errorText}</Box>}
        {repairLimit && (
          <Button type="button" {...actionStyle} alignSelf="start" onClick={() => { void window.api?.rinneLauncher?.openLogs(); }}>
            {t('launcher.openLogs')}
          </Button>
        )}
        {!repairLimit && (errorText || failed) && <Button type="button" {...actionStyle} alignSelf="start" disabled={busy} onClick={onRetry} data-first-run-retry="true">{t('firstRun.retry')}</Button>}
        {state?.phase === 'error' && state.importRequested && (
          // Settings asked for an import and something is in the way: the current data can be kept instead.
          <Button type="button" {...actionStyle} alignSelf="start" disabled={busy} onClick={() => onLegacy('skip')} data-legacy-skip="true">
            {t('firstRun.legacy.cancel')}
          </Button>
        )}
        {ready && <Button type="button" {...actionStyle} bg="rinne.accent" color="rinne.surface" _hover={{ bg: 'rinne.accentHover' }} alignSelf="start" disabled={busy} onClick={onMeet} data-first-run-meet="true">{t('firstRun.meet')}</Button>}
        {state?.background && <Text fontSize="13px" color="rinne.muted" data-first-run-background="true">{t('firstRun.background', { percent: `${firstRunPercent(state.background.done, state.background.total)}%` })}</Text>}
        {!ready && !waking && <Text fontSize="12px" color="rinne.muted">{t('firstRun.resumeHint')}</Text>}
      </Stack>
    </SettingsCard>
  );
}
