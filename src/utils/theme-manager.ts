import { invalidateColorCache } from './theme-colors';

export type Theme = 'dark' | 'light';
export type ThemePreference = 'light' | 'dark' | 'auto';
export type MapBasemapStyle = 'default' | 'satellite';

const STORAGE_KEY = 'worldmonitor-theme';
const MAP_STYLE_STORAGE_KEY = 'worldmonitor-map-style';
const DEFAULT_THEME: Theme = 'light';
const DEFAULT_MAP_STYLE: MapBasemapStyle = 'default';

let systemMediaListenerAttached = false;

/**
 * Resolves a ThemePreference ('light' | 'dark' | 'auto') into a concrete Theme ('dark' | 'light').
 */
export function resolveEffectiveTheme(pref: ThemePreference): Theme {
  if (pref === 'dark' || pref === 'light') return pref;
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return DEFAULT_THEME;
}

/**
 * Read the raw stored theme preference ('light' | 'dark' | 'auto') from localStorage.
 */
export function getThemePreference(): ThemePreference {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === 'dark' || stored === 'light' || stored === 'auto') return stored;
  } catch {
    // localStorage unavailable (e.g., sandboxed iframe, private browsing)
  }
  return DEFAULT_THEME;
}

/**
 * Read the stored theme preference resolved to a concrete 'dark' | 'light' value.
 */
export function getStoredTheme(): Theme {
  return resolveEffectiveTheme(getThemePreference());
}

/**
 * Read the current theme from the document root's data-theme attribute.
 */
export function getCurrentTheme(): Theme {
  const value = document.documentElement.dataset.theme;
  if (value === 'dark' || value === 'light') return value;
  return DEFAULT_THEME;
}

function applyThemeToDom(effective: Theme, pref: ThemePreference, dispatch: boolean): void {
  document.documentElement.dataset.theme = effective;
  document.documentElement.dataset.themePref = pref;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta) {
    const variant = document.documentElement.dataset.variant;
    meta.content = effective === 'dark'
      ? (variant === 'happy' ? '#1A2332' : '#0a0f0a')
      : (variant === 'happy' ? '#FAFAF5' : '#f8f9fa');
  }
  if (dispatch) {
    invalidateColorCache();
    window.dispatchEvent(new CustomEvent('theme-changed', { detail: { theme: effective, preference: pref } }));
  }
}

function ensureSystemThemeListener(): void {
  if (systemMediaListenerAttached) return;
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
  systemMediaListenerAttached = true;

  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const onSystemChange = () => {
    if (getThemePreference() !== 'auto') return;
    const effective = resolveEffectiveTheme('auto');
    if (effective !== getCurrentTheme()) {
      applyThemeToDom(effective, 'auto', true);
    }
  };

  if (typeof mq.addEventListener === 'function') {
    mq.addEventListener('change', onSystemChange);
  } else if (typeof mq.addListener === 'function') {
    mq.addListener(onSystemChange);
  }
}

/**
 * Set the display color mode preference ('light' | 'dark' | 'auto'):
 * persists preference, resolves effective theme, updates DOM, and dispatches 'theme-changed'.
 */
export function setThemePreference(pref: ThemePreference): void {
  try {
    localStorage.setItem(STORAGE_KEY, pref);
  } catch {
    // localStorage unavailable
  }
  ensureSystemThemeListener();
  const effective = resolveEffectiveTheme(pref);
  applyThemeToDom(effective, pref, true);
}

/**
 * Set the active theme explicitly ('dark' | 'light').
 */
export function setTheme(theme: Theme): void {
  setThemePreference(theme);
}

/**
 * Apply the stored theme preference to the document before components mount.
 * Only sets the data-theme attribute and meta theme-color — does NOT dispatch
 * events or invalidate the color cache (components aren't mounted yet).
 */
export function applyStoredTheme(): void {
  const pref = getThemePreference();
  const effective = resolveEffectiveTheme(pref);
  applyThemeToDom(effective, pref, false);
  ensureSystemThemeListener();
}

/**
 * Read the persisted map basemap style ('default' | 'satellite').
 */
export function getMapBasemapStyle(): MapBasemapStyle {
  try {
    const stored = localStorage.getItem(MAP_STYLE_STORAGE_KEY);
    if (stored === 'default' || stored === 'satellite') return stored;
  } catch {
    // localStorage unavailable
  }
  return DEFAULT_MAP_STYLE;
}

/**
 * Persist and broadcast the map basemap style ('default' | 'satellite').
 */
export function setMapBasemapStyle(style: MapBasemapStyle): void {
  try {
    localStorage.setItem(MAP_STYLE_STORAGE_KEY, style);
  } catch {
    // localStorage unavailable
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('map-style-changed', { detail: { style } }));
  }
}
