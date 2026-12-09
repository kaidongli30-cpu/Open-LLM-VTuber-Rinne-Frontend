import { useEffect, useRef } from 'react';
import { useAiState } from '@/context/ai-state-context';
import { wsService } from '@/services/websocket-service';

/** Tells the backend the moment a recording starts (F8), so a watch-together
 * line waits instead of talking over it (MON-98). The backend otherwise hears
 * nothing until the recording ends.
 */
export function useWatchSpeechStart() {
  const { aiState } = useAiState();
  const previous = useRef(aiState);
  useEffect(() => {
    const started = aiState === 'listening' && previous.current !== 'listening';
    previous.current = aiState;
    if (started && wsService.getCurrentState() === 'OPEN') wsService.sendMessage({ type: 'manual-audio-start' });
  }, [aiState]);
}
