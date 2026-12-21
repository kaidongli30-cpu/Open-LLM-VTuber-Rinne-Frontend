import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

// Load src/main/elevation.ts with its two Node imports; nothing here starts a real process.
function load() {
  const source = readFileSync(new URL('../src/main/elevation.ts', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  vm.runInNewContext(outputText, {
    exports,
    Buffer,
    setTimeout,
    Date,
    process: { platform: 'win32', env: {} },
    require(name) {
      if (name === 'node:child_process') return { execFile() { throw new Error('not in tests'); }, spawn() { throw new Error('not in tests'); } };
      if (name === 'node:path') return { dirname: (p) => p.replace(/[\\/][^\\/]*$/, '') };
      throw new Error(`unexpected import ${name}`);
    },
  });
  return exports;
}

const elevation = load();
const groups = (label) => `"Everyone","Well-known group","S-1-1-0","Mandatory group, Enabled by default, Enabled group"\r\n`
  + `"Mandatory Label\\${label} Mandatory Level","Label","${{ Medium: 'S-1-16-8192', High: 'S-1-16-12288', System: 'S-1-16-16384' }[label]}",""\r\n`;

test('elevation is read from the integrity label whoami prints, whatever the Windows language', async () => {
  const calls = [];
  const run = (stdout, error = null) => (file, args, options, callback) => {
    calls.push([file, args, options.windowsHide]);
    callback(error, stdout);
  };
  assert.equal(await elevation.detectElevation('win32', run(groups('Medium'))), false);
  assert.equal(await elevation.detectElevation('win32', run(groups('High'))), true);
  assert.equal(await elevation.detectElevation('win32', run(groups('System'))), true);
  assert.equal(JSON.stringify(calls[0]), JSON.stringify(['whoami.exe', ['/groups', '/fo', 'csv', '/nh'], true]));
});

test('elevation is unknown when whoami fails or prints no integrity label, and false off Windows', async () => {
  assert.equal(await elevation.detectElevation('win32', (f, a, o, cb) => cb(new Error('no whoami'), '')), null);
  assert.equal(await elevation.detectElevation('win32', (f, a, o, cb) => cb(null, '"Everyone","Well-known group","S-1-1-0"')), null);
  assert.equal(await elevation.detectElevation('win32', () => { throw new Error('spawn refused'); }), null);
  let called = false;
  assert.equal(await elevation.detectElevation('linux', () => { called = true; }), false);
  assert.equal(called, false);
});

function fakeSpawn(outcome) {
  const calls = [];
  const spawn = (command, args, options) => {
    calls.push({ command, args, options });
    const child = new EventEmitter();
    queueMicrotask(() => (outcome instanceof Error ? child.emit('error', outcome) : child.emit('exit', outcome)));
    return child;
  };
  return { calls, spawn };
}

test('the restart asks Windows through a hidden PowerShell and passes the paths in the environment', async () => {
  const exe = "C:\\Users\\O'Neil\\AppData\\Local\\Programs\\Rinne's Eden\\open-llm-vtuber-electron.exe";
  const { calls, spawn } = fakeSpawn(0);
  assert.equal(await elevation.startElevatedCopy(exe, spawn, { PATH: 'x' }), 'started');
  const [{ command, args, options }] = calls;
  assert.equal(command, 'powershell.exe');
  assert.equal(args.slice(0, 5).join(' '), '-NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand');
  assert.equal(options.windowsHide, true);
  assert.equal(options.env.PATH, 'x');
  assert.equal(options.env.RINNE_ELEVATE_EXE, exe);
  assert.equal(options.env.RINNE_ELEVATE_ARGS, elevation.ELEVATED_RESTART_FLAG);
  assert.equal(options.env.RINNE_ELEVATE_DIR, "C:\\Users\\O'Neil\\AppData\\Local\\Programs\\Rinne's Eden");
  const script = Buffer.from(args[5], 'base64').toString('utf16le');
  assert.match(script, /Start-Process -FilePath \$env:RINNE_ELEVATE_EXE .* -Verb RunAs/);
  assert.match(script, /NativeErrorCode -eq 1223\) \{ exit 2 \}/);
  // The install path never enters the command text, so a quote in it cannot break the command.
  assert.equal(script.includes("O'Neil"), false);
});

test('No on the administrator prompt keeps the client running; any other failure is reported', async () => {
  assert.equal(await elevation.startElevatedCopy('C:\\a.exe', fakeSpawn(2).spawn, {}), 'declined');
  assert.equal(await elevation.startElevatedCopy('C:\\a.exe', fakeSpawn(1).spawn, {}), 'failed');
  assert.equal(await elevation.startElevatedCopy('C:\\a.exe', fakeSpawn(null).spawn, {}), 'failed');
  assert.equal(await elevation.startElevatedCopy('C:\\a.exe', fakeSpawn(new Error('ENOENT')).spawn, {}), 'failed');
  assert.equal(await elevation.startElevatedCopy('C:\\a.exe', () => { throw new Error('EPERM'); }, {}), 'failed');
});

test('the restarted copy asks for the lock until it frees, and gives up after the time limit', async () => {
  let clock = 0;
  const sleep = async (ms) => { clock += ms; };
  const now = () => clock;
  const answers = [false, false, false, true];
  let asked = 0;
  assert.equal(await elevation.waitForSingleInstanceLock(() => { asked += 1; return answers.shift(); },
    { intervalMs: 300, timeoutMs: 60_000, sleep, now }), true);
  assert.equal(asked, 4);
  assert.equal(clock, 900);

  clock = 0;
  asked = 0;
  assert.equal(await elevation.waitForSingleInstanceLock(() => { asked += 1; return false; },
    { intervalMs: 300, timeoutMs: 3_000, sleep, now }), false);
  assert.equal(asked, 11);
});
