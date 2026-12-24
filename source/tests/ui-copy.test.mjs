import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createInstance } from 'i18next';
import ts from 'typescript';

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
  '確認中…',
  'Anthropic 公式', 'Bocha 検索', 'Gemini 設定', 'Google 公式', 'OpenAI 公式', 'Python 環境', 'QQ受信箱',
  '{{count}} 分', '{{count}} 文字', '{{label}} {{calls}} 回', '{{month}}月{{day}}日',
  '{{month}}月{{day}}日（{{weekday}}）', '{{size}} · 「{{folder}}」内', '{{time}} 更新',
  '{{title}} {{line}} 行目', '{{total}} 件中 {{index}} 件目', '一般 · 詳細設定',
  '今日 {{amounts}}', '保存先：{{path}}', '動画：{{mode}}', '失敗：{{detail}}',
  '手動音声入力（F8）', '残高 {{amount}}', '（現在）', '＋ 1 行追加',
  ...('一般 不安 不満 中 人民元 低 保存 保存先 内容 再試行 再起動中 写真 冬制服 凜祢 出来事 削除 動画 名前 困惑 土 夏制服 待機中 後日作成 復元 心配 思考 承諾 招待 接続中 接続設定 新規 既定 日 日本語 日記 更新 最上位 最大 最大化 最小 最小化 最重要 月 木 未入力 未整理 未設定 水 水着 準備完了 火 画面 瞬間 確認 私服 移動先 種類 終了 編集 翻訳 背景 背景画像 自分 著作権 表示 言語 記憶 設定 詳細設定 認識中 起動中 退出 金 霊装 非表示 音声 音声入力 音声合成 音声検出 音声認識 高').split(' '),
]);

const authorSignature = '—— いざよいみく（MoneShizuka）';
const englishExceptions = new Map([
  ['settings.general.languageJapanese', '日本語'],
  ['interfaceControls.supportSignature', authorSignature],
]);

function allowed(language, key, text) {
  if (key === 'settings.general.languageChinese' && text === '中文') return true;
  if (language === 'en') {
    return englishExceptions.get(key) === text || (!han.test(text) && !kana.test(text) && !hangul.test(text));
  }
  if (hangul.test(text) || simplifiedChinese.test(text) || chineseTerms.test(text)) return false;
  return !han.test(text) || kana.test(text) || japaneseWithoutKana.has(text);
}

test('English and Japanese UI resources allow CJK exceptions only on the specified keys', () => {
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
  assert.ok(allowed('en', 'settings.general.languageJapanese', '日本語'));
  assert.ok(allowed('en', 'interfaceControls.supportSignature', authorSignature));
  assert.ok(!allowed('en', 'menu', '中文'));
  assert.ok(!allowed('en', 'menu', '日本語'));
  assert.ok(!allowed('en', 'menu', authorSignature));
  assert.ok(!allowed('ja', 'menu', '中国語の設定が成功しました。请重试'));
  assert.ok(!allowed('ja', 'menu', '中轉站'));
  assert.ok(allowed('ja', 'menu', '保存'));
  assert.ok(allowed('ja', 'menu', '設定を保存しました。'));
});

test('all locales use native language names and the original author signature', () => {
  Object.values(locales).forEach((locale) => {
    const { languageChinese, languageEnglish, languageJapanese } = locale.settings.general;
    assert.deepEqual([languageChinese, languageEnglish, languageJapanese], ['中文', 'English', '日本語']);
    assert.equal(locale.interfaceControls.supportSignature, authorSignature);
  });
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

test('all ten built-in outfit ids have short English and Japanese menu names', () => {
  // Built-in profile_id values from the backend's rinne_renderer_profile.py, listed in the round 6 brief.
  const profiles = [
    ['mp_summer_uniform', 'Summer uniform', '夏制服'],
    ['mp_red_white_ruffled_casual', 'Casual wear', '私服'],
    ['mp_red_cardigan_brown_skirt', 'Cardigan', 'カーディガン'],
    ['mp_dark_navy_winter_uniform', 'Winter uniform', '冬制服'],
    ['live2d', 'Live2D model', 'Live2D モデル'],
    ['mp_spirit_dress', 'Astral Dress', '霊装'],
    ['custom_pink_long_sleeve_pajamas', 'Pajamas', 'パジャマ'],
    ['custom_navy_sailor_jk_skirt', 'Sailor uniform', 'セーラー服'],
    ['custom_ivory_duffle_winter_coat', 'Coat', 'コート'],
    ['custom_pink_ruffle_swimdress', 'Swimsuit', '水着'],
  ];
  profiles.forEach(([id, english, japanese]) => {
    assert.equal(locales.en.outfitNames[id], english, `en.${id}`);
    assert.equal(locales.ja.outfitNames[id], japanese, `ja.${id}`);
  });
});

test('outfit labels keep the original text for custom ids and in Chinese', async () => {
  const { outputText } = ts.transpileModule(read('../src/renderer/src/utils/outfit-label.ts'), {
    compilerOptions: { module: ts.ModuleKind.ESNext },
  });
  const { outfitLabel } = await import(`data:text/javascript,${encodeURIComponent(outputText)}`);
  const i18n = createInstance();
  const resources = Object.fromEntries(Object.entries(locales).map(([language, translation]) => [language, { translation }]));
  await i18n.init({ lng: 'en', fallbackLng: 'en', resources });
  const customName = '静的礼服 {{原名}}';
  ['en', 'ja', 'zh'].forEach((language) => {
    const t = i18n.getFixedT(language);
    assert.equal(outfitLabel(t, language, 'custom:user_dress', customName), customName);
  });
  assert.equal(outfitLabel(i18n.getFixedT('en'), 'en', 'mp_summer_uniform', '游戏原画：夏季校服'), 'Summer uniform');
  assert.equal(outfitLabel(i18n.getFixedT('ja'), 'ja', 'mp_summer_uniform', '游戏原画：夏季校服'), '夏制服');
  assert.equal(outfitLabel(i18n.getFixedT('zh'), 'zh', 'mp_summer_uniform', '游戏原画：夏季校服'), '游戏原画：夏季校服');
});
