import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';

// Stand-ins only: no process is started and no file is written.
function compile(file, modules) {
  const module = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, {
    module, exports: module.exports,
    require: (name) => { assert.ok(name in modules, `Unexpected dependency: ${name}`); return modules[name]; },
  }, { filename: file });
  return module.exports;
}
const win = path.win32;
const root = 'G:\\Rinne 装在这';
const python = win.join(root, 'runtime', 'python', 'python.exe');
const script = win.join(root, 'runtime', 'app', 'src', 'open_llm_vtuber', 'listen_together', 'control.py');

function load(present) {
  return compile('src/main/first-run/listen-recorder.ts', {
    'node:child_process': { execFile: () => assert.fail('the real execFile is not used here') },
    'node:fs': { existsSync: (file) => present.includes(file) },
    'node:path': win,
  });
}

test('the bundled Python runs the quit script from the installed program and waits for it', async () => {
  const { quitListenRecorder } = load([python, script]);
  const calls = [];
  const logged = [];
  let finished = false;
  let answer;
  const done = quitListenRecorder(root, (line) => logged.push(line), (command, args, options, callback) => {
    calls.push({ command, args: [...args], cwd: options.cwd, windowsHide: options.windowsHide, timeout: options.timeout });
    answer = callback;
  }).then(() => { finished = true; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(finished, false, 'nothing goes on while the recorder is still leaving');
  answer(null);
  await done;
  assert.deepEqual(calls, [{ command: python, args: ['-E', '-s', '-B', '-X', 'utf8', script, '--wait', '30'], cwd: root, windowsHide: true, timeout: 45000 }]);
  assert.equal(logged.length, 0);
});

test('an installation without the script or without Python starts nothing', async () => {
  for (const present of [[], [python], [script]]) {
    await load(present).quitListenRecorder(root, () => assert.fail('nothing to report'), () => assert.fail('nothing to run'));
  }
});

test('a recorder that does not answer is logged and the update goes on', async () => {
  const { quitListenRecorder } = load([python, script]);
  const logged = [];
  await quitListenRecorder(root, (line) => logged.push(line), (_command, _args, _options, callback) => callback(new Error('exit 1')));
  await quitListenRecorder(root, (line) => logged.push(line), () => { throw new Error('blocked'); });
  assert.deepEqual(logged, ['the listening recorder did not quit: exit 1', 'the listening recorder did not quit: blocked']);
});

test('the uninstaller and the backend agree on the window name and the startup entry', () => {
  const nsh = fs.readFileSync('resources/installer.nsh', 'utf8').replaceAll('\r\n', '\n');
  const macro = nsh.slice(nsh.indexOf('!macro rinneRemoveListenHelper'), nsh.indexOf('!macro customUnInstall'));
  assert.match(macro, /FindWindow \$R0 "RinneListenTogetherManaged"/);
  assert.match(macro, /SendMessage \$R0 0x0010 0 0 \/TIMEOUT=5000/);
  assert.match(macro, /SetShellVarContext current\n  Delete "\$SMSTARTUP\\Rinne Listen Together\.lnk"/);
  // An update runs the old uninstaller too: the helper and its entry stay then.
  const uninstall = nsh.slice(nsh.indexOf('!macro customUnInstall'));
  assert.ok(uninstall.indexOf('${IfNot} ${isUpdated}') < uninstall.indexOf('!insertmacro rinneRemoveListenHelper'));
  assert.ok(uninstall.indexOf('!insertmacro rinneRemoveListenHelper') < uninstall.indexOf('${EndIf}'));
});
