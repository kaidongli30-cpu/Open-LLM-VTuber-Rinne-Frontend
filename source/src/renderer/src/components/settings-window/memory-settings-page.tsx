import { useEffect, useState } from 'react';
import { Box, Button, Flex, Input, Stack, Text, Textarea } from '@chakra-ui/react';
import { useTranslation } from 'react-i18next';
import { useClientFiles } from '@/context/client-files-context';
import {
  EVENT_TYPES, cleanEventDescription, customRulesBytes, customRulesChange, customRulesHasReminder,
  diaryPath, type EventDraft, type EventItem, type FilesError,
} from '@/utils/client-files-state';
import {
  FilesCard, FolderLine, Notice, dayLabel, desktopFiles, filesErrorText, problemText, quietButton, smallButton,
} from './files-settings-shared';
import { CalendarCard } from './calendar-card';
import { Layer2Section } from './layer2-section';
import { LegacyImportCard } from './legacy-import-card';
import { scrollSettingsToTop } from './settings-window-state';
import type { SettingsPage } from './settings-pages';

export { dayLabel };

const growing = { fieldSizing: 'content' } as any;
const fieldStyle = {
  fontFamily: 'inherit', fontSize: '14px', lineHeight: '1.6', bg: 'rinne.panel', color: 'rinne.ink',
  borderColor: 'rinne.line', borderRadius: 'rinne.control', _focusVisible: { outlineColor: 'rinne.accent' },
} as const;

function DayBar() {
  const store = useClientFiles();
  const { t } = useTranslation();
  const days = store.memory?.days ?? [];
  const day = store.memoryDay;
  const index = day ? days.indexOf(day) : -1;
  const older = index >= 0 && index + 1 < days.length ? days[index + 1] : null;
  const newer = index > 0 ? days[index - 1] : null;
  const arrow = { ...smallButton, w: '40px', px: '0', fontSize: '20px' };
  return (
    <Flex align="center" gap="10px" wrap="wrap">
      <Button type="button" {...arrow} aria-label={t('settings.memory.previousDay')} disabled={!older || store.memoryLoading}
        onClick={() => older && store.showDay(older)} data-memory-older="true">‹</Button>
      <Text fontSize="18px" color="rinne.ink" minW="150px" textAlign="center" data-memory-day={day ?? ''}>
        {day ? dayLabel(t, day) : '…'}
      </Text>
      <Button type="button" {...arrow} aria-label={t('settings.memory.nextDay')} disabled={!newer || store.memoryLoading}
        onClick={() => newer && store.showDay(newer)} data-memory-newer="true">›</Button>
      <Box flex="1" />
      <Button type="button" {...quietButton} disabled={store.memoryLoading || store.saving} onClick={() => store.refreshMemory()}>
        {t('settings.memory.refresh')}
      </Button>
    </Flex>
  );
}

/**
 * 2026-11-11: under the day, a link to that day's diary instead of its text
 * (the full text would make the page far too long). It opens in the
 * computer's own editor; in a plain browser only the path is shown.
 */
function DiaryLine({ root, day }: { root: string; day: string }) {
  const { t } = useTranslation();
  const [note, setNote] = useState<'openFailed' | 'shownInFolder' | null>(null);
  useEffect(() => { setNote(null); }, [day]);
  const path = diaryPath(root, day);
  if (!path) return null;
  const canOpen = !!desktopFiles();
  const open = async () => {
    const files = desktopFiles();
    if (!files) return;
    try {
      const result = await files.open(path);
      setNote(result?.ok ? null : result?.shownInFolder ? 'shownInFolder' : 'openFailed');
    } catch {
      setNote('openFailed');
    }
  };
  return (
    <Box bg="rinne.surface" borderRadius="rinne.card" px="20px" py="14px" minW="0" data-memory-diary={day}>
      <Flex align="center" gap="12px" wrap="wrap">
        <Box flex="1" minW="220px">
          <Text fontSize="13px" color="rinne.muted">{t('settings.memory.diaryTitle')}</Text>
          <Text fontSize="14px" color="rinne.ink" mt="2px" wordBreak="break-all" userSelect="text" data-memory-diary-path="true">{path}</Text>
        </Box>
        {canOpen && (
          <Button type="button" {...smallButton} onClick={() => { void open(); }} data-memory-diary-open="true">
            {t('settings.memory.openDiary')}
          </Button>
        )}
      </Flex>
      {note && <Text role="status" fontSize="12px" color="rinne.accent" mt="6px" data-memory-diary-note={note}>{t(`settings.library.${note}`)}</Text>}
    </Box>
  );
}

function EventRow({ day, item, editable }: { day: string; item: EventItem; editable: boolean }) {
  const store = useClientFiles();
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const draft = store.draftFor(day).events?.[item.file];
  const value: EventDraft = draft ?? { title: item.title, type: item.type, description: item.description };
  const changed = !!draft && (draft.deleted === true || draft.title.trim() !== item.title || draft.type !== item.type
    || cleanEventDescription(draft.description) !== cleanEventDescription(item.description));
  const error = store.memoryErrors[day]?.events;
  const mine = error && error.file === item.file;
  const update = (patch: Partial<EventDraft>) => store.setEvent(item.file, { ...value, ...patch, deleted: false });
  const typeLabel = (type: string) => (['瞬间', '瞬間', 'Moment', 'moment'].includes(type) ? t('settings.memory.events.typeMoment')
    : ['事件', '出来事', 'Event', 'event'].includes(type) ? t('settings.memory.events.typeEvent') : type);
  return (
    <Box borderRadius="rinne.control" bg={value.deleted ? 'rgba(178, 58, 78, 0.06)' : open ? 'rinne.panel' : 'transparent'} px="10px" py="8px"
      data-event-file={item.file}>
      <Flex align="center" gap="10px" wrap="wrap">
        <Text fontSize="12px" color="rinne.accent" bg="rinne.blush" borderRadius="rinne.pill" px="8px" py="1px" flexShrink={0}>{typeLabel(value.type)}</Text>
        <Text flex="1" minW="120px" fontSize="14px" color={value.deleted ? 'rinne.muted' : 'rinne.ink'} textDecoration={value.deleted ? 'line-through' : undefined}>
          {value.title || '…'}
        </Text>
        {changed && !value.deleted && <Text fontSize="12px" color="rinne.ok">{t('settings.memory.edited')}</Text>}
        {value.deleted && <Text fontSize="12px" color="rinne.accent">{t('settings.memory.events.deleted')}</Text>}
        {editable && !value.deleted && (
          <Button type="button" {...quietButton} h="30px" onClick={() => setOpen(!open)}>
            {open ? t('settings.memory.events.done') : t('settings.memory.events.edit')}
          </Button>
        )}
        {editable && !value.deleted && (
          <Button type="button" {...quietButton} h="30px" onClick={() => { setOpen(false); store.setEvent(item.file, { ...value, deleted: true }); }}>
            {t('settings.memory.events.delete')}
          </Button>
        )}
        {changed && editable && (
          <Button type="button" {...quietButton} h="30px" onClick={() => store.resetEvent(item.file)}>{t('settings.memory.undo')}</Button>
        )}
      </Flex>
      {open && !value.deleted && (
        <Stack gap="8px" mt="10px">
          <Flex gap="8px" wrap="wrap" align="center">
            <Text fontSize="13px" color="rinne.muted" w="44px">{t('settings.memory.events.name')}</Text>
            <Input value={value.title} onChange={(event) => update({ title: event.target.value })} flex="1" minW="200px" h="40px" {...fieldStyle}
              aria-label={t('settings.memory.events.name')} />
          </Flex>
          <Flex gap="8px" align="center" wrap="wrap">
            <Text fontSize="13px" color="rinne.muted" w="44px">{t('settings.memory.events.type')}</Text>
            {EVENT_TYPES.map((type) => (
              <Button key={type} type="button" {...smallButton} h="32px" aria-pressed={value.type === type}
                bg={value.type === type ? 'rinne.accent' : 'rinne.surface'} color={value.type === type ? 'rinne.surface' : 'rinne.accent'}
                _hover={{ bg: value.type === type ? 'rinne.accentHover' : 'rinne.blush' }} onClick={() => update({ type })}>
                {typeLabel(type)}
              </Button>
            ))}
          </Flex>
          <Box>
            <Text fontSize="13px" color="rinne.muted" mb="4px">{t('settings.memory.events.content')}</Text>
            <Textarea value={value.description} onChange={(event) => update({ description: event.target.value })}
              minH="80px" maxH="320px" resize="vertical" style={growing} {...fieldStyle} bg="rinne.surface"
              aria-label={t('settings.memory.events.content')} />
          </Box>
          <Text fontSize="12px" color="rinne.muted">{t('settings.memory.events.fileHint')}</Text>
        </Stack>
      )}
      {mine && <Box mt="8px"><Notice tone="error" role="alert">{filesErrorText(t, error)}</Notice></Box>}
    </Box>
  );
}

function EventsSection({ day }: { day: string }) {
  const store = useClientFiles();
  const { t } = useTranslation();
  const view = store.memory?.events;
  if (!view) return null;
  const error = store.memoryErrors[day]?.events;
  const editable = view.editable && !store.saving;
  const known = ['current', 'modified', 'running'].includes(view.state);
  const description = view.state === 'missing' ? t('settings.memory.events.missing')
    : view.state === 'running' ? t('settings.memory.events.running')
      : known ? t('settings.memory.events.description') : t('settings.memory.events.notEditable');
  const orphan = error && (!error.file || !view.items.some((item) => item.file === error.file));
  return (
    <FilesCard testId="events" title={t('settings.memory.events.title')} description={description}>
      {view.items.length > 0 && (
        <Stack gap="2px">
          {view.items.map((item) => <EventRow key={item.file} day={day} item={item} editable={editable} />)}
        </Stack>
      )}
      {orphan && <Box mt="10px"><Notice tone="error" role="alert">{filesErrorText(t, error)}</Notice></Box>}
    </FilesCard>
  );
}

function customRulesErrorText(t: (key: string, options?: any) => string, error: FilesError) {
  if (error.code === 'changed_on_disk') return t('settings.memory.customRules.changedOnDisk');
  if (error.code === 'custom_rules_invalid') return t('settings.memory.customRules.tooLong');
  return filesErrorText(t as any, error);
}

/** "自定义指令": the rules Rinne is reminded of at the end of her prompt (MON-134). */
function CustomRulesSection() {
  const store = useClientFiles();
  const { t } = useTranslation();
  const view = store.customRules;
  if (!view) return null;
  const draft = store.customRulesDraft;
  const text = draft ? draft.text : view.text;
  const changed = customRulesChange(view, draft) !== null;
  const editable = view.status !== 'invalid' && !store.saving;
  const tooLong = customRulesBytes(text) > view.maxBytes;
  const error = store.customRulesError;
  return (
    <Box data-custom-rules={view.status} scrollMarginTop="12px">
      <FilesCard testId="custom-rules" title={t('settings.memory.customRules.title')}
        description={t('settings.memory.customRules.description')}
        actions={changed ? <Button type="button" {...quietButton} disabled={store.saving} onClick={() => store.resetCustomRules()}
          data-custom-rules-undo="true">{t('settings.memory.undoAll')}</Button> : undefined}>
        {view.status === 'invalid' ? (
          <Notice tone="warn">{t('settings.memory.customRules.invalid')}</Notice>
        ) : (
          <Stack gap="6px">
            <Textarea value={text} readOnly={!editable} onChange={(event) => store.setCustomRules(event.target.value)}
              rows={4} minH="120px" maxH="520px" resize="none" style={growing} {...fieldStyle}
              placeholder={t('settings.memory.customRules.placeholder')} aria-label={t('settings.memory.customRules.title')}
              data-custom-rules-input="true" />
            {customRulesHasReminder(text) && (
              <Text fontSize="12px" color="rinne.muted" data-custom-rules-reminder="true">{t('settings.memory.customRules.reminder')}</Text>
            )}
            {tooLong && <Text fontSize="12px" color="rinne.accent" data-custom-rules-too-long="true">{t('settings.memory.customRules.tooLong')}</Text>}
            <Text fontSize="12px" color={changed ? 'rinne.ok' : 'rinne.muted'} data-custom-rules-state={changed ? 'edited' : 'saved'}>
              {changed ? `${t('settings.memory.edited')} · ${t('settings.memory.customRules.whenUsed')}` : t('settings.memory.customRules.whenUsed')}
            </Text>
          </Stack>
        )}
        {error && <Box mt="10px"><Notice tone="error" role="alert">{customRulesErrorText(t, error)}</Notice></Box>}
      </FilesCard>
    </Box>
  );
}

/** One line at the top: where the memory models are set. The quoted path opens that part. */
function ModelsPointer({ onNavigate }: { onNavigate?: (page: SettingsPage) => void }) {
  const { t } = useTranslation();
  const [before, link = '', after = ''] = t('settings.memory.modelsPointer').split(/<\/?link>/);
  const open = () => {
    onNavigate?.('models-memory');
    scrollSettingsToTop();
  };
  return (
    <Text fontSize="13px" lineHeight="1.7" color="rinne.muted" data-memory-models-pointer="true">
      {before}
      {link && (
        <Button type="button" variant="plain" onClick={open} disabled={!onNavigate} data-memory-models-link="true"
          display="inline" h="auto" minW="0" p="0" verticalAlign="baseline" whiteSpace="normal" textAlign="start"
          fontFamily="inherit" fontSize="inherit" lineHeight="inherit" fontWeight="normal" color="rinne.accent"
          textDecoration="underline" textUnderlineOffset="3px" _hover={{ color: 'rinne.accentHover' }}>
          {link}
        </Button>
      )}
      {after}
    </Text>
  );
}

export function MemorySettingsPage({ active, onNavigate }: { active: boolean; onNavigate?: (page: SettingsPage) => void }) {
  const store = useClientFiles();
  const { t } = useTranslation();
  useEffect(() => { if (active) store.ensureMemory(); }, [active, store]);
  const snapshot = store.memory;
  const day = store.memoryDay;
  const general = day ? store.memoryErrors[day]?.general : undefined;
  return (
    <Stack gap="14px" data-memory-page="true">
      <LegacyImportCard compact />
      <ModelsPointer onNavigate={onNavigate} />
      <CalendarCard />
      <FolderLine title={t('settings.memory.folderTitle')} path={snapshot?.root ?? ''} openLabel={t('settings.files.openFolder')} />
      {store.memoryProblem && <Notice tone="warn" role="alert">{problemText(t, store.memoryProblem)}</Notice>}
      {!snapshot && store.memoryLoading && <Notice>{t('settings.files.loading')}</Notice>}
      {snapshot && !snapshot.day && <Notice>{t('settings.memory.noDays')}</Notice>}
      {snapshot?.day && day && (
        <>
          <DayBar />
          <DiaryLine root={snapshot.root} day={day} />
          <Notice>{t('settings.memory.whenUsed')}</Notice>
          {general && <Notice tone="error" role="alert">{filesErrorText(t, general)}</Notice>}
          <Layer2Section day={day} />
          <EventsSection day={day} />
        </>
      )}
      <CustomRulesSection />
    </Stack>
  );
}
