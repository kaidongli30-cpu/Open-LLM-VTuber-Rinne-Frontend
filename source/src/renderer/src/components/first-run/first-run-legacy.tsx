import { useState } from 'react';
import { Box, Button, Flex, Stack, Text } from '@chakra-ui/react';
import { useTranslation } from 'react-i18next';
import type { FirstRunState, LegacyAction } from '../../../../shared/first-run';
import { bytes } from './first-run-progress';
import { actionStyle, mainActionStyle } from './first-run-styles';

const note = { fontSize: '13px', color: 'rinne.muted', overflowWrap: 'anywhere' } as const;

function focusKeyField() {
  const field = document.querySelector<HTMLInputElement>('input[data-key-field="deepseek"]');
  field?.scrollIntoView({ block: 'center' });
  field?.focus();
}

/** "Have you used an older version?"  The old folder is only read. */
export function FirstRunLegacyStep({ state, busy, onAction }: {
  state: FirstRunState; busy: boolean; onAction: (action: LegacyAction) => void;
}) {
  const { t } = useTranslation();
  // "Add the key later" applies to the folder it was said about.
  const [keyLaterFor, setKeyLaterFor] = useState<string | null>(null);
  const legacy = state.legacy;
  if (!legacy) return null;
  const { step, summary } = legacy;

  if (step === 'done') {
    return (
      <Stack gap="6px" data-legacy-step="done" role="status">
        <Text fontSize="14px" color="rinne.ink">{t('firstRun.legacy.done')}</Text>
        <Text {...note}>{t('firstRun.legacy.chatsFiled')}</Text>
        {summary?.hasCustomAssets && <Text {...note}>{t('firstRun.legacy.notCopied')}</Text>}
        {summary?.officialKeyOnlyInScript && <Text {...note}>{t('firstRun.legacy.officialKey')}</Text>}
        {summary?.usedQQ && <Text {...note} data-legacy-qq="true">{t('firstRun.legacy.qq')}</Text>}
      </Stack>
    );
  }

  const needsKey = summary !== null && summary.deepseekKey !== 'none' && !state.key.filled
    && !(summary.deepseekKey === 'optional' && keyLaterFor === legacy.folder);
  const blocked = busy || !summary || summary.oldBackendRunning || needsKey;
  const copied = legacy.copied;
  const percent = copied && copied.total > 0 ? Math.min(100, Math.floor((copied.done / copied.total) * 100)) : 0;
  const skip = (disabled: boolean) => (
    <Button type="button" {...actionStyle} disabled={disabled} onClick={() => onAction('skip')} data-legacy-skip="true">
      {t(legacy.replacing ? 'firstRun.legacy.cancel' : legacy.updatePrompt ? 'firstRun.legacy.skipUpdate' : 'firstRun.legacy.skip')}
    </Button>
  );

  return (
    <Stack gap="10px" data-legacy-step={step}>
      <Text fontSize="16px" color="rinne.ink">{t(legacy.replacing ? 'firstRun.legacy.replaceTitle' : 'firstRun.legacy.question')}</Text>
      <Text {...note}>{t('firstRun.legacy.intro')}</Text>
      {(legacy.replacing || legacy.updatePrompt) && <Text {...note}>{t('firstRun.legacy.replaceIntro')}</Text>}
      {legacy.folder && <Text {...note} data-legacy-folder="true">{t('firstRun.legacy.folder', { path: legacy.folder })}</Text>}
      {legacy.error && (
        <Box role="alert" color="rinne.warn" fontSize="13px" overflowWrap="anywhere" data-legacy-error={legacy.error}>
          {t(`firstRun.legacy.errors.${legacy.error}`, { path: legacy.keptAt ?? '' })}
        </Box>
      )}
      {step === 'checking' && (
        // Reading a slow drive can take long, so choosing another folder or giving up stays possible meanwhile.
        <Flex gap="12px" align="center" wrap="wrap">
          <Text fontSize="14px" color="rinne.ink" role="status">{t('firstRun.legacy.checking')}</Text>
          <Button type="button" {...actionStyle} onClick={() => onAction('choose')} data-legacy-choose="true">{t('firstRun.legacy.chooseAnother')}</Button>
          {skip(false)}
        </Flex>
      )}
      {step === 'copying' && !copied && <Text fontSize="14px" color="rinne.ink" role="status" data-legacy-moving="true">{t('firstRun.legacy.moving')}</Text>}
      {step === 'copying' && copied && (
        <Stack gap="6px">
          <Text fontSize="14px" color="rinne.ink" role="status">{t('firstRun.legacy.copying')}</Text>
          <Box role="progressbar" aria-label={t('firstRun.legacy.copying')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}
            h="8px" bg="rinne.panel" borderRadius="rinne.pill" overflow="hidden">
            <Box w={`${percent}%`} h="100%" bg="rinne.accent" borderRadius="rinne.pill" />
          </Box>
          <Text {...note} data-legacy-copied="true">{t('firstRun.progressBytes', { done: bytes(copied.done), total: bytes(copied.total) })}</Text>
        </Stack>
      )}
      {step === 'found' && summary && (
        <Stack gap="8px">
          <Text fontSize="14px" color="rinne.ink" data-legacy-found="true">{t('firstRun.legacy.found', {
            chat: summary.chatDays, diaries: summary.diaries, album: summary.albumFiles, size: bytes(summary.totalBytes),
          })}</Text>
          {summary.noChatHistory && <Text {...note}>{t('firstRun.legacy.noChat')}</Text>}
          {summary.officialKeyOnlyInScript && <Text {...note}>{t('firstRun.legacy.officialKey')}</Text>}
          {summary.oldBackendRunning && (
            <Flex gap="12px" align="center" wrap="wrap">
              <Text fontSize="13px" color="rinne.warn" data-legacy-running="true">{t('firstRun.legacy.oldRunning')}</Text>
              <Button type="button" {...actionStyle} disabled={busy} onClick={() => onAction('check')} data-legacy-check="true">{t('firstRun.legacy.recheck')}</Button>
            </Flex>
          )}
          {needsKey && (
            <Stack gap="6px" data-legacy-key="true">
              <Text fontSize="13px" color="rinne.ink">{t('firstRun.legacy.keyNeeded')}</Text>
              <Text {...note}>{t('firstRun.legacy.keyHint')}</Text>
              <Flex gap="12px" wrap="wrap">
                <Button type="button" {...actionStyle} onClick={focusKeyField} data-legacy-fill-key="true">{t('firstRun.legacy.fillKey')}</Button>
                {summary.deepseekKey === 'optional' && (
                  <Button type="button" {...actionStyle} onClick={() => setKeyLaterFor(legacy.folder)} data-legacy-key-later="true">{t('firstRun.legacy.keyLater')}</Button>
                )}
              </Flex>
            </Stack>
          )}
          {summary.offerRecentOnly && <Text fontSize="13px" color="rinne.ink">{t('firstRun.legacy.pending', { number: summary.pendingDiaryDays })}</Text>}
          <Flex gap="12px" wrap="wrap">
            {summary.offerRecentOnly ? (
              <>
                <Button type="button" {...mainActionStyle} disabled={blocked} onClick={() => onAction('import')} data-legacy-import="all">
                  {summary.estimatedYuan > 0 ? t('firstRun.legacy.all', { yuan: summary.estimatedYuan }) : t('firstRun.legacy.allFree')}
                </Button>
                <Button type="button" {...actionStyle} disabled={blocked} onClick={() => onAction('import-recent')} data-legacy-import="recent">{t('firstRun.legacy.recent')}</Button>
              </>
            ) : (
              <Button type="button" {...mainActionStyle} disabled={blocked} onClick={() => onAction('import')} data-legacy-import="all">{t('firstRun.legacy.start')}</Button>
            )}
          </Flex>
        </Stack>
      )}
      {(step === 'choose' || step === 'found') && (
        <Flex gap="12px" wrap="wrap">
          <Button type="button" {...(step === 'choose' ? mainActionStyle : actionStyle)} disabled={busy} onClick={() => onAction(legacy.updatePrompt ? 'restart-import' : 'choose')} data-legacy-choose="true">
            {t(legacy.updatePrompt ? 'settings.general.legacyImportButton'
              : step === 'found' ? 'firstRun.legacy.chooseAnother' : 'firstRun.legacy.choose')}
          </Button>
          {skip(busy)}
        </Flex>
      )}
    </Stack>
  );
}
