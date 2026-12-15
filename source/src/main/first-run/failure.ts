/**
 * What the setup screen says about a failure.
 *
 * The raw error (7-Zip's own words, a Node error code, a Chinese sentence from the checks of a location) is for the
 * log. The screen gets a short code that the page turns into a sentence: what happened, and what to do about it.
 * Pure functions only, so the same error always gives the same answer.
 */

/** The location checks in location.ts throw these sentences; each has a code of its own for the page. */
const LOCATION_MESSAGES: Record<string, string> = {
  '路径太长': 'path_too_long',
  '不能使用整个磁盘作为安装目录': 'drive_root',
  '有中文或空格，或不是本地绝对路径': 'path_characters',
  '路径包含无效目录名': 'path_name',
  '是系统文件夹': 'system_folder',
  '没有可用的本地固定磁盘': 'no_disk',
  '位置包含符号链接或目录联接': 'path_link',
  '不能写入': 'not_writable',
};

export const LOCATION_REASONS = Object.values(LOCATION_MESSAGES);

/** Every reason code the page has a sentence for (besides the ones with a sentence of their own, below). */
export const INSTALL_REASONS = [
  'network', 'file_in_use', 'source_unavailable', 'size or sha256 mismatch', 'not_found', 'disk_full',
  'extract_busy', 'extract_bad', 'extract_memory', 'extract_unavailable', 'extract_failed', 'incomplete',
  'init_not_started', 'init_failed', 'failed',
] as const;

export interface FailureShown { reason: string; file?: string }

/** The codes Windows gives when another program holds a file that has to be renamed or replaced. */
const HELD = ['EBUSY', 'EPERM', 'EACCES'];

// Looked at by shape, not with instanceof: an error may come from another context than this module.
function messageOf(error: unknown): string {
  const message = (error as { message?: unknown } | null | undefined)?.message;
  return typeof message === 'string' ? message : typeof error === 'string' ? error : '';
}

/**
 * @param kind where it happened: while checking a location, or while downloading and installing.
 */
export function describeFailure(error: unknown, kind: 'location' | 'download' | 'operation'): FailureShown {
  const code = (error as NodeJS.ErrnoException | null | undefined)?.code ?? '';
  const from = (error as { from?: unknown } | null | undefined)?.from;
  const message = messageOf(error);
  if (kind === 'location') {
    if (LOCATION_MESSAGES[message]) return { reason: LOCATION_MESSAGES[message] };
    if (HELD.includes(code) || code === 'EROFS') return { reason: 'not_writable' };
    if (code === 'ENOSPC') return { reason: 'disk_full' };
    return { reason: 'failed' };
  }
  if (from === 'network') return { reason: 'network' };
  if (HELD.includes(code)) return { reason: 'file_in_use' };
  if (code === 'ENOSPC') return { reason: 'disk_full' };
  const problem = (error as { problem?: unknown } | null | undefined)?.problem;
  if ((error as { name?: unknown } | null | undefined)?.name === 'SevenZipError') {
    const file = (error as { file?: unknown }).file;
    switch (problem) {
      case 'busy': return typeof file === 'string' && file ? { reason: 'extract_busy', file } : { reason: 'extract_busy' };
      case 'full': return { reason: 'disk_full' };
      case 'bad': return { reason: 'extract_bad' };
      case 'memory': return { reason: 'extract_memory' };
      case 'unavailable': return { reason: 'extract_unavailable' };
      default: return { reason: 'extract_failed' };
    }
  }
  if (message === 'source_unavailable') return { reason: 'source_unavailable' };
  if (message === 'size or sha256 mismatch' || /^(?:文件大小不符|SHA256 不符)：/.test(message) || message === 'tar.bz2 大小不符') return { reason: 'size or sha256 mismatch' };
  if (from === 'source') return { reason: 'not_found' };
  if (message === '解压后的文件数或总字节不符' || message === 'bz2 内不是单个 tar') return { reason: 'incomplete' };
  if (message === 'init spawn failed') return { reason: 'init_not_started' };
  if (/^init exited /.test(message)) return { reason: 'init_failed' };
  return { reason: 'failed' };
}
