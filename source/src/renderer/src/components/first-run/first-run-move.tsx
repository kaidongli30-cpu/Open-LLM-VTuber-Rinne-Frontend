import { Box, Button, Flex, Stack, Text } from '@chakra-ui/react';
import { useTranslation } from 'react-i18next';
import type { FirstRunMove, MoveFailure } from '../../../../shared/first-run';
import { bytes } from './first-run-progress';
import { actionStyle } from './first-run-styles';

type Translate = (key: string, options?: Record<string, unknown>) => string;

/** The reason a move was refused or stopped, in a few words that fit after "没搬成：". */
export function moveReasonText(t: Translate, reason: MoveFailure | undefined, need?: number, free?: number): string {
  return t(`firstRun.move.reasons.${reason ?? 'copy_failed'}`, { need: bytes(need ?? 0), free: bytes(free ?? 0) });
}

/** What the page says once a move has finished (the old data was put aside, and where). */
export function moveDoneText(t: Translate, move: FirstRunMove): string {
  return move.keptAt ? t('firstRun.move.done', { path: move.keptAt }) : t('firstRun.move.doneShort');
}

/** The preparation page while Rinne is being moved to another folder (MON-283). */
export function FirstRunMoveStep({ move, busy, onCancel, onContinue }: {
  move: FirstRunMove; busy: boolean; onCancel: () => void; onContinue: () => void;
}) {
  const { t } = useTranslation();
  const say = t as unknown as Translate;
  if (move.step === 'failed') {
    return (
      <Stack gap="10px" data-move-step="failed">
        <Box role="alert" color="rinne.warn" fontSize="14px" overflowWrap="anywhere" data-move-error={move.reason}>
          {t('firstRun.move.failed', { reason: moveReasonText(say, move.reason, move.need, move.free) })}
        </Box>
        <Button type="button" {...actionStyle} alignSelf="start" disabled={busy} onClick={onContinue} data-move-continue="true">
          {t('firstRun.move.continue')}
        </Button>
      </Stack>
    );
  }
  const copied = move.copied;
  const percent = copied && copied.total > 0 ? Math.min(100, Math.floor((copied.done / copied.total) * 100)) : 0;
  return (
    <Stack gap="10px" data-move-step={move.step}>
      <Text fontSize="14px" color="rinne.ink" role="status" data-move-moving="true">{t('firstRun.move.moving')}</Text>
      {copied && (
        <Stack gap="6px">
          <Box role="progressbar" aria-label={t('firstRun.move.moving')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}
            h="8px" bg="rinne.panel" borderRadius="rinne.pill" overflow="hidden">
            <Box w={`${percent}%`} h="100%" bg="rinne.accent" borderRadius="rinne.pill" />
          </Box>
          <Text fontSize="13px" color="rinne.muted" data-move-copied="true">
            {percent}% · {t('firstRun.progressBytes', { done: bytes(copied.done), total: bytes(copied.total) })}
          </Text>
        </Stack>
      )}
      {move.canCancel && (
        <Flex>
          <Button type="button" {...actionStyle} disabled={busy} onClick={onCancel} data-move-cancel="true">{t('firstRun.move.cancel')}</Button>
        </Flex>
      )}
    </Stack>
  );
}
