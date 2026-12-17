/**
 * The languages the desktop client's own text comes in. Rinne herself keeps speaking Japanese whatever is picked;
 * this is only the language of the windows, menus and dialogs.
 */
export const UI_LANGUAGES = ['zh', 'en', 'ja'] as const;
export type UiLanguage = typeof UI_LANGUAGES[number];

/** 'zh-CN', 'zh_TW', 'JA', 'ja-JP' → 'zh' / 'ja'; anything the client has no text for → null. */
export function normalizeUiLanguage(value: unknown): UiLanguage | null {
  if (typeof value !== 'string') return null;
  const primary = value.trim().toLowerCase().split(/[-_]/u)[0];
  return (UI_LANGUAGES as readonly string[]).includes(primary) ? primary as UiLanguage : null;
}

/** The first candidate the client has text for; English when none has, as before. */
export function pickUiLanguage(candidates: readonly unknown[], fallback: UiLanguage = 'en'): UiLanguage {
  return candidates.map(normalizeUiLanguage).find((language) => language !== null) ?? fallback;
}

/**
 * The installer's language as Windows gives it (an LCID such as 2052, 1033 or 1041). Only the primary language
 * counts: 0x04 is Chinese (simplified and traditional), 0x09 English, 0x11 Japanese.
 */
export function uiLanguageFromLcid(value: unknown): UiLanguage | null {
  const lcid = typeof value === 'number' ? value : Number.parseInt(String(value ?? '').trim(), 10);
  if (!Number.isInteger(lcid) || lcid <= 0) return null;
  // The low ten bits are the Windows primary language identifier.
  switch (lcid % 0x400) {
    case 0x04: return 'zh';
    case 0x09: return 'en';
    case 0x11: return 'ja';
    default: return null;
  }
}

/** For Intl date formatting in the language picked. */
export const UI_LANGUAGE_LOCALES: Record<UiLanguage, string> = { zh: 'zh-CN', en: 'en-US', ja: 'ja-JP' };

/** Use the same readable labels in both language pickers. */
export const UI_LANGUAGE_LABEL_KEYS: Record<UiLanguage, string> = {
  zh: 'settings.general.languageChinese',
  en: 'settings.general.languageEnglish',
  ja: 'settings.general.languageJapanese',
};
