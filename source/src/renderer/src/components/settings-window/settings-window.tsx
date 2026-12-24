import { Box, Button, Flex, Text } from '@chakra-ui/react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { FiX } from 'react-icons/fi';
import 'lxgw-wenkai-screen-webfont/lxgwwenkaiscreen.css';
import { SettingsPages, type SettingsPage } from './settings-pages';
import {
  createSettingsCallbacks, escapeCancelsSettings, OPEN_SETTINGS_DROPDOWN,
  scrollSettingsToTop, scrollToWhenShown,
} from './settings-window-state';
import type { StageRendererMode } from '@/utils/stage-renderer-mode';

const sections = ['general', 'appearance', 'models', 'companion', 'memory', 'library', 'about'] as const;

/** The window's own save; `after` runs once it has saved and closed (MON-135). */
export type SettingsSave = (after?: () => void) => void;

export interface SettingsWindowProps {
  onClose: () => void;
  /** `restart`: the save comes from 「重启凛祢」, which restarts right after (MON-135). */
  beforeSave?: (options?: { restart?: boolean }) => Promise<boolean>;
  busy?: boolean;
  saveDisabled?: boolean;
  rendererMode?: StageRendererMode;
  statusBanner?: ReactNode;
  licenseText?: string;
  replyLanguageControl?: ReactNode;
  renderModels?: (page: SettingsPage, onNavigate: (page: SettingsPage) => void) => ReactNode;
  renderCompanion?: () => ReactNode;
  renderMemory?: (active: boolean, onNavigate: (page: SettingsPage) => void) => ReactNode;
  renderLibrary?: (active: boolean) => ReactNode;
  /** Opens a page from outside, e.g. the memory reminder; a new nonce opens it again. */
  request?: { page: SettingsPage; nonce: number } | null;
  /** Receives the window's own save, e.g. for 「重启凛祢」 in the status banner. */
  saveHandle?: { current: SettingsSave | null };
  /** First-run content bypasses SettingsPages, including every hidden page hook. */
  firstRunContent?: ReactNode;
}
export function SettingsWindow({ onClose, beforeSave, busy = false, saveDisabled = false, rendererMode = 'checking', statusBanner, licenseText, replyLanguageControl, renderModels, renderCompanion, renderMemory, renderLibrary, request, saveHandle, firstRunContent }: SettingsWindowProps) {
  const { t, i18n } = useTranslation();
  const wrapNavigationLabels = /^(en|ja)(?:$|-)/i.test(i18n?.language ?? "");
  const firstRun = firstRunContent !== undefined;
  const initialPage: SettingsPage = request?.page === 'support' ? 'about' : (request?.page ?? 'general');
  const [activePage, setActivePage] = useState<SettingsPage>(initialPage);
  useEffect(() => {
    if (!request) return;
    if (request.page === 'support') {
      setActivePage('about');
      scrollToWhenShown('[data-settings-page="support"]', 30);
    } else {
      setActivePage(request.page);
    }
  }, [request?.nonce, request?.page]);
  const callbacks = useRef(createSettingsCallbacks());
  const root = useRef<HTMLDivElement>(null);
  const registerSave = useCallback(callbacks.current.onSave, []);
  const registerCancel = useCallback(callbacks.current.onCancel, []);
  const pendingSave = useRef(false);
  const cancel = useCallback(() => { if (!busy && !firstRun) { callbacks.current.cancel(); onClose(); } }, [onClose, busy, firstRun]);
  // The focus effect below must run only on opening, so it reaches cancel through a ref (MON-277).
  const latestCancel = useRef(cancel);
  latestCancel.current = cancel;
  const runSave = useCallback<SettingsSave>((after) => {
    if (pendingSave.current || busy || saveDisabled) return;
    const finish = () => { callbacks.current.save(); if (!firstRun) onClose(); after?.(); };
    if (!beforeSave) { finish(); return; }
    pendingSave.current = true;
    void (after ? beforeSave({ restart: true }) : beforeSave()).then((ok) => { if (ok) finish(); })
      .finally(() => { pendingSave.current = false; });
  }, [beforeSave, busy, saveDisabled, onClose, firstRun]);
  const save = useCallback(() => runSave(), [runSave]);
  useEffect(() => {
    if (!saveHandle) return undefined;
    saveHandle.current = runSave;
    return () => { if (saveHandle.current === runSave) saveHandle.current = null; };
  }, [saveHandle, runSave]);
  const category = firstRun ? 'models' : activePage === 'support' ? 'about' : activePage.split('-')[0];

  useEffect(() => {
    const previous = document.activeElement;
    root.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      const dropdownOpen = !!document.querySelector(OPEN_SETTINGS_DROPDOWN);
      if (escapeCancelsSettings(event, dropdownOpen)) {
        event.preventDefault();
        event.stopPropagation();
        latestCancel.current();
      } else if (event.key === 'Tab' && !dropdownOpen) {
        const controls = [...(root.current?.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href], [tabindex="0"]') ?? [])]
          .filter((element) => element.getClientRects().length && !element.hasAttribute('disabled'));
        const first = controls[0], last = controls[controls.length - 1];
        if (first && event.shiftKey && (document.activeElement === first || document.activeElement === root.current)) {
          event.preventDefault(); last.focus();
        } else if (first && !event.shiftKey && (document.activeElement === last || document.activeElement === root.current)) {
          event.preventDefault(); first.focus();
        }
      }
    };
    // Capture the open dropdown before its own Escape handler closes it.
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  return (
    <Box ref={root} role="dialog" aria-modal="true" aria-labelledby="settings-window-title" tabIndex={-1}
      data-settings-window="true" position="fixed" top={window.api ? '30px' : '0'} bottom="0" left="0" right="0"
      zIndex={900} bg="rinne.bg" color="rinne.ink" outline="none"
      fontFamily="var(--rinne-quote-prefix,) 'LXGW WenKai Screen', serif" fontSize="15px"
      display="flex" overflow="hidden"
      css={{
        '& :where(button, input, textarea, select, h1, h2, h3)': { fontFamily: 'inherit' },
        '& *': { scrollbarWidth: 'thin', scrollbarColor: 'var(--chakra-colors-rinne-line-strong) transparent' },
        '& *::-webkit-scrollbar': { width: '6px', height: '6px' },
        '& *::-webkit-scrollbar-thumb': { background: 'rinne.lineStrong', borderRadius: 'rinne.pill' },
        '& *::-webkit-scrollbar-track': { background: 'transparent' },
      }}>
      <Box as="nav" aria-label={t('settings.window.navigation')} data-settings-navigation="true"
        width="180px" flexShrink={0} px="4" py="7" border="none" overflowY="auto">
        <Text id="settings-window-title" fontSize="22px" mb="6" px="3">{t('settings.window.title')}</Text>
        <Flex direction="column" gap="2">
          {sections.map((section) => (
            <Button key={section} type="button" onClick={() => { setActivePage(section); scrollSettingsToTop(); }}
              disabled={firstRun && section !== 'models'} title={firstRun && section !== 'models' ? t('firstRun.locked') : undefined}
              data-settings-category={section} aria-current={category === section ? 'page' : undefined}
              width="100%" justifyContent="flex-start" height={wrapNavigationLabels ? 'auto' : '44px'} minH="44px"
              whiteSpace={wrapNavigationLabels ? 'normal' : undefined}
              textAlign={wrapNavigationLabels ? 'left' : undefined}
              px="4"
              border="none"
              borderRadius="rinne.pill"
              bg={category === section ? 'rinne.blush' : 'transparent'}
              color={category === section ? 'rinne.accent' : 'rinne.muted'} fontSize="15px" fontWeight="normal"
              _hover={{ bg: category === section ? 'rinne.blush' : 'rinne.panel' }}>
              {t(`settings.window.tabs.${section}`)}
            </Button>
          ))}
        </Flex>
      </Box>
      <Flex flex="1" minW="0" direction="column" position="relative">
        <Button type="button" aria-label={t('settings.window.close')} onClick={cancel}
          disabled={busy || firstRun} title={firstRun ? t('firstRun.locked') : undefined} position="absolute" right="6" top="5" zIndex={1} w="40px" h="40px" minW="40px" p="0"
          borderRadius="rinne.pill" bg="transparent" color="rinne.accent" border="none" _hover={{ bg: 'rinne.blush' }}>
          <FiX size={20} />
        </Button>
        <Box flex="1" minH="0" overflowY="auto" px={{ base: '5', xl: '8' }} pt="7" pb="5" data-settings-scroll="true">
          {statusBanner}
          {firstRun ? <Box minW="0" css={{ containerType: 'inline-size', containerName: 'rinne-settings-pages' }}>{firstRunContent}</Box> : <SettingsPages activePage={activePage} onNavigate={setActivePage} onSave={registerSave} onCancel={registerCancel}
            licenseText={licenseText}
            replyLanguageControl={replyLanguageControl}
            renderModels={renderModels} renderCompanion={renderCompanion} renderMemory={renderMemory} renderLibrary={renderLibrary}
            rendererMode={rendererMode} />}
        </Box>
        <Flex justify="flex-end" gap="3" px="8" py="5" flexShrink={0} bg="rinne.bg">
          <Button type="button" disabled={busy || firstRun} title={firstRun ? t('firstRun.locked') : undefined} onClick={cancel} data-settings-cancel="true" h="44px" px="7" border="none"
            borderRadius="rinne.control" bg="rinne.surface" color="rinne.accent" _hover={{ bg: 'rinne.blush' }}>{t('common.cancel')}</Button>
          <Button type="button" disabled={busy || saveDisabled} onClick={save} data-settings-save="true" h="44px" px="7" border="none"
            borderRadius="rinne.control" bg="rinne.accent" color="rinne.surface" _hover={{ bg: 'rinne.accentHover' }}>{t('common.save')}</Button>
        </Flex>
      </Flex>
    </Box>
  );
}
