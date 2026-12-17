import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const locales = Object.fromEntries(['zh', 'en', 'ja'].map((language) => [language,
  JSON.parse(read(`../src/renderer/src/locales/${language}/translation.json`)),
]));

function strings(value, key = '') {
  if (typeof value === 'string') return [[key, value]];
  return Object.entries(value).flatMap(([part, child]) => strings(child, key ? `${key}.${part}` : part));
}

const han = /\p{Script=Han}/u;
const kana = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const hangul = /\p{Script=Hangul}/u;
const simplifiedChinese = /[这两们吗请设让该选阅载还么现发读从认记话归应关长时开无过传启语压缩]/u;
const chineseTerms = /来源|事件類型|中轉站|繁體|請選擇|遊戲原畫|作者自製|介面語言|用戶|兩人|回憶|暫時|開始下載|無法|請稍後/u;
// Han alone does not identify the language. Review kana-free Japanese labels as complete
// phrases, including valid shared words such as 保存 and regional names such as 人民元.
// For mixed Japanese copy, check for simplified glyphs and recognizable Chinese phrases.
// Shared kanji in a natural Japanese sentence still require language review.
const japaneseWithoutKana = new Set([
  'Anthropic 公式', 'Bocha 検索', 'Gemini 設定', 'OpenAI 公式', 'Python 環境', 'QQ受信箱',
  '{{count}} 分', '{{count}} 文字', '{{label}} {{calls}} 回', '{{month}}月{{day}}日',
  '{{month}}月{{day}}日（{{weekday}}）', '{{size}} · 「{{folder}}」内', '{{time}} 更新',
  '{{title}} {{line}} 行目', '{{total}} 件中 {{index}} 件目', '一般 · 詳細設定',
  '今日 {{amounts}}', '保存先：{{path}}', '動画：{{mode}}', '失敗：{{detail}}',
  '手動音声入力（F8）', '残高 {{amount}}', '（現在）', '＋ 1 行追加',
  ...('一般 不安 不満 中 人民元 低 保存 保存先 内容 再試行 再起動中 写真 冬制服 凜祢 出来事 削除 動画 名前 困惑 土 夏制服 待機中 後日作成 復元 心配 思考 承諾 招待 接続中 接続設定 新規 既定 日 日本語 日記 更新 最上位 最大 最大化 最小 最小化 最重要 月 木 未入力 未整理 未設定 水 水着 準備完了 火 無表情 画面 瞬間 確認 私服 移動先 種類 終了 編集 翻訳 背景 背景画像 自分 英語 著作権 衣装 表示 言語 記憶 設定 詳細設定 認識中 起動中 退出 金 霊装 非表示 音声 音声入力 音声合成 音声検出 音声認識 高').split(' '),
]);

function allowed(language, key, text) {
  if (key === 'settings.general.languageChinese' && text === '中文') return true;
  if (language === 'en') return !han.test(text) && !kana.test(text) && !hangul.test(text);
  if (hangul.test(text) || simplifiedChinese.test(text) || chineseTerms.test(text)) return false;
  return !han.test(text) || kana.test(text) || japaneseWithoutKana.has(text);
}

test('English and Japanese UI resources contain only their own copy and the Chinese language option', () => {
  const installer = read('../resources/installer-locales.nsh');
  ['en', 'ja'].forEach((language) => {
    const nsis = [...installer.matchAll(/^!define (\S+) "(.*)"$/gm)]
      .filter(([, name]) => name.endsWith(`_${language.toUpperCase()}`));
    assert.equal(nsis.length, 2);
    const copy = [...strings(locales[language]), ...nsis.map(([, name, value]) => [name, value])];
    copy.forEach(([key, text]) => assert.ok(allowed(language, key, text), `${language}.${key}: ${text}`));
  });
  // Free text is supplied at runtime via interpolation and never enters a locale file.
  assert.ok(allowed('en', 'settings.general.languageChinese', '中文'));
  assert.ok(!allowed('en', 'menu', '中文'));
  assert.ok(!allowed('en', 'menu', '日本語'));
  assert.ok(!allowed('ja', 'menu', '中国語の設定が成功しました。请重试'));
  assert.ok(!allowed('ja', 'menu', '中轉站'));
  assert.ok(allowed('ja', 'menu', '保存'));
  assert.ok(allowed('ja', 'menu', '設定を保存しました。'));
});

test('all existing UI keys resolve in English and Japanese', () => {
  ['en', 'ja'].forEach((language) => {
    const keys = new Set([...strings(locales[language])].map(([key]) => key));
    strings(locales.zh).forEach(([key]) => {
      const plural = keys.has(`${key}_one`) && keys.has(`${key}_other`);
      assert.ok(plural || keys.has(key), `${language}.${key}`);
    });
  });
});

test('outfit ids have short English and Japanese menu names', () => {
  assert.deepEqual(Object.values(locales.en.outfitNames).slice(0, -1), [
    'Summer uniform', 'Casual wear', 'Cardigan', 'Winter uniform', 'Live2D model',
    'Astral Dress', 'Pajamas', 'Sailor uniform', 'Coat', 'Swimsuit',
  ]);
  assert.deepEqual(Object.values(locales.ja.outfitNames).slice(0, -1), [
    '夏制服', '私服', 'カーディガン', '冬制服', 'Live2D モデル', '霊装', 'パジャマ', 'セーラー服', 'コート', '水着',
  ]);
});
