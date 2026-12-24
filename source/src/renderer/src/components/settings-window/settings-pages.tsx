import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Box, Button, Flex, Grid, Stack, Text } from '@chakra-ui/react';
import { useTheme } from 'next-themes';
import { useTranslation } from 'react-i18next';
import { useBgUrl } from '@/context/bgurl-context';
import { useConfig } from '@/context/character-config-context';
import { useWebSocket } from '@/context/websocket-context';
import { useRinneOutfits } from '@/context/rinne-outfit-context';
import { outfitLabel } from '@/utils/outfit-label';
import { outfitReady, outfitVisible } from '@/utils/outfit-ready';
import { useGeneralSettings } from '@/hooks/sidebar/setting/use-general-settings';
import { useLive2dSettings } from '@/hooks/sidebar/setting/use-live2d-settings';
import { useAgentSettings } from '@/hooks/sidebar/setting/use-agent-settings';
import { useASRSettings } from '@/hooks/sidebar/setting/use-asr-settings';
import type { StageRendererMode } from '@/utils/stage-renderer-mode';
import {
  SettingsAdvancedLink, SettingsCard, SettingsInput, SettingsNumber, SettingsRow,
  SettingsSelect, SettingsSwitch,
} from './settings-fields';
import { DeveloperSettingsCard } from './developer-card';
import { LegacyImportCard } from './legacy-import-card';
import { MoveLocationCard } from './move-location-card';
import { SupportDeveloperPage } from './support-developer-page';
import { scrollSettingsToTop } from './settings-window-state';

export type SettingsPage =
  | 'general'
  | 'general-advanced'
  | 'appearance'
  | 'models'
  | 'models-chat'
  | 'models-memory'
  | 'companion'
  | 'memory'
  | 'library'
  | 'about'
  | 'about-license'
  | 'support';

export interface SettingsPagesProps {
  activePage: SettingsPage;
  onNavigate: (page: SettingsPage) => void;
  onSave: (handler: () => void) => () => void;
  onCancel: (handler: () => void) => () => void;
  licenseText?: string;
  replyLanguageControl?: ReactNode;
  rendererMode?: StageRendererMode;
  renderModels?: (page: SettingsPage, onNavigate: (page: SettingsPage) => void) => ReactNode;
  renderCompanion?: () => ReactNode;
  renderMemory?: (active: boolean, onNavigate: (page: SettingsPage) => void) => ReactNode;
  renderLibrary?: (active: boolean) => ReactNode;
}

const RINNE_REPO_URL = 'https://github.com/kaidongli30-cpu/Open-LLM-VTuber-Rinne';
const UPSTREAM_REPO_URL = 'https://github.com/Open-LLM-VTuber/Open-LLM-VTuber-Web';
const UPSTREAM_DOCS_URL = 'https://docs.llmvtuber.com';
const UPSTREAM_LICENSE_URL = 'https://github.com/Open-LLM-VTuber/Open-LLM-VTuber-Web/blob/main/LICENSE';

function Page({
  page, activePage, titleKey, descriptionKey, children, onBack, hideHeading,
}: {
  page: SettingsPage; activePage: SettingsPage; titleKey: string;
  descriptionKey: string; children: ReactNode; onBack?: () => void; hideHeading?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <Stack
      as="section" data-settings-page={page} hidden={activePage !== page}
      display={activePage === page ? 'flex' : 'none'} gap="16px" aria-labelledby={`settings-page-${page}`}
    >
      {!hideHeading && <Box pr="32px">
        {onBack && (
          <Button
            variant="plain" color="rinne.accent" onClick={onBack} fontFamily="inherit"
            fontSize="13px" p="0" h="28px" minW="0" mb="6px" _hover={{ color: 'rinne.accentHover' }}
          >
            {t('settings.window.back')}
          </Button>
        )}
        <Text as="h2" id={`settings-page-${page}`} fontFamily="inherit" fontSize="22px" fontWeight="600" color="rinne.ink">
          {t(titleKey)}
        </Text>
        <Text mt="4px" fontSize="13px" lineHeight="1.6" color="rinne.muted">{t(descriptionKey)}</Text>
      </Box>}
      {children}
    </Stack>
  );
}

function TwoColumns({ children }: { children: ReactNode }) {
  return (
    <Grid
      templateColumns="minmax(0, 1fr)" gap="16px" alignItems="start"
      css={{ '@container rinne-settings-pages (min-width: 760px)': { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' } }}
    >
      {children}
    </Grid>
  );
}

/** The running program's own version, the one the update check compares. */
function AppVersion() {
  const [version, setVersion] = useState('');
  useEffect(() => { void window.api?.getAppVersion?.().then(setVersion, () => {}); }, []);
  return <Text fontSize="15px">{version}</Text>;
}

const VALID_THEMES = new Set(['light', 'dark', 'system']);

export function SettingsPages({
  activePage, onNavigate, onSave, onCancel, licenseText = '', replyLanguageControl,
  renderModels, renderCompanion, renderMemory, renderLibrary, rendererMode = 'checking',
}: SettingsPagesProps) {
  const { t, i18n } = useTranslation();
  const bgUrlContext = useBgUrl();
  const { confName, setConfName, configFiles } = useConfig();
  const { wsUrl, setWsUrl, baseUrl, setBaseUrl } = useWebSocket();
  const themeContext = useTheme();
  const themeReady = typeof themeContext?.theme === 'string' && VALID_THEMES.has(themeContext.theme);
  const currentTheme = themeReady ? themeContext.theme : undefined;
  const [connectionOpen, setConnectionOpen] = useState(false);

  // Follow external theme changes until edited here; capture the real theme on first edit so Cancel never reverts external switches.
  const revertThemeRef = useRef<string | undefined>(undefined);
  const latestThemeRef = useRef<string | undefined>(currentTheme);
  latestThemeRef.current = currentTheme;
  const setThemeRef = useRef(themeContext?.setTheme);
  setThemeRef.current = themeContext?.setTheme;

  useEffect(() => {
    const cleanupSave = onSave(() => {
      revertThemeRef.current = undefined;
    });
    const cleanupCancel = onCancel(() => {
      if (revertThemeRef.current && revertThemeRef.current !== latestThemeRef.current) {
        setThemeRef.current?.(revertThemeRef.current);
      }
      revertThemeRef.current = undefined;
    });
    return () => { cleanupSave(); cleanupCancel(); };
  }, [onSave, onCancel]);

  // One General instance owns language, subtitle, background, connection, image and preset fields across pages.
  const general = useGeneralSettings({
    bgUrlContext, confName, setConfName, baseUrl, wsUrl,
    onWsUrlChange: setWsUrl, onBaseUrlChange: setBaseUrl, onSave, onCancel,
  });
  const agent = useAgentSettings({ onSave, onCancel });
  const live2d = useLive2dSettings();
  const asr = useASRSettings();
  const outfits = useRinneOutfits();

  // Match the original Live2D registration and the original ASR registration dependencies.
  useEffect(() => {
    const cleanupSave = onSave(live2d.handleSave);
    const cleanupCancel = onCancel(live2d.handleCancel);
    return () => { cleanupSave(); cleanupCancel(); };
  }, [onSave, onCancel]);

  useEffect(() => {
    const cleanupSave = onSave(asr.handleSave);
    const cleanupCancel = onCancel(asr.handleCancel);
    return () => { cleanupSave(); cleanupCancel(); };
  }, [onSave, onCancel, asr.handleSave, asr.handleCancel]);

  // The original General view also follows language changes made outside its own select.
  if (general.settings.language[0] !== i18n.language) {
    general.handleSettingChange('language', [i18n.language]);
  }

  const backgroundOptions = (bgUrlContext?.backgroundFiles || []).map((filename) => ({
    label: String(filename), value: `/bg/${filename}`,
  }));
  const characterOptions = configFiles.map((config) => ({ label: config.name, value: config.filename }));
  const outfitOptions = outfits.profiles.filter(outfitVisible).map((profile) => ({
    label: `${outfitLabel(t, i18n?.resolvedLanguage ?? i18n?.language, profile.profile_id, profile.menu_label)}${!outfitReady(profile) ? t('outfit.notReady') : ''}${profile.profile_id === outfits.pendingProfileId ? t('settings.appearance.queued') : ''}`,
    value: profile.profile_id,
    disabled: !outfitReady(profile),
  }));
  const themeOptions = [
    { label: t('common.themeLight'), value: 'light' },
    { label: t('common.themeDark'), value: 'dark' },
    { label: t('common.themeSystem'), value: 'system' },
  ];

  const openExternalLink = (url: string) => { window.open(url, '_blank'); };
  const navigatePage = (target: SettingsPage) => { onNavigate(target); scrollSettingsToTop(); };
  const linkStyle = {
    fontFamily: 'inherit', fontSize: '14px', color: 'rinne.accent', bg: 'rinne.panel',
    border: '0', borderRadius: 'rinne.control', minH: '44px', whiteSpace: 'normal',
    _hover: { bg: 'rinne.blush', color: 'rinne.accentHover' },
  } as const;

  return (
    <Box minW="0" fontFamily="inherit" css={{ containerType: 'inline-size', containerName: 'rinne-settings-pages' }}>
      <Page page="general" activePage={activePage} titleKey="settings.window.tabs.general" descriptionKey="settings.window.generalDescription">
        <TwoColumns>
          <SettingsCard>
            <SettingsSelect
              labelKey="settings.general.language" descriptionKey="settings.general.languageDescription"
              value={general.settings.language} onChange={(value) => general.handleSettingChange('language', value)}
              options={[{ label: t('settings.general.languageEnglish'), value: 'en' }, { label: t('settings.general.languageChinese'), value: 'zh' }, { label: t('settings.general.languageJapanese'), value: 'ja' }]}
            />
            {replyLanguageControl}
            <SettingsSelect
              labelKey="common.theme" descriptionKey="settings.general.themeDescription"
              value={currentTheme ? [currentTheme] : []}
              disabled={!themeReady}
              onChange={([next]) => {
                if (!themeReady || !currentTheme || !next || !VALID_THEMES.has(next)) return;
                if (revertThemeRef.current === undefined) revertThemeRef.current = currentTheme;
                themeContext?.setTheme?.(next);
              }}
              options={themeOptions}
            />
            <SettingsSwitch labelKey="settings.general.showSubtitle" descriptionKey="settings.general.subtitleDescription" checked={general.showSubtitle} onChange={general.setShowSubtitle} />
          </SettingsCard>
          <SettingsCard>
            <SettingsRow labelKey="settings.sound.input" descriptionKey="settings.sound.inputDescription" />
            <SettingsSwitch labelKey="settings.agent.allowProactiveSpeak" descriptionKey="settings.agent.proactiveDescription" checked={agent.settings.allowProactiveSpeak} onChange={agent.handleAllowProactiveSpeakChange} />
            {agent.settings.allowProactiveSpeak && (
              <SettingsNumber labelKey="settings.agent.idleSecondsToSpeak" descriptionKey="settings.agent.idleDescription" value={agent.settings.idleSecondsToSpeak} onChange={(value) => agent.handleIdleSecondsChange(Number(value))} min={0} step={0.1} allowMouseWheel />
            )}
            <SettingsSwitch labelKey="settings.agent.allowButtonTrigger" descriptionKey="settings.agent.buttonDescription" checked={agent.settings.allowButtonTrigger} onChange={agent.handleAllowButtonTriggerChange} />
          </SettingsCard>
        </TwoColumns>
        <SettingsAdvancedLink descriptionKey="settings.window.generalAdvancedDescription" onClick={() => navigatePage('general-advanced')} />
      </Page>

      <Page page="general-advanced" activePage={activePage} titleKey="settings.window.generalAdvanced" descriptionKey="settings.window.generalAdvancedDescription" onBack={() => navigatePage('general')}>
        <SettingsCard>
          <Box pt="14px" pb="4px">
            <Text fontSize="16px" fontWeight="600" color="rinne.ink">{t('settings.sound.advancedTitle')}</Text>
            <Text fontSize="13px" lineHeight="1.6" color="rinne.muted" mt="3px">{t('settings.sound.thresholdDescription')}</Text>
          </Box>
          <SettingsNumber labelKey="settings.asr.positiveSpeechThreshold" descriptionKey="settings.asr.positiveSpeechThresholdDesc" value={asr.localSettings.positiveSpeechThreshold} onChange={(value) => asr.handleInputChange('positiveSpeechThreshold', value)} min={1} max={100} />
          <SettingsNumber labelKey="settings.asr.negativeSpeechThreshold" descriptionKey="settings.asr.negativeSpeechThresholdDesc" value={asr.localSettings.negativeSpeechThreshold} onChange={(value) => asr.handleInputChange('negativeSpeechThreshold', value)} min={0} max={100} />
          <SettingsNumber labelKey="settings.asr.redemptionFrames" descriptionKey="settings.asr.redemptionFramesDesc" value={asr.localSettings.redemptionFrames} onChange={(value) => asr.handleInputChange('redemptionFrames', value)} min={1} max={100} />
        </SettingsCard>
        <SettingsCard>
          <Flex align="center" gap="16px" py="14px">
            <Box flex="1" minW="0">
              <Text fontSize="15px" lineHeight="1.5" color="rinne.ink">{t('settings.general.connectionAndImageTitle')}</Text>
              <Text fontSize="13px" lineHeight="1.6" color="rinne.muted" mt="3px">{t('settings.general.connectionAndImageDescription')}</Text>
            </Box>
            <Button
              type="button" variant="plain" fontFamily="inherit" color="rinne.accent" px="12px" h="36px" flexShrink={0}
              borderRadius="rinne.control" bg="rinne.panel" _hover={{ bg: 'rinne.blush', color: 'rinne.accentHover' }}
              aria-expanded={connectionOpen} data-general-connection-toggle="true"
              onClick={() => setConnectionOpen((open) => !open)}
            >
              {t(connectionOpen ? 'settings.general.collapseSection' : 'settings.general.expandSection')}
            </Button>
          </Flex>
          {connectionOpen && (
            <Box borderTop="1px solid" borderColor="rinne.line" data-general-connection-fields="true">
              <SettingsInput labelKey="settings.general.wsUrl" descriptionKey="settings.general.wsDescription" value={general.settings.wsUrl} onChange={(value) => general.handleSettingChange('wsUrl', value)} placeholderKey="settings.general.wsPlaceholder" />
              <SettingsInput labelKey="settings.general.baseUrl" descriptionKey="settings.general.baseDescription" value={general.settings.baseUrl} onChange={(value) => general.handleSettingChange('baseUrl', value)} placeholderKey="settings.general.basePlaceholder" />
              <SettingsInput
                labelKey="settings.general.imageCompressionQuality" descriptionKey="settings.general.compressionDescription"
                value={general.settings.imageCompressionQuality.toString()}
                onChange={(value) => {
                  const quality = parseFloat(value);
                  if (!Number.isNaN(quality) && quality >= 0.1 && quality <= 1.0) general.handleSettingChange('imageCompressionQuality', quality);
                  else if (value === '') general.handleSettingChange('imageCompressionQuality', general.settings.imageCompressionQuality);
                }}
              />
              <SettingsInput
                labelKey="settings.general.imageMaxWidth" descriptionKey="settings.general.maxWidthDescription"
                value={general.settings.imageMaxWidth.toString()}
                onChange={(value) => {
                  const width = parseInt(value, 10);
                  if (!Number.isNaN(width) && width >= 0) general.handleSettingChange('imageMaxWidth', width);
                  else if (value === '') general.handleSettingChange('imageMaxWidth', general.settings.imageMaxWidth);
                }}
              />
            </Box>
          )}
        </SettingsCard>
        <LegacyImportCard />
        <MoveLocationCard />
        <DeveloperSettingsCard />
      </Page>

      <Page page="appearance" activePage={activePage} titleKey="settings.window.tabs.appearance" descriptionKey="settings.appearance.description">
        <TwoColumns>
          <SettingsCard>
            <SettingsSelect
              labelKey="settings.appearance.outfit" descriptionKey={outfits.available ? 'settings.appearance.outfitDescription' : 'settings.appearance.unavailable'}
              value={outfits.currentProfileId ? [outfits.currentProfileId] : []}
              onChange={(value) => { if (value[0]) outfits.requestSwitch(value[0]); }}
              options={outfitOptions} disabled={!outfits.available || outfits.isSwitching}
              placeholder={t(outfits.isSwitching ? 'settings.appearance.switching' : 'settings.appearance.chooseOutfit')}
              onOpen={outfits.refreshCatalog}
            />
            {outfits.pendingProfileId && (
              <Text role="status" fontSize="13px" color="rinne.muted" pb="12px">{t('settings.appearance.pendingDescription')}</Text>
            )}
            <SettingsSelect labelKey="settings.general.characterPreset" descriptionKey="settings.appearance.characterDescription" value={general.settings.selectedCharacterPreset} onChange={general.handleCharacterPresetChange} options={characterOptions} placeholder={confName || t('settings.general.characterPreset')} />
          </SettingsCard>
          <SettingsCard>
            {!general.settings.useCameraBackground && (
              <>
                <SettingsSelect labelKey="settings.general.backgroundImage" descriptionKey="settings.general.backgroundDescription" value={general.settings.selectedBgUrl} onChange={(value) => general.handleSettingChange('selectedBgUrl', value)} options={backgroundOptions} />
                <SettingsInput labelKey="settings.general.customBgUrl" descriptionKey="settings.general.customBackgroundDescription" value={general.settings.customBgUrl} onChange={(value) => general.handleSettingChange('customBgUrl', value)} placeholderKey="settings.general.customBgUrlPlaceholder" />
              </>
            )}
            <SettingsSwitch labelKey="settings.general.useCameraBackground" descriptionKey="settings.general.cameraDescription" checked={general.settings.useCameraBackground} onChange={general.handleCameraToggle} />
            {rendererMode === 'live2d' && <SettingsSwitch labelKey="settings.live2d.pointerInteractive" descriptionKey="settings.appearance.pointerDescription" checked={live2d.modelInfo.pointerInteractive ?? false} onChange={(checked) => live2d.handleInputChange('pointerInteractive', checked)} />}
            <SettingsSwitch labelKey="settings.live2d.scrollToResize" descriptionKey="settings.appearance.scrollDescription" checked={live2d.modelInfo.scrollToResize ?? true} onChange={(checked) => live2d.handleInputChange('scrollToResize', checked)} />
          </SettingsCard>
        </TwoColumns>
      </Page>

      <Page page="models" activePage={activePage.startsWith('models') ? 'models' : activePage} titleKey="settings.tabs.models" descriptionKey="settings.models.connectionDescription" hideHeading={!!renderModels}>
        {renderModels ? renderModels(activePage, onNavigate) : <SettingsCard><SettingsRow labelKey="settings.models.connectionTitle" descriptionKey="settings.models.connectionHelp" /></SettingsCard>}
      </Page>

      <Page page="companion" activePage={activePage} titleKey="settings.companion.title" descriptionKey="settings.companion.description" hideHeading={!!renderCompanion}>
        {renderCompanion ? renderCompanion() : <SettingsCard><SettingsRow labelKey="settings.models.connectionTitle" descriptionKey="settings.models.connectionHelp" /></SettingsCard>}
      </Page>

      <Page page="memory" activePage={activePage} titleKey="settings.tabs.memory" descriptionKey="settings.memory.description">
        {renderMemory ? renderMemory(activePage === 'memory', onNavigate) : <SettingsCard><SettingsRow labelKey="settings.files.unavailable" /></SettingsCard>}
      </Page>

      <Page page="library" activePage={activePage} titleKey="settings.tabs.library" descriptionKey="settings.library.description">
        {renderLibrary ? renderLibrary(activePage === 'library') : <SettingsCard><SettingsRow labelKey="settings.files.unavailable" /></SettingsCard>}
      </Page>

      <Page page="about" activePage={activePage === 'about-license' || activePage === 'support' ? 'about' : activePage}
        titleKey={activePage === 'about-license' ? 'settings.about.fontLicenseTitle' : 'settings.window.tabs.about'}
        descriptionKey={activePage === 'about-license' ? 'settings.about.fontDescription' : 'settings.about.title'}
        onBack={activePage === 'about-license' ? () => navigatePage('about') : undefined}>
        {activePage === 'about-license' ? <Box as="pre" data-font-license="true" bg="rinne.surface" borderRadius="rinne.card" p="6"
          fontFamily="inherit" fontSize="13px" whiteSpace="pre-wrap" overflowWrap="anywhere">{licenseText}</Box> : (
          <>
            <SettingsCard>
              <SettingsRow labelKey="settings.about.version" descriptionKey="settings.about.versionDescription"><AppVersion /></SettingsRow>
              <SettingsRow labelKey="settings.about.rinneLinks" descriptionKey="settings.about.rinneLinksDescription">
                <Button {...linkStyle} onClick={() => openExternalLink(RINNE_REPO_URL)}>{t('settings.about.rinneGithub')}</Button>
              </SettingsRow>
              <SettingsRow labelKey="settings.about.projectLinks" descriptionKey="settings.about.linksDescription">
                <Stack direction="row" flexWrap="wrap" justify="flex-end" maxW="55%" gap="8px">
                  <Button {...linkStyle} onClick={() => openExternalLink(UPSTREAM_REPO_URL)}>{t('settings.about.upstreamGithub')}</Button>
                  <Button {...linkStyle} onClick={() => openExternalLink(UPSTREAM_DOCS_URL)}>{t('settings.about.upstreamDocumentation')}</Button>
                </Stack>
              </SettingsRow>
              <SettingsRow labelKey="settings.about.licenseTitle" descriptionKey="settings.about.licenseDescription">
                <Button {...linkStyle} onClick={() => openExternalLink(UPSTREAM_LICENSE_URL)}>{t('settings.about.viewLicense')}</Button>
              </SettingsRow>
              <SettingsRow labelKey="settings.about.font" descriptionKey="settings.about.fontDescription">
                <Button {...linkStyle} onClick={() => navigatePage('about-license')}>{t('settings.about.fontLicense')}</Button>
              </SettingsRow>
              <SettingsRow labelKey="settings.about.copyright"><Text fontSize="13px" color="rinne.muted">{t('settings.about.copyrightNotice', { year: new Date().getFullYear() })}</Text></SettingsRow>
            </SettingsCard>
            <SupportDeveloperPage />
          </>
        )}
      </Page>
    </Box>
  );
}
