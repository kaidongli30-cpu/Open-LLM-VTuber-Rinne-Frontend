/** Space arithmetic for installing at a location. Sizes come from the runtime manifest; nothing here reads files. */
import type { RuntimePiece } from './manifest';

export const SPACE_MARGIN_BYTES = 1024 ** 3;

/** One thing still to install: its size once installed, and what it needs only while it is being installed. */
export type PendingSpace = { installed: number; temporary: number };

export function pieceSpace(piece: Pick<RuntimePiece, 'files' | 'extracted'>): PendingSpace {
  const download = piece.files.reduce((sum, file) => sum + file.size, 0);
  // Loose files are copied unchanged out of downloads/, so once installed they take their download size.
  const installed = piece.extracted?.bytes ?? download;
  // The fallback tarball route keeps the tarball, the unpacked tar and the picked files side by side.
  // The manifest does not list the unpacked tar, so it is counted as large as the files taken from it.
  const tarball = Math.max(0, ...piece.files.flatMap((file) => file.sources.map((source) => source.archive_size ?? 0)));
  return { installed, temporary: tarball ? tarball + 2 * download : download };
}

/**
 * Free space needed to finish installing `pending` at the location they are already in. Downloads are removed as each
 * piece finishes, so only the largest temporary need is added. `present` is what the unfinished pieces already wrote
 * there (downloads that are reused, half unpacked folders that are removed first).
 */
export function remainingSpaceNeed(pending: readonly PendingSpace[], present = 0): number {
  if (!pending.length) return 0;
  const installed = pending.reduce((sum, item) => sum + item.installed, 0);
  const temporary = Math.max(...pending.map((item) => item.temporary));
  return Math.max(0, installed + temporary - present) + SPACE_MARGIN_BYTES;
}
