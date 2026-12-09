import { useEffect, useState } from 'react';
import { Button, Text } from '@chakra-ui/react';
import { useTranslation } from 'react-i18next';
import { SettingsCard, SettingsRow, SettingsSwitch } from './settings-fields';

/** Remembered on this computer only; off by default. */
export const DEVELOPER_TOOLS_STORAGE_KEY = 'rinneDeveloperTools';

function readDeveloperFlag(): boolean {
  try {
    return window.localStorage.getItem(DEVELOPER_TOOLS_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function writeDeveloperFlag(enabled: boolean): void {
  try {
    window.localStorage.setItem(DEVELOPER_TOOLS_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // Without storage the switch only lasts until the window closes.
  }
}

const buttonStyle = {
  fontFamily: 'inherit', h: '40px', px: '16px', border: '0', flexShrink: 0,
  borderRadius: 'rinne.control', bg: 'rinne.panel', color: 'rinne.accent',
  _hover: { bg: 'rinne.blush' },
} as const;

/**
 * Settings → General → Advanced → Developer. When the client started Rinne
 * itself, opens a window that scrolls the backend output live, in the
 * backend's own colours, like the old command window.
 */
export function DeveloperSettingsCard() {
  const { t } = useTranslation();
  const [enabled, setEnabled] = useState(readDeveloperFlag);
  const [info, setInfo] = useState<RinneLauncherInfo | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const launcherApi = window.api?.rinneLauncher;

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    if (!launcherApi) {
      setInfo({ active: false });
      return undefined;
    }
    launcherApi.info()
      .then((next) => { if (!cancelled) setInfo(next); })
      .catch(() => { if (!cancelled) setInfo({ active: false }); });
    return () => { cancelled = true; };
  }, [enabled, launcherApi]);

  const toggle = (checked: boolean) => {
    setEnabled(checked);
    writeDeveloperFlag(checked);
    setProblem(null);
  };

  const openConsole = async () => {
    setProblem(null);
    try {
      const result = await launcherApi?.openDevConsole();
      if (!result?.ok) setProblem(t('settings.developer.failed', { reason: result?.error ?? '?' }));
    } catch (error) {
      setProblem(t('settings.developer.failed', { reason: (error as Error).message }));
    }
  };

  // 2026-11-09: no description under the switch, and no log-folder row (the error screen keeps its 打开日志).
  return (
    <SettingsCard>
      <SettingsSwitch labelKey="settings.developer.enable" checked={enabled} onChange={toggle} />
      {enabled && info && (info.active ? (
        <SettingsRow labelKey="settings.developer.console" descriptionKey="settings.developer.consoleDescription">
          <Button {...buttonStyle} onClick={() => { void openConsole(); }}>{t('settings.developer.openConsole')}</Button>
        </SettingsRow>
      ) : (
        <SettingsRow labelKey="settings.developer.console" descriptionKey="settings.developer.notLauncher" />
      ))}
      {enabled && problem && (
        <Text role="status" fontSize="13px" color="rinne.accent" pb="12px">{problem}</Text>
      )}
    </SettingsCard>
  );
}
