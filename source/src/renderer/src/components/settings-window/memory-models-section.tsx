import { useId, useState, type ReactNode } from 'react';
import { Box, Button, Flex, Input, Text } from '@chakra-ui/react';
import { useTranslation } from 'react-i18next';
import { useSettingsApi } from '@/context/settings-api-context';
import {
  MEMORY_JOBS, memoryOfficial, memoryModelSummary, type MemoryJob, type MemoryModelState, type MemoryTarget,
} from '@/utils/settings-api-state';
import { SettingsCard } from './settings-fields';
import { scrollToWhenShown } from './settings-window-state';
import type { SettingsPage } from './settings-pages';

const textValue = (value: unknown): string => (typeof value === 'string' ? value : '');
const memoryTestKeys: Record<string, string> = {
  testing: 'settings.models.testResults.testing', ok: 'settings.models.testResults.ok',
  invalid_key: 'settings.models.testResults.invalid_key', unreachable: 'settings.models.testResults.unreachable',
  timeout: 'settings.models.testResults.timeout', error: 'settings.models.testResults.error',
  model_missing: 'settings.models.testResults.model_missing',
};

const inputStyle = {
  h: '40px', fontFamily: 'inherit', fontSize: '14px', bg: 'rinne.panel', color: 'rinne.ink',
  borderColor: 'rinne.line', borderRadius: 'rinne.control',
  _placeholder: { color: 'rinne.muted' }, _focusVisible: { outlineColor: 'rinne.accent' },
} as const;
const rowButton = {
  fontFamily: 'inherit', h: '36px', px: '14px', border: '0', borderRadius: 'rinne.control', fontSize: '13px',
  bg: 'rinne.panel', color: 'rinne.accent', _hover: { bg: 'rinne.blush' },
} as const;

/** The status sentence for one job, from what is saved now. */
export function memoryStatusText(t: (key: string, options?: any) => string, job: MemoryJob, state: MemoryModelState) {
  const name = t(`settings.models.memoryModels.jobs.${job}`);
  if (state.source === 'off') return t('settings.models.memoryModels.status.off', { name });
  if (state.source === 'nokey') return t('settings.models.memoryModels.status.noKey', { name });
  if (state.source === 'deepseek') return t('settings.models.memoryModels.status.defaultDeepseek');
  return state.model
    ? t('settings.models.memoryModels.status.using', { name, model: state.model })
    : t('settings.models.memoryModels.status.usingOriginal', { name });
}

function Field({ job, field, label, help, children }: {
  job: MemoryJob; field: string; label: string; help?: string; children: (ids: { describedBy?: string }) => ReactNode;
}) {
  const helpId = useId();
  return (
    <Flex align={{ base: 'stretch', md: 'center' }} direction={{ base: 'column', md: 'row' }} gap="6px 16px" py="8px" minW="0"
      data-memory-field-row={`${job}_${field}`}>
      <Box flex="1" minW="0">
        <Text fontSize="14px" color="rinne.ink">{label}</Text>
        {help && <Text id={helpId} fontSize="12px" lineHeight="1.6" color="rinne.muted" mt="2px">{help}</Text>}
      </Box>
      <Box w={{ base: '100%', md: '50%' }} maxW={{ md: '320px' }} flexShrink={0}>{children({ describedBy: help ? helpId : undefined })}</Box>
    </Flex>
  );
}

function MemoryModelRow({ job, disabled, first }: { job: MemoryJob; disabled: boolean; first: boolean }) {
  const { t } = useTranslation();
  const { snapshot, draft, value, setField, testResults, testKey } = useSettingsApi();
  const target = `memory_${job}` as MemoryTarget;
  const name = t(`settings.models.memoryModels.jobs.${job}`);
  const state = snapshot?.memory_models?.[job];
  const baseUrl = textValue(value(`${target}_base_url`));
  const model = textValue(value(`${target}_model`));
  const keyDraft = draft[`${target}_key`];
  const keySummary = snapshot?.keys?.[target];
  const summary = memoryModelSummary(snapshot, job);
  const savedFilled = Boolean(textValue(snapshot?.values[`${target}_base_url`]) || textValue(snapshot?.values[`${target}_model`]) || keySummary?.filled);
  const [open, setOpen] = useState(savedFilled);
  const changed = ['base_url', 'key', 'model'].some((field) => Object.prototype.hasOwnProperty.call(draft, `${target}_${field}`));
  const official = memoryOfficial(snapshot ?? null, job, value, draft);
  const testStatus = testResults[target];
  const keyPlaceholder = keyDraft === null ? t('settings.models.memoryModels.keyWillClear')
    : keySummary?.filled
      ? (keySummary.last4 ? t('settings.models.keyFilledLast4', { last4: keySummary.last4 }) : t('settings.models.keyFilled'))
      : t('settings.models.memoryModels.keyPlaceholder');
  const clear = () => {
    setField(`${target}_base_url`, '');
    setField(`${target}_model`, '');
    setField(`${target}_key`, keySummary?.filled ? null : '');
  };
  const label = (field: string) => t('settings.models.memoryModels.fieldLabel', { job: name, field: t(`settings.models.memoryModels.fields.${field}`) });
  return (
    <Box py="14px" borderTop={first ? undefined : '1px solid'} borderColor="rinne.line" minW="0" data-memory-model={job}>
      <Flex align="center" gap="8px" wrap="wrap">
        <Text fontSize="15px" lineHeight="1.5" color="rinne.ink">{name}</Text>
        {job === 'diary' && (
          <Text as="span" fontSize="12px" px="8px" py="1px" borderRadius="rinne.pill" bg="rinne.blush" color="rinne.accent" data-memory-important="true">
            {t('settings.models.memoryModels.important')}
          </Text>
        )}
      </Flex>
      {state && (
        <Text fontSize="13px" lineHeight="1.6" color="rinne.muted" mt="3px" data-memory-status={state.source}>
          {memoryStatusText(t, job, state)}
        </Text>
      )}
      {summary && (
        <Text fontSize="13px" lineHeight="1.6" color="rinne.muted" mt="3px" data-memory-key-summary={job}>
          {t('settings.models.keyFilledLast4', { last4: summary.last4 })}{summary.model ? ` · ${summary.model}` : ''}
        </Text>
      )}
      {official && (
        <Text fontSize="13px" lineHeight="1.6" color="rinne.accent" mt="3px" data-memory-official="true">
          {t('settings.models.memoryModels.officialWarning')}
        </Text>
      )}
      {changed && (
        <Text fontSize="12px" lineHeight="1.6" color="rinne.warn" mt="3px" data-memory-pending="true">
          {t('settings.models.memoryModels.pending')}
        </Text>
      )}
      <Button type="button" variant="plain" fontFamily="inherit" color="rinne.accent" px="0" h="32px" mt="4px" fontSize="13px"
        aria-expanded={open} onClick={() => setOpen((current) => !current)} data-memory-advanced={job}
        _hover={{ color: 'rinne.accentHover' }}>
        {t('settings.models.memoryModels.advanced')} {open ? '▾' : '▸'}
      </Button>
      {open && (
        <fieldset disabled={disabled} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
          <Field job={job} field="base_url" label={t('settings.models.memoryModels.fields.base_url')} help={t('settings.models.memoryModels.baseUrlHelp')}>
            {({ describedBy }) => (
              <Input {...inputStyle} w="100%" value={baseUrl} aria-label={label('base_url')} aria-describedby={describedBy}
                placeholder="https://…/v1" autoComplete="off" spellCheck={false} maxLength={2048}
                data-memory-input={`${job}_base_url`} onChange={(event) => setField(`${target}_base_url`, event.target.value)} />
            )}
          </Field>
          <Field job={job} field="key" label={t('settings.models.memoryModels.fields.key')} help={t('settings.models.storedKeyHelp')}>
            {({ describedBy }) => (
              <Input {...inputStyle} w="100%" type="password" value={textValue(keyDraft)} aria-label={label('key')} aria-describedby={describedBy}
                placeholder={keyPlaceholder} autoComplete="off" spellCheck={false} maxLength={512}
                data-memory-input={`${job}_key`} onChange={(event) => setField(`${target}_key`, event.target.value)} />
            )}
          </Field>
          <Field job={job} field="model" label={t('settings.models.memoryModels.fields.model')}>
            {({ describedBy }) => (
              <Input {...inputStyle} w="100%" value={model} aria-label={label('model')} aria-describedby={describedBy}
                autoComplete="off" spellCheck={false} maxLength={200}
                data-memory-input={`${job}_model`} onChange={(event) => setField(`${target}_model`, event.target.value)} />
            )}
          </Field>
          <Flex align="center" gap="10px" wrap="wrap" pt="6px">
            <Button type="button" {...rowButton} data-memory-test={job}
              disabled={disabled || !baseUrl || !model || testStatus === 'testing'} onClick={() => testKey(target)}>
              {t(testStatus === 'testing' ? 'settings.models.testResults.testing' : 'settings.models.memoryModels.test')}
            </Button>
            <Button type="button" {...rowButton} bg="transparent" color="rinne.muted" _hover={{ bg: 'rinne.panel', color: 'rinne.accent' }}
              data-memory-clear={job} disabled={disabled || !(savedFilled || baseUrl || model || changed)} onClick={clear}>
              {t('settings.models.memoryModels.clear')}
            </Button>
            {testStatus && (
              <Text role="status" aria-live="polite" fontSize="13px" color={testStatus === 'ok' ? 'rinne.ok' : 'rinne.muted'} data-memory-test-result={testStatus}>
                {t(memoryTestKeys[testStatus] || memoryTestKeys.error)}
              </Text>
            )}
          </Flex>
          {!baseUrl !== !model && (
            <Text fontSize="12px" color="rinne.muted" pt="6px" data-memory-half="true">{t('settings.models.memoryModels.bothNeeded')}</Text>
          )}
        </fieldset>
      )}
    </Box>
  );
}

/** The author's page, where the local-model reminder asks for test results. */
const AUTHOR_PAGE = 'https://space.bilibili.com/3493121836976869';

/** "记忆系统模型": its own page under 模型与密钥 → 高级 (MON-134; a page of its own since round 2). */
export function MemoryModelsSection({ disabled, onNavigate }: { disabled: boolean; onNavigate: (page: SettingsPage) => void }) {
  const { t } = useTranslation();
  const { snapshot } = useSettingsApi();
  const legacy = !snapshot?.memory_models;
  // The site's name inside the reminder is the link to it.
  const site = t('settings.models.memoryModels.localModelHintLink');
  const [beforeSite, afterSite] = t('settings.models.memoryModels.localModelHint').split(site);
  return (
    <Box as="section" aria-labelledby="settings-memory-models-title" data-memory-models="true" scrollMarginTop="12px">
      <Text as="h3" id="settings-memory-models-title" fontSize="22px" color="rinne.ink">{t('settings.models.memoryModels.title')}</Text>
      <Text mt="4px" mb="12px" fontSize="13px" color="rinne.muted">{t('settings.models.memoryModels.description')}</Text>
      <SettingsCard>
        <Text fontSize="12px" lineHeight="1.6" color="rinne.muted" pt="10px">{t('settings.models.memoryModels.restartHint')}</Text>
        <Text fontSize="12px" lineHeight="1.6" color="rinne.muted" pt="10px" data-memory-local-model-hint="true">
          {beforeSite}
          <Button type="button" variant="plain" h="auto" minW="0" px="0" py="0" verticalAlign="baseline" fontFamily="inherit" fontSize="inherit"
            fontWeight="inherit" lineHeight="inherit" color="rinne.accent" textDecoration="underline" _hover={{ color: 'rinne.accentHover' }}
            data-memory-local-model-link="true" onClick={() => window.open(AUTHOR_PAGE, '_blank')}>{site}</Button>
          {afterSite}
        </Text>
        {legacy ? (
          <Text fontSize="13px" color="rinne.muted" py="14px" data-memory-models-legacy="true">{t('settings.models.legacy')}</Text>
        ) : MEMORY_JOBS.map((job, index) => <MemoryModelRow key={job} job={job} disabled={disabled} first={index === 0} />)}
        <Box py="14px" borderTop="1px solid" borderColor="rinne.line" data-memory-model="custom_rules">
          <Text fontSize="15px" lineHeight="1.5" color="rinne.ink">{t('settings.memory.customRules.title')}</Text>
          <Text fontSize="13px" lineHeight="1.6" color="rinne.muted" mt="3px">{t('settings.memory.customRules.description')}</Text>
          <Button type="button" {...rowButton} mt="10px" data-memory-custom-rules-link="true"
            onClick={() => { onNavigate('memory'); scrollToWhenShown('[data-custom-rules]', 180); }}>
            {t('settings.models.memoryModels.customRulesOpen')}
          </Button>
        </Box>
      </SettingsCard>
    </Box>
  );
}
