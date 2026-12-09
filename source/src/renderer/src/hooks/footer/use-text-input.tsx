import { useCallback, useEffect, useRef, useState } from 'react';
import { appendDictationText } from '@/utils/append-dictation-text';
import { useAiState } from '@/context/ai-state-context';
import { useInterrupt } from '@/components/canvas/live2d';
import { useVAD } from '@/context/vad-context';
import { useSubmitTextInput } from '@/hooks/utils/use-submit-text-input';
import { useInputDraft } from '@/context/input-draft-store';

export function useTextInput(enabled = true) {
  const { inputText, revision, setInputText, clearSubmittedDraft } = useInputDraft();
  const [isComposing, setIsComposing] = useState(false);
  const { aiState } = useAiState();
  const { interrupt } = useInterrupt();
  const { stopMic, autoStopMic, registerDictationSink } = useVAD();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const pendingDictationFocus = useRef(false);
  const receiveDictation = useCallback((text: string) => {
    pendingDictationFocus.current = true;
    setInputText((current) => appendDictationText(current, text));
  }, [setInputText]);

  useEffect(() => {
    if (enabled) return registerDictationSink(receiveDictation);
    return undefined;
  }, [enabled, registerDictationSink, receiveDictation]);
  useEffect(() => {
    if (!pendingDictationFocus.current || !inputRef.current) return;
    pendingDictationFocus.current = false;
    inputRef.current.focus();
    const end = inputRef.current.value.length;
    inputRef.current.setSelectionRange(end, end);
  }, [inputText]);
  const submitTextInput = useSubmitTextInput();

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    setInputText(e.target.value);
  };

  const handleSend = async () => {
    if (!inputText.trim()) return;
    if (aiState === 'thinking-speaking') {
      interrupt();
    }

    await submitTextInput(inputText);

    if (autoStopMic) stopMic();
    clearSubmittedDraft(revision);
  };

  const handleKeyPress = (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (isComposing) return;

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const handleCompositionStart = () => setIsComposing(true);
  const handleCompositionEnd = () => setIsComposing(false);

  return {
    inputText,
    inputRef,
    setInputText: handleInputChange,
    handleSend,
    handleKeyPress,
    handleCompositionStart,
    handleCompositionEnd,
  };
}
