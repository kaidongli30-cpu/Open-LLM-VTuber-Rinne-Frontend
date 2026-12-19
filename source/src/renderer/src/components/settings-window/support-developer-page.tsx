import { useState } from 'react';
import { Box, Button, Grid, Stack, Text } from '@chakra-ui/react';
import { useTranslation } from 'react-i18next';
import { KO_FI_URL } from '../../../../shared/support-url';
import koFiQrUrl from './ko-fi.png?url';
import rewardUrl from './wechat-reward.jpg?url';

export function SupportDeveloperPage() {
  const { t, i18n } = useTranslation();
  const showCodeOnly = /^(en|ja)(?:$|-)/i.test(i18n?.language ?? "");
  const [imageReady, setImageReady] = useState(false);
  const wechat = (
    <Stack as="aside" data-support-scan hidden={!imageReady} display={imageReady ? 'flex' : 'none'}
      minW="0" alignItems="center" textAlign="center" gap="3" bg="rinne.blush"
      borderRadius="rinne.card" p={{ base: '4', md: '6' }}>
      <Text as="h3" fontSize="17px" fontWeight="600">{t('settings.support.scan')}</Text>
      <Box w="100%" maxW="288px" bg="white" p="2" borderRadius="rinne.control">
        {/* The approved 1152px artwork puts the 516px scan area at (318, 183).
            Keep its white border and crop the Chinese caption only in English and Japanese. */}
        <Box position="relative" overflow="hidden" aspectRatio={showCodeOnly ? '1' : undefined}>
          <img src={rewardUrl} alt={t('settings.support.alt')} width={1152} height={1152}
            style={showCodeOnly ? {
              position: 'absolute', width: '223.26%', maxWidth: 'none', height: 'auto', left: '-61.63%', top: '-35.46%',
            } : { display: 'block', width: '100%', height: 'auto' }}
            onLoad={() => setImageReady(true)} onError={() => setImageReady(false)}
          />
        </Box>
      </Box>
      <Text>{t('settings.support.amount')}</Text>
      <Text fontSize="13px" color="rinne.muted">{t('settings.support.recipient')}</Text>
    </Stack>
  );
  return (
    <Stack as="section" data-settings-page="support" aria-labelledby="settings-page-support" gap="16px">
      <Grid minW="0" alignItems="start" gap="16px" templateColumns="minmax(0, 1fr)"
        css={imageReady ? { '@container rinne-settings-pages (min-width: 680px)': {
          gridTemplateColumns: 'minmax(0, 1.4fr) minmax(0, 1fr)',
        } } : undefined}>
        <Stack minW="0" bg="rinne.surface" borderRadius="rinne.card" p={{ base: '5', md: '7' }} gap="4">
          <Text as="h2" id="settings-page-support" fontSize="24px" fontWeight="600" color="rinne.accent">
            {t('settings.support.title')}
          </Text>
          <Stack gap="3" color="rinne.ink" lineHeight="1.75">
            {(['letter1', 'letter2', 'letter3', 'letter4'] as const).map((key) =>
              <Text key={key}>{t(`settings.support.${key}`)}</Text>)}
          </Stack>
          <Stack as="blockquote" borderTop="1px solid" borderColor="rinne.lineStrong" pt="4"
            color="rinne.accent" gap="2" lineHeight="1.75">
            <Text>{t('settings.support.dream1')}</Text>
            <Text>{t('settings.support.dream2')}</Text>
          </Stack>
          <Text textAlign="end" color="rinne.muted">{t("interfaceControls.supportSignature")}</Text>
        </Stack>
        {showCodeOnly ? (
          <Stack minW="0" gap="4">
            <Stack as="aside" data-support-ko-fi minW="0" alignItems="center" textAlign="center"
              gap="3" bg="rinne.blush" borderRadius="rinne.card" p={{ base: '4', md: '6' }}>
              <Button type="button" onClick={() => window.open(KO_FI_URL, '_blank')}>
                {t('settings.support.koFiButton')}
              </Button>
              <Box w="100%" maxW="288px" bg="white" borderRadius="rinne.control" overflow="hidden">
                <img src={koFiQrUrl} alt={t('settings.support.koFiQrAlt')} width={296} height={296}
                  style={{ display: 'block', width: '100%', height: 'auto' }} />
              </Box>
              <Text>{t('settings.support.koFiPayment')}</Text>
            </Stack>
            {wechat}
          </Stack>
        ) : wechat}
      </Grid>
      <Text textAlign="center" fontSize="13px" color="rinne.muted">{t('settings.support.voluntary')}</Text>
    </Stack>
  );
}
