import { useId, useState, type ReactNode } from 'react';
import { Box, Button, Grid, Input, Stack, Text } from '@chakra-ui/react';
import { useTranslation } from 'react-i18next';
import { useSettingsApi } from '@/context/settings-api-context';
import { geminiCheckCopy } from '@/utils/settings-api-state';
import { Switch } from '@/components/ui/switch';
import { SettingsCard, SettingsInput, SettingsRow } from './settings-fields';
import { ListenConsentPopup } from './listen-consent-popup';

const textValue = (value: unknown): string => (typeof value === 'string' ? value : '');

function CompanionSwitch({ labelKey, descriptionKey, checked, disabled, onChange, resetKey }: {
  labelKey: string; descriptionKey: string; checked: boolean; disabled: boolean;
  onChange: (checked: boolean) => void;
  /** Changes when a click was refused: a fresh switch, whose hidden box is unticked again. */
  resetKey?: number;
}) {
  const { t } = useTranslation();
  const descriptionId = useId();
  return (
    <SettingsRow labelKey={labelKey} descriptionKey={descriptionKey} descriptionId={descriptionId}>
      <Switch
        key={resetKey} checked={checked} disabled={disabled} flexShrink="0"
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

function CompanionFields({ disabled, children }: { disabled: boolean; children: ReactNode }) {
  return <fieldset disabled={disabled} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>{children}</fieldset>;
}

function GuideBox({ titleKey, stepKeys, testId }: { titleKey: string; stepKeys: string[]; testId: string }) {
  const { t } = useTranslation();
  return (
    <Box bg="rinne.panel" borderRadius="rinne.control" px="14px" py="12px" mb="14px" data-companion-guide={testId}>
      <Text fontSize="13px" fontWeight="600" color="rinne.ink" mb="6px">{t(titleKey)}</Text>
      <Stack gap="4px">
        {stepKeys.map((key) => (
          <Text key={key} fontSize="13px" lineHeight="1.65" color="rinne.muted">{t(key)}</Text>
        ))}
      </Stack>
    </Box>
  );
}

/**
 * Dedicated page for video understanding and watch-together, sharing the same
 * SettingsApiProvider as Models.
 */
export function CompanionSettingsPage({ onListenAccepted }: {
  /** 「接受并打开」 saves at once, so that the helper starts right away. */
  onListenAccepted?: () => void;
} = {}) {
  const { t, i18n } = useTranslation();
  const { snapshot, phase, draft, saving, value, setField, testResults, testKey, reload, allowListening } = useSettingsApi();
  const [asking, setAsking] = useState(false);
  const [triedWithoutGemini, setTriedWithoutGemini] = useState(false);
  const [refused, setRefused] = useState(0);
  const refuse = () => setRefused((count) => count + 1);
  const disabled = phase !== 'ready' || !snapshot || saving;
  const descriptionId = useId();

  if (phase === 'legacy') {
    return (
      <Stack gap="10px" data-companion-phase="legacy">
        <Text role="status" color="rinne.muted" fontSize="13px">{t('settings.models.legacy')}</Text>
        <Button type="button" onClick={reload} alignSelf="start" fontFamily="inherit" bg="rinne.panel" color="rinne.accent" borderRadius="rinne.control" _hover={{ bg: 'rinne.blush' }}>
          {t('settings.models.retry')}
        </Button>
      </Stack>
    );
  }
  if (phase === 'loading' && !snapshot) {
    return <Text role="status" fontSize="13px" color="rinne.muted">{t('settings.models.loading')}</Text>;
  }
  if (!snapshot) return null;

  const mediaEnabled = value('media_enabled') === true;
  const listen = value('listen_enabled');
  // The backend only offers 陪听 where it can run.
  const supportsListen = typeof listen === 'boolean' && Boolean(snapshot.listen);
  const geminiForListen = Boolean(textValue(draft.gemini_key).trim()) || snapshot.listen?.gemini_ready === true;
  const toggleListen = (next: boolean) => {
    setTriedWithoutGemini(false);
    // Turning off, or back to what is saved, needs no questions.
    if (!next || snapshot.values.listen_enabled === true) { setField('listen_enabled', next); return; }
    if (!geminiForListen) { setTriedWithoutGemini(true); refuse(); return; }
    if (snapshot.listen?.consent_needed) { setAsking(true); return; }
    setField('listen_enabled', true);
  };
  const hasGeminiKey = Boolean(textValue(draft.gemini_key).trim()) || snapshot.keys.gemini?.filled === true;
  const keySummary = snapshot.keys.gemini;
  const keyPlaceholder = keySummary?.filled
    ? (typeof keySummary.last4 === 'string' && keySummary.last4.length === 4
      ? t('settings.models.keyFilledLast4', { last4: keySummary.last4 })
      : t('settings.models.keyFilled'))
    : t('settings.models.keyPlaceholder');
  const geminiTesting = testResults.gemini === 'testing';
  const geminiResult = geminiCheckCopy(testResults.gemini);

  return (
    <Stack gap="16px" data-companion-page="true">
      <Box pr="32px">
        <Text as="h2" id="settings-page-companion" fontSize="22px" fontWeight="600" color="rinne.ink">
          {t(supportsListen ? 'settings.companion.titleWithListen' : 'settings.companion.title')}
        </Text>
        <Text mt="4px" fontSize="13px" lineHeight="1.6" color="rinne.muted">
          {t(supportsListen ? 'settings.companion.descriptionWithListen' : 'settings.companion.description')}
        </Text>
      </Box>

      <Grid
        templateColumns="minmax(0, 1fr)" gap="16px" alignItems="start"
        css={{ '@container rinne-settings-pages (min-width: 760px)': { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' } }}
      >
        <SettingsCard>
          <Box pt="14px" pb="6px">
            <Text fontSize="16px" fontWeight="600" color="rinne.ink">{t(supportsListen ? 'settings.companion.geminiCardTitleWithListen' : 'settings.companion.geminiCardTitle')}</Text>
            <Text fontSize="13px" lineHeight="1.6" color="rinne.muted" mt="4px">
              {t(supportsListen ? 'settings.companion.geminiCardHelpWithListen' : 'settings.companion.geminiCardHelp')}
            </Text>
          </Box>
          <CompanionFields disabled={disabled || geminiTesting}>
            <SettingsRow labelKey="settings.models.geminiKey" descriptionKey="settings.models.storedKeyHelp" descriptionId={descriptionId}>
              <Input
                type="password" value={textValue(draft.gemini_key)}
                onChange={(event) => { if (!disabled) setField('gemini_key', event.target.value); }}
                aria-label={t('settings.models.geminiKey')} aria-describedby={descriptionId} data-key-field="gemini"
                placeholder={keyPlaceholder} disabled={disabled || geminiTesting} autoComplete="off" spellCheck={false} maxLength={512}
                w="46%" minW="100px" maxW="260px" h="44px" fontFamily="inherit" fontSize="14px"
                bg="rinne.panel" color="rinne.ink" borderColor="rinne.line" borderRadius="rinne.control"
                _placeholder={{ color: 'rinne.muted' }} _focusVisible={{ outlineColor: 'rinne.accent' }}
              />
            </SettingsRow>
            <SettingsInput
              labelKey="settings.models.geminiUrl"
              value={textValue(value('gemini_base_url'))}
              onChange={(next) => { if (!disabled) setField('gemini_base_url', next); }}
            />
            <SettingsInput
              labelKey="settings.models.geminiModel"
              value={textValue(value('gemini_model'))}
              onChange={(next) => { if (!disabled) setField('gemini_model', next); }}
            />
            <Stack direction="row" align="center" gap="12px" pb="14px" flexWrap="wrap">
              <Button
                type="button" data-gemini-test onClick={() => testKey('gemini')}
                disabled={disabled || geminiTesting}
                fontFamily="inherit" h="40px" px="16px" border="0" borderRadius="rinne.control"
                bg="rinne.panel" color="rinne.accent" _hover={{ bg: 'rinne.blush' }}
              >
                {t(geminiTesting ? 'settings.models.testResults.testing' : 'settings.models.test')}
              </Button>
              {testResults.gemini && (
                <Text role="status" aria-live="polite" fontSize="13px" color={testResults.gemini === 'ok' ? 'rinne.ok' : 'rinne.muted'}>
                  {t(geminiResult.key, { code: geminiResult.code })}
                </Text>
              )}
            </Stack>
          </CompanionFields>
        </SettingsCard>

        <Stack gap="16px" minW="0">
          <SettingsCard>
            <CompanionSwitch
              labelKey="settings.models.media"
              descriptionKey="settings.models.mediaHelp"
              checked={mediaEnabled}
              disabled={disabled}
              onChange={(next) => setField('media_enabled', next)}
            />
            {mediaEnabled && !hasGeminiKey && (
              <Text fontSize="13px" color="rinne.warn" pb="10px" data-companion-missing-key="media">
                {t('settings.companion.missingKeyHint')}
              </Text>
            )}
            <GuideBox
              testId="watch"
              titleKey="settings.companion.watchGuideTitle"
              stepKeys={['settings.companion.watchStepUpload', 'settings.companion.watchStepTogether']}
            />
          </SettingsCard>

          {supportsListen && (
            <SettingsCard>
              <CompanionSwitch
                labelKey="settings.models.listen"
                descriptionKey="settings.models.listenHelp"
                checked={listen}
                disabled={disabled}
                onChange={toggleListen}
                resetKey={refused}
              />
              {triedWithoutGemini && !geminiForListen && (
                <Text role="alert" fontSize="13px" color="rinne.warn" pb="10px" data-listen-needs-gemini>
                  {t('settings.companion.listenNeedsGemini')}
                </Text>
              )}
              {listen && !geminiForListen && !hasGeminiKey && (
                <Text fontSize="13px" color="rinne.warn" pb="10px" data-companion-missing-key="listen">
                  {t('settings.companion.missingKeyHint')}
                </Text>
              )}
              <GuideBox
                testId="listen"
                titleKey="settings.companion.listenGuideTitle"
                stepKeys={['settings.companion.listenStepEnable', 'settings.companion.listenStepMenu', 'settings.companion.listenStepOff']}
              />
            </SettingsCard>
          )}
        </Stack>
      </Grid>
      {asking && (
        <ListenConsentPopup
          onDecline={() => { setAsking(false); refuse(); }}
          onAccept={(noPrompt) => {
            setAsking(false);
            allowListening(noPrompt, i18n.language);
            onListenAccepted?.();
          }}
        />
      )}
    </Stack>
  );
}
