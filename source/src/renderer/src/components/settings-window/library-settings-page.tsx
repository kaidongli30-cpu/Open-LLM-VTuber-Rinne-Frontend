import { useEffect, useState } from 'react';
import { Box, Button, Flex, Input, Stack, Text, chakra, createListCollection } from '@chakra-ui/react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { useClientFiles } from '@/context/client-files-context';
import {
  SelectContent, SelectItem, SelectLabel, SelectRoot, SelectTrigger, SelectValueText,
} from '@/components/ui/select';
import {
  LIBRARY_KINDS, extensionOf, fileName, folderLabel, folderRenameBlocked, libraryNameProblem, parentFolder,
  type LibraryFile, type LibraryFolder, type LibraryKind, type LibrarySnapshot,
} from '@/utils/client-files-state';
import type { ClientFilesStore } from '@/utils/client-files-state';
import {
  FilesCard, FolderLine, Notice, desktopFiles, filesErrorText, problemText, quietButton, smallButton,
} from './files-settings-shared';
import { SETTINGS_FONT } from './settings-fields';

const PAGE_SIZE = 120;
const THUMB_EDGE = 192;
const fieldStyle = {
  fontFamily: 'inherit', fontSize: '14px', bg: 'rinne.panel', color: 'rinne.ink',
  borderColor: 'rinne.line', borderRadius: 'rinne.control', _focusVisible: { outlineColor: 'rinne.accent' },
} as const;

// ------------------------------------------------------------ thumbnails

const thumbCache = new Map<string, string | null>();
const thumbLoading = new Map<string, Promise<string | null>>();
const thumbQueue: Array<() => void> = [];
let thumbRunning = 0;

function loadThumbnail(absPath: string, key: string): Promise<string | null> {
  const files = desktopFiles();
  if (!files) return Promise.resolve(null);
  if (thumbCache.has(key)) return Promise.resolve(thumbCache.get(key) ?? null);
  const running = thumbLoading.get(key);
  if (running) return running;
  const promise = new Promise<string | null>((resolve) => {
    const run = async () => {
      thumbRunning += 1;
      let url: string | null = null;
      try {
        const result = await files.thumbnail(absPath, THUMB_EDGE);
        url = result?.ok && typeof result.dataUrl === 'string' ? result.dataUrl : null;
      } catch {
        url = null;
      }
      thumbCache.set(key, url);
      if (thumbCache.size > 800) {
        const oldest = thumbCache.keys().next().value;
        if (oldest !== undefined) thumbCache.delete(oldest);
      }
      thumbLoading.delete(key);
      thumbRunning -= 1;
      thumbQueue.shift()?.();
      resolve(url);
    };
    // A few at a time, so a folder of hundreds of photos stays smooth.
    if (thumbRunning < 4) void run(); else thumbQueue.push(() => { void run(); });
  });
  thumbLoading.set(key, promise);
  return promise;
}

function useThumbnail(file: LibraryFile, kind: LibraryKind) {
  const key = `${file.absPath}|${file.modifiedAt}|${file.size}`;
  const [url, setUrl] = useState<string | null>(() => thumbCache.get(key) ?? null);
  useEffect(() => {
    if (kind === 'document') return undefined;
    let live = true;
    void loadThumbnail(file.absPath, key).then((value) => { if (live) setUrl(value); });
    return () => { live = false; };
  }, [key, kind, file.absPath]);
  return kind === 'document' ? null : url;
}

// --------------------------------------------------------------- helpers

/** A folder's label as it will read after saving (staged folder renames included). */
function folderName(t: TFunction, path: string, top: string, store?: ClientFilesStore) {
  const shown = folderLabel(store ? store.shownPath(path) : path, top);
  if (!shown) return t('settings.library.topFolder');
  const builtIn = new Map([
    ['待整理', 'interfaceControls.defaultInbox'],
    ['QQ收件箱', 'interfaceControls.qqInbox'],
    ['屏幕截图', 'interfaceControls.screenshotFolder'],
  ]);
  const [first, ...nested] = shown.split(' / ');
  const titleKey = builtIn.get(first);
  return [titleKey ? t(titleKey) : first, ...nested].join(' / ');
}

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function useOpenFile() {
  const [note, setNote] = useState<string | null>(null);
  const open = async (path: string) => {
    const files = desktopFiles();
    if (!files || !path) return;
    try {
      const result = await files.open(path);
      if (result?.ok) setNote(null);
      else setNote(result?.shownInFolder ? 'shownInFolder' : 'openFailed');
    } catch {
      setNote('openFailed');
    }
  };
  return { note, open, clear: () => setNote(null) };
}

// ----------------------------------------------------------------- parts

function KindTabs() {
  const store = useClientFiles();
  const { t } = useTranslation();
  return (
    <Flex gap="8px" wrap="wrap" role="tablist" aria-label={t('settings.library.kindsLabel')}>
      {LIBRARY_KINDS.map((kind) => {
        const current = store.libraryKind === kind;
        return (
          <Button key={kind} type="button" role="tab" aria-selected={current} data-library-kind={kind}
            {...smallButton} h="38px" px="5" bg={current ? 'rinne.accent' : 'rinne.surface'} color={current ? 'rinne.surface' : 'rinne.accent'}
            _hover={{ bg: current ? 'rinne.accentHover' : 'rinne.blush' }}
            onClick={() => { if (!current) void store.loadLibrary(kind); }}>
            {t(`settings.library.kinds.${kind}`)}
          </Button>
        );
      })}
    </Flex>
  );
}

/**
 * Folder names in `parent` that a new or renamed folder can't take (lower case).
 * The backend makes new folders first and renames folders afterwards, so a
 * folder's old name still counts while its rename waits, and so does its new one.
 */
function takenFolderNames(store: ClientFilesStore, snapshot: LibrarySnapshot, parent: string, except?: string) {
  const taken = new Set<string>();
  for (const folder of snapshot.folders) {
    if (folder.path === except || parentFolder(folder.path) !== parent) continue;
    taken.add(folder.name.toLowerCase());
    const renamed = store.folderRenames[folder.path];
    if (renamed) taken.add(renamed.toLowerCase());
  }
  for (const folder of store.plannedFolders) if (folder.parent === parent) taken.add(folder.name.toLowerCase());
  return taken;
}

function FolderRenameForm({ folder, snapshot, onClose }: { folder: LibraryFolder; snapshot: LibrarySnapshot; onClose: () => void }) {
  const store = useClientFiles();
  const { t } = useTranslation();
  const [name, setName] = useState(() => fileName(store.shownPath(folder.path)));
  const taken = takenFolderNames(store, snapshot, parentFolder(folder.path), folder.path);
  const value = name.trim();
  const problem = value ? libraryNameProblem(value) ?? (taken.has(value.toLowerCase()) ? 'name_taken' : null) : null;
  const submit = () => {
    if (!value || problem) return;
    store.stageFolderRename(folder.path, value);
    onClose();
  };
  return (
    <Stack gap="6px" bg="rinne.panel" borderRadius="rinne.control" p="8px" ml={`${folder.depth * 14}px`} data-library-folder-rename={folder.path}>
      <Input value={name} autoFocus h="34px" {...fieldStyle} bg="rinne.surface" aria-label={t('settings.library.folderNewName')}
        placeholder={t('settings.library.folderNewName')} onChange={(event) => setName(event.target.value)}
        onFocus={(event) => event.currentTarget.select()}
        onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); submit(); } }} />
      {problem && <Text fontSize="12px" color="rinne.accent">{t(`settings.files.errors.${problem}`, { name: value })}</Text>}
      <Flex gap="6px" justify="flex-end">
        <Button type="button" {...quietButton} h="30px" onClick={onClose}>{t('common.cancel')}</Button>
        <Button type="button" {...smallButton} h="30px" disabled={!value || !!problem} onClick={submit}>{t('settings.library.confirm')}</Button>
      </Flex>
    </Stack>
  );
}

function NewFolderForm({ snapshot }: { snapshot: LibrarySnapshot }) {
  const store = useClientFiles();
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  // New folders go one level under the tab's own folder (images, videos, documents).
  const parent = snapshot.top;
  const siblings = takenFolderNames(store, snapshot, parent);
  const problem = name.trim() ? libraryNameProblem(name) ?? (siblings.has(name.trim().toLowerCase()) ? 'name_taken' : null) : null;
  if (!open) {
    return (
      <Button type="button" {...smallButton} w="100%" disabled={store.saving} onClick={() => { setName(''); setOpen(true); }}>
        {t('settings.library.newFolder')}
      </Button>
    );
  }
  const submit = () => {
    if (!name.trim() || problem) return;
    store.planFolder(parent, name.trim());
    setOpen(false);
  };
  return (
    <Stack gap="6px" bg="rinne.panel" borderRadius="rinne.control" p="8px">
      <Text fontSize="12px" color="rinne.muted">{t('settings.library.newFolderIn', { folder: t(`settings.library.kinds.${snapshot.kind}`) })}</Text>
      <Input value={name} autoFocus h="36px" {...fieldStyle} bg="rinne.surface" aria-label={t('settings.library.newFolderName')}
        placeholder={t('settings.library.newFolderName')} onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); submit(); } }} />
      {problem && <Text fontSize="12px" color="rinne.accent">{t(`settings.files.errors.${problem}`, { name: name.trim() })}</Text>}
      <Flex gap="6px" justify="flex-end">
        <Button type="button" {...quietButton} h="30px" onClick={() => setOpen(false)}>{t('common.cancel')}</Button>
        <Button type="button" {...smallButton} h="30px" disabled={!name.trim() || !!problem} onClick={submit}>{t('settings.library.confirm')}</Button>
      </Flex>
    </Stack>
  );
}

function FolderList({ snapshot }: { snapshot: LibrarySnapshot }) {
  const store = useClientFiles();
  const { t } = useTranslation();
  // The folder whose name is being typed, and the inbox folder whose "can't rename" note is open.
  const [renaming, setRenaming] = useState<string | null>(null);
  const [lockedNote, setLockedNote] = useState<string | null>(null);
  useEffect(() => { setRenaming(null); setLockedNote(null); }, [snapshot.kind]);
  const error = store.libraryError;
  const rows = snapshot.folders.flatMap((folder) => [
    { kind: 'folder' as const, folder },
    ...store.plannedFolders.filter((planned) => planned.parent === folder.path)
      .map((planned) => ({ kind: 'planned' as const, folder: { path: `${planned.parent}/${planned.name}`, name: planned.name, depth: folder.depth + 1, count: 0 } })),
  ]);
  return (
    <Stack gap="2px" w={{ base: '100%', md: '210px' }} flexShrink={0} data-library-folders="true">
      <Text fontSize="12px" color="rinne.muted" px="8px" mb="4px">{t('settings.library.folders')}</Text>
      {rows.map(({ kind, folder }) => {
        const current = kind === 'folder' && folder.path === snapshot.folder;
        const indent = `${8 + folder.depth * 14}px`;
        if (kind === 'planned') {
          return (
            <Flex key={`planned-${folder.path}`} align="center" gap="6px" pl={indent} pr="4px" minH="36px" data-library-planned={folder.path}>
              <Text flex="1" minW="0" fontSize="14px" color="rinne.ok" truncate>{folder.name}</Text>
              <Text fontSize="11px" color="rinne.ok" flexShrink={0}>{t('settings.library.plannedFolder')}</Text>
              <Button type="button" {...quietButton} h="26px" fontSize="12px" disabled={store.saving} onClick={() => store.unplanFolder(folder.path)}>
                {t('settings.memory.undo')}
              </Button>
            </Flex>
          );
        }
        if (renaming === folder.path && !store.saving) {
          return <FolderRenameForm key={`rename-${folder.path}`} folder={folder} snapshot={snapshot} onClose={() => setRenaming(null)} />;
        }
        const renamed = store.folderRenames[folder.path];
        const blocked = folderRenameBlocked(folder.path);
        const canRename = blocked === null && !store.saving;
        const failed = !!error?.path && error.path === folder.path;
        const label = folderName(t, folder.path, snapshot.top, store);
        return (
          <Box key={folder.path}>
            <Flex align="center" gap="2px" pr="4px" borderRadius="rinne.control" bg={current ? 'rinne.blush' : 'transparent'}
              _hover={{ bg: current ? 'rinne.blush' : 'rinne.panel' }} outline={failed ? '2px solid' : 'none'} outlineColor="rinne.accent">
              <Button type="button" flex="1" justifyContent="flex-start" gap="6px" h="36px" minW="0" pl={indent} pr="4px"
                border="0" borderRadius="rinne.control" fontFamily="inherit" fontSize="14px" fontWeight="normal" bg="transparent"
                color={renamed ? 'rinne.ok' : current ? 'rinne.accent' : 'rinne.ink'} _hover={{ bg: 'transparent' }}
                aria-current={current ? 'true' : undefined} title={label}
                data-library-folder={folder.path} disabled={store.libraryLoading && !current}
                onClick={() => { if (!current) void store.loadLibrary(snapshot.kind, folder.path); }}
                onDoubleClick={() => {
                  if (canRename) setRenaming(folder.path);
                  else if (blocked === 'inbox') setLockedNote(folder.path);
                }}>
                <Text as="span" flex="1" minW="0" textAlign="left" truncate>{label}</Text>
                <Text as="span" fontSize="12px" color="rinne.muted" flexShrink={0}>{folder.count}</Text>
              </Button>
              {current && canRename && (
                <Button type="button" {...quietButton} h="26px" px="1.5" fontSize="12px" flexShrink={0}
                  data-library-folder-action="rename" onClick={() => { setLockedNote(null); setRenaming(folder.path); }}>
                  {t('settings.library.rename')}
                </Button>
              )}
              {current && blocked === 'inbox' && !store.saving && (
                <Button type="button" {...quietButton} h="26px" px="1.5" fontSize="12px" flexShrink={0} opacity={0.55}
                  aria-disabled="true" aria-expanded={lockedNote === folder.path} title={t('settings.library.folderLocked')}
                  data-library-folder-action="locked"
                  onClick={() => setLockedNote(lockedNote === folder.path ? null : folder.path)}>
                  {t('settings.library.rename')}
                </Button>
              )}
            </Flex>
            {renamed && (
              <Flex align="center" gap="6px" pl={indent} pr="4px" minH="28px" data-library-folder-renamed={folder.path}>
                <Text flex="1" minW="0" fontSize="11px" color="rinne.ok" truncate>
                  {t('settings.library.renamed')}
                </Text>
                {!store.saving && (
                  <Button type="button" {...quietButton} h="24px" fontSize="12px" flexShrink={0}
                    data-library-folder-action="undo" onClick={() => store.stageFolderRename(folder.path, null)}>
                    {t('settings.memory.undo')}
                  </Button>
                )}
              </Flex>
            )}
            {lockedNote === folder.path && blocked === 'inbox' && (
              <Text fontSize="12px" lineHeight="1.5" color="rinne.muted" pl={indent} pr="4px" py="4px" role="status">
                {t('settings.library.folderLocked')}
              </Text>
            )}
          </Box>
        );
      })}
      <Box mt="8px"><NewFolderForm snapshot={snapshot} /></Box>
    </Stack>
  );
}

function FileTile({ file, kind, selected, failed, onSelect, onOpen }: {
  file: LibraryFile; kind: LibraryKind; selected: boolean; failed: boolean; onSelect: () => void; onOpen: () => void;
}) {
  const store = useClientFiles();
  const { t } = useTranslation();
  const snapshot = store.library;
  const draft = store.libraryDrafts[file.path];
  const thumb = useThumbnail(file, kind);
  const deleted = draft?.deleted === true;
  const shownName = draft?.name ?? file.name;
  return (
    <chakra.button type="button" onClick={onSelect} onDoubleClick={onOpen} data-library-file={file.path}
      aria-pressed={selected} title={file.name} textAlign="left" minW="0" p="6px" borderRadius="rinne.control" cursor="pointer"
      display="block" w="100%" border="0" fontFamily="inherit"
      bg={selected ? 'rinne.blush' : 'rinne.surface'} outline={failed || selected ? '2px solid' : 'none'}
      outlineColor="rinne.accent" _hover={{ bg: selected ? 'rinne.blush' : 'rinne.panel' }}
      _focusVisible={{ outline: '2px solid', outlineColor: 'rinne.accent' }} opacity={deleted ? 0.55 : 1}>
      <Flex h="112px" align="center" justify="center" bg="rinne.panel" borderRadius="rinne.control" overflow="hidden">
        {thumb ? (
          <img src={thumb} alt="" draggable={false} style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} />
        ) : (
          <Text fontSize="15px" fontWeight="600" color="rinne.muted">{extensionOf(file.name).slice(1).toUpperCase() || '?'}</Text>
        )}
      </Flex>
      <Text mt="6px" fontSize="12px" lineHeight="1.4" color="rinne.ink" lineClamp="2" wordBreak="break-all"
        textDecoration={deleted ? 'line-through' : undefined}>{shownName}</Text>
      {draft?.name !== undefined && !deleted && <Text fontSize="11px" color="rinne.ok">{t('settings.library.renamed')}</Text>}
      {draft?.folder !== undefined && !deleted && snapshot && (
        <Text fontSize="11px" color="rinne.ok" lineClamp="1">{t('settings.library.movesTo', { folder: folderName(t, draft.folder, snapshot.top, store) })}</Text>
      )}
      {deleted && <Text fontSize="11px" color="rinne.accent">{t('settings.library.willTrash')}</Text>}
    </chakra.button>
  );
}

// Always on the page above the files, with the same height whether or not a
// file is selected: a card that appeared on the first click would push the
// files down, and the second click of a double-click would land elsewhere.
function SelectedBar({ file, snapshot, onOpen }: { file: LibraryFile | null; snapshot: LibrarySnapshot; onOpen: () => void }) {
  const store = useClientFiles();
  const { t } = useTranslation();
  const draft = file ? store.libraryDrafts[file.path] : undefined;
  const extension = file ? extensionOf(file.name) : '';
  const currentName = file ? draft?.name ?? file.name : t('settings.library.noSelection');
  const [renaming, setRenaming] = useState(false);
  const [stem, setStem] = useState('');
  useEffect(() => { setRenaming(false); }, [file?.path]);
  const deleted = draft?.deleted === true;
  const editable = !store.saving;
  const nameProblem = renaming && stem.trim() ? libraryNameProblem(`${stem.trim()}${extension}`) : null;
  const folders = [
    ...snapshot.folders.map((folder) => ({ value: folder.path, label: folderName(t, folder.path, snapshot.top, store) })),
    ...store.plannedFolders.filter((folder) => folder.parent.split('/')[0] === snapshot.top)
      .map((folder) => ({ value: `${folder.parent}/${folder.name}`, label: `${folderName(t, `${folder.parent}/${folder.name}`, snapshot.top, store)}${t('settings.library.plannedSuffix')}` })),
  ];
  const collection = createListCollection({ items: folders });
  const target = file ? draft?.folder ?? parentFolder(file.path) : null;
  const startRename = () => {
    if (!file) return;
    const name = currentName;
    setStem(extension && name.toLowerCase().endsWith(extension) ? name.slice(0, name.length - extension.length) : name);
    setRenaming(true);
  };
  const submitRename = () => {
    const value = stem.trim();
    if (!file || !value || nameProblem) return;
    store.stageFile(file.path, { name: `${value}${extension}` });
    setRenaming(false);
  };
  return (
    <FilesCard testId="library-selected" oneLine title={currentName}
      description={file
        ? t('settings.library.fileInfo', { size: formatSize(file.size), folder: folderName(t, parentFolder(file.path), snapshot.top, store) })
        : t('settings.library.noSelectionHint')}
      actions={(
        <>
          {desktopFiles() && <Button type="button" {...smallButton} disabled={!file} onClick={onOpen}>{t('settings.library.open')}</Button>}
          {editable && !deleted && !renaming && (
            <Button type="button" {...smallButton} disabled={!file} onClick={startRename}>{t('settings.library.rename')}</Button>
          )}
          {editable && !deleted && (
            <Button type="button" {...quietButton} disabled={!file} onClick={() => { if (file) store.stageFile(file.path, { deleted: true }); }}>
              {t('settings.library.delete')}
            </Button>
          )}
          {editable && file && draft && (
            <Button type="button" {...quietButton} onClick={() => { setRenaming(false); store.stageFile(file.path, null); }}>{t('settings.memory.undo')}</Button>
          )}
        </>
      )}>
      <Stack gap="10px">
        {deleted && <Notice>{t('settings.library.trashNote')}</Notice>}
        {file && renaming && !deleted && (
          <Stack gap="4px">
            <Flex gap="6px" align="center" wrap="wrap">
              <Input value={stem} autoFocus flex="1" minW="160px" h="38px" {...fieldStyle} aria-label={t('settings.library.newName')}
                onChange={(event) => setStem(event.target.value)}
                onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); submitRename(); } }} />
              {extension && <Text fontSize="14px" color="rinne.muted">{extension}</Text>}
              <Button type="button" {...quietButton} h="32px" onClick={() => setRenaming(false)}>{t('common.cancel')}</Button>
              <Button type="button" {...smallButton} h="32px" disabled={!stem.trim() || !!nameProblem} onClick={submitRename}>{t('settings.library.confirm')}</Button>
            </Flex>
            {nameProblem && <Text fontSize="12px" color="rinne.accent">{t(`settings.files.errors.${nameProblem}`, { name: '' })}</Text>}
            <Text fontSize="12px" color="rinne.muted">{t('settings.library.renameHint')}</Text>
          </Stack>
        )}
        {!deleted && editable && (
          <Flex align="center" gap="10px" wrap="wrap">
            <Text fontSize="13px" color="rinne.muted">{t('settings.library.moveTo')}</Text>
            <SelectRoot collection={collection} value={target ? [target] : []} disabled={!file} size="sm" w="240px" fontFamily="inherit"
              onValueChange={(details) => { const value = details.value[0]; if (value && file) store.stageFile(file.path, { folder: value }); }}>
              <SelectLabel srOnly>{t('settings.library.moveTo')}</SelectLabel>
              <SelectTrigger css={{
                '& [data-part="trigger"]': {
                  height: '38px', minHeight: '38px', fontFamily: 'inherit', fontSize: '14px',
                  background: 'rinne.panel', color: 'rinne.ink', borderColor: 'rinne.line', borderRadius: 'rinne.control',
                },
              }}>
                <SelectValueText placeholder={t('settings.library.moveTo')} />
              </SelectTrigger>
              <SelectContent fontFamily={SETTINGS_FONT} fontSize="14px" bg="rinne.surface" color="rinne.ink" border="0"
                borderRadius="rinne.control" maxH="300px" overflowY="auto">
                {collection.items.map((item) => (
                  <SelectItem key={item.value} item={item} fontFamily="inherit" minH="38px" borderRadius="rinne.control"
                    _highlighted={{ bg: 'rinne.blush', color: 'rinne.accent' }} _selected={{ color: 'rinne.accent' }}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </SelectRoot>
          </Flex>
        )}
      </Stack>
    </FilesCard>
  );
}

// ------------------------------------------------------------------ page

export function LibrarySettingsPage({ active }: { active: boolean }) {
  const store = useClientFiles();
  const { t } = useTranslation();
  const [selected, setSelected] = useState<string | null>(null);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const opener = useOpenFile();
  useEffect(() => { if (active) store.ensureLibrary(); }, [active, store]);
  const snapshot = store.library;
  useEffect(() => { setSelected(null); setLimit(PAGE_SIZE); opener.clear(); }, [snapshot?.kind, snapshot?.folder]);
  const files = snapshot && snapshot.kind === store.libraryKind ? snapshot.files : [];
  const selectedFile = files.find((file) => file.path === selected) ?? null;
  const error = store.libraryError;
  const changes = store.libraryChangeCount();
  const openFile = (file: LibraryFile) => { void opener.open(file.absPath); };
  return (
    <Stack gap="14px" data-library-page="true">
      <FolderLine title={t('settings.library.folderTitle')} path={snapshot?.root ?? ''} openLabel={t('settings.files.openFolder')} />
      <Flex align="center" gap="10px" wrap="wrap">
        <KindTabs />
        <Box flex="1" />
        {changes > 0 && <Text fontSize="13px" color="rinne.ok" data-library-changes={changes}>{t('settings.library.pending', { changes })}</Text>}
        <Button type="button" {...quietButton} disabled={store.libraryLoading || store.saving} onClick={() => store.refreshLibrary()}>
          {t('settings.memory.refresh')}
        </Button>
      </Flex>
      <Notice>{t('settings.library.howTo')}</Notice>
      {store.libraryProblem && <Notice tone="warn" role="alert">{problemText(t, store.libraryProblem)}</Notice>}
      {error && <Notice tone="error" role="alert">{filesErrorText(t, error)}</Notice>}
      {opener.note && <Notice tone="warn" role="status">{t(`settings.library.${opener.note}`)}</Notice>}
      {!snapshot && store.libraryLoading && <Notice>{t('settings.files.loading')}</Notice>}
      {snapshot && snapshot.kind === store.libraryKind && (
        <Flex gap="16px" align="flex-start" direction={{ base: 'column', md: 'row' }}>
          <FolderList snapshot={snapshot} />
          <Stack flex="1" minW="0" gap="12px" w="100%">
            {files.length > 0 && (
              <SelectedBar file={selectedFile} snapshot={snapshot} onOpen={() => { if (selectedFile) openFile(selectedFile); }} />
            )}
            <Box opacity={store.libraryLoading ? 0.6 : 1}>
              {files.length === 0 ? (
                <Notice>{t('settings.library.emptyFolder', { kind: t(`settings.library.kinds.${snapshot.kind}`) })}</Notice>
              ) : (
                <Box display="grid" gridTemplateColumns="repeat(auto-fill, minmax(124px, 1fr))" gap="10px">
                  {files.slice(0, limit).map((file) => (
                    <FileTile key={file.path} file={file} kind={snapshot.kind} selected={file.path === selected}
                      failed={!!error?.path && error.path === file.path}
                      onSelect={() => setSelected(file.path === selected ? null : file.path)} onOpen={() => openFile(file)} />
                  ))}
                </Box>
              )}
              {files.length > limit && (
                <Flex justify="center" mt="12px">
                  <Button type="button" {...smallButton} onClick={() => setLimit(limit + PAGE_SIZE)}>
                    {t('settings.library.showMore', { shown: limit, total: files.length })}
                  </Button>
                </Flex>
              )}
            </Box>
          </Stack>
        </Flex>
      )}
      {snapshot && snapshot.kind !== store.libraryKind && store.libraryLoading && <Notice>{t('settings.files.loading')}</Notice>}
    </Stack>
  );
}
