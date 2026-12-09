import { create } from 'zustand';

interface InputDraftState {
  inputText: string;
  revision: number;
  setInputText: (value: string | ((current: string) => string)) => void;
  clearSubmittedDraft: (submittedRevision: number) => void;
}

// The two mode-specific inputs unmount on a mode switch. Keep their shared
// draft in memory for this renderer, without storing private text on disk.
export const useInputDraft = create<InputDraftState>((set) => ({
  inputText: '',
  revision: 0,
  setInputText: (value) => set((state) => {
    const inputText = typeof value === 'function' ? value(state.inputText) : value;
    return inputText === state.inputText
      ? state
      : { inputText, revision: state.revision + 1 };
  }),
  clearSubmittedDraft: (submittedRevision) => set((state) => (
    state.revision === submittedRevision
      ? { inputText: '', revision: state.revision + 1 }
      : state
  )),
}));
