import i18next from 'i18next';
import LanguageDetector from 'i18next-browser-languagedetector';
import {
  startPageTranslation,
  stopPageTranslation,
  refreshPageTranslation,
  getPageTranslationStatus,
  type PageTranslationStatus,
} from './page-translator';

// English is always needed as fallback — bundle it eagerly.
import enTranslation from '../locales/en.json';

const SUPPORTED_LANGUAGES = ['en', 'fr', 'de', 'el', 'es', 'it', 'pl', 'pt', 'nl', 'sv', 'ru', 'ar', 'zh', 'ja', 'tr', 'th', 'vi'] as const;
type SupportedLanguage = typeof SUPPORTED_LANGUAGES[number];
type TranslationDictionary = Record<string, unknown>;

const SUPPORTED_LANGUAGE_SET = new Set<SupportedLanguage>(SUPPORTED_LANGUAGES);
const loadedLanguages = new Set<SupportedLanguage>();

// Lazy-load only the locale that's actually needed — all others stay out of the bundle.
const localeModules = import.meta.glob<TranslationDictionary>(
  ['../locales/*.json', '!../locales/en.json'],
  { import: 'default' },
);

const RTL_LANGUAGES = new Set(['ar']);

function normalizeLanguage(lng: string): SupportedLanguage {
  const base = (lng || 'en').split('-')[0]?.toLowerCase() || 'en';
  if (SUPPORTED_LANGUAGE_SET.has(base as SupportedLanguage)) {
    return base as SupportedLanguage;
  }
  return 'en';
}

function applyDocumentDirection(lang: string): void {
  const base = lang.split('-')[0] || lang;
  document.documentElement.setAttribute('lang', base === 'zh' ? 'zh-CN' : base);
  if (RTL_LANGUAGES.has(base)) {
    document.documentElement.setAttribute('dir', 'rtl');
  } else {
    document.documentElement.removeAttribute('dir');
  }
}

async function ensureLanguageLoaded(lng: string): Promise<SupportedLanguage> {
  const normalized = normalizeLanguage(lng);
  if (loadedLanguages.has(normalized) && i18next.hasResourceBundle(normalized, 'translation')) {
    return normalized;
  }

  let translation: TranslationDictionary;
  if (normalized === 'en') {
    translation = enTranslation as TranslationDictionary;
  } else {
    const loader = localeModules[`../locales/${normalized}.json`];
    if (!loader) {
      console.warn(`No locale file for "${normalized}", falling back to English`);
      translation = enTranslation as TranslationDictionary;
    } else {
      translation = await loader();
    }
  }

  i18next.addResourceBundle(normalized, 'translation', translation, true, true);
  loadedLanguages.add(normalized);
  return normalized;
}

// Initialize i18n
export async function initI18n(): Promise<void> {
  if (i18next.isInitialized) {
    const currentLanguage = normalizeLanguage(i18next.language || 'en');
    await ensureLanguageLoaded(currentLanguage);
    applyDocumentDirection(i18next.language || currentLanguage);
    startPageTranslation(currentLanguage);
    return;
  }

  loadedLanguages.add('en');

  await i18next
    .use(LanguageDetector)
    .init({
      resources: {
        en: { translation: enTranslation as TranslationDictionary },
      },
      supportedLngs: [...SUPPORTED_LANGUAGES],
      nonExplicitSupportedLngs: true,
      fallbackLng: 'en',
      debug: import.meta.env.DEV,
      interpolation: {
        escapeValue: false, // not needed for these simple strings
      },
      detection: {
        order: ['localStorage', 'navigator'],
        caches: ['localStorage'],
      },
    });

  const detectedLanguage = await ensureLanguageLoaded(i18next.language || 'en');
  if (detectedLanguage !== 'en') {
    // Re-trigger translation resolution now that the detected bundle is loaded.
    await i18next.changeLanguage(detectedLanguage);
  }

  applyDocumentDirection(i18next.language || detectedLanguage);
  startPageTranslation(detectedLanguage);
}

// Helper to translate
export function t(key: string, options?: Record<string, unknown>): string {
  return i18next.t(key, options);
}

// Helper to change language
export async function changeLanguage(lng: string): Promise<void> {
  const normalized = await ensureLanguageLoaded(lng);
  await i18next.changeLanguage(normalized);
  applyDocumentDirection(normalized);
  if (normalized === 'en') {
    stopPageTranslation(false);
  } else {
    startPageTranslation(normalized);
  }
  window.location.reload(); // Reload to re-render static i18n bundles + run full-page Google translation
}

export { refreshPageTranslation, getPageTranslationStatus, type PageTranslationStatus };

// Helper to get current language (normalized to short code)
export function getCurrentLanguage(): string {
  const lang = i18next.language || 'en';
  return lang.split('-')[0]!;
}

export function isRTL(): boolean {
  return RTL_LANGUAGES.has(getCurrentLanguage());
}

export function getLocale(): string {
  const lang = getCurrentLanguage();
  const map: Record<string, string> = { en: 'en-US', el: 'el-GR', zh: 'zh-CN', pt: 'pt-BR', ja: 'ja-JP', tr: 'tr-TR', th: 'th-TH', vi: 'vi-VN' };
  return map[lang] || lang;
}

export const LANGUAGES = [
  { code: 'en', label: 'English', flag: '🇬🇧' },
  { code: 'ar', label: 'العربية', flag: '🇸🇦' },
  { code: 'zh', label: '中文', flag: '🇨🇳' },
  { code: 'fr', label: 'Français', flag: '🇫🇷' },
  { code: 'de', label: 'Deutsch', flag: '🇩🇪' },
  { code: 'el', label: 'Ελληνικά', flag: '🇬🇷' },
  { code: 'es', label: 'Español', flag: '🇪🇸' },
  { code: 'it', label: 'Italiano', flag: '🇮🇹' },
  { code: 'pl', label: 'Polski', flag: '🇵🇱' },
  { code: 'pt', label: 'Português', flag: '🇵🇹' },
  { code: 'nl', label: 'Nederlands', flag: '🇳🇱' },
  { code: 'sv', label: 'Svenska', flag: '🇸🇪' },
  { code: 'ru', label: 'Русский', flag: '🇷🇺' },
  { code: 'ja', label: '日本語', flag: '🇯🇵' },
  { code: 'th', label: 'ไทย', flag: '🇹🇭' },
  { code: 'tr', label: 'Türkçe', flag: '🇹🇷' },
  { code: 'vi', label: 'Tiếng Việt', flag: '🇻🇳' },
];

const LANGUAGE_FLAG_SVGS: Record<string, string> = {
  // GB
  en: '<svg viewBox="0 0 20 14" aria-hidden="true"><rect width="20" height="14" fill="#012169"/><path d="M0 0l20 14M20 0L0 14" stroke="#fff" stroke-width="2.6"/><path d="M0 0l20 14M20 0L0 14" stroke="#C8102E" stroke-width="1.3"/><path d="M10 0v14M0 7h20" stroke="#fff" stroke-width="4.2"/><path d="M10 0v14M0 7h20" stroke="#C8102E" stroke-width="2.5"/></svg>',
  // SA
  ar: '<svg viewBox="0 0 20 14" aria-hidden="true"><rect width="20" height="14" fill="#006C35"/><rect x="4" y="4.5" width="12" height="2" rx="0.8" fill="#fff" opacity="0.9"/><rect x="5" y="9" width="10" height="1.2" rx="0.6" fill="#fff"/></svg>',
  // CN
  zh: '<svg viewBox="0 0 20 14" aria-hidden="true"><rect width="20" height="14" fill="#DE2910"/><polygon points="4,2.2 4.6,4 6.5,4 5,5.1 5.6,6.9 4,5.8 2.4,6.9 3,5.1 1.5,4 3.4,4" fill="#FFDE00"/><circle cx="8" cy="2.1" r="0.6" fill="#FFDE00"/><circle cx="9.3" cy="3.5" r="0.6" fill="#FFDE00"/><circle cx="9.3" cy="5.4" r="0.6" fill="#FFDE00"/><circle cx="8" cy="6.8" r="0.6" fill="#FFDE00"/></svg>',
  // FR
  fr: '<svg viewBox="0 0 20 14" aria-hidden="true"><rect width="6.67" height="14" fill="#0055A4"/><rect x="6.67" width="6.67" height="14" fill="#fff"/><rect x="13.33" width="6.67" height="14" fill="#EF4135"/></svg>',
  // DE
  de: '<svg viewBox="0 0 20 14" aria-hidden="true"><rect width="20" height="4.67" fill="#000"/><rect y="4.67" width="20" height="4.67" fill="#DD0000"/><rect y="9.33" width="20" height="4.67" fill="#FFCE00"/></svg>',
  // GR
  el: '<svg viewBox="0 0 20 14" aria-hidden="true"><rect width="20" height="14" fill="#0D5EAF"/><path d="M0 2.33h20M0 5.44h20M0 8.56h20M0 11.67h20" stroke="#fff" stroke-width="1.55"/><rect width="7.8" height="7.8" fill="#0D5EAF"/><path d="M3.9 0v7.8M0 3.9h7.8" stroke="#fff" stroke-width="1.6"/></svg>',
  // ES
  es: '<svg viewBox="0 0 20 14" aria-hidden="true"><rect width="20" height="14" fill="#AA151B"/><rect y="3.5" width="20" height="7" fill="#F1BF00"/><rect x="4.6" y="5.3" width="1.8" height="3.2" rx="0.5" fill="#AA151B"/></svg>',
  // IT
  it: '<svg viewBox="0 0 20 14" aria-hidden="true"><rect width="6.67" height="14" fill="#009246"/><rect x="6.67" width="6.67" height="14" fill="#fff"/><rect x="13.33" width="6.67" height="14" fill="#CE2B37"/></svg>',
  // PL
  pl: '<svg viewBox="0 0 20 14" aria-hidden="true"><rect width="20" height="7" fill="#fff"/><rect y="7" width="20" height="7" fill="#DC143C"/></svg>',
  // PT
  pt: '<svg viewBox="0 0 20 14" aria-hidden="true"><rect width="8" height="14" fill="#006600"/><rect x="8" width="12" height="14" fill="#FF0000"/><circle cx="8" cy="7" r="2.6" fill="#FFCC00"/><circle cx="8" cy="7" r="1.4" fill="#003399"/></svg>',
  // NL
  nl: '<svg viewBox="0 0 20 14" aria-hidden="true"><rect width="20" height="4.67" fill="#AE1C28"/><rect y="4.67" width="20" height="4.67" fill="#fff"/><rect y="9.33" width="20" height="4.67" fill="#21468B"/></svg>',
  // SE
  sv: '<svg viewBox="0 0 20 14" aria-hidden="true"><rect width="20" height="14" fill="#006AA7"/><path d="M7.2 0v14M0 7h20" stroke="#FECC00" stroke-width="2.8"/></svg>',
  // RU
  ru: '<svg viewBox="0 0 20 14" aria-hidden="true"><rect width="20" height="4.67" fill="#fff"/><rect y="4.67" width="20" height="4.67" fill="#0039A6"/><rect y="9.33" width="20" height="4.67" fill="#D52B1E"/></svg>',
  // JP
  ja: '<svg viewBox="0 0 20 14" aria-hidden="true"><rect width="20" height="14" fill="#fff"/><circle cx="10" cy="7" r="4" fill="#BC002D"/></svg>',
  // TH
  th: '<svg viewBox="0 0 20 14" aria-hidden="true"><rect width="20" height="14" fill="#A51931"/><rect y="2.33" width="20" height="9.33" fill="#F4F5F8"/><rect y="4.67" width="20" height="4.67" fill="#2D2A4A"/></svg>',
  // TR
  tr: '<svg viewBox="0 0 20 14" aria-hidden="true"><rect width="20" height="14" fill="#E30A17"/><circle cx="8" cy="7" r="3.4" fill="#fff"/><circle cx="8.9" cy="7" r="2.75" fill="#E30A17"/><polygon points="12.6,5.2 13.05,6.4 14.3,6.4 13.3,7.15 13.7,8.35 12.6,7.6 11.5,8.35 11.9,7.15 10.9,6.4 12.15,6.4" fill="#fff"/></svg>',
  // VN
  vi: '<svg viewBox="0 0 20 14" aria-hidden="true"><rect width="20" height="14" fill="#DA251D"/><polygon points="10,2.8 11.05,6.05 14.45,6.05 11.7,8.05 12.75,11.3 10,9.3 7.25,11.3 8.3,8.05 5.55,6.05 8.95,6.05" fill="#FFCD00"/></svg>',
};

export function renderLanguageFlagHtml(code: string, fallback = ''): string {
  const svg = LANGUAGE_FLAG_SVGS[code];
  return svg
    ? `<span class="lang-flag-svg" aria-hidden="true">${svg}</span>`
    : `<span class="lang-flag-svg" aria-hidden="true">${fallback}</span>`;
}
