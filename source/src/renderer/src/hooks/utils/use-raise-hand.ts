import { useCallback } from 'react';
import { useVAD } from '@/context/vad-context';
import { useAiState, AiStateEnum } from '@/context/ai-state-context';
import { useInterrupt } from '@/hooks/utils/use-interrupt';
import { useTriggerSpeak } from '@/hooks/utils/use-trigger-speak';
import { useProactiveSpeak } from '@/context/proactive-speak-context';

/** Shared raise-hand action; deliberately does not register a text input sink. */
export function useRaiseHand() {
  const { aiState } = useAiState();
  const { interrupt } = useInterrupt();
  const { startMic, autoStartMicOn } = useVAD();
  const { sendTriggerSignal } = useTriggerSpeak();
  const { settings } = useProactiveSpeak();
  return useCallback(() => {
    if (aiState === AiStateEnum.THINKING_SPEAKING) {
      interrupt();
      if (autoStartMicOn) void startMic();
    } else if (settings.allowButtonTrigger) {
      sendTriggerSignal(-1);
    }
  }, [aiState, interrupt, autoStartMicOn, startMic, settings.allowButtonTrigger, sendTriggerSignal]);
}
