import { Button } from '@chakra-ui/react';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { FiRotateCw } from 'react-icons/fi';
import { toaster } from '@/components/ui/toaster';
import { restartRinne, useRinneRestart } from '@/utils/rinne-restart';

/** Starts 「重启凛祢」 and says so when the client could not (MON-135). */
export function useRestartAction(): () => void {
  const { t } = useTranslation();
  return useCallback(() => {
    void restartRinne().then((result) => {
      if (result === 'failed') toaster.create({ title: t('restart.failed'), type: 'error', duration: 8000 });
    });
  }, [t]);
}

/** Next to the connection pill while saved settings wait for a restart. */
export function RestartButton(): JSX.Element | null {
  const { t } = useTranslation();
  const { needed, available, restarting } = useRinneRestart();
  const restart = useRestartAction();
  if (!needed || !available || restarting) return null;
  return (
    <Button type="button" data-restart-rinne="status" onClick={restart}
      height="38px" px="4" display="inline-flex" alignItems="center" gap="1.5"
      fontFamily="body" fontSize="14px" fontWeight="medium" lineHeight="20px" whiteSpace="nowrap"
      bg="rinne.accent" color="rinne.surface" border="none" borderRadius="rinne.pill" flexShrink={0}
      _hover={{ bg: 'rinne.accentHover' }}
      _focusVisible={{ outline: '2px solid', outlineColor: 'rinne.accent', outlineOffset: '2px' }}>
      <FiRotateCw size={14} aria-hidden="true" />
      {t('restart.button')}
    </Button>
  );
}

/** The same button in the settings' amber line; the window saves first, then restarts. */
export function RestartBannerButton({ onClick, disabled = false }: { onClick: () => void; disabled?: boolean }): JSX.Element | null {
  const { t } = useTranslation();
  const { available, restarting } = useRinneRestart();
  if (!available || restarting) return null;
  return (
    <Button type="button" data-restart-rinne="settings" onClick={onClick} disabled={disabled}
      flexShrink={0} h="36px" px="4" border="none" borderRadius="rinne.control"
      bg="rinne.accent" color="rinne.surface" fontSize="14px" fontWeight="normal" whiteSpace="nowrap"
      _hover={{ bg: 'rinne.accentHover' }}>
      {t('restart.button')}
    </Button>
  );
}
