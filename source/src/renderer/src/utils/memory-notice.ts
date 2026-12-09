/**
 * Reminders about Rinne's memories that come with `memory-notification`.
 */

/** Month and day of a memory day like 2026-11-10, for "11月10日"; null when it is not one. */
export function memoryNoticeDate(value: unknown): { month: number; day: number } | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { month, day };
}

/** Yesterday's diary was not written: the reminder stays until it is closed (MON-134). */
export function isDiaryMissingNotice(message: { code?: unknown }) {
  return message.code === 'diary_missing';
}
