/**
 * One-line JSON messages between the desktop client and a backend started in
 * client mode (`RINNE_CLIENT_LAUNCH=1`). The backend side lives in
 * `src/open_llm_vtuber/client_launch.py`.
 */
export const CLIENT_EVENT_PREFIX = '@@RINNE_CLIENT@@ ';
export const CLIENT_PROTOCOL_VERSION = 1;

export type BackendEvent =
  | { event: 'fatal'; reason: string; piece: string }
  | { event: 'hello'; protocol?: number; pid?: number; version?: string }
  | { event: 'stage'; stage: string; memory_day?: string }
  | {
    event: 'diary_review';
    memory_day: string;
    kind?: string;
    path?: string;
    text: string;
    characters?: number;
    /** "deepseek_fallback" when DeepSeek wrote the diary after the chosen model failed (MON-134). */
    writer?: string;
    /** Which of the diaries this start asks about, counted from 1 (MON-276). */
    index?: number;
    total?: number;
  }
  | {
    event: 'diary_saved';
    memory_day: string;
    changed: boolean;
    sha256?: string;
    characters?: number;
  }
  | { event: 'diary_error'; memory_day?: string; error: string }
  | { event: 'diary_approved'; memory_day: string; status?: string }
  | { event: 'listening'; host?: string; port: number };

const KNOWN_EVENTS = new Set([
  'fatal',
  'hello', 'stage', 'diary_review', 'diary_saved', 'diary_error', 'diary_approved', 'listening',
]);

/** Returns the event on a protocol line, or `null` for an ordinary output line. */
export function parseEventLine(line: string): BackendEvent | null {
  if (!line.startsWith(CLIENT_EVENT_PREFIX)) return null;
  let value: unknown;
  try {
    value = JSON.parse(line.slice(CLIENT_EVENT_PREFIX.length));
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const event = (value as { event?: unknown }).event;
  if (typeof event !== 'string' || !KNOWN_EVENTS.has(event)) return null;
  const message = value as Record<string, unknown>;
  if (event === 'fatal' && (typeof message.reason !== 'string' || typeof message.piece !== 'string')) return null;
  if (event === 'diary_review' && (typeof message.memory_day !== 'string' || typeof message.text !== 'string')) {
    return null;
  }
  if (event === 'listening' && typeof message.port !== 'number') return null;
  return value as BackendEvent;
}

/** Who wrote the diary when it was not the chosen model; only known values pass. */
export function diaryWriter(value: unknown): 'deepseek_fallback' | null {
  return value === 'deepseek_fallback' ? 'deepseek_fallback' : null;
}

/** Splits a text stream into lines; keeps a partial last line for the next chunk. */
export class LineSplitter {
  private pending = '';

  push(chunk: string): string[] {
    this.pending += chunk;
    const parts = this.pending.split('\n');
    this.pending = parts.pop() ?? '';
    return parts.map((part) => part.replace(/\r$/, ''));
  }

  flush(): string[] {
    const rest = this.pending.replace(/\r$/, '');
    this.pending = '';
    return rest ? [rest] : [];
  }
}

/** "2 of 5"; null when the backend did not number the diaries or sent nonsense. */
export function diaryPosition(value: { index?: unknown; total?: unknown }): { index: number; total: number } | null {
  const { index, total } = value;
  return typeof index === 'number' && typeof total === 'number' && Number.isInteger(index) && Number.isInteger(total)
    && index >= 1 && index <= total ? { index, total } : null;
}

/** Log text for an event; never contains the diary itself. */
export function describeEventForLog(event: BackendEvent): string {
  switch (event.event) {
    case 'diary_review':
      return `diary_review memory_day=${event.memory_day} kind=${event.kind ?? 'latest'} characters=${event.characters ?? event.text.length}`
        + (diaryWriter(event.writer) ? ` writer=${diaryWriter(event.writer)}` : '')
        + (diaryPosition(event) ? ` position=${event.index}/${event.total}` : '');
    case 'diary_saved':
      return `diary_saved memory_day=${event.memory_day} changed=${event.changed}`
        + (event.characters !== undefined ? ` characters=${event.characters}` : '');
    default:
      return JSON.stringify(event);
  }
}

export type DiaryCommand =
  | { command: 'diary_save'; memory_day: string; text: string }
  | { command: 'diary_approve'; memory_day: string; text?: string }
  | { command: 'diary_abort' };

export function encodeCommand(command: DiaryCommand): string {
  return `${JSON.stringify(command)}\n`;
}
