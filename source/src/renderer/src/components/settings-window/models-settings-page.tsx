import { useId, useState, type ReactNode } from 'react';
import { Box, Button, Flex, Grid, Input, Stack, Text } from '@chakra-ui/react';
import { useTranslation } from 'react-i18next';
import { useSettingsApi } from '@/context/settings-api-context';
import { officialRouteOptions, relayReadiness } from '@/utils/settings-api-state';
import { Switch } from '@/components/ui/switch';
import {
  SettingsCard, SettingsInput, SettingsNumber, SettingsRow, SettingsSelect,
} from './settings-fields';
import { MemoryModelsSection } from './memory-models-section';
import { scrollSettingsToTop } from './settings-window-state';

export interface ModelsSettingsPageProps {
  page: string;
  onNavigate: (page: any) => void;
  firstRun?: boolean;
  controlsLocked?: boolean;
  preparation?: ReactNode;
}

const textValue = (value: unknown): string => (typeof value === 'string' ? value : '');
const numberValue = (value: unknown): string | number => (typeof value === 'number' ? value : textValue(value));
const testStatusKeys: Record<string, string> = {
  testing: 'settings.models.testResults.testing', ok: 'settings.models.testResults.ok',
  invalid_key: 'settings.models.testResults.invalid_key', unreachable: 'settings.models.testResults.unreachable',
  timeout: 'settings.models.testResults.timeout', error: 'settings.models.testResults.error',
  model_missing: 'settings.models.testResults.model_missing',
};

type KeyName = 'deepseek' | 'relay' | 'google';

function ModelSwitch({ labelKey, descriptionKey, checked, disabled, onChange }: {
  labelKey: string; descriptionKey: string; checked: boolean; disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  const { t } = useTranslation();
  const descriptionId = useId();
  return (
    <SettingsRow labelKey={labelKey} descriptionKey={descriptionKey} descriptionId={descriptionId}>
      <Switch
        checked={checked} disabled={disabled} flexShrink="0"
        onCheckedChange={({ checked: next }) => { if (!disabled) onChange(next); }}
        inputProps={{ 'aria-label': t(labelKey), 'aria-describedby': descriptionId }}
        css={{
          '--switch-width': '52px', '--switch-height': '32px',
          '& [data-part="control"]': {
            width: '52px', height: '32px', padding: '4px', borderRadius: 'rinne.pill',
            background: 'rinne.lineStrong', border: '0',
            '&[data-state="checked"]': { background: 'rinne.accent' },
            '&[data-disabled]': { opacity: 0.5, cursor: 'not-allowed' },
          },
          '& [data-part="thumb"]': {
            width: '24px', height: '24px', background: 'rinne.surface', boxShadow: 'none',
            scale: '1', translate: '0 0',
            '&[data-state="checked"]': { translate: '20px 0' },
          },
        }}
      />
    </SettingsRow>
  );
}

function KeyField({ name, draftValue, summary, disabled, onChange, testStatus, onTest, testDisabled, firstRun }: {
  name: KeyName; draftValue: unknown;
  summary?: { filled: boolean; last4?: string }; disabled: boolean;
  onChange: (value: string) => void; testStatus?: string; onTest?: () => void; testDisabled?: boolean;
  firstRun?: boolean;
}) {
  const { t } = useTranslation();
  const descriptionId = useId();
  const placeholder = summary?.filled
    ? (typeof summary.last4 === 'string' && summary.last4.length === 4
      ? t('settings.models.keyFilledLast4', { last4: summary.last4 }) : t('settings.models.keyFilled'))
    : t('settings.models.keyPlaceholder');
  return (
    <Box>
      <SettingsRow labelKey={`settings.models.${name}Key`} descriptionKey={name === 'deepseek' ? 'settings.models.keyHelp' : 'settings.models.storedKeyHelp'} descriptionId={descriptionId}>
        <Input
          type="password" value={textValue(draftValue)} onChange={(event) => onChange(event.target.value)}
          aria-label={t(`settings.models.${name}Key`)} aria-describedby={descriptionId} data-key-field={name}
          placeholder={placeholder} disabled={disabled} autoComplete="off" spellCheck={false} maxLength={512}
          w="46%" minW="100px" maxW="260px" h="44px" fontFamily="inherit" fontSize="14px"
          bg="rinne.panel" color="rinne.ink" borderColor="rinne.line" borderRadius="rinne.control"
          _placeholder={{ color: 'rinne.muted' }} _focusVisible={{ outlineColor: 'rinne.accent' }}
        />
      </SettingsRow>
      {onTest && (
        <Stack direction="row" align="center" gap="12px" pb="14px" flexWrap="wrap">
          <Button
            type="button" onClick={onTest} disabled={disabled || testDisabled || testStatus === 'testing'}
            fontFamily="inherit" h="40px" px="16px" border="0" borderRadius="rinne.control"
            bg="rinne.panel" color="rinne.accent" _hover={{ bg: 'rinne.blush' }}
          >{t(testStatus === 'testing' ? 'settings.models.testResults.testing' : 'settings.models.test')}</Button>
          {testStatus && (
            <Text role="status" aria-live="polite" fontSize="13px" color={testStatus === 'ok' ? 'rinne.ok' : 'rinne.muted'}>
              {t(firstRun && ['unreachable', 'timeout'].includes(testStatus) ? 'firstRun.keyTestDeferred' : testStatusKeys[testStatus] || testStatusKeys.error)}
            </Text>
          )}
        </Stack>
      )}
    </Box>
  );
}

function ModelColumns({ children }: { children: ReactNode }) {
  return (
    <Grid
      templateColumns="minmax(0, 1fr)" gap="16px" alignItems="start"
      css={{ '@container rinne-settings-pages (min-width: 760px)': { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' } }}
    >{children}</Grid>
  );
}

function ModelFields({ disabled, children }: { disabled: boolean; children: ReactNode }) {
  return <fieldset disabled={disabled} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>{children}</fieldset>;
}

function ModelPageLink({ titleKey, description, onClick, disabled = false }: {
  titleKey: string; description: string; onClick: () => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <Button
      type="button" onClick={onClick} disabled={disabled} title={disabled ? t('firstRun.locked') : undefined} w="full" h="auto" minH="76px" px="20px" py="14px"
      bg="rinne.surface" color="rinne.ink" border="0" borderRadius="rinne.card"
      fontFamily="inherit" whiteSpace="normal" textAlign="left" justifyContent="space-between"
      _hover={{ bg: 'rinne.panel' }}
    >
      <Box minW="0"><Text fontSize="15px">{t(titleKey)}</Text><Text fontSize="13px" color="rinne.muted" mt="3px" fontWeight="normal" overflowWrap="anywhere">{description}</Text></Box>
      <Text aria-hidden="true" fontSize="22px" color="rinne.accent">›</Text>
    </Button>
  );
}

/** Render inside the existing models Page; saving and global banners belong to its parent. */
export function ModelsSettingsPage({ page, onNavigate, firstRun = false, controlsLocked = false, preparation }: ModelsSettingsPageProps) {
  const { t } = useTranslation();
  const api = useSettingsApi();
  const { snapshot, phase, draft, saving, value, setField, testResults, testKey, reload } = api;
  const disabled = phase !== 'ready' || !snapshot || saving || controlsLocked;
  const official = snapshot?.official_route_enabled === true;
  const provider = textValue(value('llm_provider'));
  const route = textValue(value('route'));
  const hasKey = (name: KeyName) => Boolean(textValue(draft[`${name}_key`]).trim()) || snapshot?.keys?.[name]?.filled === true;
  const relayUrl = textValue(value('relay_base_url'));
  const relayModel = textValue(value('relay_model'));
  const { host: relayHost, urlValid: relayUrlValid, ready: relayReady } = relayReadiness(value, hasKey('relay'));
  // Follow loaded snapshot once ready until the user explicitly toggles the relay card.
  const [relayOverride, setRelayOverride] = useState<boolean | null>(null);
  const relayDefaultOpen = Boolean(snapshot)
    && ((official ? route === 'apinebula' : provider === 'openai_compatible_llm') || Boolean(relayUrl || relayModel));
  const relayExpanded = relayOverride ?? relayDefaultOpen;
  const routeNames: Record<string, string> = {
    anthropic: t('settings.models.providers.anthropic'), openai: t('settings.models.providers.openai'),
    google: t('settings.models.providers.google'),
    apinebula: t('settings.models.providers.relay'),
    deepseek_llm: t('settings.models.providers.deepseek'),
    openai_compatible_llm: t('settings.models.providers.relay'),
  };
  const chat = official ? route : provider;
  const chatName = routeNames[chat] || (chat ? t('settings.models.otherProvider', { name: chat }) : t('settings.models.notConfigured'));
  const description = !official && provider === 'deepseek_llm'
    ? t('settings.models.deepseekDescription') : t('settings.models.otherDescription', { name: chatName });
  const routeOptions = official
    ? officialRouteOptions(snapshot, value, hasKey('relay'), route, hasKey('google')).map((item) => ({ value: item.value, label: t(item.labelKey), disabled: false })) : [
      { value: 'deepseek_llm', label: routeNames.deepseek_llm, disabled: !hasKey('deepseek') },
      { value: 'openai_compatible_llm', label: routeNames.openai_compatible_llm, disabled: !relayReady },
      ...(!['', 'deepseek_llm', 'openai_compatible_llm'].includes(provider)
        ? [{ value: provider, label: t('settings.models.otherProvider', { name: provider }), disabled: true }] : []),
    ];
  const keyField = (name: KeyName) => (
    <KeyField
      name={name} draftValue={draft[`${name}_key`]} summary={snapshot?.keys?.[name]} disabled={disabled} firstRun={firstRun}
      onChange={(next) => { if (!disabled) setField(`${name}_key`, next); }}
      testStatus={testResults[name]} onTest={() => testKey(name)}
      testDisabled={!hasKey(name) || (name === 'relay' && !relayUrlValid)}
    />
  );
  const back = (target: string) => (
    <Button
      type="button" variant="plain" color="rinne.accent" onClick={() => { onNavigate(target); scrollSettingsToTop(); }}
      fontFamily="inherit" fontSize="13px" p="0" h="28px" minW="0" alignSelf="start"
      _hover={{ color: 'rinne.accentHover' }}
    >{t('settings.window.back')}</Button>
  );
  const openPage = (target: string) => { onNavigate(target); scrollSettingsToTop(); };
  const officialCard = (name: 'anthropic' | 'openai') => {
    const models = snapshot?.models?.[name] || [];
    const currentModel = textValue(value(`${name}_model`));
    const profile = models.find((model) => model.id === currentModel);
    const efforts = profile?.efforts || [];
    const effort = textValue(value(`${name}_effort`));
    return (
      <SettingsCard>
        <SettingsRow labelKey={`settings.models.providers.${name}`} descriptionKey="settings.models.officialKeyHelp">
          <Text fontSize="13px" color="rinne.muted">{t(snapshot?.keys?.[name]?.filled ? 'settings.models.keyFilled' : 'settings.models.keyMissing')}</Text>
        </SettingsRow>
        <SettingsSelect
          labelKey={`settings.models.${name}Model`} value={models.some((model) => model.id === currentModel) ? [currentModel] : []}
          options={models.map((model) => ({ label: model.id, value: model.id }))}
          disabled={disabled || !models.length} placeholder={t('settings.models.chooseModel')}
          onChange={([next]) => {
            const selected = models.find((model) => model.id === next);
            if (disabled || !selected) return;
            setField(`${name}_model`, selected.id);
            if (effort && !selected.efforts.includes(effort)) setField(`${name}_effort`, null);
            if (name === 'anthropic' && selected.always_thinking) setField('anthropic_thinking', true);
          }}
        />
        {name === 'anthropic' && (
          <ModelSwitch
            labelKey="settings.models.thinking" descriptionKey={profile?.always_thinking ? 'settings.models.alwaysThinking' : 'settings.models.thinkingHelp'}
            checked={profile?.always_thinking === true || value('anthropic_thinking') === true}
            disabled={disabled || !profile || profile.always_thinking === true}
            onChange={(next) => setField('anthropic_thinking', next)}
          />
        )}
        <SettingsSelect
          labelKey={`settings.models.${name}Effort`} descriptionKey="settings.models.effortHelp"
          value={!effort || efforts.includes(effort) ? [effort || '__default__'] : []}
          disabled={disabled || !profile} placeholder={t('settings.models.chooseEffort')}
          options={[{ label: t('settings.models.defaultEffort'), value: '__default__' }, ...efforts.map((item) => ({ label: t(`settings.models.efforts.${item}`, { defaultValue: item }), value: item }))]}
          onChange={([next]) => { if (!disabled && profile && (next === '__default__' || efforts.includes(next))) setField(`${name}_effort`, next === '__default__' ? null : next); }}
        />
      </SettingsCard>
    );
  };

  // '*' is the backend's entry for a model name it does not know.
  const googleModels = snapshot?.models?.google;
  const googleModel = textValue(value('google_model')).trim().replace(/^models\//, '');
  const googleEfforts = (googleModels?.find((model) => model.id === googleModel)
    || googleModels?.find((model) => model.id === '*'))?.efforts || [];
  const googleEffort = textValue(value('google_effort'));
  // Checked on leaving the field: a half-typed name must not reset the level.
  const dropUnsupportedEffort = () => {
    if (!disabled && googleModels && googleModel && googleEffort && !googleEfforts.includes(googleEffort)) setField('google_effort', null);
  };
  const googleCard = (
    <ModelFields disabled={disabled}>
      <SettingsCard>
        <SettingsRow labelKey="settings.models.providers.google" descriptionKey="settings.models.googleKeyHelp">
          <Text fontSize="13px" color="rinne.muted">{t(snapshot?.keys?.google?.filled ? 'settings.models.keyFilled' : 'settings.models.keyMissing')}</Text>
        </SettingsRow>
        <SettingsInput labelKey="settings.models.googleModel" value={textValue(value('google_model'))} onChange={(next) => { if (!disabled) setField('google_model', next); }} onBlur={dropUnsupportedEffort} />
        {googleModels && (
          <SettingsSelect
            labelKey="settings.models.googleEffort" descriptionKey="settings.models.effortHelp"
            value={!googleEffort || googleEfforts.includes(googleEffort) ? [googleEffort || '__default__'] : []}
            disabled={disabled || !googleModel} placeholder={t('settings.models.chooseEffort')}
            options={[{ label: t('settings.models.defaultEffort'), value: '__default__' }, ...googleEfforts.map((item) => ({ label: t(`settings.models.efforts.${item}`, { defaultValue: item }), value: item }))]}
            onChange={([next]) => { if (!disabled && (next === '__default__' || googleEfforts.includes(next))) setField('google_effort', next === '__default__' ? null : next); }}
          />
        )}
        {keyField('google')}
      </SettingsCard>
    </ModelFields>
  );

  if (phase === 'legacy') {
    return (
      <Stack gap="10px" data-models-phase="legacy">
        <Text role="status" color="rinne.muted" fontSize="13px">{t('settings.models.legacy')}</Text>
        <Button type="button" onClick={reload} alignSelf="start" fontFamily="inherit" bg="rinne.panel" color="rinne.accent" borderRadius="rinne.control" _hover={{ bg: 'rinne.blush' }}>{t('settings.models.retry')}</Button>
      </Stack>
    );
  }
  if (phase === 'loading' && !snapshot) return <Stack gap="16px"><Text role="status" fontSize="13px" color="rinne.muted">{t('settings.models.loading')}</Text>{firstRun && preparation}</Stack>;
  // Error details, including not_local, are shown once by ConnectedWindow.
  if (!snapshot) return null;

  // Flat 2-level hierarchy: models-chat holds chat model selection, inline expandable relay, and official routes.
  if (page === 'models-chat') {
    return (
      <Stack gap="16px" data-models-page="models-chat">
        {back('models')}
        <Box data-models-section="chat">
          <Text as="h3" fontSize="22px" color="rinne.ink">{t('settings.models.chatSection.title')}</Text>
          <Text mt="4px" fontSize="13px" color="rinne.muted">{t('settings.models.chatSection.support')}</Text>
        </Box>
        <SettingsCard>
          <SettingsSelect
            labelKey="settings.models.chatModel" descriptionKey={official ? 'settings.models.chatOfficialHelp' : 'settings.models.chatProviderHelp'}
            value={chat ? [chat] : []} options={routeOptions} disabled={disabled}
            onChange={([next]) => { if (!disabled && routeOptions.some((option) => option.value === next && !option.disabled)) setField(official ? 'route' : 'llm_provider', next); }}
          />
          {!relayReady && <Text fontSize="13px" color="rinne.muted" pb="14px">{t('settings.models.relayIncomplete')}</Text>}
        </SettingsCard>
        <SettingsCard>
          <Flex align="center" gap="16px" py="14px">
            <Box flex="1" minW="0">
              <Text fontSize="15px" lineHeight="1.5" color="rinne.ink">{t('settings.models.relayTitle')}</Text>
              <Text fontSize="13px" lineHeight="1.6" color="rinne.muted" mt="3px" overflowWrap="anywhere">
                {relayReady ? `${relayHost} · ${relayModel}` : t('settings.models.relayDescription')}
              </Text>
            </Box>
            <Button
              type="button" variant="plain" fontFamily="inherit" color="rinne.accent" px="12px" h="36px" flexShrink={0}
              borderRadius="rinne.control" bg="rinne.panel" _hover={{ bg: 'rinne.blush', color: 'rinne.accentHover' }}
              aria-expanded={relayExpanded} data-models-relay-toggle="true"
              onClick={() => setRelayOverride(!relayExpanded)}
            >
              {t(relayExpanded ? 'settings.general.collapseSection' : 'settings.general.expandSection')}
            </Button>
          </Flex>
          {relayExpanded && (
            <Box borderTop="1px solid" borderColor="rinne.line" data-models-relay-fields="true">
              <ModelFields disabled={disabled}>
                <SettingsInput labelKey="settings.models.relayUrl" descriptionKey="settings.models.relayUrlHelp" value={relayUrl} onChange={(next) => { if (!disabled) setField('relay_base_url', next); }} />
                <SettingsInput labelKey="settings.models.relayModel" value={relayModel} onChange={(next) => { if (!disabled) setField('relay_model', next); }} />
                {keyField('relay')}
              </ModelFields>
            </Box>
          )}
        </SettingsCard>
        {official ? <ModelColumns>{officialCard('anthropic')}{officialCard('openai')}{googleCard}</ModelColumns> : (
          <SettingsCard><Text fontSize="13px" color="rinne.muted" py="14px">{t('settings.models.officialDisabled')}</Text></SettingsCard>
        )}
      </Stack>
    );
  }

  if (page === 'models-memory') {
    return (
      <Stack gap="16px" data-models-page="models-memory">
        {back('models')}
        <MemoryModelsSection disabled={disabled} onNavigate={onNavigate} />
      </Stack>
    );
  }

  return (
    <Stack gap="16px" data-models-page="models">
      <Text as="h3" fontSize="22px" color="rinne.ink">{t('settings.tabs.models')}</Text>
      <Text fontSize="13px" lineHeight="1.6" color="rinne.muted">{description}</Text>
      <ModelColumns>
        <SettingsCard>
          {keyField('deepseek')}
          <Button type="button" variant="plain" fontFamily="inherit" color="rinne.accent" px="0" mb="8px" h="36px" onClick={() => window.open('https://platform.deepseek.com/api_keys', '_blank')} _hover={{ color: 'rinne.accentHover' }}>{t('settings.models.getKey')}</Button>
          <ModelSwitch labelKey="settings.models.search" descriptionKey={snapshot.use_mcpp ? 'settings.models.searchHelp' : 'settings.models.toolsDisabled'} checked={value('search_enabled') === true} disabled={disabled || firstRun || !snapshot.use_mcpp} onChange={(next) => setField('search_enabled', next)} />
        </SettingsCard>
        <ModelFields disabled={disabled || firstRun}>
          <SettingsCard>
            <SettingsNumber labelKey="settings.models.cnyLine" descriptionKey="settings.models.cnyLineHelp" placeholderKey="settings.models.noReminder" value={numberValue(value('cny_line'))} onChange={(next) => { if (!disabled && !firstRun) setField('cny_line', next); }} min={0} max={100000} step={0.1} />
            {!firstRun && official && (
              <SettingsNumber labelKey="settings.models.usdLine" descriptionKey="settings.models.usdLineHelp" placeholderKey="settings.models.noReminder" value={numberValue(value('usd_line'))} onChange={(next) => { if (!disabled) setField('usd_line', next); }} min={0} max={100000} step={0.1} />
            )}
          </SettingsCard>
        </ModelFields>
      </ModelColumns>
      <Box as="section" aria-labelledby="settings-models-advanced-title" data-models-advanced="true" pt="4px">
        <Text as="h4" id="settings-models-advanced-title" fontSize="17px" color="rinne.ink">{t('settings.models.advancedTitle')}</Text>
        {firstRun && <Text fontSize="13px" color="rinne.muted" mt="4px">{t('firstRun.locked')}</Text>}
        <Stack gap="10px" mt="10px">
          <ModelPageLink titleKey="settings.models.chatSection.title" description={t('settings.models.chatSection.support')} disabled={firstRun} onClick={() => openPage('models-chat')} />
          <ModelPageLink titleKey="settings.models.memoryModels.title" description={t('settings.models.memoryModels.description')} disabled={firstRun} onClick={() => openPage('models-memory')} />
        </Stack>
      </Box>
      {preparation}
    </Stack>
  );
}
