import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';

function compile(file, modules = {}, globals = {}) {
  const module = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, {
    module, exports: module.exports, Buffer, process, setTimeout, clearTimeout,
    require: (name) => { assert.ok(name in modules, name); return modules[name]; }, ...globals,
  });
  return module.exports;
}

const plain = (value) => JSON.parse(JSON.stringify(value));
const config = compile('src/main/launcher/launch-config.ts', { 'node:fs': fs, 'node:path': path.win32 });
const protocol = compile('src/main/launcher/protocol.ts');
const ports = compile('src/main/launcher/ports.ts', { 'node:http': http, 'node:net': net });
const logs = compile('src/main/launcher/log-files.ts', { 'node:fs': fs, 'node:path': path });
const tree = compile('src/main/launcher/process-tree.ts', { 'node:child_process': {} });

// Temporary files go under RINNE_TEST_TMPDIR when it is set.
function makeTempDir() {
  const root = process.env.RINNE_TEST_TMPDIR || os.tmpdir();
  fs.mkdirSync(root, { recursive: true });
  return fs.mkdtempSync(path.join(root, 'client-launcher-'));
}

// ------------------------------------------------------------ launch file

test('a minimal launch file resolves paths from its own folder and uses the defaults', () => {
  const parsed = config.parseLaunchConfig(JSON.stringify({
    schema_version: 1,
    backend: { cwd: 'backend', executable: '.venv\\Scripts\\python.exe', args: ['run_server.py'] },
  }), 'G:\\Rinne\\rinne-launch.json');
  assert.deepEqual(plain(parsed), {
    path: 'G:\\Rinne\\rinne-launch.json',
    baseDir: 'G:\\Rinne',
    backend: {
      cwd: 'G:\\Rinne\\backend',
      executable: 'G:\\Rinne\\backend\\.venv\\Scripts\\python.exe',
      args: ['run_server.py'],
      env: {},
      port: 12393,
    },
    voice: null,
    logsDir: 'G:\\Rinne\\backend\\logs\\client',
    reservedPorts: [12393, 12394, 12395, 9880, 6099, 6185, 26199],
    extraTasks: [],
  });
});

test('a full launch file keeps bare program names, ports, env, logs folder and extra tasks', () => {
  const text = '\uFEFF' + JSON.stringify({
    schema_version: 1,
    backend: { cwd: 'D:\\Rinne\\app', executable: 'python', args: ['run_server.py'], env: { A: '1' }, port: 12593 },
    voice: { cwd: 'voice', executable: 'runtime\\python.exe', args: ['api_v2.py'] },
    logs_dir: 'logs',
    reserved_ports: [1, 2],
    after_start: [
      { name: 'qq', executable: 'powershell.exe', args: ['-File', 'arm.ps1'] },
      { name: 'early', cwd: 'tools', executable: 'tool.exe', when: 'start' },
    ],
  });
  const parsed = plain(config.parseLaunchConfig(text, 'G:\\Rinne\\rinne-launch.json'));
  assert.equal(parsed.backend.cwd, 'D:\\Rinne\\app');
  assert.equal(parsed.backend.executable, 'python');
  assert.equal(parsed.backend.port, 12593);
  assert.deepEqual(parsed.backend.env, { A: '1' });
  assert.deepEqual(parsed.voice, {
    cwd: 'G:\\Rinne\\voice', executable: 'G:\\Rinne\\voice\\runtime\\python.exe',
    args: ['api_v2.py'], env: {}, port: 9880,
  });
  assert.equal(parsed.logsDir, 'G:\\Rinne\\logs');
  assert.deepEqual(parsed.reservedPorts, [1, 2]);
  assert.deepEqual(parsed.extraTasks, [
    { name: 'qq', cwd: 'G:\\Rinne', executable: 'powershell.exe', args: ['-File', 'arm.ps1'], env: {}, when: 'ready' },
    { name: 'early', cwd: 'G:\\Rinne\\tools', executable: 'tool.exe', args: [], env: {}, when: 'start' },
  ]);
});

test('a broken launch file is refused with a readable reason', () => {
  const backend = { cwd: 'b', executable: 'python' };
  const cases = [
    ['{not json', /not valid JSON/],
    ['[]', /one JSON object/],
    [JSON.stringify({ schema_version: 2, backend }), /schema_version must be 1/],
    [JSON.stringify({ schema_version: 1 }), /backend must be an object/],
    [JSON.stringify({ schema_version: 1, backend: { executable: 'python' } }), /backend\.cwd/],
    [JSON.stringify({ schema_version: 1, backend: { ...backend, port: 0 } }), /backend\.port/],
    [JSON.stringify({ schema_version: 1, backend: { ...backend, port: '12393' } }), /backend\.port/],
    [JSON.stringify({ schema_version: 1, backend: { ...backend, port: 70000 } }), /backend\.port/],
    [JSON.stringify({ schema_version: 1, backend: { ...backend, args: 'run_server.py' } }), /backend\.args/],
    [JSON.stringify({ schema_version: 1, backend: { ...backend, env: { A: 1 } } }), /backend\.env\.A/],
    [JSON.stringify({ schema_version: 1, backend, reserved_ports: ['x'] }), /reserved_ports/],
    [JSON.stringify({ schema_version: 1, backend, after_start: [{ name: 'x', executable: 'y', when: 'later' }] }), /when/],
  ];
  for (const [text, reason] of cases) {
    assert.throws(() => config.parseLaunchConfig(text, 'G:\\Rinne\\rinne-launch.json'), (error) => {
      assert.equal(error.name, 'LaunchConfigError');
      assert.match(error.detail, reason);
      return true;
    }, text);
  }
});

test('the launch file is looked for in the environment variable, then next to the exe, then in userData', () => {
  const options = (existing, env = {}) => ({
    env, executablePath: 'C:\\Apps\\Rinne\\Rinne.exe', userDataDir: 'C:\\Users\\u\\AppData\\Roaming\\Rinne',
    exists: (candidate) => existing.includes(candidate),
  });
  const nextToExe = 'C:\\Apps\\Rinne\\rinne-launch.json';
  const inUserData = 'C:\\Users\\u\\AppData\\Roaming\\Rinne\\rinne-launch.json';
  const fromEnv = 'G:\\Test\\launch.json';
  assert.equal(config.findLaunchConfig(options([])), null);
  assert.equal(config.findLaunchConfig(options([inUserData])), inUserData);
  assert.equal(config.findLaunchConfig(options([nextToExe, inUserData])), nextToExe);
  assert.equal(config.findLaunchConfig(options([nextToExe, fromEnv], { RINNE_LAUNCH_CONFIG: fromEnv })), fromEnv);
  // A variable pointing at a missing file falls back to the usual places.
  assert.equal(config.findLaunchConfig(options([nextToExe], { RINNE_LAUNCH_CONFIG: fromEnv })), nextToExe);
});

// ------------------------------------------------------------- event lines

test('only well-formed protocol lines become events', () => {
  const line = (value) => `${protocol.CLIENT_EVENT_PREFIX}${JSON.stringify(value)}`;
  assert.equal(protocol.parseEventLine('INFO ordinary output'), null);
  assert.deepEqual(plain(protocol.parseEventLine(line({ event: 'listening', host: '127.0.0.1', port: 12593 }))),
    { event: 'listening', host: '127.0.0.1', port: 12593 });
  const review = { event: 'diary_review', memory_day: '2026-11-08', kind: 'latest', text: '今天\n很好', characters: 5 };
  assert.deepEqual(plain(protocol.parseEventLine(line(review))), review);
  for (const bad of [
    `${protocol.CLIENT_EVENT_PREFIX}{broken`,
    line([1, 2]),
    line({ event: 'unknown' }),
    line({ event: 'diary_review', memory_day: '2026-11-08' }),
    line({ event: 'listening', port: '12593' }),
    `x${line({ event: 'hello' })}`,
  ]) {
    assert.equal(protocol.parseEventLine(bad), null, bad);
  }
});

test('output is split into lines across chunks, with Windows line endings removed', () => {
  const splitter = new protocol.LineSplitter();
  assert.deepEqual(plain(splitter.push('first li')), []);
  assert.deepEqual(plain(splitter.push('ne\r\nsecond\nthi')), ['first line', 'second']);
  assert.deepEqual(plain(splitter.push('rd\r')), []);
  assert.deepEqual(plain(splitter.flush()), ['third']);
  assert.deepEqual(plain(splitter.flush()), []);
});

test('log text for events never contains the diary, and commands stay on one line', () => {
  const described = protocol.describeEventForLog({
    event: 'diary_review', memory_day: '2026-11-08', kind: 'backfill', text: '秘密的日记内容', characters: 7,
  });
  assert.match(described, /memory_day=2026-11-08/);
  assert.match(described, /kind=backfill/);
  assert.match(described, /characters=7/);
  assert.doesNotMatch(described, /秘密/);
  const command = protocol.encodeCommand({ command: 'diary_save', memory_day: '2026-11-08', text: '第一行\r\n第二行' });
  assert.equal(command.indexOf('\n'), command.length - 1);
  assert.deepEqual(JSON.parse(command), { command: 'diary_save', memory_day: '2026-11-08', text: '第一行\r\n第二行' });
});

test('a diary DeepSeek wrote says so; only the known writer passes (MON-134)', () => {
  const line = (value) => `${protocol.CLIENT_EVENT_PREFIX}${JSON.stringify(value)}`;
  const review = {
    event: 'diary_review', memory_day: '2026-11-10', kind: 'latest', text: '编的日记', characters: 4, writer: 'deepseek_fallback',
  };
  assert.deepEqual(plain(protocol.parseEventLine(line(review))), review);
  assert.equal(protocol.diaryWriter('deepseek_fallback'), 'deepseek_fallback');
  for (const other of [undefined, null, '', 'deepseek', 'DEEPSEEK_FALLBACK', 1]) assert.equal(protocol.diaryWriter(other), null);
  const described = protocol.describeEventForLog(review);
  assert.match(described, /writer=deepseek_fallback/);
  assert.doesNotMatch(described, /编的日记/);
  assert.doesNotMatch(protocol.describeEventForLog({ ...review, writer: 'someone' }), /writer=/);
});

test('diaries are numbered only when the numbers make sense (MON-276)', () => {
  assert.deepEqual(plain(protocol.diaryPosition({ index: 2, total: 5 })), { index: 2, total: 5 });
  for (const bad of [{}, { index: 2 }, { total: 5 }, { index: 0, total: 5 }, { index: 6, total: 5 }, { index: 1.5, total: 2 }, { index: '2', total: 5 }]) {
    assert.equal(protocol.diaryPosition(bad), null, JSON.stringify(bad));
  }
  const review = { event: 'diary_review', memory_day: '2026-11-10', text: '编的日记', index: 2, total: 5 };
  assert.match(protocol.describeEventForLog(review), / position=2\/5$/);
  assert.doesNotMatch(protocol.describeEventForLog({ ...review, index: 9 }), /position=/);
});

// ------------------------------------------------------------------- ports

test('a fallback port skips taken, reserved and already chosen ports', async () => {
  const taken = new Set([12394, 12396]);
  const isFree = async (port) => !taken.has(port);
  const reserved = [12393, 12394, 12395, 9880];
  assert.equal(await ports.pickFreePort(12393, { reserved, isFree }), 12397);
  assert.equal(await ports.pickFreePort(12393, { reserved, isFree, avoid: [12397] }), 12398);
  assert.equal(await ports.pickFreePort(12393, { reserved, isFree: async () => false, attempts: 5 }), null);
  assert.equal(await ports.pickFreePort(65534, { reserved: [], isFree: async () => false }), null);
});

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

function closeServer(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

test('port checks see a port in use and a free one', async () => {
  const server = net.createServer();
  const port = await listen(server);
  try {
    assert.equal(await ports.isPortInUse(port), true);
    assert.equal(await ports.isPortFree(port), false);
  } finally {
    await closeServer(server);
  }
  assert.equal(await ports.isPortInUse(port), false);
  assert.equal(await ports.canListen(port), true);
});

test('the probes recognise Rinne\'s backend and a ready voice server', async () => {
  const server = http.createServer((request, response) => {
    if (request.url === '/library/folders') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ folders: [] }));
    } else if (request.url.startsWith('/tts')) {
      // Like GPT-SoVITS api_v2: without both languages its GET handler fails (500).
      const query = new URL(request.url, 'http://127.0.0.1').searchParams;
      if (query.get('text_lang') && query.get('prompt_lang')) {
        response.writeHead(400, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ message: 'ref_audio_path is required' }));
      } else {
        response.writeHead(500, { 'content-type': 'text/plain' });
        response.end('Internal Server Error');
      }
    } else {
      response.writeHead(404);
      response.end('not here');
    }
  });
  const port = await listen(server);
  try {
    assert.equal(ports.backendProbeUrl(port), `http://127.0.0.1:${port}/library/folders`);
    assert.equal(ports.voiceApiUrl(port), `http://127.0.0.1:${port}/tts`);
    assert.equal(ports.isRinneBackendResponse(await ports.httpGet(ports.backendProbeUrl(port))), true);
    assert.equal(ports.isVoiceReadyResponse(await ports.httpGet(ports.voiceProbeUrl(port))), true);
    assert.equal(ports.isVoiceReadyResponse(await ports.httpGet(`http://127.0.0.1:${port}/tts`)), false);
    assert.equal(ports.isRinneBackendResponse(await ports.httpGet(`http://127.0.0.1:${port}/other`)), false);
    assert.equal(ports.isVoiceReadyResponse(await ports.httpGet(`http://127.0.0.1:${port}/other`)), false);
  } finally {
    await closeServer(server);
  }
  assert.equal(await ports.httpGet(ports.backendProbeUrl(port), 500), null);
  assert.equal(ports.isRinneBackendResponse({ status: 200, body: '{"folders": "no"}' }), false);
  assert.equal(ports.isRinneBackendResponse({ status: 200, body: '<html>' }), false);
  assert.equal(ports.isVoiceReadyResponse({ status: 200, body: 'ref_audio_path is required' }), false);
});

// -------------------------------------------------------------------- logs

test('client logs older than 30 days are expired; other files never are', () => {
  const now = new Date(2026, 10, 9, 12, 0, 0);
  const names = [
    'voice_2026-11-09.log', 'backend_2026-10-11.log', 'combined_2026-10-10.log', 'voice_2026-10-09.log',
    'backend_2025-12-31.log', 'debug_2026-01-01.log', 'combined_2026-1-1.log', 'notes.txt', 'voice_2026-10-10.log.bak',
  ];
  assert.deepEqual(plain(logs.expiredLogFiles(names, now)),
    ['combined_2026-10-10.log', 'voice_2026-10-09.log', 'backend_2025-12-31.log']);
});

test('colour codes and window titles are removed from log lines', () => {
  assert.equal(logs.stripAnsi('\u001b[32m2026-11-09\u001b[0m | \u001b[1mINFO\u001b[0m ok'), '2026-11-09 | INFO ok');
  assert.equal(logs.stripAnsi('\u001b]0;title\u0007after'), 'after');
});

test('log lines go to the day\'s files and the in-memory tail', async () => {
  const dir = makeTempDir();
  try {
    let now = new Date(2026, 10, 9, 23, 59, 58);
    const clientLogs = new logs.ClientLogs(dir, () => now, 3);
    clientLogs.write('voice', '\u001b[33mvoice ready\u001b[0m');
    clientLogs.write('backend', '\u001b[32mbackend\u001b[0m line');
    clientLogs.write('client', 'client line');
    now = new Date(2026, 10, 10, 0, 0, 1);
    clientLogs.write('backend', 'after midnight');
    for (const line of ['a', 'b', 'c']) clientLogs.write('client', line);
    assert.deepEqual(plain(clientLogs.tail('client', 10)), ['a', 'b', 'c']);
    assert.deepEqual(plain(clientLogs.tail('voice')), ['voice ready']);
    clientLogs.clearTail('voice');
    assert.deepEqual(plain(clientLogs.tail('voice')), []);
    assert.equal(clientLogs.combinedPath(), path.join(dir, 'combined_2026-11-10.log'));
    await clientLogs.close();
    const read = (name) => fs.readFileSync(path.join(dir, name), 'utf8');
    // the per-program files keep the colour codes for the developer window; combined and the tail drop them
    assert.equal(read('voice_2026-11-09.log'), '\u001b[33mvoice ready\u001b[0m\n');
    assert.equal(read('backend_2026-11-09.log'), '\u001b[32mbackend\u001b[0m line\n');
    assert.equal(read('backend_2026-11-10.log'), 'after midnight\n');
    assert.equal(read('combined_2026-11-09.log'),
      '23:59:58 [voice] voice ready\n23:59:58 [backend] backend line\n23:59:58 [client] client line\n');
    assert.match(read('combined_2026-11-10.log'), /^00:00:01 \[backend\] after midnight\n00:00:01 \[client\] a\n/);
    assert.equal(fs.existsSync(path.join(dir, 'client_2026-11-09.log')), false);

    fs.writeFileSync(path.join(dir, 'voice_2026-09-01.log'), 'old');
    fs.writeFileSync(path.join(dir, 'keep-me.txt'), 'other');
    assert.deepEqual(plain(logs.pruneLogs(dir, new Date(2026, 10, 10))), ['voice_2026-09-01.log']);
    assert.equal(fs.existsSync(path.join(dir, 'keep-me.txt')), true);
    assert.deepEqual(plain(logs.pruneLogs(path.join(dir, 'missing'), new Date())), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------ process tree

test('a process snapshot is read from one object or a list', () => {
  const one = tree.parseSnapshot('{"pid":4,"ppid":0,"name":"System","commandLine":"","created":""}');
  assert.deepEqual(plain(one), [{ pid: 4, ppid: 0, name: 'System', commandLine: '', createdMs: null }]);
  const many = tree.parseSnapshot(JSON.stringify([
    { pid: 10, ppid: 1, name: 'python.exe', commandLine: 'python run_server.py', created: '2026-11-09T10:00:00.0000000Z' },
    { pid: 'x', ppid: 1 },
    null,
  ]));
  assert.deepEqual(plain(many), [{
    pid: 10, ppid: 1, name: 'python.exe', commandLine: 'python run_server.py', createdMs: Date.UTC(2026, 10, 9, 10),
  }]);
  assert.deepEqual(plain(tree.parseSnapshot('  ')), []);
});

test('stopping the backend keeps its memory workers; the voice goes with its whole tree', () => {
  const at = (minute) => Date.UTC(2026, 10, 9, 10, minute);
  const processes = [
    { pid: 100, ppid: 1, name: 'python.exe', commandLine: 'venv launcher', createdMs: at(0) },
    { pid: 101, ppid: 100, name: 'python.exe', commandLine: 'python run_server.py', createdMs: at(0) },
    { pid: 102, ppid: 101, name: 'python.exe', commandLine: 'python -m src.open_llm_vtuber.memory.layer2_runtime --day x', createdMs: at(5) },
    { pid: 103, ppid: 102, name: 'conhost.exe', commandLine: 'conhost', createdMs: at(5) },
    { pid: 104, ppid: 101, name: 'python.exe', commandLine: 'python -m src.open_llm_vtuber.memory.daily_child_events', createdMs: at(6) },
    { pid: 105, ppid: 101, name: 'node.exe', commandLine: 'mcp server', createdMs: at(1) },
    // An older process that only reuses a number from the tree is never touched.
    { pid: 106, ppid: 105, name: 'explorer.exe', commandLine: 'explorer', createdMs: at(-60) },
    { pid: 200, ppid: 1, name: 'python.exe', commandLine: 'voice api_v2.py', createdMs: at(0) },
    { pid: 201, ppid: 200, name: 'python.exe', commandLine: 'voice worker', createdMs: at(1) },
  ];
  assert.deepEqual(plain(tree.descendantsOf(processes, 105)), []);
  const backendKills = tree.planShutdownKills(processes, [{ pid: 100, keepMemoryWorkers: true }]);
  assert.deepEqual(plain(backendKills).sort((a, b) => a - b), [100, 101, 105]);
  const voiceKills = tree.planShutdownKills(processes, [{ pid: 200, keepMemoryWorkers: false }]);
  assert.deepEqual(plain(voiceKills).sort((a, b) => a - b), [200, 201]);
  const everything = tree.planShutdownKills(processes, [{ pid: 100, keepMemoryWorkers: false }]);
  assert.deepEqual(plain(everything).sort((a, b) => a - b), [100, 101, 102, 103, 104, 105]);
  // Without a snapshot only the started process itself is stopped.
  assert.deepEqual(plain(tree.planShutdownKills([], [{ pid: 100, keepMemoryWorkers: true }])), [100]);
});

test('the developer window shows the backend file with the backend\'s colours', () => {
  // 2026-11-09: the window should look like the old command window (colours as the backend prints them)
  const source = fs.readFileSync(new URL('../src/main/launcher/launcher.ts', import.meta.url), 'utf8');
  const start = source.indexOf('const DEV_CONSOLE_PS1');
  const script = source.slice(start, source.indexOf('].join(', start));
  assert.match(script, /'backend_' \+ \(Get-Date -Format 'yyyy-MM-dd'\) \+ '\.log'/);
  assert.doesNotMatch(script, /combined_/);
  assert.match(script, /SetConsoleMode\(\$out, \(\$mode -bor 4\)\)/);
  assert.match(script, /Get-Process -Id \$ParentPid/);
  assert.match(script, /StartTime\.ToUniversalTime\(\)\.Ticks/);
  assert.match(script, /\[Environment\]::Exit\(0\)/);
  assert.match(source, /-ParentPid \$\{process.pid\}/);
});

test('imported data does not follow an album setting left over from the older version', () => {
  const file = ts.createSourceFile('launcher.ts', fs.readFileSync('src/main/launcher/launcher.ts', 'utf8'), ts.ScriptTarget.Latest, true);
  const node = file.statements.find((statement) => ts.isFunctionDeclaration(statement) && statement.name?.text === 'inheritedEnvironment');
  const { outputText } = ts.transpileModule(node.getText(file), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  const module = { exports: {} };
  const markers = new Map([[path.win32.join('G:\\New\\data', 'imported_from.json'),
    JSON.stringify({ schema_version: 1, old_folder: 'G:\\Old', library: 'D:\\Album' })]]);
  const readFileSync = (name) => {
    if (!markers.has(name)) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    return markers.get(name);
  };
  vm.runInNewContext(outputText, { module, exports: module.exports, process, readFileSync,
    join: path.win32.join, resolve: path.win32.resolve, isAbsolute: path.win32.isAbsolute });
  const kept = (value, service = { RINNE_RUNTIME_ROOT: 'G:\\New\\runtime', RINNE_DATA_ROOT: 'G:\\New\\data' }) =>
    module.exports.inheritedEnvironment(service, { Rinne_Library_Root: value, PATH: 'x' }).Rinne_Library_Root;
  for (const gone of ['G:\\Old\\rinne_library', 'g:\\old\\RINNE_LIBRARY\\rinne_01', 'D:\\Album', 'd:\\album\\', 'rinne_library']) {
    assert.equal(kept(gone), undefined, gone);
  }
  // Somewhere else, or next to the old folder, is the user's own choice.
  for (const own of ['E:\\Photos', 'G:\\Older\\rinne_library']) assert.equal(kept(own), own, own);
  // Nothing imported: what 3.0.0 and 3.0.1 passed on is still passed on.
  assert.equal(kept('G:\\Old\\rinne_library', { RINNE_RUNTIME_ROOT: 'G:\\Fresh\\runtime', RINNE_DATA_ROOT: 'G:\\Fresh\\data' }), 'G:\\Old\\rinne_library');
  // A launch file someone wrote for their own folder keeps whatever they set.
  assert.equal(kept('G:\\Old\\rinne_library', {}), 'G:\\Old\\rinne_library');
});
