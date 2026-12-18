export const COOKIE_CONSENT_STORAGE_KEY = 'wm-cookie-consent';
export const COOKIE_CONSENT_CHANGE_EVENT = 'wm-cookie-consent-change';
export const COOKIE_POLICY_URL = 'https://www.c-four.org/privacy-policy.html#cookies';
export const COOKIE_CONSENT_VERSION = 2;

export type CookieConsentCategory = 'functional' | 'analytics' | 'advertising';
export type CookieConsentStatus = 'accepted' | 'rejected' | 'customized' | null;

export interface CookieConsentPreferences {
  version: number;
  updatedAt: number;
  functional: boolean;
  analytics: boolean;
  advertising: boolean;
}

export interface CookieConsentChangeDetail {
  status: Exclude<CookieConsentStatus, null>;
  preferences: CookieConsentPreferences;
}

export interface CookieConsentOptions {
  onAccept?: (prefs: CookieConsentPreferences) => void;
  onReject?: (prefs: CookieConsentPreferences) => void;
  onSave?: (prefs: CookieConsentPreferences) => void;
}

function buildPreferences(
  categories: Pick<CookieConsentPreferences, CookieConsentCategory>,
): CookieConsentPreferences {
  return {
    version: COOKIE_CONSENT_VERSION,
    updatedAt: Date.now(),
    functional: Boolean(categories.functional),
    analytics: Boolean(categories.analytics),
    advertising: Boolean(categories.advertising),
  };
}

function deriveStatus(prefs: CookieConsentPreferences): Exclude<CookieConsentStatus, null> {
  if (prefs.functional && prefs.analytics && prefs.advertising) return 'accepted';
  if (!prefs.functional && !prefs.analytics && !prefs.advertising) return 'rejected';
  return 'customized';
}

export class CookieConsent {
  private static activeBanner: CookieConsent | null = null;
  private static activeModalEl: HTMLElement | null = null;
  private static activeModalKeydown: ((e: KeyboardEvent) => void) | null = null;

  private element: HTMLElement;
  private options: CookieConsentOptions;

  constructor(options: CookieConsentOptions = {}) {
    this.options = options;
    CookieConsent.activeBanner = this;

    this.element = document.createElement('div');
    this.element.className = 'cookie-consent-overlay';
    this.element.setAttribute('role', 'region');
    this.element.setAttribute('aria-label', 'Cookie Consent');
    this.element.innerHTML = `
      <div class="cookie-consent-banner">
        <div class="cookie-consent-content">
          <div class="cookie-consent-title">Cookie Preferences</div>
          <div class="cookie-consent-text">
            We use essential storage to run the dashboard and optional cookies/storage for session change tracking, analytics, and advertising.
            Manage your choices anytime via Cookie Settings or read our
            <a href="${COOKIE_POLICY_URL}" target="_blank" rel="noopener noreferrer" class="cookie-policy-link">Privacy &amp; Cookie Policy</a>.
          </div>
        </div>
        <div class="cookie-consent-actions">
          <button type="button" class="cookie-btn cookie-customize-btn">Customize</button>
          <button type="button" class="cookie-btn cookie-reject-btn">Reject Non-Essential</button>
          <button type="button" class="cookie-btn cookie-accept-btn">Accept All</button>
        </div>
      </div>
    `;

    document.body.appendChild(this.element);
    this.setupEventListeners();
  }

  private setupEventListeners(): void {
    this.element.querySelector('.cookie-accept-btn')?.addEventListener('click', () => {
      const prefs = CookieConsent.savePreferences({
        functional: true,
        analytics: true,
        advertising: true,
      });
      this.hide();
      this.options.onAccept?.(prefs);
      this.options.onSave?.(prefs);
    });

    this.element.querySelector('.cookie-reject-btn')?.addEventListener('click', () => {
      const prefs = CookieConsent.savePreferences({
        functional: false,
        analytics: false,
        advertising: false,
      });
      this.hide();
      this.options.onReject?.(prefs);
      this.options.onSave?.(prefs);
    });

    this.element.querySelector('.cookie-customize-btn')?.addEventListener('click', () => {
      CookieConsent.openPreferences({
        onSave: (prefs) => {
          this.hide();
          const status = deriveStatus(prefs);
          if (status === 'accepted') this.options.onAccept?.(prefs);
          else if (status === 'rejected') this.options.onReject?.(prefs);
          this.options.onSave?.(prefs);
        },
      });
    });
  }

  public show(): void {
    setTimeout(() => {
      this.element.classList.add('visible');
    }, 100);
  }

  public hide(): void {
    if (CookieConsent.activeBanner === this) {
      CookieConsent.activeBanner = null;
    }
    this.element.classList.remove('visible');
    setTimeout(() => {
      this.element.remove();
    }, 400);
  }

  public static savePreferences(
    categories: Pick<CookieConsentPreferences, CookieConsentCategory>,
  ): CookieConsentPreferences {
    const prefs = buildPreferences(categories);
    const status = deriveStatus(prefs);
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(COOKIE_CONSENT_STORAGE_KEY, JSON.stringify(prefs));
      }
    } catch { /* ignore storage errors */ }

    if (typeof window !== 'undefined') {
      const detail: CookieConsentChangeDetail = { status, preferences: prefs };
      window.dispatchEvent(new CustomEvent<CookieConsentChangeDetail>(COOKIE_CONSENT_CHANGE_EVENT, { detail }));
    }
    return prefs;
  }

  public static getPreferences(): CookieConsentPreferences | null {
    try {
      if (typeof localStorage === 'undefined') return null;
      const raw = localStorage.getItem(COOKIE_CONSENT_STORAGE_KEY);
      if (!raw) return null;
      if (raw === 'accepted') {
        return {
          version: 1,
          updatedAt: 0,
          functional: true,
          analytics: true,
          advertising: true,
        };
      }
      if (raw === 'rejected') {
        return {
          version: 1,
          updatedAt: 0,
          functional: false,
          analytics: false,
          advertising: false,
        };
      }
      if (raw.startsWith('{')) {
        const parsed = JSON.parse(raw) as Partial<CookieConsentPreferences>;
        if (
          typeof parsed === 'object' &&
          parsed !== null &&
          typeof parsed.functional === 'boolean' &&
          typeof parsed.analytics === 'boolean' &&
          typeof parsed.advertising === 'boolean'
        ) {
          return {
            version: typeof parsed.version === 'number' ? parsed.version : COOKIE_CONSENT_VERSION,
            updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
            functional: parsed.functional,
            analytics: parsed.analytics,
            advertising: parsed.advertising,
          };
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  public static getConsentStatus(): CookieConsentStatus {
    const prefs = CookieConsent.getPreferences();
    if (!prefs) return null;
    return deriveStatus(prefs);
  }

  public static hasCategoryConsent(category: CookieConsentCategory): boolean {
    const prefs = CookieConsent.getPreferences();
    return Boolean(prefs?.[category]);
  }

  public static hasConsent(): boolean {
    return CookieConsent.hasCategoryConsent('functional');
  }

  public static closePreferences(): void {
    if (CookieConsent.activeModalKeydown) {
      document.removeEventListener('keydown', CookieConsent.activeModalKeydown);
      CookieConsent.activeModalKeydown = null;
    }
    if (CookieConsent.activeModalEl) {
      CookieConsent.activeModalEl.remove();
      CookieConsent.activeModalEl = null;
    }
  }

  public static openPreferences(callbacks: { onSave?: (prefs: CookieConsentPreferences) => void } = {}): void {
    CookieConsent.closePreferences();

    const current = CookieConsent.getPreferences() ?? {
      version: COOKIE_CONSENT_VERSION,
      updatedAt: 0,
      functional: false,
      analytics: false,
      advertising: false,
    };

    const backdrop = document.createElement('div');
    backdrop.className = 'cookie-prefs-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-labelledby', 'cookiePrefsTitle');
    backdrop.innerHTML = `
      <div class="cookie-prefs-modal">
        <div class="cookie-prefs-header">
          <div>
            <h2 class="cookie-prefs-title" id="cookiePrefsTitle">Cookie &amp; Privacy Settings</h2>
            <p class="cookie-prefs-subtitle">
              Choose which optional storage and tracking categories you allow. You can change or withdraw your consent at any time.
              See our <a href="${COOKIE_POLICY_URL}" target="_blank" rel="noopener noreferrer" class="cookie-policy-link">Privacy &amp; Cookie Policy</a>.
            </p>
          </div>
          <button type="button" class="cookie-prefs-close" aria-label="Close cookie settings">&times;</button>
        </div>

        <div class="cookie-prefs-list">
          <div class="cookie-prefs-item">
            <div class="cookie-prefs-item-info">
              <div class="cookie-prefs-item-title">Strictly Necessary</div>
              <div class="cookie-prefs-item-desc">
                Required for core dashboard functionality, theme/layout preferences, and remembering your privacy choices.
              </div>
            </div>
            <span class="cookie-prefs-always-on">Always Active</span>
          </div>

          <label class="cookie-prefs-item" for="cookieToggleFunctional">
            <div class="cookie-prefs-item-info">
              <div class="cookie-prefs-item-title">Functional &amp; Session Saving</div>
              <div class="cookie-prefs-item-desc">
                Saves local visit baselines and timeline snapshots to power the "Changes" diff since your last visit.
              </div>
            </div>
            <span class="cookie-switch">
              <input type="checkbox" id="cookieToggleFunctional" data-cookie-cat="functional" ${current.functional ? 'checked' : ''} />
              <span class="cookie-switch-slider" aria-hidden="true"></span>
            </span>
          </label>

          <label class="cookie-prefs-item" for="cookieToggleAnalytics">
            <div class="cookie-prefs-item-info">
              <div class="cookie-prefs-item-title">Analytics</div>
              <div class="cookie-prefs-item-desc">
                Allows Google Analytics (GA4), PostHog, and Vercel Analytics to measure traffic and feature performance.
              </div>
            </div>
            <span class="cookie-switch">
              <input type="checkbox" id="cookieToggleAnalytics" data-cookie-cat="analytics" ${current.analytics ? 'checked' : ''} />
              <span class="cookie-switch-slider" aria-hidden="true"></span>
            </span>
          </label>

          <label class="cookie-prefs-item" for="cookieToggleAdvertising">
            <div class="cookie-prefs-item-info">
              <div class="cookie-prefs-item-title">Advertising</div>
              <div class="cookie-prefs-item-desc">
                Allows Google Ads conversion tracking and ad storage/personalization signals.
              </div>
            </div>
            <span class="cookie-switch">
              <input type="checkbox" id="cookieToggleAdvertising" data-cookie-cat="advertising" ${current.advertising ? 'checked' : ''} />
              <span class="cookie-switch-slider" aria-hidden="true"></span>
            </span>
          </label>
        </div>

        <div class="cookie-prefs-footer">
          <button type="button" class="cookie-btn cookie-reject-btn" data-cookie-modal-act="reject-all">Reject All</button>
          <div class="cookie-prefs-footer-right">
            <button type="button" class="cookie-btn cookie-customize-btn" data-cookie-modal-act="save">Save Preferences</button>
            <button type="button" class="cookie-btn cookie-accept-btn" data-cookie-modal-act="accept-all">Accept All</button>
          </div>
        </div>
      </div>
    `;

    const finishWith = (categories: Pick<CookieConsentPreferences, CookieConsentCategory>) => {
      const saved = CookieConsent.savePreferences(categories);
      CookieConsent.closePreferences();
      CookieConsent.activeBanner?.hide();
      callbacks.onSave?.(saved);
    };

    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) {
        CookieConsent.closePreferences();
      }
    });

    backdrop.querySelector('.cookie-prefs-close')?.addEventListener('click', () => {
      CookieConsent.closePreferences();
    });

    backdrop.querySelector('[data-cookie-modal-act="reject-all"]')?.addEventListener('click', () => {
      finishWith({ functional: false, analytics: false, advertising: false });
    });

    backdrop.querySelector('[data-cookie-modal-act="accept-all"]')?.addEventListener('click', () => {
      finishWith({ functional: true, analytics: true, advertising: true });
    });

    backdrop.querySelector('[data-cookie-modal-act="save"]')?.addEventListener('click', () => {
      const functional = Boolean(backdrop.querySelector<HTMLInputElement>('#cookieToggleFunctional')?.checked);
      const analytics = Boolean(backdrop.querySelector<HTMLInputElement>('#cookieToggleAnalytics')?.checked);
      const advertising = Boolean(backdrop.querySelector<HTMLInputElement>('#cookieToggleAdvertising')?.checked);
      finishWith({ functional, analytics, advertising });
    });

    CookieConsent.activeModalKeydown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        CookieConsent.closePreferences();
      }
    };
    document.addEventListener('keydown', CookieConsent.activeModalKeydown);

    document.body.appendChild(backdrop);
    CookieConsent.activeModalEl = backdrop;
  }
}
