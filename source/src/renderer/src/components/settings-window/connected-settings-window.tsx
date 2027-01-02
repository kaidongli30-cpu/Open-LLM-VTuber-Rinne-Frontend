import { Box } from '@chakra-ui/react';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import licenseText from 'lxgw-wenkai-screen-webfont/OFL.txt?raw';
import { UI_LANGUAGE_LABEL_KEYS, UI_LANGUAGES } from '../../../../shared/ui-language';
import { SettingsApiProvider, useSettingsApi } from '@/context/settings-api-context';
import { ClientFilesScope, useSettingsFiles } from '@/context/client-files-context';
import { toaster } from '@/components/ui/toaster';
import { RestartBannerButton, useRestartAction } from '@/components/canvas/restart-button';
import { getRestartState, noteRestartNeeded } from '@/utils/rinne-restart';
import { SettingsWindow, type SettingsSave } from './settings-window';
import type { SettingsPage } from './settings-pages';
import { SettingsSelect } from './settings-fields';
import { ModelsSettingsPage } from './models-settings-page';
import { CompanionSettingsPage } from './companion-settings-page';
import { MemorySettingsPage } from './memory-settings-page';
import { LibrarySettingsPage } from './library-settings-page';

const fieldLabelKeys: Record<string, string> = {
  deepseek_key: 'settings.models.deepseekKey', relay_key: 'settings.models.relayKey',
  gemini_key: 'settings.models.geminiKey', google_key: 'settings.models.googleKey',
  google_model: 'settings.models.googleModel', google_effort: 'settings.models.googleEffort', llm_provider: 'settings.models.chatModel',
  route: 'settings.models.chatModel', search_enabled: 'settings.models.search',
  cny_line: 'settings.models.cnyLine', usd_line: 'settings.models.usdLine',
  relay_base_url: 'settings.models.relayUrl', relay_model: 'settings.models.relayModel',
  anthropic_model: 'settings.models.anthropicModel', anthropic_thinking: 'settings.models.thinking',
  anthropic_effort: 'settings.models.anthropicEffort', openai_model: 'settings.models.openaiModel',
  openai_effort: 'settings.models.openaiEffort', media_enabled: 'settings.models.media',
  reply_language: 'settings.general.replyLanguage',
  listen_enabled: 'settings.models.listen',
  own_calendar_enabled: 'settings.memory.calendar',
  gemini_base_url: 'settings.models.geminiUrl', gemini_model: 'settings.models.geminiModel',
};

/** Asks the window to open on one page, optionally on one memory day. */
export interface SettingsOpenRequest { page: SettingsPage; day?: string; nonce: number }

function ConnectedBody({ onClose, request }: { onClose: () => void; request?: SettingsOpenRequest | null }) {
  const api = useSettingsApi();
  const files = useSettingsFiles<SettingsPage>(request);
  const { t } = useTranslation();
  const saveHandle = useRef<SettingsSave | null>(null);
  const startRestart = useRestartAction();
  // The status row's 「重启凛祢」 follows what the backend says (MON-135).
  const pendingRestart = api.snapshot?.pending_restart;
  useEffect(() => { void noteRestartNeeded(pendingRestart); }, [pendingRestart]);
  const busy = api.saving || files.store.saving;
  const saveDisabled = Object.values(api.testResults).includes('testing');
  const errorKey = api.error?.code === 'write_failed' && api.error.field === 'route' ? 'route_result_unknown' : api.error?.code;
  const fieldLabelKey = api.error?.field ? fieldLabelKeys[api.error.field] : undefined;
  // A memory model field reads as "日记 · 模型名称" (MON-134).
  const memoryField = typeof api.error?.field === 'string' ? /^memory_(diary|layer2|events)_(base_url|key|model)$/.exec(api.error.field) : null;
  const memoryJob = memoryField ? t(`settings.models.memoryModels.jobs.${memoryField[1]}`) : '';
  const fieldLabel = typeof fieldLabelKey === 'string' ? t(fieldLabelKey)
    : memoryField ? t('settings.models.memoryModels.fieldLabel', { job: memoryJob, field: t(`settings.models.memoryModels.fields.${memoryField[2]}`) }) : undefined;
  const errorText = !api.error ? '' : api.error.code === 'invalid_value' && fieldLabel
    ? t('settings.models.errors.invalid_value_field', { field: fieldLabel })
    : api.error.code === 'memory_incomplete' && memoryField
      ? t('settings.models.errors.memory_incomplete_field', { job: memoryJob })
      : t(`settings.models.errors.${errorKey}`);
  const banner = api.error ? <Box role="alert" data-settings-error={api.error.code} bg="rinne.warnBg" color="rinne.warn" borderRadius="rinne.control" p="4" mb="4" mr="48px">
    {errorText}
  </Box> : api.snapshot?.pending_restart ? <Box role="status" data-pending-restart="true" display="flex" alignItems="center" gap="4" bg="rinne.warnBg" color="rinne.warn" borderRadius="rinne.control" p="4" mb="4" mr="48px">
    <Box flex="1" minW="0">{t('settings.models.pendingRestart')}</Box>
    {/* Saves what is open first, like 保存, then restarts (MON-135). */}
    <RestartBannerButton disabled={busy || saveDisabled} onClick={() => saveHandle.current?.(startRestart)} />
  </Box> : null;
  const problem = files.store.saveProblem;
  const filesBanner = problem ? <Box role="alert" data-files-save-problem={`${problem.section}-${problem.stage}`} bg="rinne.warnBg" color="rinne.warn" borderRadius="rinne.control" p="4" mb="4" mr="48px">
    {t(problem.stage === 'check' ? 'settings.files.saveChecked' : 'settings.files.saveFailed', { page: t(`settings.window.tabs.${problem.section}`) })}
  </Box> : null;
  const replyLanguage = api.snapshot?.values.reply_language;
  const replyLanguageControl = typeof replyLanguage === 'string' && (
    <SettingsSelect
      labelKey="settings.general.replyLanguage"
      descriptionKey="settings.general.replyLanguageDescription"
      value={[String(api.value('reply_language') ?? replyLanguage)]}
      onChange={([language]) => api.setField('reply_language', language)}
      disabled={api.phase !== 'ready' || busy}
      options={UI_LANGUAGES.map((value) => ({ label: t(UI_LANGUAGE_LABEL_KEYS[value]), value }))}
    />
  );
  return <SettingsWindow
    replyLanguageControl={replyLanguageControl}
    onClose={onClose} busy={busy} saveDisabled={saveDisabled} rendererMode={api.rendererMode} saveHandle={saveHandle}
    statusBanner={filesBanner ? <>{filesBanner}{banner}</> : banner} licenseText={licenseText} request={files.jump}
    beforeSave={async (options) => {
      // Memory and library changes are checked first, so a refusal writes nothing.
      if (!(await files.store.verify())) { if (files.store.saveProblem) files.showProblem(files.store.saveProblem.section); return false; }
      const replyLanguageChanged = typeof replyLanguage === 'string' && api.value('reply_language') !== replyLanguage;
      const result = await api.save();
      if (!result.ok) return false;
      await noteRestartNeeded(result.restart_needed);
      if (result.listen_started === false) toaster.create({ title: t('settings.companion.listenStartFailed'), type: 'warning', duration: 15000 });
      // From 「重启凛祢」 the restart follows at once, so no reminder (MON-135).
      if (result.restart_needed && !options?.restart) {
        toaster.create({
          title: t(result.listen_started ? 'settings.companion.listenTurnedOn'
            : replyLanguageChanged ? 'settings.general.replyLanguageSaved' : 'settings.models.savedRestart'), type: 'info', duration: 8000,
          ...(getRestartState().available
            ? { action: { label: t('restart.button'), onClick: startRestart }, meta: { petClickable: true } } : {}),
        });
      }
      if (!(await files.store.apply())) { if (files.store.saveProblem) files.showProblem(files.store.saveProblem.section); return false; }
      return true;
    }}
    renderModels={(page, onNavigate) => <ModelsSettingsPage page={page} onNavigate={onNavigate} />}
    renderCompanion={() => <CompanionSettingsPage onListenAccepted={() => saveHandle.current?.()} />}
    renderMemory={(active, onNavigate) => <ClientFilesScope files={files}><MemorySettingsPage active={active} onNavigate={onNavigate} /></ClientFilesScope>}
    renderLibrary={(active) => <ClientFilesScope files={files}><LibrarySettingsPage active={active} /></ClientFilesScope>} />;
}
export function ConnectedSettingsWindow({ onClose, request }: { onClose: () => void; request?: SettingsOpenRequest | null }) {
  return <SettingsApiProvider><ConnectedBody onClose={onClose} request={request} /></SettingsApiProvider>;
}
