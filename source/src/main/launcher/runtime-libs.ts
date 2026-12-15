/**
 * The Microsoft C++ runtime files the bundled Python programs need (MON-293).
 *
 * The Python programs the client installs (speech recognition, the backend, the voice) are built against a recent
 * Microsoft Visual C++ runtime but ship none of its `msvcp140*.dll` files.  On a computer whose own copy in the
 * Windows folder is old, importing onnxruntime stops with "A dynamic link library (DLL) initialization routine
 * failed".  Windows looks in the folder of python.exe before it looks in the Windows folder, so a current copy
 * placed beside python.exe takes the place of the old system one.
 *
 * The client carries one set of these files (`resources/vc-runtime`).  Before a Python program starts, whatever is
 * missing beside its python.exe is copied there.  A file that is already there is never replaced, so nothing newer
 * is lost and a second run does nothing.
 */
import { constants, copyFileSync, existsSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** One matching set, copied unchanged from the Windows folder of a computer with Visual C++ 14.52.37032.0. */
export const RUNTIME_LIBRARY_FILES = [
  'concrt140.dll',
  'msvcp140.dll',
  'msvcp140_1.dll',
  'msvcp140_2.dll',
  'msvcp140_atomic_wait.dll',
  'msvcp140_codecvt_ids.dll',
  'vcomp140.dll',
  'vcruntime140.dll',
  'vcruntime140_1.dll',
  'vcruntime140_threads.dll',
] as const;

/** Why one file could not be put in place; the screen only names the file, the log has the code. */
export type RuntimeLibraryProblemReason = 'denied' | 'full' | 'missing' | 'other';

export interface RuntimeLibraryProblem {
  file: string;
  folder: string;
  reason: RuntimeLibraryProblemReason;
}

export interface RuntimeLibraryResult {
  /** Full paths of the files that were added. */
  copied: string[];
  problems: RuntimeLibraryProblem[];
}

function reasonOf(error: unknown): RuntimeLibraryProblemReason {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === 'EACCES' || code === 'EPERM' || code === 'EBUSY') return 'denied';
  if (code === 'ENOSPC') return 'full';
  if (code === 'ENOENT') return 'missing';
  return 'other';
}

/**
 * Adds the missing runtime files beside each python.exe in `executables`.  Never throws: a file that cannot be
 * copied is reported in `problems` (and in the log) and the program is started anyway, because the computer's own
 * runtime may well be recent enough.
 *
 * A client whose installed shell never carried the files (only its program file was replaced) has no such folder.
 * That is not a failed copy: one line in the log says so, nothing is reported as a problem, and the message the
 * window gives for an old runtime is then the general one, without a file name.
 */
export function ensureRuntimeLibraries(
  bundle: string, executables: string[], log: (line: string) => void = () => undefined,
): RuntimeLibraryResult {
  const result: RuntimeLibraryResult = { copied: [], problems: [] };
  const folders = [...new Set(executables.filter((executable) => existsSync(executable)).map((executable) => dirname(executable)))];
  if (folders.length > 0 && !statSync(bundle, { throwIfNoEntry: false })?.isDirectory()) {
    log(`runtime library folder is not there, nothing is added: ${bundle}`);
    return result;
  }
  for (const folder of folders) {
    for (const file of RUNTIME_LIBRARY_FILES) {
      const target = join(folder, file);
      if (existsSync(target)) continue;
      try {
        // Exclusive, so a copy that appears in the meantime is not overwritten either.
        copyFileSync(join(bundle, file), target, constants.COPYFILE_EXCL);
        result.copied.push(target);
        log(`runtime library added: ${target}`);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
        const reason = reasonOf(error);
        result.problems.push({ file, folder, reason });
        log(`runtime library could not be added (${(error as NodeJS.ErrnoException).code ?? 'error'}, ${reason}): ${file} -> ${folder}`);
      }
    }
  }
  return result;
}
