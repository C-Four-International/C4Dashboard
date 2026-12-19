import { escapeHtml } from './sanitize';

const ISO2_ALIAS: Record<string, string> = {
  UK: 'GB',
};

const NON_FLAG_CODES = new Set(['XC', 'XX', 'ZZ']);

export interface CountryFlagRenderOptions {
  className?: string;
  alt?: string;
  fallback?: string;
  size?: 'sm' | 'md' | 'lg';
}

/**
 * Normalizes either a 2-letter ISO-3166-1 alpha-2 code (e.g. "US", "gb") or a
 * Unicode regional-indicator flag emoji (e.g. "🇺🇸") to an uppercase ISO-2 code.
 */
export function normalizeCountryFlagCode(codeOrEmoji: string): string | null {
  if (!codeOrEmoji) return null;
  const trimmed = codeOrEmoji.trim();
  if (!trimmed) return null;

  if (/^[A-Za-z]{2}$/.test(trimmed)) {
    const upper = trimmed.toUpperCase();
    const mapped = ISO2_ALIAS[upper] ?? upper;
    return NON_FLAG_CODES.has(mapped) ? null : mapped;
  }

  const chars = Array.from(trimmed);
  if (chars.length === 2) {
    const a = chars[0]?.codePointAt(0) ?? 0;
    const b = chars[1]?.codePointAt(0) ?? 0;
    if (a >= 0x1f1e6 && a <= 0x1f1ff && b >= 0x1f1e6 && b <= 0x1f1ff) {
      const upper = String.fromCharCode(65 + (a - 0x1f1e6), 65 + (b - 0x1f1e6));
      const mapped = ISO2_ALIAS[upper] ?? upper;
      return NON_FLAG_CODES.has(mapped) ? null : mapped;
    }
  }

  return null;
}

export function getCountryFlagUrl(code: string): string {
  return `https://flagcdn.com/${code.toLowerCase()}.svg`;
}

/**
 * Renders a crisp cross-platform country flag <img> (works on Windows where
 * Segoe UI Emoji intentionally omits regional-indicator flag glyphs).
 * Automatically falls back to a clean bordered ISO code badge if offline/blocked.
 */
export function renderCountryFlagHtml(
  codeOrEmoji: string,
  options: CountryFlagRenderOptions = {},
): string {
  const { className = '', alt, fallback = '🌍', size = 'md' } = options;
  const iso2 = normalizeCountryFlagCode(codeOrEmoji);
  const extraCls = className ? ` ${className}` : '';

  if (!iso2) {
    if (!fallback) return '';
    return `<span class="country-flag-icon country-flag-icon--${size}${extraCls}" aria-hidden="true">${escapeHtml(fallback)}</span>`;
  }

  const safeAlt = escapeHtml(alt || `${iso2} flag`);
  const src = getCountryFlagUrl(iso2);

  return `<span class="country-flag-icon country-flag-icon--${size}${extraCls}" data-country-code="${iso2}" translate="no" data-no-translate="true"><img class="country-flag-img" src="${src}" alt="${safeAlt}" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="this.style.display='none';if(this.nextElementSibling)this.nextElementSibling.style.display='inline-flex';"/><span class="country-flag-code-fallback" style="display:none" aria-hidden="true">${iso2}</span></span>`;
}
