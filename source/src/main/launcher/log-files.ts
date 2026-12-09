/**
 * Daily log files for the voice and backend the desktop client starts, kept
 * for 30 days:
 * - `voice_<date>.log`, `backend_<date>.log`: each program's lines as it
 *   printed them, colour codes included. The developer window shows the
 *   backend file, so it looks like the old command window (2026-11-09).
 * - `combined_<date>.log`: every line with time and source, colour codes
 *   removed, for reading.
 */
import {
  createWriteStream, mkdirSync, readdirSync, unlinkSync, type WriteStream,
} from 'node:fs';
import { join } from 'node:path';

export const LOG_KEEP_DAYS = 30;

// CSI sequences (colours, cursor moves) and OSC sequences (window titles).
// eslint-disable-next-line no-control-regex
const ANSI_PATTERN = /\u001B\[[0-?]*[ -/]*[@-~]|\u001B\][^\u0007\u001B]*(?:\u0007|\u001B\\)/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, '');
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

export function localDateStamp(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function localTimeStamp(date: Date): string {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

const LOG_NAME = /^(voice|backend|combined)_(\d{4})-(\d{2})-(\d{2})\.log$/;

/** Names of client log files that are `keepDays` days old or older. */
export function expiredLogFiles(names: string[], now: Date, keepDays = LOG_KEEP_DAYS): string[] {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return names.filter((name) => {
    const match = LOG_NAME.exec(name);
    if (!match) return false;
    const day = new Date(Number(match[2]), Number(match[3]) - 1, Number(match[4])).getTime();
    return Math.round((today - day) / 86_400_000) >= keepDays;
  });
}

/** Deletes expired client logs in `dir`; other files are never touched. */
export function pruneLogs(dir: string, now: Date, keepDays = LOG_KEEP_DAYS): string[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const removed: string[] = [];
  for (const name of expiredLogFiles(names, now, keepDays)) {
    try {
      unlinkSync(join(dir, name));
      removed.push(name);
    } catch {
      // A locked file is retried on the next start.
    }
  }
  return removed;
}

type LogFileKind = 'voice' | 'backend' | 'combined';

/** Writes output lines to the day's files and keeps the last lines in memory. */
export class ClientLogs {
  private readonly streams = new Map<LogFileKind, { stamp: string; stream: WriteStream }>();

  private readonly tails = new Map<string, string[]>();

  constructor(
    readonly dir: string,
    private readonly now: () => Date = () => new Date(),
    private readonly tailSize = 80,
  ) {
    mkdirSync(dir, { recursive: true });
  }

  combinedPath(date: Date = this.now()): string {
    return join(this.dir, `combined_${localDateStamp(date)}.log`);
  }

  private streamFor(kind: LogFileKind, date: Date): WriteStream {
    const stamp = localDateStamp(date);
    const current = this.streams.get(kind);
    if (current && current.stamp === stamp) return current.stream;
    current?.stream.end();
    const stream = createWriteStream(join(this.dir, `${kind}_${stamp}.log`), {
      flags: 'a',
      encoding: 'utf8',
    });
    // Logging must never take the client down.
    stream.on('error', () => undefined);
    this.streams.set(kind, { stamp, stream });
    return stream;
  }

  /** `source` is `voice`, `backend`, `client` or the name of an extra task. */
  write(source: string, rawLine: string): void {
    const line = stripAnsi(rawLine);
    const date = this.now();
    if (source === 'voice' || source === 'backend') {
      this.streamFor(source, date).write(`${rawLine}\n`);
    }
    this.streamFor('combined', date).write(`${localTimeStamp(date)} [${source}] ${line}\n`);
    const tail = this.tails.get(source) ?? [];
    tail.push(line);
    if (tail.length > this.tailSize) tail.splice(0, tail.length - this.tailSize);
    this.tails.set(source, tail);
  }

  tail(source: string, count = 30): string[] {
    return (this.tails.get(source) ?? []).slice(-count);
  }

  clearTail(source: string): void {
    this.tails.delete(source);
  }

  /** Ends the open files; resolves once they are written and closed. */
  close(): Promise<void> {
    const pending = [...this.streams.values()].map(({ stream }) => new Promise<void>((resolvePromise) => {
      stream.once('close', () => resolvePromise());
      stream.once('error', () => resolvePromise());
      stream.end();
    }));
    this.streams.clear();
    return Promise.all(pending).then(() => undefined);
  }
}
