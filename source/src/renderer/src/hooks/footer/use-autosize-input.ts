import { useLayoutEffect, type RefObject } from 'react';

/** Grow within a row cap; measuring the actual textarea keeps wrapped dictation editable. */
export function useAutosizeInput(
  ref: RefObject<HTMLTextAreaElement | null>,
  value: string,
  rows: number,
  recording: boolean,
) {
  useLayoutEffect(() => {
    const input = ref.current;
    if (!input) return;
    if (recording) {
      input.dataset.multiline = 'false';
      return;
    }
    const style = getComputedStyle(input);
    const line = parseFloat(style.lineHeight) || 24;
    const padding = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
    input.style.height = '0px';
    const height = Math.min(Math.max(input.scrollHeight, line + padding), rows * line + padding);
    input.style.height = `${height}px`;
    input.style.overflowY = input.scrollHeight > height ? 'auto' : 'hidden';
    input.dataset.multiline = height > line + padding + 1 ? 'true' : 'false';
  }, [ref, value, rows, recording]);
}
