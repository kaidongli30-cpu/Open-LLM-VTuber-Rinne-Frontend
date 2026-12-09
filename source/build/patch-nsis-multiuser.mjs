/**
 * Keeps the Windows installer from crashing while it looks up the per-user programs folder.
 *
 * electron-builder 24.13.3 ships an NSIS template (multiUser.nsh) that copies 8192 wide characters
 * out of the short string SHGetKnownFolderPath returns. When that string sits at the end of a
 * memory page the read runs past it and System.dll crashes, so the installer sometimes closes the
 * moment it opens. The replacement block below is what electron-builder's master branch does.
 *
 * usage: node build/patch-nsis-multiuser.mjs check|apply
 *   check  reports whether the template is the stock one, already patched, or something else.
 *   apply  patches the stock template, leaves a patched one alone, and refuses anything else.
 * Exit code 0 means the template is (now) patched or, for check, stock; 1 means unknown or failed.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const STOCK_SHA256 = 'AFA9046492317E72E79E022CDB1F42EDBA4687EA605300BFC01C002F3106201C';
export const PATCHED_SHA256 = '448E79F0619E7C72A0393D229000A11D4D4B706743DD84086C1CE7C9E9A1C5F5';

const block = (lines) => Buffer.from(`${lines.join('\n')}\n`, 'utf8');

export const STOCK_BLOCK = block([
  '      System::Store S',
  '      # Win7 has a per-user programfiles known folder and this can be a non-default location',
  '      System::Call \'SHELL32::SHGetKnownFolderPath(g "${FOLDERID_UserProgramFiles}", i ${KF_FLAG_CREATE}, p 0, *p .r2)i.r1\'',
  '      ${If} $1 == 0',
  '        System::Call \'*$2(&w${NSIS_MAX_STRLEN} .s)\'',
  '        StrCpy $0 $1',
  '        System::Call \'OLE32::CoTaskMemFree(p r2)\'',
  '      ${endif}',
  '      System::Store L',
]);

export const PATCHED_BLOCK = block([
  '      Push $1',
  '      Push $2',
  '      # UserProgramFiles is the per-user install root and can be a non-default location',
  '      StrCpy $2 0',
  '      System::Call \'SHELL32::SHGetKnownFolderPath(g "${FOLDERID_UserProgramFiles}", i ${KF_FLAG_CREATE}, p 0, *p .r2)i.r1\'',
  '      ${If} $1 == 0',
  '        System::Call \'KERNEL32::lstrcpynW(w .r0, p r2, i ${NSIS_MAX_STRLEN})p\'',
  '      ${endif}',
  '      # SHGetKnownFolderPath may return allocated memory even on failure',
  '      ${If} $2 != 0',
  '        System::Call \'OLE32::CoTaskMemFree(p r2)\'',
  '      ${endif}',
  '      Pop $2',
  '      Pop $1',
]);

const sha256 = (data) => createHash('sha256').update(data).digest('hex').toUpperCase();

function occurrences(data, part) {
  let found = 0;
  for (let at = data.indexOf(part); at !== -1; at = data.indexOf(part, at + part.length)) found += 1;
  return found;
}

/** 'stock', 'patched' or 'unknown'. Only the exact known bytes count as stock or patched. */
export function classify(data) {
  const digest = sha256(data);
  if (digest === STOCK_SHA256 && occurrences(data, STOCK_BLOCK) === 1) return 'stock';
  if (digest === PATCHED_SHA256 && occurrences(data, PATCHED_BLOCK) === 1 && occurrences(data, STOCK_BLOCK) === 0) return 'patched';
  return 'unknown';
}

/** The patched bytes for a stock template; never returns anything but the one known result. */
export function patch(stock) {
  if (classify(stock) !== 'stock') throw new Error('the template is not the stock one');
  const at = stock.indexOf(STOCK_BLOCK);
  const result = Buffer.concat([stock.subarray(0, at), PATCHED_BLOCK, stock.subarray(at + STOCK_BLOCK.length)]);
  if (sha256(result) !== PATCHED_SHA256) throw new Error('the patched template does not have the expected SHA-256');
  return result;
}

export function templatePath() {
  const require = createRequire(import.meta.url);
  return join(dirname(require.resolve('app-builder-lib/package.json')), 'templates', 'nsis', 'multiUser.nsh');
}

export function run(mode, template = templatePath(), log = console.log, logError = console.error) {
  if (mode !== 'check' && mode !== 'apply') {
    logError('usage: node build/patch-nsis-multiuser.mjs check|apply');
    return 2;
  }
  const label = `[patch-nsis-multiuser] ${mode}`;
  let before;
  try {
    before = readFileSync(template);
  } catch (error) {
    logError(`${label}: cannot read ${template} (${error.code ?? error.name})`);
    return 1;
  }
  const state = classify(before);
  if (state === 'unknown') {
    logError(`${label}: the template is neither the stock one nor the patched one (SHA-256 ${sha256(before)}); not touched. `
      + 'electron-builder was probably updated; check that the crash fix is still needed.');
    return 1;
  }
  if (mode === 'check' || state === 'patched') {
    log(`${label}: ${state}${mode === 'apply' ? ', nothing to do' : ''} (SHA-256 ${sha256(before)})`);
    return 0;
  }
  writeFileSync(template, patch(before));
  const after = classify(readFileSync(template));
  if (after !== 'patched') {
    logError(`${label}: the template is ${after} after writing`);
    return 1;
  }
  log(`${label}: stock -> patched (SHA-256 ${PATCHED_SHA256})`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = run(process.argv[2]);
}
