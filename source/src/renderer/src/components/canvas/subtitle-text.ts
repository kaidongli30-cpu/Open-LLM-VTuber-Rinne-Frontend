/** Only registered emotion labels delimit paragraphs; action descriptions stay intact. */
export function splitDialogueByEmotion(text: string, emotions: string[]): string[] {
  const knownEmotions = new Set(emotions.map((emotion) => emotion.toLowerCase()));
  const alignLeft = (paragraph: string) => paragraph.split('\n').map((line) => line.trimStart()).join('\n').trim();
  const paragraphs: string[] = [];
  let start = 0;
  for (const match of text.matchAll(/\[([^\]\r\n]+)\]/g)) {
    if (!knownEmotions.has(match[1].toLowerCase())) continue;
    const paragraph = alignLeft(text.slice(start, match.index));
    if (paragraph) paragraphs.push(paragraph);
    start = (match.index ?? 0) + match[0].length;
  }
  const tail = alignLeft(text.slice(start));
  if (tail) paragraphs.push(tail);
  return paragraphs;
}
