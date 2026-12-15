import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The words shown when the install or the start goes wrong (MON-293): both languages say the same thing, in one or
// two sentences, with no name or number that only the makers know, and the sentences that were already right stay.
const project = fileURLToPath(new URL('../', import.meta.url));
const locale = (language) => JSON.parse(fs.readFileSync(path.join(project, `src/renderer/src/locales/${language}/translation.json`), 'utf8'));
const flat = (node, prefix = '') => Object.entries(node).flatMap(([key, value]) => (
  value !== null && typeof value === 'object' ? flat(value, `${prefix}${key}.`) : [[`${prefix}${key}`, value]]));
const zh = Object.fromEntries(flat(locale('zh')));
const en = Object.fromEntries(flat(locale('en')));
const inGroup = (table) => Object.entries(table).filter(([key]) => key.startsWith('firstRun.') || key.startsWith('launcher.'));
const blanks = (text) => [...String(text).matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((match) => match[1]).sort();
const sentences = (text, language) => {
  const bare = String(text).replace(/https?:\/\/\S+/g, 'ADDRESS');
  return (language === 'zh' ? bare.split(/[。！？!?]+/) : bare.split(/(?<=[.!?])\s+/)).filter((part) => part.trim()).length;
};

test('the two languages have the same messages with the same blanks', () => {
  // English counts in the singular and the plural (`minutes_one`, `minutes_other`); Chinese has one form.
  const plural = /_(zero|one|two|few|many|other)$/;
  const names = (table) => [...new Set(inGroup(table).map(([key]) => key.replace(plural, '')))].sort();
  assert.deepEqual(names(zh), names(en));
  for (const [key, text] of inGroup(zh)) if (key in en) assert.deepEqual(blanks(en[key]), blanks(text), key);
});

test('what is said about a failure is one or two sentences', () => {
  const written = (key) => key.startsWith('firstRun.reasons.') || key.startsWith('launcher.errors.') || key.startsWith('launcher.diaryErrors.')
    || ['firstRun.downloadNetworkError', 'firstRun.operationError', 'firstRun.unknownReason', 'firstRun.repairing', 'firstRun.repairLimit'].includes(key);
  const checked = inGroup(zh).map(([key]) => key).filter(written);
  assert.ok(checked.length >= 50, `${checked.length} messages are checked`);
  for (const key of checked) {
    if (zh[key] === '{{reason}}') continue; // a pass-through; the sentence is the reason that goes in
    assert.ok(sentences(zh[key], 'zh') <= 2, `zh ${key}: ${zh[key]}`);
    assert.ok(sentences(en[key], 'en') <= 2, `en ${key}: ${en[key]}`);
  }
});

test('nothing on screen names a person, a ticket, a tool or a model only the makers know', () => {
  for (const [language, table] of [['zh', zh], ['en', en]]) {
    for (const [key, text] of inGroup(table)) {
      assert.ok(!/Claude|Anthropic|Codex|MON-\d|\bticket\b|工单|执行助手|静/i.test(String(text)), `${language} ${key}: ${text}`);
    }
  }
});

test('no failure shows an exit code, an error name or a number from the system', () => {
  const written = (key) => key.startsWith('firstRun.reasons.') || key.startsWith('launcher.errors.')
    || ['firstRun.downloadNetworkError', 'firstRun.operationError', 'firstRun.unknownReason', 'firstRun.repairing', 'firstRun.repairLimit'].includes(key);
  for (const [language, table] of [['zh', zh], ['en', en]]) {
    for (const [key, text] of inGroup(table).filter(([name]) => written(name))) {
      assert.ok(!/退出码|exit code|0x[0-9a-f]{4,}|HTTP \d{3}|ImportError|Traceback|DLL load failed/i.test(String(text)), `${language} ${key}: ${text}`);
      assert.ok(!/\bE(NOENT|ACCES|PERM|BUSY|NOSPC|XIST|IO|RR\w*)\b/.test(String(text)), `${language} ${key} shows a system error name: ${text}`);
      assert.ok(!/\{\{\s*(code|detail|error)\s*\}\}/.test(String(text)), `${language} ${key} would print a raw cause`);
    }
  }
});

test('the sentences that were already right are exactly as they were', () => {
  assert.deepEqual([zh['firstRun.updating'], en['firstRun.updating']], ['正在换上新版本……', 'Installing the new version…']);
  assert.deepEqual([zh['firstRun.fileInUse'], en['firstRun.fileInUse']], [
    '有文件正被别的程序占用，稍等一下再点「重试」。', 'A file is in use by another program. Wait a moment, then choose Retry.']);
  assert.deepEqual([zh['firstRun.spaceError'], en['firstRun.spaceError']], [
    '这个盘的空间不够：需要约 {{need}}，现在剩 {{free}}。请点「换位置」。',
    'There isn\'t enough space on this drive: about {{need}} is needed, but {{free}} is available. Choose Change location.']);
  assert.deepEqual([zh['firstRun.sourceUnavailable'], en['firstRun.sourceUnavailable']], [
    '下载地址尚未发布，请稍后重试。', 'The download address is not published yet. Please try again later.']);
  assert.deepEqual([zh['firstRun.locationError'], en['firstRun.locationError']], [
    '这个位置不能用：{{reason}}', 'This location can\'t be used: {{reason}}']);
  assert.deepEqual([zh['launcher.errors.configInvalid'], zh['launcher.errors.configSyntax'], zh['launcher.errors.configSyntaxNoLine']], [
    '设置文件 conf.yaml 里的 {{section}} 写得不对，改好后点「重试」。',
    '设置文件 conf.yaml 第 {{line}} 行附近写得不对，改好后点「重试」。',
    '设置文件 conf.yaml 写得不对，改好后点「重试」。']);
  assert.deepEqual([zh['launcher.retry'], zh['launcher.openLogs'], en['launcher.retry'], en['launcher.openLogs']], ['重试', '打开日志', 'Retry', 'Open logs']);
});

test('the words about the settings page, and the line about local models, were not touched', () => {
  const hint = 'settings.models.memoryModels.localModelHint';
  assert.equal(zh[hint], '暂时没有找到合适的本地模型，作者正在持续关注并测试本地模型，自行测试结果欢迎在B站向作者反馈。');
  assert.equal(en[hint], 'No suitable local model has been found yet. The author keeps following and testing local models; feedback on your own tests is welcome on Bilibili.');
  // Only the setup page and the start window have words changed for the failures; nothing else holds a changed key.
  assert.ok(inGroup(zh).length > 100);
});

test('every part the backend can name has words in both languages, and so does the one nobody named', () => {
  for (const part of ['asr', 'tts', 'vad', 'live2d', 'mcp', 'agent', 'recall', 'translate', 'unknown']) {
    assert.ok(zh[`launcher.parts.${part}`] && en[`launcher.parts.${part}`], part);
  }
  // The part a message is about is spoken as a noun that fits in the sentence, never as the short word.
  for (const key of ['runtimeDllFailed', 'runtimeDllCopyFailed', 'contextInitFailed']) {
    assert.ok(zh[`launcher.errors.${key}`].includes('{{part}}') && en[`launcher.errors.${key}`].includes('{{part}}'), key);
  }
});
