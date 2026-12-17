import { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react';
import { Box, Button, Flex, Stack, Text, Textarea } from '@chakra-ui/react';
import { useTranslation } from 'react-i18next';
import { useClientFiles } from '@/context/client-files-context';
import {
  cleanLayer2Line, layer2BlockEndKey, layer2BlockMarks, layer2LinesMatch, layer2NewRowsByAnchor, layer2RowChanged, layer2RowKey,
  type Layer2Line, type Layer2NewRow, type Layer2RowEdit,
} from '@/utils/client-files-state';
import { normalizeUiLanguage } from '../../../../shared/ui-language';
import { FilesCard, Notice, dayLabel, filesErrorText, quietButton, smallButton } from './files-settings-shared';

/** Where the cursor goes once a row is on screen; `end` puts it after the text. */
type FocusRequest = { key: string; caret: number | 'end' } | null;

const growing = { fieldSizing: 'content' } as any;
const ADDED_BG = 'rgba(47, 122, 88, 0.10)';
const REMOVED_BG = 'rgba(178, 58, 78, 0.06)';
const LIST_MARK = /^\s*(?:[-*•·]|\d+[.)、])\s+/;
const headingKeys = new Map([
  ['用户是什么样的人', 'aboutUser'],
  ['Darling是什么样的人', 'aboutUser'],
  ['用户最近的生活', 'recentLife'],
  ['Darling最近的生活', 'recentLife'],
  ['用户和凛祢现在的关系', 'relationship'],
  ['Darling和凛祢现在的关系', 'relationship'],
  ['两人重要的回忆', 'memories'],
  ['以后的计划和约定', 'plans'],
  ['不要假设的事', 'assumptions'],
]);
const localizedHeadingKeys = new Map([
  ["About the user", "aboutUser"],
  ["The user's recent life", "recentLife"],
  ["The user and Rinne now", "relationship"],
  ["Important memories", "memories"],
  ["Plans and promises", "plans"],
  ["Things not to assume", "assumptions"],
  ["ユーザーについて", "aboutUser"],
  ["ユーザーの最近の暮らし", "recentLife"],
  ["ユーザーと凜祢の今の関係", "relationship"],
  ["二人の大切な思い出", "memories"],
  ["これからの予定と約束", "plans"],
  ["思い込まないこと", "assumptions"],
]);
/** A heading in the full view: the whole line opens or folds the part under it. */
const headingButton = {
  w: '100%', h: 'auto', minH: '32px', justifyContent: 'flex-start', gap: '8px', pl: '13px', pr: '10px', py: '4px',
  border: '0', borderRadius: 'rinne.control', bg: 'transparent', color: 'rinne.ink', fontFamily: 'inherit',
  fontSize: '14px', fontWeight: '600', lineHeight: '1.6', _hover: { bg: 'rinne.panel' },
} as const;

interface ShownRow {
  key: string;
  kind: 'base' | 'new';
  line?: Layer2Line;
  edit?: Layer2RowEdit;
  row?: Layer2NewRow;
  /** The row whose new lines this row starts (base rows), or the new row's own anchor. */
  anchor: string;
}

/**
 * Splits text at line breaks: the first piece stays in the row, the rest
 * become new lines. Pasted lines lose a leading list mark like "- " or "1.".
 */
function splitLines(value: string, pasted: boolean) {
  const parts = value.replace(/\r\n?/g, '\n').split('\n');
  return { first: parts[0], rest: parts.slice(1).map((part) => (pasted ? part.replace(LIST_MARK, '') : part)) };
}

function RowField({ rowKey, value, placeholder, label, focus, disabled, onText, onBreak, onEmptyBackspace }: {
  rowKey: string; value: string; placeholder?: string; label: string; focus: MutableRefObject<FocusRequest>;
  disabled: boolean; onText: (text: string) => void; onBreak: (first: string, rest: string[], typed: boolean) => void;
  onEmptyBackspace?: () => void;
}) {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  useLayoutEffect(() => {
    const request = focus.current;
    const field = ref.current;
    if (!request || request.key !== rowKey || !field) return;
    focus.current = null;
    field.focus();
    const caret = request.caret === 'end' ? field.value.length : Math.min(request.caret, field.value.length);
    field.setSelectionRange(caret, caret);
  });
  return (
    <Textarea ref={ref} value={value} rows={1} readOnly={disabled} placeholder={placeholder} aria-label={label}
      data-layer2-field={rowKey} style={growing} resize="none" minH="0" h="auto" p="0" border="0" borderRadius="0"
      bg="transparent" color="inherit" fontFamily="inherit" fontSize="14px" lineHeight="1.6" overflow="hidden"
      _focusVisible={{ outline: 'none', boxShadow: 'none' }} _placeholder={{ color: 'rinne.muted' }}
      onChange={(event) => {
        const next = event.target.value;
        if (!/[\r\n]/.test(next)) { onText(next); return; }
        const typed = (event.nativeEvent as InputEvent).inputType === 'insertLineBreak';
        const { first, rest } = splitLines(next, !typed);
        onBreak(first, rest, typed);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Backspace' && !event.nativeEvent.isComposing && value === '' && onEmptyBackspace) {
          event.preventDefault();
          onEmptyBackspace();
        }
      }} />
  );
}

function Tag({ tone, children }: { tone: 'ok' | 'accent' | 'muted'; children: string }) {
  const color = tone === 'ok' ? 'rinne.ok' : tone === 'accent' ? 'rinne.accent' : 'rinne.muted';
  return <Text as="span" fontSize="12px" fontWeight="normal" color={color} flexShrink={0} whiteSpace="nowrap">{children}</Text>;
}

export function Layer2Section({ day }: { day: string }) {
  const store = useClientFiles();
  const { t, i18n } = useTranslation();
  const language = normalizeUiLanguage(i18n.resolvedLanguage ?? i18n.language);
  const [showAllCompared, setShowAll] = useState(false);
  // The full view starts with every part folded to its heading; these are the
  // parts opened by clicking their heading.
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const focus = useRef<FocusRequest>(null);
  // Rows stay listed in "只看变化" while it is open, even if an edit makes
  // them match the old text again, so a row never vanishes under the cursor.
  const sticky = useRef(new Set<string>());
  useEffect(() => { setShowAll(false); setOpened(new Set()); sticky.current = new Set(); }, [day]);
  const view = store.memory?.layer2;
  const hasPrevious = Boolean(view?.beforeDate);
  const showAll = !hasPrevious || showAllCompared;
  if (!view) return null;
  const draft = store.draftFor(day);
  const rowEdits = draft.layer2Rows ?? {};
  const newRows = draft.layer2New ?? [];
  const groups = layer2NewRowsByAnchor(newRows);
  const error = store.memoryErrors[day]?.layer2;
  const linesMatch = view.overview !== null && layer2LinesMatch(view.overview, view.blocks, view.titleAliases);
  const canEdit = view.editable && linesMatch;
  const editable = canEdit && !store.saving;
  const changed = newRows.some((row) => cleanLayer2Line(row.text) !== '')
    || view.blocks.some((block, blockIndex) => block.lines.some((line, rowIndex) => layer2RowChanged(line, rowEdits[layer2RowKey(blockIndex, rowIndex)])));
  const toggle = (value: boolean) => { sticky.current = new Set(); setOpened(new Set()); setShowAll(value); };
  const flip = (id: string) => setOpened((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const blocks = view.blocks.map((block, blockIndex) => {
    const rows: ShownRow[] = [];
    const pushNew = (anchor: string) => {
      for (const row of groups.get(anchor) ?? []) rows.push({ key: row.id, kind: 'new', row, anchor });
    };
    block.lines.forEach((line, rowIndex) => {
      const key = layer2RowKey(blockIndex, rowIndex);
      rows.push({ key, kind: 'base', line, edit: rowEdits[key], anchor: key });
      pushNew(key);
    });
    const endKey = layer2BlockEndKey(blockIndex);
    pushNew(endKey);
    const visible = rows.filter((row) => {
      if (showAll) return true;
      const shown = row.kind === 'new' || row.line!.change !== 'same' || layer2RowChanged(row.line!, row.edit) || sticky.current.has(row.key);
      if (shown) sticky.current.add(row.key);
      return shown;
    });
    return { title: block.title, blockIndex, endKey, rows: visible, total: rows.length };
  }).filter((block) => showAll || block.rows.length > 0);

  // ------------------------------------------------------------ editing

  const addAfter = (row: ShownRow, texts: string[], caret: number | 'end') => {
    const ids = row.kind === 'new'
      ? store.insertLayer2Rows(row.anchor, texts, { afterId: row.key })
      : store.insertLayer2Rows(row.anchor, texts);
    if (ids.length) focus.current = { key: ids[ids.length - 1], caret };
  };
  const addAtEnd = (endKey: string) => {
    const ids = store.insertLayer2Rows(endKey, [''], { atEnd: true });
    if (ids.length) focus.current = { key: ids[0], caret: 0 };
  };
  const setBaseText = (row: ShownRow, text: string) => {
    const line = row.line!;
    const edit = { ...(row.edit ?? {}), text };
    if (line.change !== 'removed' && cleanLayer2Line(text) === cleanLayer2Line(line.text) && !edit.deleted) {
      store.setLayer2Row(row.key, null);
    } else {
      store.setLayer2Row(row.key, edit);
    }
  };
  const previousField = (blockRows: ShownRow[], index: number) => {
    for (let at = index - 1; at >= 0; at -= 1) {
      const row = blockRows[at];
      if (row.kind === 'new') return row.key;
      if (row.line!.change !== 'removed' && !row.edit?.deleted) return row.key;
      if (row.line!.change === 'removed' && row.edit?.restored) return row.key;
    }
    return null;
  };

  const renderRow = (row: ShownRow, blockTitle: string, blockRows: ShownRow[], index: number) => {
    const line = row.line;
    const isNew = row.kind === 'new';
    const removed = line?.change === 'removed';
    const restored = removed && row.edit?.restored === true;
    const deleted = !removed && row.edit?.deleted === true;
    const struck = (removed && !restored) || deleted;
    const edited = !isNew && !removed && !deleted && layer2RowChanged(line!, row.edit);
    const pending = isNew || restored || deleted || edited;
    const tone = struck ? 'removed' : isNew || line?.change === 'added' ? 'added' : 'same';
    const colors = tone === 'added' ? { bg: ADDED_BG, color: 'rinne.ok' }
      : tone === 'removed' ? { bg: REMOVED_BG, color: 'rinne.accent' } : { bg: 'transparent', color: 'rinne.ink' };
    const mark = struck ? '−' : isNew || line?.change === 'added' ? '+' : '·';
    const text = isNew ? row.row!.text : row.edit?.text ?? line!.text;
    const fieldShown = canEdit && !struck;
    const label = t('settings.memory.layer2.lineLabel', { title: blockTitle || t('settings.memory.layer2.title'), line: index + 1 });
    return (
      <Flex key={row.key} align="flex-start" gap="8px" px="10px" py="5px" borderRadius="rinne.control" {...colors}
        borderLeft="3px solid" borderLeftColor={edited || restored ? 'rinne.accent' : 'transparent'}
        data-layer2-change={isNew ? 'new' : line!.change} data-layer2-row={row.key}
        data-layer2-state={deleted ? 'deleted' : restored ? 'restored' : edited ? 'edited' : isNew ? 'new' : undefined}
        _hover={editable && tone === 'same' ? { bg: 'rinne.panel' } : undefined}
        _focusWithin={fieldShown ? { bg: 'rinne.surface', outline: '1px solid', outlineColor: 'rinne.line' } : undefined}
        css={showAll ? { '& .layer2-actions': { opacity: 0 }, '&:hover .layer2-actions, &:focus-within .layer2-actions, & .layer2-actions[data-pending="true"]': { opacity: 1 } } : undefined}>
        <Text w="12px" flexShrink={0} fontSize="14px" lineHeight="1.6" textAlign="center" aria-hidden="true">{mark}</Text>
        <Box flex="1" minW="0">
          {fieldShown ? (
            <RowField rowKey={row.key} value={text} focus={focus} disabled={!editable} label={label}
              placeholder={t('settings.memory.layer2.emptyLine')}
              onText={(value) => (isNew ? store.setLayer2NewRow(row.key, value) : setBaseText(row, value))}
              onBreak={(first, rest, typed) => {
                if (isNew) store.setLayer2NewRow(row.key, first); else setBaseText(row, first);
                if (rest.length) addAfter(row, rest, typed ? 0 : 'end');
              }}
              onEmptyBackspace={isNew ? () => {
                const previous = previousField(blockRows, index);
                store.removeLayer2NewRow(row.key);
                if (previous) focus.current = { key: previous, caret: 'end' };
              } : undefined} />
          ) : (
            <Text fontSize="14px" lineHeight="1.6" wordBreak="break-word" textDecoration={struck ? 'line-through' : undefined}>{text}</Text>
          )}
        </Box>
        {editable && (
          <Flex className="layer2-actions" data-pending={pending ? 'true' : 'false'} align="center" gap="6px" flexShrink={0}
            transition="opacity 0.12s">
            {isNew && <Tag tone="ok">{t('settings.memory.layer2.newLine')}</Tag>}
            {edited && <Tag tone="ok">{t('settings.memory.edited')}</Tag>}
            {restored && <Tag tone="ok">{t('settings.memory.layer2.restored')}</Tag>}
            {deleted && <Tag tone="accent">{t('settings.memory.layer2.willRemove')}</Tag>}
            {removed && !restored && (
              <Button type="button" {...quietButton} h="28px" fontSize="12px" data-layer2-action="restore"
                onClick={() => { store.setLayer2Row(row.key, { restored: true }); focus.current = { key: row.key, caret: 'end' }; }}>
                {t('settings.memory.layer2.restoreLine')}
              </Button>
            )}
            {!removed && !deleted && !isNew && (
              <Button type="button" {...quietButton} h="28px" fontSize="12px" data-layer2-action="remove"
                onClick={() => store.setLayer2Row(row.key, { ...(row.edit ?? {}), deleted: true })}>
                {t('settings.memory.layer2.removeLine')}
              </Button>
            )}
            {isNew && (
              <Button type="button" {...quietButton} h="28px" fontSize="12px" data-layer2-action="remove-new"
                onClick={() => store.removeLayer2NewRow(row.key)}>
                {t('settings.memory.layer2.removeLine')}
              </Button>
            )}
            {(edited || restored || deleted) && (
              <Button type="button" {...quietButton} h="28px" fontSize="12px" data-layer2-action="undo"
                onClick={() => store.setLayer2Row(row.key, null)}>
                {t('settings.memory.undo')}
              </Button>
            )}
          </Flex>
        )}
      </Flex>
    );
  };

  // -------------------------------------------------------------- layout

  const description = view.state === 'missing' ? t('settings.memory.layer2.missing')
    : view.beforeDate ? t('settings.memory.layer2.compareWith', { date: dayLabel(t, view.beforeDate) }) : t('settings.memory.layer2.firstOne');
  const toggleButton = (where: 'top' | 'bottom') => (
    <Button type="button" {...smallButton} data-layer2-toggle={where} aria-pressed={showAll}
      onClick={() => toggle(!showAll)}>
      {showAll ? t('settings.memory.layer2.showChanges') : t('settings.memory.layer2.showAll')}
    </Button>
  );
  const actions = view.state !== 'missing' && view.blocks.length > 0 ? (
    <>
      {changed && <Button type="button" {...quietButton} disabled={store.saving} onClick={() => store.resetLayer2()}>{t('settings.memory.undoAll')}</Button>}
      {hasPrevious && toggleButton('top')}
    </>
  ) : undefined;
  return (
    <FilesCard testId="layer2" title={t('settings.memory.layer2.title')} description={description} actions={actions}>
      {view.state !== 'missing' && (
        <Stack gap="10px" data-layer2-view={showAll ? 'all' : 'changes'}>
          <Text fontSize="12px" color="rinne.muted">{t(canEdit ? 'settings.memory.layer2.editHint' : 'settings.memory.layer2.legend')}</Text>
          {view.state === 'running' && <Notice tone="warn">{t('settings.memory.layer2.running')}</Notice>}
          {view.state === 'ok' && !view.isCurrent && <Notice>{t('settings.memory.layer2.onlyLatest')}</Notice>}
          {view.editable && !linesMatch && <Notice tone="warn">{t('settings.memory.layer2.readOnlyFormat')}</Notice>}
          {hasPrevious && blocks.length === 0 && <Notice>{t('settings.memory.layer2.noChanges')}</Notice>}
          {blocks.map((block) => {
            const id = `${block.blockIndex}-${block.title}`;
            const title = view.titleAliases[block.title] ?? block.title;
            const headingKey = localizedHeadingKeys.get(block.title)
              ?? (language === 'en' || language === 'ja'
                ? headingKeys.get(title) ?? localizedHeadingKeys.get(title) : undefined);
            const heading = headingKey ? t(`settings.memory.layer2.headings.${headingKey}`) : block.title;
            // The full view lists the parts by heading, and a click on a heading
            // shows or hides everything under it. Text before the first heading
            // has no heading to click, so it is always shown.
            const folding = showAll && hasPrevious && block.title !== '';
            const open = !folding || opened.has(id);
            const marks = folding ? layer2BlockMarks(view.blocks[block.blockIndex], block.blockIndex, rowEdits, newRows) : null;
            return (
              <Box key={id} data-layer2-block={block.title} data-layer2-open={folding ? String(open) : undefined}>
                {marks ? (
                  <Button type="button" {...headingButton} aria-expanded={open} aria-controls={`layer2-part-${block.blockIndex}`}
                    data-layer2-heading={block.blockIndex} onClick={() => flip(id)}>
                    <Text as="span" w="12px" flexShrink={0} textAlign="center" color="rinne.muted" aria-hidden="true">{open ? '▾' : '▸'}</Text>
                    <Text as="span" flex="1" minW="0" textAlign="left" whiteSpace="normal" wordBreak="break-word">{heading}</Text>
                    {marks.added > 0 && <Tag tone="ok">{`+${marks.added}`}</Tag>}
                    {marks.removed > 0 && <Tag tone="accent">{`−${marks.removed}`}</Tag>}
                    {marks.pending && <Tag tone="ok">{t('settings.memory.edited')}</Tag>}
                  </Button>
                ) : block.title && <Text fontSize="14px" fontWeight="600" color="rinne.ink" mb="4px">{heading}</Text>}
                {open && (
                  <Box id={folding ? `layer2-part-${block.blockIndex}` : undefined} mt={folding ? '2px' : undefined}>
                    <Stack gap="3px">
                      {block.rows.map((row, index) => renderRow(row, block.title, block.rows, index))}
                    </Stack>
                    {editable && (
                      <Button type="button" {...quietButton} h="28px" fontSize="12px" mt="2px" ml="22px" data-layer2-add={block.blockIndex}
                        onClick={() => addAtEnd(block.endKey)}>
                        {t('settings.memory.layer2.addLine')}
                      </Button>
                    )}
                  </Box>
                )}
              </Box>
            );
          })}
          {hasPrevious && showAll && blocks.length > 0 && <Flex justify="flex-end">{toggleButton('bottom')}</Flex>}
        </Stack>
      )}
      {error && <Box mt="10px"><Notice tone="error" role="alert">{filesErrorText(t, error)}</Notice></Box>}
    </FilesCard>
  );
}
