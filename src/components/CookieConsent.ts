export const COOKIE_CONSENT_STORAGE_KEY = 'wm-cookie-consent';
export const COOKIE_CONSENT_CHANGE_EVENT = 'wm-cookie-consent-change';
export type CookieConsentStatus = 'accepted' | 'rejected' | null;

export class CookieConsent {
  private element: HTMLElement;
  private onAccept: () => void;
  private onReject: () => void;

  constructor(options: { onAccept: () => void; onReject: () => void }) {
    this.onAccept = options.onAccept;
    this.onReject = options.onReject;

    this.element = document.createElement('div');
    this.element.className = 'cookie-consent-overlay';
    this.element.innerHTML = `
      <div class="cookie-consent-banner">
        <div class="cookie-consent-content">
          <div class="cookie-consent-title">🍪 Cookie Consent</div>
          <div class="cookie-consent-text">
            We use cookies to enhance your experience, analyze site functionality, and provide relevant insights. 
            By clicking "Accept All", you agree to the storing of cookies on your device.
          </div>
        </div>
        <div class="cookie-consent-actions">
          <button class="cookie-btn cookie-reject-btn">Reject Non-Essential</button>
          <button class="cookie-btn cookie-accept-btn">Accept All</button>
        </div>
      </div>
    `;

    document.body.appendChild(this.element);
    this.setupEventListeners();
  }

  private setupEventListeners() {
    this.element.querySelector('.cookie-accept-btn')?.addEventListener('click', () => {
      try {
        localStorage.setItem(COOKIE_CONSENT_STORAGE_KEY, 'accepted');
      } catch { /* ignore storage errors */ }
      window.dispatchEvent(new CustomEvent(COOKIE_CONSENT_CHANGE_EVENT, { detail: { status: 'accepted' } }));
      this.hide();
      this.onAccept();
    });

    this.element.querySelector('.cookie-reject-btn')?.addEventListener('click', () => {
      try {
        localStorage.setItem(COOKIE_CONSENT_STORAGE_KEY, 'rejected');
      } catch { /* ignore storage errors */ }
      window.dispatchEvent(new CustomEvent(COOKIE_CONSENT_CHANGE_EVENT, { detail: { status: 'rejected' } }));
      this.hide();
      this.onReject();
    });
  }

  public show() {
    // Small delay to allow CSS transitions
    setTimeout(() => {
      this.element.classList.add('visible');
    }, 100);
  }

  public hide() {
    this.element.classList.remove('visible');
    setTimeout(() => {
      this.element.remove();
    }, 400); // match transition duration
  }

  public static getConsentStatus(): CookieConsentStatus {
    try {
      if (typeof localStorage === 'undefined') return null;
      const value = localStorage.getItem(COOKIE_CONSENT_STORAGE_KEY);
      return value === 'accepted' || value === 'rejected' ? value : null;
    } catch {
      return null;
    }
  }

  public static hasConsent(): boolean {
    return CookieConsent.getConsentStatus() === 'accepted';
  }
}
