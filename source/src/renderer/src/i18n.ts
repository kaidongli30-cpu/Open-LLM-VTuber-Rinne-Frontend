/* eslint-disable import/no-extraneous-dependencies */
import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import LanguageDetector from "i18next-browser-languagedetector";

// Import translation resources
import enTranslation from "./locales/en/translation.json";
import zhTranslation from "./locales/zh/translation.json";
import jaTranslation from "./locales/ja/translation.json";
import { normalizeUiLanguage, UI_LANGUAGES } from "../../shared/ui-language";

/**
 * The desktop client's own first default when this window has no language saved yet: the language picked before
 * (kept by the main process), on the installer's first page, or the system default. In a browser there is none.
 */
const desktopLanguageDetector = {
  name: "rinneDesktop",
  lookup(): string | undefined {
    try {
      return window.api?.uiLanguage?.initial ?? undefined;
    } catch {
      return undefined;
    }
  },
};

const languageDetector = new LanguageDetector();
languageDetector.addDetector(desktopLanguageDetector);

// Configure i18next instance
i18n
  // Detect user language
  .use(languageDetector)
  // Pass the i18n instance to react-i18next
  .use(initReactI18next)
  // Initialize i18next
  .init({
    // Default language when detection fails
    fallbackLng: "en",
    // zh, en and ja; 'zh-CN' or 'ja-JP' from the system is read as 'zh' or 'ja'.
    supportedLngs: [...UI_LANGUAGES],
    // Debug mode for development
    debug: process.env.NODE_ENV === "development",
    // Namespaces configuration
    defaultNS: "translation",
    ns: ["translation"],
    // Resources containing translations
    resources: {
      en: {
        translation: enTranslation,
      },
      zh: {
        translation: zhTranslation,
      },
      ja: {
        translation: jaTranslation,
      },
    },
    // Language detection options
    detection: {
      // Order and from where user language should be detected
      // The language saved in this window stays first, so a language picked before keeps its place.
      order: ["localStorage", "rinneDesktop", "navigator"],
      convertDetectedLanguage: (lng: string) => normalizeUiLanguage(lng) ?? lng,
      // Cache user language detection
      caches: ["localStorage"],
      // HTML attribute with which to set language
      htmlTag: document.documentElement,
    },
    // Escaping special characters
    interpolation: {
      escapeValue: false, // React already safes from XSS
    },
    // React config
    react: {
      useSuspense: true,
    },
  }, (error) => {
    if (!error) document.documentElement.dataset.uiLanguage = i18n.resolvedLanguage ?? i18n.language;
  });

// Save language change to localStorage
i18n.on("languageChanged", (lng) => {
  localStorage.setItem("i18nextLng", lng);
  // Update HTML document lang attribute
  document.documentElement.lang = lng;
  document.documentElement.dataset.uiLanguage = lng;
  // The main process shows some dialogs and menus itself; they follow the language picked here.
  window.api?.uiLanguage?.set(lng);
});

export default i18n;
