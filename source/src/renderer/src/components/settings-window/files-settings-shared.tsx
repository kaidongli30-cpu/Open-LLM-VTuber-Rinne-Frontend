import type { ReactNode } from 'react';
import { Box, Button, Flex, Text } from '@chakra-ui/react';
import type { TFunction } from 'i18next';
import type { FilesError, LoadProblem } from '@/utils/client-files-state';

/** Opening files and thumbnails live in the desktop client only. */
export function desktopFiles() {
  return typeof window !== 'undefined' ? (window.api as any)?.rinneFiles ?? null : null;
}

export async function openLocalPath(path: string) {
  const files = desktopFiles();
  if (!files || !path) return false;
  try {
    const result = await files.open(path);
    return result?.ok === true;
  } catch {
    return false;
  }
}

export const smallButton = {
  h: '36px', minW: '0', px: '4', border: '0', borderRadius: 'rinne.pill', fontFamily: 'inherit',
  fontSize: '13px', fontWeight: 'normal', bg: 'rinne.panel', color: 'rinne.accent',
  _hover: { bg: 'rinne.blush', color: 'rinne.accentHover' },
  _disabled: { opacity: 0.5, cursor: 'not-allowed' },
} as const;

export const quietButton = {
  ...smallButton, bg: 'transparent', color: 'rinne.muted', px: '2',
  _hover: { bg: 'rinne.panel', color: 'rinne.accent' },
} as const;

export function FilesCard({ title, description, actions, children, testId, oneLine = false }: {
  title: string; description?: ReactNode; actions?: ReactNode; children?: ReactNode; testId?: string;
  /** Keep the title and the description on one line each, so the card's height does not depend on them. */
  oneLine?: boolean;
}) {
  return (
    <Box bg="rinne.surface" borderRadius="rinne.card" px="20px" py="16px" minW="0" data-files-card={testId}>
      <Flex align="flex-start" gap="12px" wrap="wrap">
        <Box flex="1" minW="200px">
          <Text fontSize="16px" fontWeight="600" color="rinne.ink" truncate={oneLine} title={oneLine ? title : undefined}>{title}</Text>
          {description && <Text fontSize="13px" lineHeight="1.6" color="rinne.muted" mt="3px" truncate={oneLine}>{description}</Text>}
        </Box>
        {actions && <Flex gap="8px" wrap="wrap" justify="flex-end">{actions}</Flex>}
      </Flex>
      {children && <Box mt="12px">{children}</Box>}
    </Box>
  );
}

export function FolderLine({ title, path, openLabel }: { title: string; path: string; openLabel: string }) {
  const canOpen = !!desktopFiles() && !!path;
  return (
    <Flex bg="rinne.surface" borderRadius="rinne.card" px="20px" py="14px" align="center" gap="12px" wrap="wrap" minW="0">
      <Box flex="1" minW="220px">
        <Text fontSize="13px" color="rinne.muted">{title}</Text>
        <Text fontSize="14px" color="rinne.ink" mt="2px" wordBreak="break-all" userSelect="text" data-files-root="true">{path || '…'}</Text>
      </Box>
      {canOpen && <Button type="button" {...smallButton} onClick={() => { void openLocalPath(path); }}>{openLabel}</Button>}
    </Flex>
  );
}

export function Notice({ tone = 'muted', children, role }: { tone?: 'muted' | 'warn' | 'error'; children: ReactNode; role?: string }) {
  const colors = tone === 'muted'
    ? { bg: 'rinne.panel', color: 'rinne.muted' }
    : tone === 'warn' ? { bg: 'rinne.warnBg', color: 'rinne.warn' } : { bg: 'rgba(178, 58, 78, 0.08)', color: 'rinne.accent' };
  return <Box role={role} {...colors} borderRadius="rinne.control" px="14px" py="10px" fontSize="13px" lineHeight="1.6">{children}</Box>;
}

export function problemText(t: TFunction, problem: LoadProblem) {
  return t(`settings.files.problems.${problem}`);
}

const PLAIN_CODES = new Set([
  'changed_on_disk', 'running', 'not_editable', 'extension_changed', 'name_taken', 'name_invalid',
  'name_too_long', 'folder_protected', 'wrong_kind', 'path_invalid', 'not_found', 'trash_failed', 'move_failed', 'write_failed',
  'bad_request', 'not_local', 'legacy', 'disconnected', 'timeout',
]);
const LINE_REASONS = new Set(['unknown_title', 'outside_block', 'missing_dash', 'empty_line']);
const EVENT_REASONS = new Set([
  'title_empty', 'title_newline', 'title_too_long', 'title_duplicate', 'description_empty',
  'description_too_long', 'description_field_line', 'type',
]);

/** One short sentence for a refusal from the backend. */
export function filesErrorText(t: TFunction, error: FilesError) {
  const reason = error.reason ?? '';
  if (error.code === 'layer2_invalid') {
    if (LINE_REASONS.has(reason)) return t(`settings.files.errors.${reason}`, { line: error.line ?? 0 });
    if (['empty', 'too_large'].includes(reason)) return t(`settings.files.errors.layer2_${reason}`);
    return t('settings.files.errors.unparseable');
  }
  if (error.code === 'event_invalid') {
    return t(`settings.files.errors.${EVENT_REASONS.has(reason) ? reason : 'event_invalid'}`);
  }
  const file = error.path ? error.path.slice(error.path.lastIndexOf('/') + 1) : '';
  return t(`settings.files.errors.${PLAIN_CODES.has(error.code) ? error.code : 'write_failed'}`, { name: error.name ?? file, file });
}

/** "11月9日 星期日" for a memory day like 2026-11-09. */
export function dayLabel(t: TFunction, day: string) {
  const [year, month, date] = day.split('-').map(Number);
  if (!year || !month || !date) return day;
  const weekday = new Date(year, month - 1, date).getDay();
  return t('settings.memory.dayLabel', { month, day: date, weekday: t(`settings.memory.weekdays.${weekday}`) });
}
