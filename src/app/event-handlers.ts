import type { AppContext, AppModule } from '@/app/app-context';
import type { PanelConfig } from '@/types';
import type { MapView } from '@/components';
import type { AisDensityZone, AisDisruptionEvent, ClusteredEvent, MilitaryFlight, MilitaryVessel } from '@/types';
import { getSnapshots, type DashboardSnapshot } from '@/services/storage';
import {
  PlaybackControl } from '@/components/PlaybackControl';
import { WhatChangedModal } from '@/components/WhatChangedModal';
import {
  CookieConsent,
  COOKIE_CONSENT_CHANGE_EVENT,
  COOKIE_CONSENT_STORAGE_KEY,
} from '@/components/CookieConsent';
import { StatusPanel } from '@/components/StatusPanel';
import { PizzIntIndicator } from '@/components/PizzIntIndicator';
import type { CIIPanel } from '@/components/CIIPanel';
import type { PredictionPanel } from '@/components/PredictionPanel';





import {
  buildMapUrl,
  debounce,
  saveToStorage,
  ExportPanel,
  getCurrentTheme,
  getThemePreference,
  setTheme,
  setThemePreference,
  getMapBasemapStyle,
  setMapBasemapStyle,
  type ThemePreference,
  type MapBasemapStyle,
} from '@/utils';
import {
  STORAGE_KEYS,
  SITE_VARIANT,
  LAYER_TO_SOURCE,
  FEEDS,
  INTEL_SOURCES,
  DEFAULT_PANELS,
  UNDERSEA_CABLES,
} from '@/config';
import {
  saveSnapshot,
  initAisStream,
  disconnectAisStream,
} from '@/services';
import {
  trackPanelView,
  trackVariantSwitch,
  trackThemeChanged,
  trackLanguageChange,
  trackMapViewChange,
  trackMapLayerToggle,
  trackPanelToggled,
} from '@/services/analytics';
import { invokeTauri } from '@/services/tauri-bridge';
import { dataFreshness } from '@/services/data-freshness';
import { mlWorker } from '@/services/ml-worker';
import { UnifiedSettings } from '@/components/UnifiedSettings';
import { changeLanguage, getCurrentLanguage, getPageTranslationStatus, t } from '@/services/i18n';
import { TvModeController } from '@/services/tv-mode';
import { calculateCII } from '@/services/country-instability';
import { getCableHealthMap } from '@/services/cable-health';
import {
  clearVisitBaseline,
  computeWhatChangedDiff,
  hasMeaningfulSnapshotData,
  loadVisitBaseline,
  saveVisitBaseline,
  type CurrentVisitDetails,
  type VisitBaselineSnapshot,
  type VisitEventItem,
} from '@/services/what-changed';

export interface EventHandlerCallbacks {
  updateSearchIndex: () => void;
  loadAllData: () => Promise<void>;
  flushStaleRefreshes: () => void;
  setHiddenSince: (ts: number) => void;
  loadDataForLayer: (layer: string) => void;
  waitForAisData: () => void;
  syncDataFreshnessWithLayers: () => void;
  ensurePanel?: (key: string) => Promise<void>;
  openCountryBrief?: (code: string, name: string) => void;
}

export class EventHandlerManager implements AppModule {
  private ctx: AppContext;
  private callbacks: EventHandlerCallbacks;

  private boundFullscreenHandler: (() => void) | null = null;
  private boundResizeHandler: (() => void) | null = null;
  private boundVisibilityHandler: (() => void) | null = null;
  private boundDesktopExternalLinkHandler: ((e: MouseEvent) => void) | null = null;
  private boundIdleResetHandler: (() => void) | null = null;
  private idleTimeoutId: ReturnType<typeof setTimeout> | null = null;
  private snapshotIntervalId: ReturnType<typeof setInterval> | null = null;
  private clockIntervalId: ReturnType<typeof setInterval> | null = null;
  private boundDisplaySettingsOutsideHandler: ((e: MouseEvent) => void) | null = null;
  private boundDisplaySettingsKeyHandler: ((e: KeyboardEvent) => void) | null = null;
  private boundPageTranslationStatusHandler: (() => void) | null = null;
  private boundBeforeUnloadHandler: (() => void) | null = null;
  private boundWhatChangedVisibilityHandler: (() => void) | null = null;
  private boundCookieConsentHandler: (() => void) | null = null;
  private snapshotSavingRequested = false;
  private previousVisitBaseline: VisitBaselineSnapshot | null = null;
  private latestCapturedSnapshot: VisitBaselineSnapshot | null = null;
  private readonly IDLE_PAUSE_MS = 2 * 60 * 1000;

  constructor(ctx: AppContext, callbacks: EventHandlerCallbacks) {
    this.ctx = ctx;
    this.callbacks = callbacks;
  }

  init(): void {
    this.setupEventListeners();
    this.setupIdleDetection();
    this.setupTvMode();
  }

  private setupTvMode(): void {
    if (SITE_VARIANT !== 'happy') return;

    const tvBtn = document.getElementById('tvModeBtn');
    const tvExitBtn = document.getElementById('tvExitBtn');
    if (tvBtn) {
      tvBtn.addEventListener('click', () => this.toggleTvMode());
    }
    if (tvExitBtn) {
      tvExitBtn.addEventListener('click', () => this.toggleTvMode());
    }
    // Keyboard shortcut: Shift+T
    document.addEventListener('keydown', (e) => {
      if (e.shiftKey && e.key === 'T' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const active = document.activeElement;
        if (active?.tagName !== 'INPUT' && active?.tagName !== 'TEXTAREA') {
          e.preventDefault();
          this.toggleTvMode();
        }
      }
    });
  }

  private toggleTvMode(): void {
    const panelKeys = Object.keys(DEFAULT_PANELS).filter(
      key => this.ctx.panelSettings[key]?.enabled !== false
    );
    if (!this.ctx.tvMode) {
      this.ctx.tvMode = new TvModeController({
        panelKeys,
        onPanelChange: () => {
          document.getElementById('tvModeBtn')?.classList.toggle('active', this.ctx.tvMode?.active ?? false);
        }
      });
    } else {
      this.ctx.tvMode.updatePanelKeys(panelKeys);
    }
    this.ctx.tvMode.toggle();
    document.getElementById('tvModeBtn')?.classList.toggle('active', this.ctx.tvMode.active);
  }

  destroy(): void {
    if (this.boundFullscreenHandler) {
      document.removeEventListener('fullscreenchange', this.boundFullscreenHandler);
      this.boundFullscreenHandler = null;
    }
    if (this.boundResizeHandler) {
      window.removeEventListener('resize', this.boundResizeHandler);
      this.boundResizeHandler = null;
    }
    if (this.boundVisibilityHandler) {
      document.removeEventListener('visibilitychange', this.boundVisibilityHandler);
      this.boundVisibilityHandler = null;
    }
    if (this.boundDesktopExternalLinkHandler) {
      document.removeEventListener('click', this.boundDesktopExternalLinkHandler, true);
      this.boundDesktopExternalLinkHandler = null;
    }
    if (this.idleTimeoutId) {
      clearTimeout(this.idleTimeoutId);
      this.idleTimeoutId = null;
    }
    if (this.boundIdleResetHandler) {
      ['mousedown', 'keydown', 'scroll', 'touchstart', 'mousemove'].forEach(event => {
        document.removeEventListener(event, this.boundIdleResetHandler!);
      });
      this.boundIdleResetHandler = null;
    }
    if (this.snapshotIntervalId) {
      clearInterval(this.snapshotIntervalId);
      this.snapshotIntervalId = null;
    }
    if (this.clockIntervalId) {
      clearInterval(this.clockIntervalId);
      this.clockIntervalId = null;
    }
    if (this.boundDisplaySettingsOutsideHandler) {
      document.removeEventListener('mousedown', this.boundDisplaySettingsOutsideHandler);
      this.boundDisplaySettingsOutsideHandler = null;
    }
    if (this.boundDisplaySettingsKeyHandler) {
      document.removeEventListener('keydown', this.boundDisplaySettingsKeyHandler);
      this.boundDisplaySettingsKeyHandler = null;
    }
    if (this.boundPageTranslationStatusHandler) {
      window.removeEventListener('page-translation-status', this.boundPageTranslationStatusHandler);
      this.boundPageTranslationStatusHandler = null;
    }
    if (this.boundCookieConsentHandler) {
      window.removeEventListener(COOKIE_CONSENT_CHANGE_EVENT, this.boundCookieConsentHandler);
      this.boundCookieConsentHandler = null;
    }
    if (this.boundBeforeUnloadHandler) {
      this.persistExitVisitBaseline();
      window.removeEventListener('beforeunload', this.boundBeforeUnloadHandler);
      window.removeEventListener('pagehide', this.boundBeforeUnloadHandler);
      this.boundBeforeUnloadHandler = null;
    }
    if (this.boundWhatChangedVisibilityHandler) {
      document.removeEventListener('visibilitychange', this.boundWhatChangedVisibilityHandler);
      this.boundWhatChangedVisibilityHandler = null;
    }
    this.ctx.playbackControl?.destroy();
    this.ctx.whatChangedModal?.destroy();
    this.ctx.whatChangedModal = null;
    this.ctx.tvMode?.destroy();
    this.ctx.tvMode = null;
    this.ctx.unifiedSettings?.destroy();
    this.ctx.unifiedSettings = null;
  }

  private setupEventListeners(): void {
    document.getElementById('searchBtn')?.addEventListener('click', () => {
      this.callbacks.updateSearchIndex();
      this.ctx.searchModal?.open();
    });

    document.getElementById('copyLinkBtn')?.addEventListener('click', async () => {
      const shareUrl = this.getShareUrl();
      if (!shareUrl) return;
      const button = document.getElementById('copyLinkBtn');
      try {
        await this.copyToClipboard(shareUrl);
        this.setCopyLinkFeedback(button, 'Copied!');
      } catch (error) {
        console.warn('Failed to copy share link:', error);
        this.setCopyLinkFeedback(button, 'Copy failed');
      }
    });

    window.addEventListener('storage', (e) => {
      if (e.key === STORAGE_KEYS.panels && e.newValue) {
        try {
          this.ctx.panelSettings = JSON.parse(e.newValue) as Record<string, PanelConfig>;
          this.applyPanelSettings();
          this.ctx.unifiedSettings?.refreshPanelToggles();
        } catch (_) {}
      }
      if (e.key === STORAGE_KEYS.liveChannels && e.newValue) {
        const panel = this.ctx.panels['live-news'];
        if (panel && typeof (panel as unknown as { refreshChannelsFromStorage?: () => void }).refreshChannelsFromStorage === 'function') {
          (panel as unknown as { refreshChannelsFromStorage: () => void }).refreshChannelsFromStorage();
        }
      }
      if (e.key === COOKIE_CONSENT_STORAGE_KEY || e.key === null) {
        this.syncSessionFeaturesWithConsent();
      }
    });

    document.getElementById('headerThemeToggle')?.addEventListener('click', () => {
      const next = getCurrentTheme() === 'dark' ? 'light' : 'dark';
      setTheme(next);
      this.updateHeaderThemeIcon();
      this.syncHeaderDisplaySettingsMenu();
      trackThemeChanged(next);
    });

    this.setupHeaderDisplaySettingsMenu();

    const isLocalDev = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
    if (this.ctx.isDesktopApp || isLocalDev) {
      this.ctx.container.querySelectorAll<HTMLAnchorElement>('.variant-option').forEach(link => {
        link.addEventListener('click', (e) => {
          const variant = link.dataset.variant;
          if (variant && variant !== SITE_VARIANT) {
            e.preventDefault();
            trackVariantSwitch(SITE_VARIANT, variant);
            localStorage.setItem('worldmonitor-variant', variant);
            window.location.reload();
          }
        });
      });
    }

    const fullscreenBtn = document.getElementById('fullscreenBtn');
    if (!this.ctx.isDesktopApp && fullscreenBtn) {
      fullscreenBtn.addEventListener('click', () => this.toggleFullscreen());
      this.boundFullscreenHandler = () => {
        fullscreenBtn.textContent = document.fullscreenElement ? '\u26F6' : '\u26F6';
        fullscreenBtn.classList.toggle('active', !!document.fullscreenElement);
      };
      document.addEventListener('fullscreenchange', this.boundFullscreenHandler);
    }

    const regionSelect = document.getElementById('regionSelect') as HTMLSelectElement;
    regionSelect?.addEventListener('change', () => {
      this.ctx.map?.setView(regionSelect.value as MapView);
      trackMapViewChange(regionSelect.value);
    });

    this.boundResizeHandler = () => {
      this.ctx.map?.render();
    };
    window.addEventListener('resize', this.boundResizeHandler);

    this.setupMapResize();

    this.boundVisibilityHandler = () => {
      document.body.classList.toggle('animations-paused', document.hidden);
      if (document.hidden) {
        this.callbacks.setHiddenSince(Date.now());
        mlWorker.unloadOptionalModels();
      } else {
        this.resetIdleTimer();
        this.callbacks.flushStaleRefreshes();
      }
    };
    document.addEventListener('visibilitychange', this.boundVisibilityHandler);

    window.addEventListener('focal-points-ready', () => {
      (this.ctx.panels['cii'] as CIIPanel)?.refresh(true);
    });

    window.addEventListener('theme-changed', () => {
      this.ctx.map?.render();
      this.updateHeaderThemeIcon();
      this.syncHeaderDisplaySettingsMenu();
    });

    window.addEventListener('map-style-changed', () => {
      this.syncHeaderDisplaySettingsMenu();
    });

    if (this.ctx.isDesktopApp) {
      if (this.boundDesktopExternalLinkHandler) {
        document.removeEventListener('click', this.boundDesktopExternalLinkHandler, true);
      }
      this.boundDesktopExternalLinkHandler = (e: MouseEvent) => {
        if (!(e.target instanceof Element)) return;
        const anchor = e.target.closest('a[href]') as HTMLAnchorElement | null;
        if (!anchor) return;
        const href = anchor.href;
        if (!href || href.startsWith('javascript:') || href === '#' || href.startsWith('#')) return;
        try {
          const url = new URL(href, window.location.href);
          if (url.origin === window.location.origin) return;
          e.preventDefault();
          e.stopPropagation();
          void invokeTauri<void>('open_url', { url: url.toString() }).catch(() => {
            window.open(url.toString(), '_blank');
          });
        } catch { /* malformed URL -- let browser handle */ }
      };
      document.addEventListener('click', this.boundDesktopExternalLinkHandler, true);
    }
  }

  private setupIdleDetection(): void {
    this.boundIdleResetHandler = () => {
      if (this.ctx.isIdle) {
        this.ctx.isIdle = false;
        document.body.classList.remove('animations-paused');
      }
      this.resetIdleTimer();
    };

    ['mousedown', 'keydown', 'scroll', 'touchstart', 'mousemove'].forEach(event => {
      document.addEventListener(event, this.boundIdleResetHandler!, { passive: true });
    });

    this.resetIdleTimer();
  }

  resetIdleTimer(): void {
    if (this.idleTimeoutId) {
      clearTimeout(this.idleTimeoutId);
    }
    this.idleTimeoutId = setTimeout(() => {
      if (!document.hidden) {
        this.ctx.isIdle = true;
        document.body.classList.add('animations-paused');
        console.log('[App] User idle - pausing animations to save resources');
      }
    }, this.IDLE_PAUSE_MS);
  }

  setupUrlStateSync(): void {
    if (!this.ctx.map) return;
    const update = debounce(() => {
      const shareUrl = this.getShareUrl();
      if (!shareUrl) return;
      const currentGaDebug = new URLSearchParams(window.location.search).get('ga_debug');
      if (currentGaDebug !== null) {
        const nextUrl = new URL(shareUrl);
        nextUrl.searchParams.set('ga_debug', currentGaDebug);
        history.replaceState(null, '', nextUrl.toString());
      } else {
        history.replaceState(null, '', shareUrl);
      }
    }, 250);

    this.ctx.map.onStateChanged(() => {
      update();
      const regionSelect = document.getElementById('regionSelect') as HTMLSelectElement;
      if (regionSelect && this.ctx.map) {
        const state = this.ctx.map.getState();
        if (regionSelect.value !== state.view) {
          regionSelect.value = state.view;
        }
      }
    });
    update();
  }

  getShareUrl(): string | null {
    if (!this.ctx.map) return null;
    const state = this.ctx.map.getState();
    const center = this.ctx.map.getCenter();
    const baseUrl = `${window.location.origin}${window.location.pathname}`;
    return buildMapUrl(baseUrl, {
      view: state.view,
      zoom: state.zoom,
      center,
      timeRange: state.timeRange,
      layers: state.layers,
      country: this.ctx.countryBriefPage?.isVisible() ? (this.ctx.countryBriefPage.getCode() ?? undefined) : undefined,
    });
  }

  private async copyToClipboard(text: string): Promise<void> {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand('copy');
    document.body.removeChild(textarea);
  }

  private setCopyLinkFeedback(button: HTMLElement | null, message: string): void {
    if (!button) return;
    const originalText = button.textContent ?? '';
    button.textContent = message;
    button.classList.add('copied');
    window.setTimeout(() => {
      button.textContent = originalText;
      button.classList.remove('copied');
    }, 1500);
  }

  toggleFullscreen(): void {
    if (document.fullscreenElement) {
      try { void document.exitFullscreen()?.catch(() => {}); } catch {}
    } else {
      const el = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => void };
      if (el.requestFullscreen) {
        try { void el.requestFullscreen()?.catch(() => {}); } catch {}
      } else if (el.webkitRequestFullscreen) {
        try { el.webkitRequestFullscreen(); } catch {}
      }
    }
  }

  updateHeaderThemeIcon(): void {
    const btn = document.getElementById('headerThemeToggle');
    if (!btn) return;
    const isDark = getCurrentTheme() === 'dark';
    btn.innerHTML = isDark
      ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>'
      : '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1111.21 3 7 7 0 0021 12.79z"/></svg>';
  }

  private setupHeaderDisplaySettingsMenu(): void {
    const btn = document.getElementById('headerDisplaySettingsBtn');
    const menu = document.getElementById('headerDisplaySettingsMenu');
    if (!btn || !menu) return;

    const closeMenu = () => {
      menu.classList.add('hidden');
      btn.setAttribute('aria-expanded', 'false');
      btn.classList.remove('active');
    };

    const toggleMenu = () => {
      const willOpen = menu.classList.contains('hidden');
      if (willOpen) {
        const searchResults = document.getElementById('headerSearchResults');
        searchResults?.classList.add('hidden');
        this.syncHeaderDisplaySettingsMenu();
        menu.classList.remove('hidden');
        btn.setAttribute('aria-expanded', 'true');
        btn.classList.add('active');
      } else {
        closeMenu();
      }
    };

    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleMenu();
    });

    menu.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;

      // Scope lookups to buttons inside the menu so closest() never climbs to <html data-theme-pref="...">
      const styleBtn = target.closest<HTMLElement>('button[data-map-style]');
      if (styleBtn && menu.contains(styleBtn)) {
        const style = styleBtn.dataset.mapStyle as MapBasemapStyle | undefined;
        if (style === 'default' || style === 'satellite') {
          setMapBasemapStyle(style);
          this.syncHeaderDisplaySettingsMenu();
        }
        return;
      }

      const themeBtn = target.closest<HTMLElement>('button[data-theme-pref]');
      if (themeBtn && menu.contains(themeBtn)) {
        const pref = themeBtn.dataset.themePref as ThemePreference | undefined;
        if (pref === 'light' || pref === 'dark' || pref === 'auto') {
          setThemePreference(pref);
          this.updateHeaderThemeIcon();
          this.syncHeaderDisplaySettingsMenu();
          trackThemeChanged(getCurrentTheme());
        }
      }
    });

    const langDropdown = document.getElementById('headerLanguageSelect');
    const langTrigger = document.getElementById('headerLanguageTrigger');
    langTrigger?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!langDropdown) return;
      const isOpen = langDropdown.classList.toggle('open');
      langTrigger.setAttribute('aria-expanded', String(isOpen));
    });
    langDropdown?.addEventListener('click', (e) => {
      const opt = (e.target as HTMLElement).closest<HTMLElement>('.header-settings-lang-option');
      const nextLang = opt?.dataset.lang;
      if (!nextLang) return;
      langDropdown.classList.remove('open');
      langTrigger?.setAttribute('aria-expanded', 'false');
      if (nextLang !== getCurrentLanguage()) {
        const langHint = document.getElementById('headerLanguageCodeHint');
        if (langHint) {
          langHint.textContent = `${nextLang.toUpperCase()} · …`;
        }
        trackLanguageChange(nextLang);
        void changeLanguage(nextLang);
      }
    });

    const headerCookieBtn = document.getElementById('headerCookieSettingsBtn');
    headerCookieBtn?.addEventListener('click', () => {
      closeMenu();
      CookieConsent.openPreferences();
    });

    const footerCookieBtn = document.getElementById('footerCookieSettingsBtn');
    footerCookieBtn?.addEventListener('click', () => {
      CookieConsent.openPreferences();
    });

    this.boundPageTranslationStatusHandler = () => {
      this.syncHeaderDisplaySettingsMenu();
    };
    window.addEventListener('page-translation-status', this.boundPageTranslationStatusHandler);

    this.boundDisplaySettingsOutsideHandler = (e: MouseEvent) => {
      if (menu.classList.contains('hidden')) return;
      const target = e.target as Node | null;
      if (target && (menu.contains(target) || btn.contains(target))) return;
      closeMenu();
    };
    document.addEventListener('mousedown', this.boundDisplaySettingsOutsideHandler);

    this.boundDisplaySettingsKeyHandler = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !menu.classList.contains('hidden')) {
        closeMenu();
      }
    };
    document.addEventListener('keydown', this.boundDisplaySettingsKeyHandler);

    this.syncHeaderDisplaySettingsMenu();
  }

  private syncHeaderDisplaySettingsMenu(): void {
    const menu = document.getElementById('headerDisplaySettingsMenu');
    if (!menu) return;

    const themePref = getThemePreference();
    const effectiveTheme = getCurrentTheme();
    const mapStyle = getMapBasemapStyle();

    menu.querySelectorAll<HTMLElement>('[data-theme-pref]').forEach((el) => {
      const active = el.dataset.themePref === themePref;
      el.classList.toggle('active', active);
      el.setAttribute('aria-checked', String(active));
    });

    const autoHint = document.getElementById('headerThemeAutoHint');
    if (autoHint) {
      autoHint.textContent = themePref === 'auto'
        ? `System (${effectiveTheme === 'dark' ? 'Dark' : 'Light'})`
        : '';
    }

    menu.querySelectorAll<HTMLElement>('[data-map-style]').forEach((el) => {
      const active = el.dataset.mapStyle === mapStyle;
      el.classList.toggle('active', active);
      el.setAttribute('aria-checked', String(active));
    });

    const currentLang = getCurrentLanguage();
    const langDropdown = document.getElementById('headerLanguageSelect');
    if (langDropdown) {
      langDropdown.querySelectorAll<HTMLElement>('.header-settings-lang-option').forEach((opt) => {
        const isSelected = opt.dataset.lang === currentLang;
        opt.classList.toggle('selected', isSelected);
        opt.setAttribute('aria-selected', String(isSelected));
      });
    }
    const langHint = document.getElementById('headerLanguageCodeHint');
    if (langHint) {
      const status = getPageTranslationStatus();
      langHint.textContent = status.translating
        ? `${currentLang.toUpperCase()} · …`
        : currentLang.toUpperCase();
    }
  }

  startHeaderClock(): void {
    const el = document.getElementById('headerClock');
    if (!el) return;
    const localTimeFmt = new Intl.DateTimeFormat('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
      timeZoneName: 'short',
    });

    el.innerHTML = '<span class="header-clock-utc"></span><span class="header-clock-sep"> | </span><span class="header-clock-local"></span>';
    const utcEl = el.querySelector('.header-clock-utc') as HTMLElement | null;
    const localEl = el.querySelector('.header-clock-local') as HTMLElement | null;

    const tick = () => {
      const now = new Date();
      const utcText = now.toUTCString().replace('GMT', 'UTC');
      let localText: string;
      try {
        localText = localTimeFmt.format(now);
      } catch {
        const hh = String(now.getHours()).padStart(2, '0');
        const mm = String(now.getMinutes()).padStart(2, '0');
        const ss = String(now.getSeconds()).padStart(2, '0');
        localText = `${hh}:${mm}:${ss} LOCAL`;
      }
      if (utcEl && localEl) {
        utcEl.textContent = utcText;
        localEl.textContent = localText;
      } else {
        el.textContent = `${utcText} | ${localText}`;
      }
    };
    tick();
    this.clockIntervalId = setInterval(tick, 1000);
  }

  setupMobileWarning(): void {
    // Disabled - mobile view warning popup removed per user request
  }

  setupStatusPanel(): void {
    this.ctx.statusPanel = new StatusPanel();
    const headerLeft = this.ctx.container.querySelector('.header-left');
    if (headerLeft) {
      headerLeft.appendChild(this.ctx.statusPanel.getElement());
    }
  }

  setupPizzIntIndicator(): void {
    if (SITE_VARIANT === 'tech' || SITE_VARIANT === 'finance' || SITE_VARIANT === 'happy') return;

    this.ctx.pizzintIndicator = new PizzIntIndicator();
    const headerLeft = this.ctx.container.querySelector('.header-left');
    if (headerLeft) {
      headerLeft.appendChild(this.ctx.pizzintIndicator.getElement());
    }
  }

  setupExportPanel(): void {
    this.ctx.exportPanel = new ExportPanel(() => ({
      news: this.ctx.latestClusters.length > 0 ? this.ctx.latestClusters : this.ctx.allNews,
      markets: this.ctx.latestMarkets,
      predictions: this.ctx.latestPredictions,
      timestamp: Date.now(),
    }));

    const headerRight = this.ctx.container.querySelector('.header-right');
    if (headerRight) {
      headerRight.insertBefore(this.ctx.exportPanel.getElement(), headerRight.firstChild);
    }
  }

  setupUnifiedSettings(): void {
    this.ctx.unifiedSettings = new UnifiedSettings({
      getPanelSettings: () => this.ctx.panelSettings,
      togglePanel: (key: string) => {
        const config = this.ctx.panelSettings[key];
        if (config) {
          config.enabled = !config.enabled;
          trackPanelToggled(key, config.enabled);
          saveToStorage(STORAGE_KEYS.panels, this.ctx.panelSettings);
          this.applyPanelSettings();
        }
      },
      getDisabledSources: () => this.ctx.disabledSources,
      toggleSource: (name: string) => {
        if (this.ctx.disabledSources.has(name)) {
          this.ctx.disabledSources.delete(name);
        } else {
          this.ctx.disabledSources.add(name);
        }
        saveToStorage(STORAGE_KEYS.disabledFeeds, Array.from(this.ctx.disabledSources));
      },
      setSourcesEnabled: (names: string[], enabled: boolean) => {
        for (const name of names) {
          if (enabled) this.ctx.disabledSources.delete(name);
          else this.ctx.disabledSources.add(name);
        }
        saveToStorage(STORAGE_KEYS.disabledFeeds, Array.from(this.ctx.disabledSources));
      },
      getAllSourceNames: () => this.getAllSourceNames(),
      getLocalizedPanelName: (key: string, fallback: string) => this.getLocalizedPanelName(key, fallback),
      isDesktopApp: this.ctx.isDesktopApp,
    });

    const mount = document.getElementById('unifiedSettingsMount');
    if (mount) {
      mount.appendChild(this.ctx.unifiedSettings.getButton());
    }
  }

  setupPlaybackControl(): void {
    if (this.ctx.isMobile) return;
    this.ctx.playbackControl = new PlaybackControl();
    this.ctx.playbackControl.setTimelineSummaryProvider((windowMs, cursorMs) =>
      this.ctx.map?.getReplayTimelineSummary(windowMs, cursorMs) ?? null,
    );
    let lastNewsFilterAt = 0;
    let lastNewsFilterCursor = -1;
    let lastNewsFilterWindow = -1;
    this.ctx.playbackControl.onTimelineChange((state) => {
      if (state?.active) {
        this.ctx.isPlaybackMode = true;
        this.ctx.map?.setReplayState({
          active: true,
          cursorMs: state.cursorMs,
          windowMs: state.windowMs,
          milFilter: state.milFilter,
          showProjected: state.showProjected,
          isPlaying: state.isPlaying,
        });
        const now = performance.now();
        const windowChanged = state.windowMs !== lastNewsFilterWindow;
        const jumped = lastNewsFilterCursor < 0 || Math.abs(state.cursorMs - lastNewsFilterCursor) >= 60_000;
        if (windowChanged || (jumped && now - lastNewsFilterAt >= 500) || (!state.isPlaying && now - lastNewsFilterAt >= 120)) {
          lastNewsFilterAt = now;
          lastNewsFilterCursor = state.cursorMs;
          lastNewsFilterWindow = state.windowMs;
          this.filterNewsPanelsForReplay(state.cursorMs, state.windowMs);
        }
      } else {
        lastNewsFilterAt = 0;
        lastNewsFilterCursor = -1;
        lastNewsFilterWindow = -1;
        this.ctx.isPlaybackMode = false;
        this.ctx.map?.setReplayState(null);
        this.restoreNewsPanelsFromReplay();
      }
    });
    this.ctx.playbackControl.onSnapshot((snapshot) => {
      if (snapshot) {
        this.ctx.isPlaybackMode = true;
        this.restoreSnapshot(snapshot);
      } else {
        this.ctx.isPlaybackMode = false;
        this.ctx.map?.setReplayState(null);
        this.restoreNewsPanelsFromReplay();
        void this.callbacks.loadAllData();
      }
    });

    this.ctx.map?.setOnExitReplay(() => {
      this.ctx.playbackControl?.exitReplay();
    });

    // Hydrate military & ship traffic replay timelines from any previously saved IndexedDB snapshots
    if (CookieConsent.hasConsent()) {
      void getSnapshots()
        .then((snapshots) => {
          if (this.ctx.isDestroyed || snapshots.length === 0) return;
          const milFrames = snapshots
            .filter((s) => (s.militaryFlights?.length ?? 0) > 0 || (s.militaryVessels?.length ?? 0) > 0)
            .map((s) => ({
              timestamp: s.timestamp,
              flights: (s.militaryFlights ?? []) as MilitaryFlight[],
              vessels: (s.militaryVessels ?? []) as MilitaryVessel[],
            }));
          if (milFrames.length > 0) {
            this.ctx.map?.hydrateMilitaryReplaySnapshots(milFrames);
          }

          const shipFrames = snapshots
            .filter((s) => (s.aisDensity?.length ?? 0) > 0 || (s.aisDisruptions?.length ?? 0) > 0)
            .map((s) => ({
              timestamp: s.timestamp,
              density: (s.aisDensity ?? []) as AisDensityZone[],
              disruptions: (s.aisDisruptions ?? []) as AisDisruptionEvent[],
            }));
          if (shipFrames.length > 0) {
            this.ctx.map?.hydrateShipTrafficReplaySnapshots(shipFrames);
          }
        })
        .catch(() => { /* ignore snapshot read failures */ });
    }

    const headerActions = this.ctx.container.querySelector('#mapHeaderActions')
      ?? this.ctx.container.querySelector('.header-right');
    if (headerActions) {
      const searchWrap = headerActions.querySelector('#headerSearchWrap');
      headerActions.insertBefore(
        this.ctx.playbackControl.getElement(),
        searchWrap ?? headerActions.firstChild,
      );
    }
  }

  private filterNewsPanelsForReplay(cursorMs: number, windowMs: number): void {
    const startMs = cursorMs - windowMs;
    for (const [category, panel] of Object.entries(this.ctx.newsPanels)) {
      const items = this.ctx.newsByCategory[category];
      if (!items || items.length === 0) continue;
      const filtered = items.filter((item) => {
        const ts = item.pubDate instanceof Date ? item.pubDate.getTime() : new Date(item.pubDate).getTime();
        if (!Number.isFinite(ts)) return false;
        return ts >= startMs && ts <= cursorMs;
      });
      panel.renderNews(filtered);
    }
  }

  private restoreNewsPanelsFromReplay(): void {
    for (const [category, panel] of Object.entries(this.ctx.newsPanels)) {
      const items = this.ctx.newsByCategory[category];
      if (items) {
        panel.renderNews(items);
      }
    }
  }

  setupWhatChanged(): void {
    if (!this.boundCookieConsentHandler) {
      this.boundCookieConsentHandler = () => {
        this.syncSessionFeaturesWithConsent();
      };
      window.addEventListener(COOKIE_CONSENT_CHANGE_EVENT, this.boundCookieConsentHandler);
    }

    if (!CookieConsent.hasConsent()) {
      if (CookieConsent.getPreferences() !== null) {
        clearVisitBaseline();
      }
      return;
    }

    this.mountWhatChanged();
  }

  private syncSessionFeaturesWithConsent(): void {
    if (this.ctx.isDestroyed) return;

    if (CookieConsent.hasConsent()) {
      if (!this.ctx.isMobile && !this.ctx.whatChangedModal) {
        this.mountWhatChanged();
        this.refreshWhatChanged(true);
      }
      if (this.snapshotSavingRequested && !this.snapshotIntervalId) {
        this.startSnapshotSaving();
      }
      return;
    }

    this.teardownWhatChanged(true);
    if (this.snapshotIntervalId) {
      clearInterval(this.snapshotIntervalId);
      this.snapshotIntervalId = null;
    }
  }

  private mountWhatChanged(): void {
    if (this.ctx.isMobile || this.ctx.whatChangedModal || !CookieConsent.hasConsent()) return;
    this.previousVisitBaseline = loadVisitBaseline();
    this.ctx.whatChangedModal = new WhatChangedModal({
      onFlyTo: (lat, lon) => {
        this.ctx.map?.setCenter(lat, lon, 6);
      },
      onSelectCountry: (code, name) => {
        this.callbacks.openCountryBrief?.(code, name);
      },
      onRefresh: () => {
        this.refreshWhatChanged(false);
      },
      onAcknowledge: () => {
        if (!CookieConsent.hasConsent()) return;
        const current = this.captureCurrentVisitSnapshot().snapshot;
        this.previousVisitBaseline = current;
        this.latestCapturedSnapshot = current;
        saveVisitBaseline(current);
        this.refreshWhatChanged(false);
      },
    });

    const headerActions = this.ctx.container.querySelector('#mapHeaderActions')
      ?? this.ctx.container.querySelector('.header-right');
    if (headerActions) {
      const searchWrap = headerActions.querySelector('#headerSearchWrap');
      const playbackEl = this.ctx.playbackControl?.getElement();
      if (playbackEl && playbackEl.parentElement === headerActions) {
        headerActions.insertBefore(this.ctx.whatChangedModal.getButton(), playbackEl.nextSibling);
      } else {
        headerActions.insertBefore(
          this.ctx.whatChangedModal.getButton(),
          searchWrap ?? headerActions.firstChild,
        );
      }
    }

    // Persist current state as baseline when the user leaves/hides the tab so the next session gets an accurate diff
    this.boundBeforeUnloadHandler = () => {
      this.persistExitVisitBaseline();
    };
    this.boundWhatChangedVisibilityHandler = () => {
      if (document.visibilityState === 'hidden') {
        this.persistExitVisitBaseline();
      }
    };
    window.addEventListener('beforeunload', this.boundBeforeUnloadHandler);
    window.addEventListener('pagehide', this.boundBeforeUnloadHandler);
    document.addEventListener('visibilitychange', this.boundWhatChangedVisibilityHandler);
  }

  private teardownWhatChanged(clearStoredBaseline = false): void {
    if (this.boundBeforeUnloadHandler) {
      window.removeEventListener('beforeunload', this.boundBeforeUnloadHandler);
      window.removeEventListener('pagehide', this.boundBeforeUnloadHandler);
      this.boundBeforeUnloadHandler = null;
    }
    if (this.boundWhatChangedVisibilityHandler) {
      document.removeEventListener('visibilitychange', this.boundWhatChangedVisibilityHandler);
      this.boundWhatChangedVisibilityHandler = null;
    }
    this.ctx.whatChangedModal?.destroy();
    this.ctx.whatChangedModal = null;
    this.previousVisitBaseline = null;
    this.latestCapturedSnapshot = null;
    if (clearStoredBaseline) {
      clearVisitBaseline();
    }
  }

  private persistExitVisitBaseline(): void {
    if (this.ctx.isPlaybackMode || !CookieConsent.hasConsent()) return;
    try {
      const { snapshot } = this.captureCurrentVisitSnapshot();
      if (hasMeaningfulSnapshotData(snapshot)) {
        this.latestCapturedSnapshot = snapshot;
        saveVisitBaseline(snapshot);
        return;
      }
    } catch (err) {
      console.warn('[WhatChanged] Exit snapshot capture failed, falling back to cached snapshot:', err);
    }
    if (this.latestCapturedSnapshot && hasMeaningfulSnapshotData(this.latestCapturedSnapshot)) {
      saveVisitBaseline({ ...this.latestCapturedSnapshot, savedAt: Date.now() });
    }
  }

  private captureCurrentVisitSnapshot(): { snapshot: VisitBaselineSnapshot; details: CurrentVisitDetails } {
    const now = Date.now();
    const ciiScores: VisitBaselineSnapshot['ciiScores'] = {};
    try {
      for (const c of calculateCII()) {
        ciiScores[c.code] = { code: c.code, name: c.name, score: c.score, level: c.level };
      }
    } catch { /* ignore if CII not ready */ }

    const hotspotLevels = this.ctx.map?.getHotspotLevels() ?? {};

    const cableHealth: VisitBaselineSnapshot['cableHealth'] = {};
    const cableNames: Record<string, string> = {};
    for (const c of UNDERSEA_CABLES) cableNames[c.id] = c.name;
    try {
      for (const [id, rec] of Object.entries(getCableHealthMap())) {
        cableHealth[id] = { status: rec.status, score: rec.score };
      }
    } catch { /* ignore */ }

    const outages: VisitEventItem[] = (this.ctx.intelligenceCache.outages ?? []).map((o) => ({
      id: o.id,
      title: o.title || o.country || 'Internet Outage',
      detail: [o.country, o.severity].filter(Boolean).join(' · '),
      category: 'outage',
      severity: o.severity === 'total' ? 'high' : 'medium',
      lat: (o as any).lat ?? (o as any).location?.latitude,
      lon: (o as any).lon ?? (o as any).location?.longitude,
    }));

    const earthquakes: VisitEventItem[] = (this.ctx.intelligenceCache.earthquakes ?? [])
      .filter((q) => (q.magnitude || 0) >= 4.5)
      .map((q) => ({
        id: q.id,
        title: `M${(q.magnitude || 0).toFixed(1)} Earthquake`,
        detail: q.place || '',
        category: 'earthquake',
        severity: (q.magnitude || 0) >= 5.5 ? 'high' : 'medium',
        lat: q.location?.latitude,
        lon: q.location?.longitude,
      }));

    const conflicts: VisitEventItem[] = (this.ctx.intelligenceCache.humanConflict ?? []).map((ev) => ({
      id: ev.id,
      title: ev.title || ev.category || 'Armed Conflict',
      detail: [ev.country, ev.fatalities ? `${ev.fatalities} fatalities` : ev.category].filter(Boolean).join(' · '),
      category: 'conflict',
      severity: 'high',
      lat: Number(ev.lat),
      lon: Number(ev.lon),
    }));

    const protests: VisitEventItem[] = (this.ctx.intelligenceCache.protests?.events ?? []).map((p) => ({
      id: p.id,
      title: p.title || p.city || p.country || 'Social Unrest',
      detail: [p.city, p.country, p.severity].filter(Boolean).join(' · '),
      category: 'protest',
      severity: p.severity === 'high' ? 'high' : 'medium',
      lat: p.lat,
      lon: p.lon,
    }));

    const cyberThreats: VisitEventItem[] = (this.ctx.cyberThreatsCache ?? []).map((c) => ({
      id: c.id,
      title: c.indicator || c.type || 'Cyber Threat',
      detail: [c.country, c.severity].filter(Boolean).join(' · '),
      category: 'cyber',
      severity: c.severity === 'critical' || c.severity === 'high' ? 'high' : 'medium',
      lat: c.lat,
      lon: c.lon,
    }));

    const headlines: VisitEventItem[] = this.ctx.latestClusters.slice(0, 60).map((cl) => ({
      id: cl.id || cl.primaryTitle.toLowerCase().slice(0, 80),
      title: cl.primaryTitle,
      detail: `${cl.primarySource}${cl.sourceCount > 1 ? ` · ${cl.sourceCount} sources` : ''}`,
      category: 'headline',
      severity: cl.threat?.level === 'critical' || cl.threat?.level === 'high' ? 'high' : 'info',
    }));

    const fireSnap = this.ctx.map?.getFireDataSnapshot() ?? { total: 0, byRegion: {} };
    const mil = this.ctx.intelligenceCache.military;

    const snapshot: VisitBaselineSnapshot = {
      version: 1,
      savedAt: now,
      ciiScores,
      hotspotLevels,
      cableHealth,
      outageIds: outages.map((o) => o.id).slice(0, 300),
      earthquakeIds: earthquakes.map((q) => q.id).slice(0, 300),
      conflictIds: conflicts.map((c) => c.id).slice(0, 500),
      protestIds: protests.map((p) => p.id).slice(0, 500),
      cyberThreatIds: cyberThreats.map((c) => c.id).slice(0, 500),
      headlineKeys: headlines.map((h) => h.id).slice(0, 300),
      fireCount: fireSnap.total,
      fireRegions: fireSnap.byRegion,
      militaryFlightCount: mil?.flights.length ?? 0,
      militaryVesselCount: mil?.vessels.length ?? 0,
    };

    return {
      snapshot,
      details: {
        outages,
        earthquakes,
        conflicts,
        protests,
        cyberThreats,
        headlines,
        cableNames,
      },
    };
  }

  public refreshWhatChanged(showReturningBanner = false): void {
    if (!this.ctx.whatChangedModal || this.ctx.isPlaybackMode || !CookieConsent.hasConsent()) return;
    const { snapshot, details } = this.captureCurrentVisitSnapshot();
    if (hasMeaningfulSnapshotData(snapshot)) {
      this.latestCapturedSnapshot = snapshot;
    }

    if (!this.previousVisitBaseline && hasMeaningfulSnapshotData(snapshot)) {
      saveVisitBaseline(snapshot);
    }

    const report = computeWhatChangedDiff(this.previousVisitBaseline, snapshot, details);
    this.ctx.whatChangedModal.updateReport(report, showReturningBanner);
  }

  setupSnapshotSaving(): void {
    this.snapshotSavingRequested = true;
    if (!CookieConsent.hasConsent()) return;
    this.startSnapshotSaving();
  }

  private startSnapshotSaving(): void {
    if (this.snapshotIntervalId || !CookieConsent.hasConsent()) return;
    const saveCurrentSnapshot = async () => {
      if (this.ctx.isPlaybackMode || this.ctx.isDestroyed || !CookieConsent.hasConsent()) return;

      const marketPrices: Record<string, number> = {};
      this.ctx.latestMarkets.forEach(m => {
        if (m.price !== null) marketPrices[m.symbol] = m.price;
      });

      const military = this.ctx.intelligenceCache.military;
      const aisSnap = this.ctx.map?.getAisDataSnapshot();
      await saveSnapshot({
        timestamp: Date.now(),
        events: this.ctx.latestClusters,
        marketPrices,
        predictions: this.ctx.latestPredictions.map(p => ({
          title: p.title,
          yesPrice: p.yesPrice
        })),
        hotspotLevels: this.ctx.map?.getHotspotLevels() ?? {},
        militaryFlights: military?.flights ?? [],
        militaryVessels: military?.vessels ?? [],
        aisDensity: aisSnap?.density ?? [],
        aisDisruptions: aisSnap?.disruptions ?? [],
      });
    };

    void saveCurrentSnapshot().catch((e) => console.warn('[Snapshot] save failed:', e));
    this.snapshotIntervalId = setInterval(() => void saveCurrentSnapshot().catch((e) => console.warn('[Snapshot] save failed:', e)), 15 * 60 * 1000);
  }

  restoreSnapshot(snapshot: DashboardSnapshot): void {
    for (const panel of Object.values(this.ctx.newsPanels)) {
      panel.showLoading();
    }

    const events = snapshot.events as ClusteredEvent[];
    this.ctx.latestClusters = events;

    const predictions = snapshot.predictions.map((p, i) => ({
      id: `snap-${i}`,
      title: p.title,
      yesPrice: p.yesPrice,
      noPrice: 100 - p.yesPrice,
      volume24h: 0,
      liquidity: 0,
    }));
    this.ctx.latestPredictions = predictions;
    (this.ctx.panels['polymarket'] as PredictionPanel | undefined)?.renderPredictions(predictions);

    this.ctx.map?.setHotspotLevels(snapshot.hotspotLevels);

    if ((snapshot.militaryFlights?.length ?? 0) > 0 || (snapshot.militaryVessels?.length ?? 0) > 0) {
      this.ctx.map?.hydrateMilitaryReplaySnapshots([{
        timestamp: snapshot.timestamp,
        flights: (snapshot.militaryFlights ?? []) as MilitaryFlight[],
        vessels: (snapshot.militaryVessels ?? []) as MilitaryVessel[],
      }]);
    }
    if ((snapshot.aisDensity?.length ?? 0) > 0 || (snapshot.aisDisruptions?.length ?? 0) > 0) {
      this.ctx.map?.hydrateShipTrafficReplaySnapshots([{
        timestamp: snapshot.timestamp,
        density: (snapshot.aisDensity ?? []) as AisDensityZone[],
        disruptions: (snapshot.aisDisruptions ?? []) as AisDisruptionEvent[],
      }]);
    }
  }

  setupMapLayerHandlers(): void {
    this.ctx.map?.setOnLayerChange((layer, enabled, source) => {
      console.log(`[App.onLayerChange] ${layer}: ${enabled} (${source})`);
      trackMapLayerToggle(layer, enabled, source);
      this.ctx.mapLayers[layer] = enabled;
      saveToStorage(STORAGE_KEYS.mapLayers, this.ctx.mapLayers);

      const sourceIds = LAYER_TO_SOURCE[layer];
      if (sourceIds) {
        for (const sourceId of sourceIds) {
          dataFreshness.setEnabled(sourceId, enabled);
        }
      }

      if (layer === 'ais') {
        if (enabled) {
          this.ctx.map?.setLayerLoading('ais', true);
          initAisStream();
          this.callbacks.waitForAisData();
        } else {
          disconnectAisStream();
        }
        return;
      }

      if (enabled) {
        this.callbacks.loadDataForLayer(layer);
      }
    });
  }

  setupPanelViewTracking(): void {
    const viewedPanels = new Set<string>();
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting && entry.intersectionRatio >= 0.3) {
          const id = (entry.target as HTMLElement).dataset.panel;
          if (id && !viewedPanels.has(id)) {
            viewedPanels.add(id);
            trackPanelView(id);
          }
        }
      }
    }, { threshold: 0.3 });

    const grid = document.getElementById('panelsGrid');
    if (grid) {
      for (const child of Array.from(grid.children)) {
        if ((child as HTMLElement).dataset.panel) {
          observer.observe(child);
        }
      }
    }
  }

  showToast(msg: string): void {
    document.querySelector('.toast-notification')?.remove();
    const el = document.createElement('div');
    el.className = 'toast-notification';
    el.textContent = msg;
    document.body.appendChild(el);
    requestAnimationFrame(() => el.classList.add('visible'));
    setTimeout(() => { el.classList.remove('visible'); setTimeout(() => el.remove(), 300); }, 3000);
  }

  shouldShowIntelligenceNotifications(): boolean {
    return !this.ctx.isMobile && !!this.ctx.findingsBadge?.isPopupEnabled();
  }

  setupMapResize(): void {
    const mapSection = document.getElementById('mapSection');
    const resizeHandle = document.getElementById('mapResizeHandle');
    if (!mapSection || !resizeHandle) return;

    const getMinHeight = () => (window.innerWidth >= 2000 ? 320 : 400);
    const getMaxHeight = () => Math.max(getMinHeight(), window.innerHeight - 60);

    const savedHeight = localStorage.getItem('map-height');
    if (savedHeight) {
      const numeric = Number.parseInt(savedHeight, 10);
      if (Number.isFinite(numeric)) {
        const clamped = Math.max(getMinHeight(), Math.min(numeric, getMaxHeight()));
        mapSection.style.height = `${clamped}px`;
        if (clamped !== numeric) {
          localStorage.setItem('map-height', `${clamped}px`);
        }
      } else {
        localStorage.removeItem('map-height');
      }
    }

    let isResizing = false;
    let startY = 0;
    let startHeight = 0;

    resizeHandle.addEventListener('mousedown', (e) => {
      isResizing = true;
      startY = e.clientY;
      startHeight = mapSection.offsetHeight;
      mapSection.classList.add('resizing');
      document.body.style.cursor = 'ns-resize';
      e.preventDefault();
    });

    document.addEventListener('mousemove', (e) => {
      if (!isResizing) return;
      const deltaY = e.clientY - startY;
      const newHeight = Math.max(getMinHeight(), Math.min(startHeight + deltaY, getMaxHeight()));
      mapSection.style.height = `${newHeight}px`;
      this.ctx.map?.render();
    });

    document.addEventListener('mouseup', () => {
      if (!isResizing) return;
      isResizing = false;
      mapSection.classList.remove('resizing');
      document.body.style.cursor = '';
      localStorage.setItem('map-height', mapSection.style.height);
      this.ctx.map?.render();
    });
  }


  getLocalizedPanelName(panelKey: string, fallback: string): string {
    if (panelKey === 'runtime-config') {
      return t('modals.runtimeConfig.title');
    }
    const key = panelKey.replace(/-([a-z])/g, (_match, group: string) => group.toUpperCase());
    const lookup = `panels.${key}`;
    const localized = t(lookup);
    return localized === lookup ? fallback : localized;
  }

  getAllSourceNames(): string[] {
    const sources = new Set<string>();
    Object.values(FEEDS).forEach(feeds => {
      if (feeds) feeds.forEach(f => sources.add(f.name));
    });
    INTEL_SOURCES.forEach(f => sources.add(f.name));
    return Array.from(sources).sort((a, b) => a.localeCompare(b));
  }

  applyPanelSettings(): void {
    Object.entries(this.ctx.panelSettings).forEach(([key, config]) => {
      if (key === 'map') {
        const mapSection = document.getElementById('mapSection');
        if (mapSection) {
          mapSection.classList.toggle('hidden', !config.enabled);
        }
        return;
      }
      const panel = this.ctx.panels[key];
      if (panel) {
        panel.toggle(config.enabled);
      } else if (config.enabled) {
        void this.callbacks.ensurePanel?.(key);
      }
    });
  }
}
