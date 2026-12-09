/** Append a reviewed dictation segment without replacing text already typed. */
export function appendDictationText(current: string, incoming: string): string {
  const text = incoming.trim();
  if (!text) return current;
  if (!current) return text;
  return /[\s，。！？、；：,.!?;:…~～]$/u.test(current)
    ? current + text
    : current + "，" + text;
}
