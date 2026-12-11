import { useCallback, useRef } from 'react';
import { useWebSocket } from '@/context/websocket-context';
import { useConfig } from '@/context/character-config-context';
import { useInterrupt } from '@/components/canvas/live2d';
import { useVAD } from '@/context/vad-context';
import { useSubtitle } from '@/context/subtitle-context';
import { useAiState } from '@/context/ai-state-context';
import { useLive2DConfig } from '@/context/live2d-config-context';

// Puts back the line the loading notice replaced, if the server refuses the latest switch.
let restoreSubtitle: (() => void) | undefined;

export function useSwitchCharacter() {
  const { sendMessage } = useWebSocket();
  const { confName, getFilenameByName } = useConfig();
  const { interrupt } = useInterrupt();
  const { stopMic } = useVAD();
  const { dialogueText, subtitleKind, setSubtitleText } = useSubtitle();
  const shown = useRef({ dialogueText, subtitleKind });
  shown.current = { dialogueText, subtitleKind };
  const { setAiState } = useAiState();
  const { setModelInfo } = useLive2DConfig();
  const switchCharacter = useCallback((fileName: string) => {
    const currentFilename = getFilenameByName(confName);

    if (currentFilename === fileName) {
      console.log('Skipping character switch - same configuration file');
      return;
    }

    if (restoreSubtitle) window.removeEventListener('rinne:config-switch-failed', restoreSubtitle);
    const before = shown.current;
    restoreSubtitle = () => setSubtitleText(before.dialogueText, before.subtitleKind);
    window.addEventListener('rinne:config-switch-failed', restoreSubtitle, { once: true });
    setSubtitleText('New Character Loading...', 'system');
    interrupt();
    stopMic();
    setAiState('loading');
    setModelInfo(undefined);
    sendMessage({
      type: 'switch-config',
      file: fileName,
    });
    console.log('Switch Character fileName: ', fileName);
  }, [confName, getFilenameByName, sendMessage, interrupt, stopMic, setSubtitleText, setAiState]);

  return { switchCharacter };
}
