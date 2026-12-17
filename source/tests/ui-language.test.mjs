import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

function compile(file, globals = {}) {
  const module = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, { module, exports: module.exports, ...globals }, { filename: file });
  return module.exports;
}

const ui = compile('src/shared/ui-language.ts');
const locale = (name) => JSON.parse(fs.readFileSync(`src/renderer/src/locales/${name}/translation.json`, 'utf8'));
const flat = (node, prefix = '') => Object.entries(node).flatMap(([key, value]) => (
  typeof value === 'object' && value !== null ? flat(value, `${prefix}${key}.`) : [[`${prefix}${key}`, value]]));
// Plural forms differ by language (Japanese has none), so they are compared by their base key.
const base = (key) => key.replace(/_(zero|one|two|few|many|other)$/u, '');
const placeholders = (text) => [...String(text).matchAll(/\{\{\s*(\w+)\s*\}\}/gu)].map((match) => match[1]).sort();

test('window languages: system and saved names are read as zh, en or ja', () => {
  assert.equal(ui.normalizeUiLanguage('zh-CN'), 'zh');
  assert.equal(ui.normalizeUiLanguage('zh_TW'), 'zh');
  assert.equal(ui.normalizeUiLanguage('ja-JP'), 'ja');
  assert.equal(ui.normalizeUiLanguage('EN'), 'en');
  ['fr', '', null, undefined, 3].forEach((other) => assert.equal(ui.normalizeUiLanguage(other), null));
  assert.equal(ui.pickUiLanguage(['', 'fr-FR', 'ja-JP']), 'ja');
  assert.equal(ui.pickUiLanguage(['fr-FR']), 'en', 'a language without text falls back to English, as before');
});

test('the installer pick (an LCID) gives the first window language', () => {
  assert.equal(ui.uiLanguageFromLcid('2052'), 'zh');
  assert.equal(ui.uiLanguageFromLcid('1028\r\n'), 'zh');
  assert.equal(ui.uiLanguageFromLcid(1033), 'en');
  assert.equal(ui.uiLanguageFromLcid(1041), 'ja');
  ['1036', '', 'abc', -1, null].forEach((other) => assert.equal(ui.uiLanguageFromLcid(other), null));
});

test('with no saved or installer language, the first-run window and reply default use the same system language', () => {
  [
    ['en-US', ['en-US'], 'en'],
    ['fr-FR', ['fr-FR', 'ja-JP'], 'ja'],
    ['fr-FR', ['fr-FR'], 'en'],
  ].forEach(([system, preferred, expected]) => {
    const handlers = new Map();
    const reads = new Set();
    const main = compile('src/main/ui-language.ts', {
      process: { execPath: 'test-install/Rinne.exe' },
      require: (name) => ({
        electron: {
          app: {
            isPackaged: true,
            getPath: () => 'test-user-data',
            getLocale: () => system,
            getPreferredSystemLanguages: () => preferred,
          },
          ipcMain: { on: (channel, handler) => handlers.set(channel, handler) },
        },
        'node:fs': { readFileSync: (file) => {
          reads.add(file);
          throw Object.assign(new Error('fixture file missing'), { code: 'ENOENT' });
        } },
        'node:path': {
          dirname: (file) => file.slice(0, file.lastIndexOf('/')),
          join: (...parts) => parts.join('/'),
        },
        './first-run/storage': {},
        '../shared/ui-language': ui,
      })[name],
    });
    main.registerUiLanguageIpc();
    const event = {};
    handlers.get('ui-language:initial-sync')(event);
    assert.equal(event.returnValue, expected);
    assert.equal(main.currentUiLanguage(), event.returnValue);
    assert.deepEqual([...reads], ['test-user-data/rinne-ui-language.json', 'test-install/installer-language.txt']);
  });
});

test('the Japanese text has every Chinese key, with the same placeholders and nothing empty', () => {
  const ja = new Map(flat(locale('ja')).map(([key, value]) => [base(key), value]));
  flat(locale('zh')).forEach(([key, value]) => {
    assert.ok(ja.has(base(key)), `ja is missing ${key}`);
    assert.notEqual(String(ja.get(base(key))).trim(), '', `ja ${key} is empty`);
    assert.deepEqual(placeholders(ja.get(base(key))), placeholders(value), `placeholders differ in ${key}`);
  });
});

test('keys added for the three languages exist in all of them', () => {
  const keys = ['settings.general.languageJapanese', 'firstRun.languageLabel', 'outfit.pickerTitle', 'footer.videoMode',
    'subtitle.characterName', 'outfit.toastChanged'];
  ['zh', 'en', 'ja'].forEach((name) => {
    const all = new Set(flat(locale(name)).map(([key]) => key));
    keys.forEach((key) => assert.ok(all.has(key), `${name} is missing ${key}`));
  });
});
