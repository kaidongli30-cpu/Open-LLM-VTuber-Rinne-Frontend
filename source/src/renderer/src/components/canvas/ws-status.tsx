import { Box, Text } from '@chakra-ui/react';
import React, { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { canvasStyles } from './canvas-styles';
import { useWSStatus } from '@/hooks/canvas/use-ws-status';
import { useRinneRestart } from '@/utils/rinne-restart';

// Type definitions
interface StatusContentProps {
  textKey: string
}

// Reusable components
const StatusContent: React.FC<StatusContentProps> = ({ textKey }) => {
  const { t } = useTranslation();
  return t(textKey);
};
const MemoizedStatusContent = memo(StatusContent);

// Main component
const WebSocketStatus = memo((): JSX.Element => {
  const { restarting } = useRinneRestart();
  const {
    color, textKey, hintKey, handleClick, isDisconnected,
  } = useWSStatus({ restarting });

  return (
    <Box
      {...canvasStyles.wsStatus.container}
      data-ws-status={textKey.split('.')[1]}
      whiteSpace="nowrap"
      backgroundColor="rinne.surface/82"
      color="rinne.ink"
      borderRadius="rinne.pill"
      fontFamily="body"
      boxShadow="inset 0 0 0 1px var(--chakra-colors-rinne-line)"
      _before={{
        content: "''",
        display: 'inline-block',
        width: '6px',
        height: '6px',
        marginRight: '8px',
        borderRadius: 'rinne.pill',
        bg: color,
      }}
      onClick={handleClick}
      cursor={isDisconnected ? 'pointer' : 'default'}
      _hover={{
        opacity: isDisconnected ? 0.8 : 1,
      }}
    >
      <MemoizedStatusContent textKey={textKey} />
      {hintKey && (
        <>
          <Text as="span" color="rinne.muted" mx="1.5" aria-hidden="true">·</Text>
          <Text as="span" color="rinne.warn" data-ws-status-hint="true">
            <MemoizedStatusContent textKey={hintKey} />
          </Text>
        </>
      )}
    </Box>
  );
});

WebSocketStatus.displayName = 'WebSocketStatus';

export default WebSocketStatus;
