import {
  createContext, useState, useMemo, useContext, useCallback, memo,
} from 'react';

type SubtitleKind = 'character' | 'system';

/**
 * Subtitle context state interface
 * @interface SubtitleState
 */
interface SubtitleState {
  /** Current subtitle text */
  subtitleText: string

  /** The complete current reply, used only by Live Mode. */
  dialogueText: string

  subtitleKind: SubtitleKind

  /** Set subtitle text */
  setSubtitleText: (text: string, kind?: SubtitleKind) => void

  appendSubtitleText: (text: string) => void

  beginSubtitleTurn: () => void

  /** Whether to show subtitle */
  showSubtitle: boolean

  /** Toggle subtitle visibility */
  setShowSubtitle: (show: boolean) => void
}

/**
 * Default values and constants
 */
const DEFAULT_SUBTITLE = {
  text: '',
};

/**
 * Create the subtitle context
 */
export const SubtitleContext = createContext<SubtitleState | null>(null);

/**
 * Subtitle Provider Component
 * Manages the subtitle display text state
 *
 * @param {Object} props - Provider props
 * @param {React.ReactNode} props.children - Child components
 */
export const SubtitleProvider = memo(({ children }: { children: React.ReactNode }) => {
  // State management
  const [subtitle, setSubtitle] = useState({
    text: DEFAULT_SUBTITLE.text,
    dialogueText: DEFAULT_SUBTITLE.text,
    kind: 'system' as SubtitleKind,
  });
  const setSubtitleText = useCallback((text: string, kind: SubtitleKind = 'character') => {
    setSubtitle({ text, dialogueText: text, kind });
  }, []);
  const appendSubtitleText = useCallback((text: string) => {
    setSubtitle((previous) => ({
      text,
      dialogueText: (previous.kind === 'character' ? previous.dialogueText : '') + text,
      kind: 'character',
    }));
  }, []);
  const beginSubtitleTurn = useCallback(() => {
    setSubtitle({ text: '', dialogueText: '', kind: 'system' });
  }, []);
  const [showSubtitle, setShowSubtitle] = useState<boolean>(true);

  // Memoized context value
  const contextValue = useMemo(
    () => ({
      subtitleText: subtitle.text,
      dialogueText: subtitle.dialogueText,
      subtitleKind: subtitle.kind,
      setSubtitleText,
      appendSubtitleText,
      beginSubtitleTurn,
      showSubtitle,
      setShowSubtitle,
    }),
    [subtitle, showSubtitle, setSubtitleText, appendSubtitleText, beginSubtitleTurn],
  );

  return (
    <SubtitleContext.Provider value={contextValue}>
      {children}
    </SubtitleContext.Provider>
  );
});

/**
 * Custom hook to use the subtitle context
 * @throws {Error} If used outside of SubtitleProvider
 */
export function useSubtitle() {
  const context = useContext(SubtitleContext);

  if (!context) {
    throw new Error('useSubtitle must be used within a SubtitleProvider');
  }

  return context;
}
