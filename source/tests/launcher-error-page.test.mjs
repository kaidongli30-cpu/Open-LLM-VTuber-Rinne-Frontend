import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

// The window the client shows when Rinne could not start, run for real against a small stand-in for the page:
// what is written on screen for each failure, in each language.
const project = fileURLToPath(new URL('../', import.meta.url));
const languageModule = { exports: {} };
const languageSource = fs.readFileSync(path.join(project, 'src/shared/ui-language.ts'), 'utf8');
vm.runInNewContext(ts.transpileModule(languageSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { exports: languageModule.exports });
const locale = (language) => JSON.parse(fs.readFileSync(path.join(project, `src/renderer/src/locales/${language}/translation.json`), 'utf8'));

class Node {
  constructor(tag) { this.tag = tag; this.children = []; this.attributes = {}; this.listeners = {}; this.textContent = ''; this.className = ''; this.hidden = false; this.value = ''; this.dataset = {}; this.style = {}; }
  appendChild(child) { this.children.push(child); return child; }
  setAttribute(name, value) { this.attributes[name] = value; }
  addEventListener(name, listener) { (this.listeners[name] ??= []).push(listener); }
  focus() {}
  setSelectionRange() {}
  *walk() { yield this; for (const child of this.children) yield* child.walk(); }
}

function openPage(language) {
  const source = fs.readFileSync(path.join(project, 'src/renderer/src/launcher/main.ts'), 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const root = new Node('div');
  const listeners = [];
  const bridge = {
    onState: (listener) => listeners.push(listener),
    getState: () => new Promise(() => undefined),
    retry: async () => undefined, openLogs: async () => undefined, quit() {}, close() {}, minimize() {},
  };
  const context = {
    exports: {}, module: { exports: {} },
    document: {
      createElement: (tag) => new Node(tag),
      getElementById: (id) => (id === 'launcher-root' ? root : null),
      documentElement: {}, addEventListener() {}, title: '',
    },
    window: { api: { rinneLauncher: bridge }, localStorage: { getItem: () => language }, setInterval: () => 0 },
    navigator: { language },
    Date, Intl, Object, String, Number, Promise, JSON,
    require: (id) => {
      if (id.endsWith('.css')) return {};
      if (id.endsWith('/en/translation.json')) return locale('en');
      if (id.endsWith('/zh/translation.json')) return locale('zh');
      if (id.endsWith('/ja/translation.json')) return locale('ja');
      if (id === '../../../shared/ui-language') return languageModule.exports;
      assert.fail(`the launcher page asked for ${id}`);
    },
  };
  vm.runInNewContext(js, context);
  const find = (className) => [...root.walk()].find((node) => node.className === className);
  const show = (error, extra = {}) => {
    const state = {
      phase: 'error', stage: 'preparing', stageDay: null, stageSince: 0, startedAt: 0, voice: 'pending', backend: 'pending',
      diary: null, error, logsDir: 'C:\\Rinne\\logs', ...extra,
    };
    for (const listener of listeners) listener(state);
    return find('error-reason').textContent;
  };
  return { show, find, root };
}

const ADDRESS = 'https://aka.ms/vc14/vc_redist.x64.exe';

test('an old Microsoft runtime is named with the part that could not load and the address of the installer', () => {
  const zh = openPage('zh');
  assert.equal(zh.show({ service: 'backend', code: 'runtimeDllFailed', params: { part: 'asr' } }),
    `凛祢的语音识别加载不了：电脑上的微软运行库太旧。装一下 ${ADDRESS} 再重新打开凛祢。`);
  assert.equal(zh.show({ service: 'backend', code: 'runtimeDllFailed', params: { part: 'tts' } }),
    `凛祢的语音合成加载不了：电脑上的微软运行库太旧。装一下 ${ADDRESS} 再重新打开凛祢。`);
  assert.match(zh.show({ service: 'backend', code: 'runtimeDllFailed', params: { part: 'live2d' } }), /^凛祢的Live2D 形象加载不了/);
  assert.match(zh.show({ service: 'backend', code: 'runtimeDllFailed', params: { part: 'vad' } }), /^凛祢的语音检测加载不了/);
  assert.match(zh.show({ service: 'backend', code: 'runtimeDllFailed', params: { part: 'unknown' } }), /^凛祢的某个部件加载不了/);
  assert.match(zh.show({ service: 'backend', code: 'runtimeDllFailed', params: { part: 'something new' } }), /^凛祢的某个部件加载不了/, 'a part nobody named is still said in words');
  const en = openPage('en');
  assert.match(en.show({ service: 'backend', code: 'runtimeDllFailed', params: { part: 'asr' } }), /^Rinne couldn't load its speech recognition: the Microsoft C\+\+ runtime on this computer is too old\. Install https:\/\/aka\.ms\/vc14\/vc_redist\.x64\.exe, then open Rinne again\.$/);
  const copy = zh.show({ service: 'backend', code: 'runtimeDllCopyFailed', params: { part: 'asr', file: 'msvcp140.dll' } });
  assert.match(copy, /^凛祢的语音识别加载不了：电脑上的微软运行库太旧/);
  assert.ok(copy.includes('msvcp140.dll') && copy.includes(ADDRESS));
});

test('a part that could not start says which part and where the log is', () => {
  const zh = openPage('zh');
  const text = zh.show({ service: 'backend', code: 'contextInitFailed', params: { part: 'asr', logs: 'C:\\Users\\a\\AppData\\Roaming\\Rinne\\logs' } });
  assert.ok(text.includes('语音识别') && text.includes('C:\\Users\\a\\AppData\\Roaming\\Rinne\\logs') && text.includes('打开日志'), text);
  const en = openPage('en').show({ service: 'backend', code: 'contextInitFailed', params: { part: 'tts', logs: 'C:\\logs' } });
  assert.ok(en.includes('its speech synthesis') && en.includes('C:\\logs') && en.includes('Open logs'), en);
});

test('a program that quit says where the log is, and no exit code is on screen', () => {
  for (const language of ['zh', 'en']) {
    const page = openPage(language);
    for (const code of ['voiceExited', 'backendExited', 'voiceStopped', 'backendStopped']) {
      const text = page.show({ service: code.startsWith('voice') ? 'voice' : 'backend', code, params: { code: 3221225781, logs: 'D:\\Rinne\\logs' } });
      assert.ok(text.includes('D:\\Rinne\\logs'), `${language} ${code}: ${text}`);
      assert.ok(!text.includes('3221225781') && !/exit code|退出码|0x/i.test(text), `${language} ${code}: ${text}`);
    }
  }
});

test('every failure the launcher can raise is worded with every blank filled', () => {
  const raised = {
    config: { path: 'C:\\r\\rinne-launch.json', detail: 'ENOENT: no such file' },
    logs: { path: 'C:\\r\\logs', detail: 'EACCES: permission denied' },
    voiceMissing: { path: 'C:\\r\\voice' }, backendMissing: { path: 'C:\\r\\backend' },
    voiceSpawn: { detail: 'spawn EPERM' }, backendSpawn: { detail: 'spawn EPERM' },
    voiceExited: { code: 1, logs: 'C:\\r\\logs' }, backendExited: { code: 1, logs: 'C:\\r\\logs' },
    voiceStopped: { code: 1, logs: 'C:\\r\\logs' }, backendStopped: { code: 1, logs: 'C:\\r\\logs' },
    voiceTimeout: { seconds: 120 }, backendTimeout: { seconds: 180 },
    noPort: { port: 12393 }, diaryAborted: { code: 1, logs: 'C:\\r\\logs' }, diaryInputClosed: { code: 1, logs: 'C:\\r\\logs' },
    mainWindow: { detail: 'boom' }, restartStuck: { seconds: 30 },
    configInvalid: { section: 'character_config.diary_generation' }, configSyntax: { line: '470' }, configSyntaxNoLine: {},
    runtimeDllFailed: { part: 'asr' }, runtimeDllCopyFailed: { part: 'asr', file: 'msvcp140.dll' },
    contextInitFailed: { part: 'asr', logs: 'C:\\r\\logs' },
    somethingNobodyWroteDown: { code: 'x' },
  };
  for (const language of ['zh', 'en']) {
    const page = openPage(language);
    for (const [code, params] of Object.entries(raised)) {
      const text = page.show({ service: 'backend', code, params });
      assert.ok(text.trim().length > 20, `${language} ${code} has a sentence`);
      assert.ok(!text.includes('{{') && !text.includes('}}'), `${language} ${code}: ${text}`);
      // A blank that was not given a value would leave a hole such as "（）" or "( )" or two spaces.
      assert.ok(!/（\s*）|\(\s*\)|\s{2,}/.test(text), `${language} ${code} has a hole: ${text}`);
      // Raw causes (the system's own text, codes, exception names) stay in the log.
      assert.ok(!/ENOENT|EACCES|EPERM|spawn |boom|ECONN/.test(text), `${language} ${code}: ${text}`);
    }
  }
});

test('every part the backend can name is put into words on screen, in both languages', () => {
  const spoken = {
    asr: ['语音识别', 'its speech recognition'], tts: ['语音合成', 'its speech synthesis'], vad: ['语音检测', 'its voice detection'],
    live2d: ['Live2D 形象', 'its Live2D avatar'], mcp: ['工具', 'its tools'], agent: ['对话模型', 'its chat model'],
    recall: ['记忆', 'its memory'], translate: ['翻译', 'its translator'], unknown: ['某个部件', 'one of its components'],
  };
  for (const [index, language] of ['zh', 'en'].entries()) {
    const page = openPage(language);
    for (const [part, words] of Object.entries(spoken)) {
      for (const code of ['runtimeDllFailed', 'contextInitFailed']) {
        const text = page.show({ service: 'backend', code, params: { part, logs: 'C:\\r\\logs' } });
        assert.ok(text.includes(words[index]), `${language} ${code} ${part}: ${text}`);
        assert.ok(!text.includes('{{') && !new RegExp(`\\b${part}\\b`).test(text), `${language} ${code} ${part} shows its code name: ${text}`);
      }
    }
  }
  assert.equal(openPage('zh').show({ service: 'backend', code: 'runtimeDllFailed', params: { part: 'recall' } }),
    '凛祢的记忆加载不了：电脑上的微软运行库太旧。装一下 ' + ADDRESS + ' 再重新打开凛祢。');
});

test('the page keeps the log, the retry button and the existing messages for a wrong settings file', () => {
  const page = openPage('zh');
  assert.equal(page.show({ service: 'backend', code: 'configSyntax', params: { line: '470' } }, { logTail: [] }),
    '设置文件 conf.yaml 第 470 行附近写得不对，改好后点「重试」。');
  const withLog = page.show({ service: 'backend', code: 'backendExited', params: { code: 1, logs: 'C:\\logs' }, logTail: ['one', 'two'] });
  assert.ok(withLog.includes('C:\\logs'));
});
