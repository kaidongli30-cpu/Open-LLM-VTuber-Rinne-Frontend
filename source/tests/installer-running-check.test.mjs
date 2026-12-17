import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../resources/installer.nsh', import.meta.url));

// The compiler electron-builder has already downloaded; without it (or off Windows) only the text check runs.
function findMakensis() {
  if (process.platform !== 'win32') return null;
  const caches = [process.env.ELECTRON_BUILDER_CACHE, path.join(process.env.LOCALAPPDATA ?? '', 'electron-builder', 'Cache')];
  for (const cache of caches.filter(Boolean)) {
    const nsis = path.join(cache, 'nsis');
    if (!fs.existsSync(nsis)) continue;
    for (const name of fs.readdirSync(nsis)) {
      const file = path.join(nsis, name, 'Bin', 'makensis.exe');
      if (fs.existsSync(file)) return file;
    }
  }
  return null;
}

test('the running-app check is our own, finds its tools without %SYSTEMROOT% and closes nothing', () => {
  const text = fs.readFileSync(script, 'utf8');
  assert.match(text, /!macro customCheckAppRunning\b/u);
  const code = text.split('\n').filter((line) => !line.trimStart().startsWith(';')).join('\n');
  assert.doesNotMatch(code, /%SYSTEMROOT%/iu);
  assert.doesNotMatch(code, /taskkill/iu);
  assert.match(code, /\/SD IDCANCEL/u);
});

const makensis = findMakensis();

test('silent runs: go on when the app is closed, give up when it is open, wait for it after an update', {
  skip: makensis ? false : 'makensis is not available',
  timeout: 120_000,
}, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rinne-running-check-'));
  const standIns = [];
  t.after(() => {
    for (const child of standIns) child.kill();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  // Longer than the 25 characters a tasklist table shows, like the real program name.
  const appName = `rinne-running-check-${process.pid}.exe`;
  fs.copyFileSync(path.join(process.env.SystemRoot, 'System32', 'PING.EXE'), path.join(dir, appName));
  const probe = path.join(dir, 'probe.nsi');
  fs.writeFileSync(probe, [
    'Unicode true',
    'Name "probe"',
    'OutFile "probe.exe"',
    'RequestExecutionLevel user',
    '!include LogicLib.nsh',
    '!include FileFunc.nsh',
    '!define UNINSTALL_DISPLAY_NAME "Rinne\'s Eden R3Test"',
    `!define APP_EXECUTABLE_FILENAME "${appName}"`,
    // electron-builder generates this test for its --updated switch.
    '!macro _isUpdated _a _b _t _f',
    '  ${GetParameters} $R9',
    '  ClearErrors',
    '  ${GetOptions} $R9 "--updated" $R8',
    '  IfErrors `${_f}` `${_t}`',
    '!macroend',
    '!define isUpdated `"" isUpdated ""`',
    `!include "${script}"`,
    '!insertmacro customHeader',
    'Function .onInit',
    '  !insertmacro customInit',
    'FunctionEnd',

    'Section',
    '  !insertmacro customCheckAppRunning',
    '  FileOpen $0 "$EXEDIR\\passed.txt" w',
    '  FileClose $0',
    'SectionEnd',
    '',
  ].join('\r\n'));
  const compiled = spawnSync(makensis, ['-V2', '-WX', '-INPUTCHARSET', 'UTF8', probe], { cwd: dir, encoding: 'utf8', windowsHide: true });
  assert.equal(compiled.status, 0, compiled.stdout + compiled.stderr);

  const passed = path.join(dir, 'passed.txt');
  const run = (args) => {
    fs.rmSync(passed, { force: true });
    const began = Date.now();
    const result = spawnSync(path.join(dir, 'probe.exe'), args, { timeout: 60_000, windowsHide: true });
    return { code: result.status, passed: fs.existsSync(passed), seconds: (Date.now() - began) / 1000 };
  };
  const standIn = async (seconds) => {
    const child = spawn(path.join(dir, appName), ['-n', String(seconds + 1), '127.0.0.1'], { stdio: 'ignore', windowsHide: true });
    standIns.push(child);
    await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
    return child;
  };
  const alive = (child) => child.exitCode === null && child.signalCode === null;

  const closed = run(['/S']);
  assert.deepEqual([closed.code, closed.passed], [0, true], 'closed app');

  const staying = await standIn(90);
  const open = run(['/S']);
  assert.deepEqual([open.code, open.passed], [2, false], 'open app');
  assert.ok(open.seconds < 8, `gave up after ${open.seconds} s`);
  const stuck = run(['/S', '--updated']);
  assert.deepEqual([stuck.code, stuck.passed], [2, false], 'open app during an update');
  assert.ok(stuck.seconds > 19 && stuck.seconds < 45, `an update waits about 20 s before giving up, gave up after ${stuck.seconds} s`);
  await new Promise((resolve) => { setTimeout(resolve, 200); });
  assert.ok(alive(staying), 'the check must not close the app');
  staying.kill();
  await new Promise((resolve) => { staying.once('exit', resolve); });

  await standIn(3);
  const closing = run(['/S', '--updated']);
  assert.deepEqual([closing.code, closing.passed], [0, true], 'app still closing during an update');
});
