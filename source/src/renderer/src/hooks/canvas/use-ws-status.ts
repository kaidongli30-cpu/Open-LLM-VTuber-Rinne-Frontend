import { useMemo, useCallback } from 'react';
import { useWebSocket } from '@/context/websocket-context';

interface WSStatusInfo {
  color: string
  textKey: string
  /** Said after the state, in the warning colour (MON-135). */
  hintKey?: string
  isDisconnected: boolean
  handleClick: () => void
}

/** `restarting`: 「重启凛祢」 is under way, so the lost connection is expected (MON-135). */
export const useWSStatus = ({ restarting = false }: { restarting?: boolean } = {}) => {
  const { wsState, reconnect } = useWebSocket();

  const handleClick = useCallback(() => {
    if (!restarting && wsState !== 'OPEN' && wsState !== 'CONNECTING') {
      reconnect();
    }
  }, [wsState, reconnect, restarting]);

  const statusInfo = useMemo((): WSStatusInfo => {
    if (restarting) {
      return {
        color: 'rinne.warn',
        textKey: 'wsStatus.restarting',
        hintKey: 'wsStatus.dontTalk',
        isDisconnected: false,
        handleClick,
      };
    }
    switch (wsState) {
      case 'OPEN':
        return {
          color: 'rinne.ok',
          textKey: 'wsStatus.connected',
          isDisconnected: false,
          handleClick,
        };
      case 'CONNECTING':
        return {
          color: 'rinne.muted',
          textKey: 'wsStatus.connecting',
          hintKey: 'wsStatus.dontTalk',
          isDisconnected: false,
          handleClick,
        };
      default:
        return {
          color: 'rinne.accent',
          textKey: 'wsStatus.clickToReconnect',
          isDisconnected: true,
          handleClick,
        };
    }
  }, [wsState, handleClick, restarting]);

  return statusInfo;
};
