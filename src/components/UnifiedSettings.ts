import { FEEDS, INTEL_SOURCES, SOURCE_REGION_MAP } from '@/config/feeds';
import { PANEL_CATEGORY_MAP } from '@/config/panels';
import { SITE_VARIANT } from '@/config/variant';
import { LANGUAGES, changeLanguage, getCurrentLanguage, t } from '@/services/i18n';
import { getAiFlowSettings, setAiFlowSetting, getStreamQuality, setStreamQuality, STREAM_QUALITY_OPTIONS } from '@/services/ai-flow-settings';
import type { StreamQuality } from '@/services/ai-flow-settings';
import { escapeHtml } from '@/utils/sanitize';
import { trackLanguageChange } from '@/services/analytics';
import type { PanelConfig } from '@/types';

const GEAR_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`;

const DESKTOP_RELEASES_URL = 'https://github.com/koala73/worldmonitor/releases';

export interface UnifiedSettingsConfig {
  getPanelSettings: () => Record<string, PanelConfig>;
  togglePanel: (key: string) => void;
  getDisabledSources: () => Set<string>;
  toggleSource: (name: string) => void;
  setSourcesEnabled: (names: string[], enabled: boolean) => void;
  getAllSourceNames: () => string[];
  getLocalizedPanelName: (key: string, fallback: string) => string;
  isDesktopApp: boolean;
}

type TabId = 'general' | 'panels' | 'sources';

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

function renderLangFlag(code: string, fallback: string): string {
  const svg = LANGUAGE_FLAG_SVGS[code];
  return svg ? `<span class="unified-settings-lang-flag">${svg}</span>` : `<span class="unified-settings-lang-flag">${fallback}</span>`;
}

export class UnifiedSettings {
  private overlay: HTMLElement;
  private config: UnifiedSettingsConfig;
  private activeTab: TabId = 'general';
  private activeSourceRegion = 'all';
  private sourceFilter = '';
  private activePanelCategory = 'all';
  private panelFilter = '';
  private escapeHandler: (e: KeyboardEvent) => void;

  constructor(config: UnifiedSettingsConfig) {
    this.config = config;

    this.overlay = document.createElement('div');
    this.overlay.className = 'modal-overlay';
    this.overlay.id = 'unifiedSettingsModal';
    this.overlay.setAttribute('role', 'dialog');
    this.overlay.setAttribute('aria-label', t('header.settings'));

    this.escapeHandler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') this.close();
    };

    // Event delegation on stable overlay element
    this.overlay.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;

      // Close on overlay background click
      if (target === this.overlay) {
        this.close();
        return;
      }

      // Close button
      if (target.closest('.unified-settings-close')) {
        this.close();
        return;
      }

      // Tab switching
      const tab = target.closest<HTMLElement>('.unified-settings-tab');
      if (tab?.dataset.tab) {
        this.switchTab(tab.dataset.tab as TabId);
        return;
      }

      // Language dropdown toggle
      const langTrigger = target.closest<HTMLElement>('.unified-settings-lang-trigger');
      if (langTrigger) {
        const dropdown = langTrigger.closest<HTMLElement>('.unified-settings-lang-dropdown');
        if (dropdown) {
          const isOpen = dropdown.classList.toggle('open');
          langTrigger.setAttribute('aria-expanded', String(isOpen));
        }
        return;
      }

      // Language dropdown option
      const langOption = target.closest<HTMLElement>('.unified-settings-lang-option');
      if (langOption?.dataset.lang) {
        const code = langOption.dataset.lang;
        const dropdown = langOption.closest<HTMLElement>('.unified-settings-lang-dropdown');
        dropdown?.classList.remove('open');
        dropdown?.querySelector('.unified-settings-lang-trigger')?.setAttribute('aria-expanded', 'false');
        trackLanguageChange(code);
        void changeLanguage(code);
        return;
      }

      // Close open language dropdown when clicking elsewhere inside the modal
      if (!target.closest('.unified-settings-lang-dropdown')) {
        this.overlay.querySelectorAll('.unified-settings-lang-dropdown.open').forEach((el) => {
          el.classList.remove('open');
          el.querySelector('.unified-settings-lang-trigger')?.setAttribute('aria-expanded', 'false');
        });
      }

      // Panel category pill
      const panelCatPill = target.closest<HTMLElement>('[data-panel-cat]');
      if (panelCatPill?.dataset.panelCat) {
        this.activePanelCategory = panelCatPill.dataset.panelCat;
        this.panelFilter = '';
        const searchInput = this.overlay.querySelector<HTMLInputElement>('.panels-search input');
        if (searchInput) searchInput.value = '';
        this.renderPanelCategoryPills();
        this.renderPanelsTab();
        return;
      }

      // Panel toggle
      const panelItem = target.closest<HTMLElement>('.panel-toggle-item');
      if (panelItem?.dataset.panel) {
        this.config.togglePanel(panelItem.dataset.panel);
        this.renderPanelsTab();
        return;
      }

      // Source toggle
      const sourceItem = target.closest<HTMLElement>('.source-toggle-item');
      if (sourceItem?.dataset.source) {
        this.config.toggleSource(sourceItem.dataset.source);
        this.renderSourcesGrid();
        this.updateSourcesCounter();
        return;
      }

      // Region pill
      const pill = target.closest<HTMLElement>('.unified-settings-region-pill');
      if (pill?.dataset.region) {
        this.activeSourceRegion = pill.dataset.region;
        this.sourceFilter = '';
        const searchInput = this.overlay.querySelector<HTMLInputElement>('.sources-search input');
        if (searchInput) searchInput.value = '';
        this.renderRegionPills();
        this.renderSourcesGrid();
        this.updateSourcesCounter();
        return;
      }

      // Select All
      if (target.closest('.sources-select-all')) {
        const visible = this.getVisibleSourceNames();
        this.config.setSourcesEnabled(visible, true);
        this.renderSourcesGrid();
        this.updateSourcesCounter();
        return;
      }

      // Select None
      if (target.closest('.sources-select-none')) {
        const visible = this.getVisibleSourceNames();
        this.config.setSourcesEnabled(visible, false);
        this.renderSourcesGrid();
        this.updateSourcesCounter();
        return;
      }
    });

    // Handle input events for search
    this.overlay.addEventListener('input', (e) => {
      const target = e.target as HTMLInputElement;
      if (target.closest('.panels-search')) {
        this.panelFilter = target.value;
        this.renderPanelsTab();
      } else if (target.closest('.sources-search')) {
        this.sourceFilter = target.value;
        this.renderSourcesGrid();
        this.updateSourcesCounter();
      }
    });

    // Handle change events for toggles and language select
    this.overlay.addEventListener('change', (e) => {
      const target = e.target as HTMLInputElement;

      // Stream quality select
      if (target.id === 'us-stream-quality') {
        setStreamQuality(target.value as StreamQuality);
        return;
      }

      // Language select
      if (target.closest('.unified-settings-lang-select')) {
        trackLanguageChange(target.value);
        void changeLanguage(target.value);
        return;
      }

      if (target.id === 'us-cloud') {
        setAiFlowSetting('cloudLlm', target.checked);
        this.updateAiStatus();
      } else if (target.id === 'us-browser') {
        setAiFlowSetting('browserModel', target.checked);
        const warn = this.overlay.querySelector('.ai-flow-toggle-warn') as HTMLElement;
        if (warn) warn.style.display = target.checked ? 'block' : 'none';
        this.updateAiStatus();
      } else if (target.id === 'us-map-flash') {
        setAiFlowSetting('mapNewsFlash', target.checked);
      }
    });

    this.render();
    document.body.appendChild(this.overlay);
  }

  public open(tab?: TabId): void {
    if (tab) this.activeTab = tab;
    this.render();
    this.overlay.classList.add('active');
    localStorage.setItem('wm-settings-open', '1');
    document.addEventListener('keydown', this.escapeHandler);
  }

  public close(): void {
    this.overlay.classList.remove('active');
    localStorage.removeItem('wm-settings-open');
    document.removeEventListener('keydown', this.escapeHandler);
  }

  public refreshPanelToggles(): void {
    if (this.activeTab === 'panels') this.renderPanelsTab();
  }

  public getButton(): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.className = 'unified-settings-btn';
    btn.id = 'unifiedSettingsBtn';
    btn.setAttribute('aria-label', t('header.settings'));
    btn.innerHTML = GEAR_SVG;
    btn.addEventListener('click', () => this.open());
    return btn;
  }

  public destroy(): void {
    document.removeEventListener('keydown', this.escapeHandler);
    this.overlay.remove();
  }

  private render(): void {
    const tabClass = (id: TabId) => `unified-settings-tab${this.activeTab === id ? ' active' : ''}`;

    this.overlay.innerHTML = `
      <div class="modal unified-settings-modal">
        <div class="modal-header">
          <span class="modal-title">${t('header.settings')}</span>
          <button class="modal-close unified-settings-close">×</button>
        </div>
        <div class="unified-settings-tabs">
          <button class="${tabClass('general')}" data-tab="general">${t('header.tabGeneral')}</button>
          <button class="${tabClass('panels')}" data-tab="panels">${t('header.tabPanels')}</button>
          <button class="${tabClass('sources')}" data-tab="sources">${t('header.tabSources')}</button>
        </div>
        <div class="unified-settings-tab-panel${this.activeTab === 'general' ? ' active' : ''}" data-panel-id="general">
          ${this.renderGeneralContent()}
        </div>
        <div class="unified-settings-tab-panel${this.activeTab === 'panels' ? ' active' : ''}" data-panel-id="panels">
          <div class="unified-settings-region-wrapper">
            <div class="unified-settings-region-bar" id="usPanelCatBar"></div>
          </div>
          <div class="panels-search">
            <input type="text" placeholder="${t('header.filterPanels')}" value="${escapeHtml(this.panelFilter)}" />
          </div>
          <div class="panel-toggle-grid" id="usPanelToggles"></div>
        </div>
        <div class="unified-settings-tab-panel${this.activeTab === 'sources' ? ' active' : ''}" data-panel-id="sources">
          <div class="unified-settings-region-wrapper">
            <div class="unified-settings-region-bar" id="usRegionBar"></div>
          </div>
          <div class="sources-search">
            <input type="text" placeholder="${t('header.filterSources')}" value="${escapeHtml(this.sourceFilter)}" />
          </div>
          <div class="sources-toggle-grid" id="usSourceToggles"></div>
          <div class="sources-footer">
            <span class="sources-counter" id="usSourcesCounter"></span>
            <button class="sources-select-all">${t('common.selectAll')}</button>
            <button class="sources-select-none">${t('common.selectNone')}</button>
          </div>
        </div>
      </div>
    `;

    // Populate dynamic sections after innerHTML is set
    this.renderPanelCategoryPills();
    this.renderPanelsTab();
    this.renderRegionPills();
    this.renderSourcesGrid();
    this.updateSourcesCounter();
    if (!this.config.isDesktopApp) this.updateAiStatus();
  }

  private switchTab(tab: TabId): void {
    this.activeTab = tab;

    // Update tab buttons
    this.overlay.querySelectorAll('.unified-settings-tab').forEach(el => {
      el.classList.toggle('active', (el as HTMLElement).dataset.tab === tab);
    });

    // Update tab panels
    this.overlay.querySelectorAll('.unified-settings-tab-panel').forEach(el => {
      el.classList.toggle('active', (el as HTMLElement).dataset.panelId === tab);
    });
  }

  private renderGeneralContent(): string {
    const settings = getAiFlowSettings();
    const currentLang = getCurrentLanguage();

    let html = '';

    // Map section
    html += `<div class="ai-flow-section-label">${t('components.insights.sectionMap')}</div>`;
    html += this.toggleRowHtml('us-map-flash', t('components.insights.mapFlashLabel'), t('components.insights.mapFlashDesc'), settings.mapNewsFlash);

    // AI Analysis section (web-only)
    if (!this.config.isDesktopApp) {
      html += `<div class="ai-flow-section-label">${t('components.insights.sectionAi')}</div>`;
      html += this.toggleRowHtml('us-cloud', t('components.insights.aiFlowCloudLabel'), t('components.insights.aiFlowCloudDesc'), settings.cloudLlm);

      html += this.toggleRowHtml('us-browser', t('components.insights.aiFlowBrowserLabel'), t('components.insights.aiFlowBrowserDesc'), settings.browserModel);
      html += `<div class="ai-flow-toggle-warn" style="display:${settings.browserModel ? 'block' : 'none'}">${t('components.insights.aiFlowBrowserWarn')}</div>`;

      // Ollama CTA
      html += `
        <div class="ai-flow-cta">
          <div class="ai-flow-cta-title">${t('components.insights.aiFlowOllamaCta')}</div>
          <div class="ai-flow-cta-desc">${t('components.insights.aiFlowOllamaCtaDesc')}</div>
          <a href="${DESKTOP_RELEASES_URL}" target="_blank" rel="noopener noreferrer" class="ai-flow-cta-link">${t('components.insights.aiFlowDownloadDesktop')}</a>
        </div>
      `;
    }

    // Streaming quality section
    const currentQuality = getStreamQuality();
    html += `<div class="ai-flow-section-label">${t('components.insights.sectionStreaming')}</div>`;
    html += `<div class="ai-flow-toggle-row">
      <div class="ai-flow-toggle-label-wrap">
        <div class="ai-flow-toggle-label">${t('components.insights.streamQualityLabel')}</div>
        <div class="ai-flow-toggle-desc">${t('components.insights.streamQualityDesc')}</div>
      </div>
    </div>`;
    html += `<select class="unified-settings-lang-select" id="us-stream-quality">`;
    for (const opt of STREAM_QUALITY_OPTIONS) {
      const selected = opt.value === currentQuality ? ' selected' : '';
      html += `<option value="${opt.value}"${selected}>${opt.label}</option>`;
    }
    html += `</select>`;

    // Language section (custom dropdown so inline SVG flags render consistently on desktop & Windows)
    const activeLang = LANGUAGES.find((l) => l.code === currentLang) ?? LANGUAGES[0]!;
    html += `<div class="ai-flow-section-label">${t('header.languageLabel')}</div>`;
    html += `<div class="unified-settings-lang-dropdown">`;
    html += `<button type="button" class="unified-settings-lang-trigger" aria-haspopup="listbox" aria-expanded="false">`;
    html += `<span class="unified-settings-lang-value">${renderLangFlag(activeLang.code, activeLang.flag)}<span>${activeLang.label}</span></span>`;
    html += `<span class="unified-settings-lang-chevron" aria-hidden="true">▾</span>`;
    html += `</button>`;
    html += `<div class="unified-settings-lang-menu" role="listbox">`;
    for (const lang of LANGUAGES) {
      const isSelected = lang.code === currentLang;
      html += `<button type="button" class="unified-settings-lang-option${isSelected ? ' selected' : ''}" role="option" aria-selected="${isSelected}" data-lang="${lang.code}">${renderLangFlag(lang.code, lang.flag)}<span>${lang.label}</span></button>`;
    }
    html += `</div></div>`;

    // AI status footer (web-only)
    if (!this.config.isDesktopApp) {
      html += `<div class="ai-flow-popup-footer"><span class="ai-flow-status-dot" id="usStatusDot"></span><span class="ai-flow-status-text" id="usStatusText"></span></div>`;
    }

    return html;
  }

  private toggleRowHtml(id: string, label: string, desc: string, checked: boolean): string {
    return `
      <div class="ai-flow-toggle-row">
        <div class="ai-flow-toggle-label-wrap">
          <div class="ai-flow-toggle-label">${label}</div>
          <div class="ai-flow-toggle-desc">${desc}</div>
        </div>
        <label class="ai-flow-switch">
          <input type="checkbox" id="${id}"${checked ? ' checked' : ''}>
          <span class="ai-flow-slider"></span>
        </label>
      </div>
    `;
  }

  private updateAiStatus(): void {
    const settings = getAiFlowSettings();
    const dot = this.overlay.querySelector('#usStatusDot');
    const text = this.overlay.querySelector('#usStatusText');
    if (!dot || !text) return;

    dot.className = 'ai-flow-status-dot';
    if (settings.cloudLlm && settings.browserModel) {
      dot.classList.add('active');
      text.textContent = t('components.insights.aiFlowStatusCloudAndBrowser');
    } else if (settings.cloudLlm) {
      dot.classList.add('active');
      text.textContent = t('components.insights.aiFlowStatusActive');
    } else if (settings.browserModel) {
      dot.classList.add('browser-only');
      text.textContent = t('components.insights.aiFlowStatusBrowserOnly');
    } else {
      dot.classList.add('disabled');
      text.textContent = t('components.insights.aiFlowStatusDisabled');
    }
  }

  private getAvailablePanelCategories(): Array<{ key: string; label: string }> {
    const panelKeys = new Set(Object.keys(this.config.getPanelSettings()));
    const variant = SITE_VARIANT || 'full';
    const categories: Array<{ key: string; label: string }> = [
      { key: 'all', label: t('header.sourceRegionAll') }
    ];

    for (const [catKey, catDef] of Object.entries(PANEL_CATEGORY_MAP)) {
      if (catDef.variants && !catDef.variants.includes(variant)) continue;
      const hasPanel = catDef.panelKeys.some(pk => panelKeys.has(pk));
      if (hasPanel) {
        categories.push({ key: catKey, label: t(catDef.labelKey) });
      }
    }

    return categories;
  }

  private getVisiblePanelEntries(): Array<[string, PanelConfig]> {
    const panelSettings = this.config.getPanelSettings();
    const variant = SITE_VARIANT || 'full';
    let entries = Object.entries(panelSettings)
      .filter(([key]) => key !== 'runtime-config' || this.config.isDesktopApp);

    if (this.activePanelCategory !== 'all') {
      const catDef = PANEL_CATEGORY_MAP[this.activePanelCategory];
      if (catDef && (!catDef.variants || catDef.variants.includes(variant))) {
        const allowed = new Set(catDef.panelKeys);
        entries = entries.filter(([key]) => allowed.has(key));
      }
    }

    if (this.panelFilter) {
      const lower = this.panelFilter.toLowerCase();
      entries = entries.filter(([key, panel]) =>
        key.toLowerCase().includes(lower) ||
        panel.name.toLowerCase().includes(lower) ||
        this.config.getLocalizedPanelName(key, panel.name).toLowerCase().includes(lower)
      );
    }

    return entries;
  }

  private renderPanelCategoryPills(): void {
    const bar = this.overlay.querySelector('#usPanelCatBar');
    if (!bar) return;

    const categories = this.getAvailablePanelCategories();
    bar.innerHTML = categories.map(c =>
      `<button class="unified-settings-region-pill${this.activePanelCategory === c.key ? ' active' : ''}" data-panel-cat="${c.key}">${escapeHtml(c.label)}</button>`
    ).join('');
  }

  private renderPanelsTab(): void {
    const container = this.overlay.querySelector('#usPanelToggles');
    if (!container) return;

    const entries = this.getVisiblePanelEntries();
    container.innerHTML = entries.map(([key, panel]) => `
      <div class="panel-toggle-item ${panel.enabled ? 'active' : ''}" data-panel="${escapeHtml(key)}">
        <div class="panel-toggle-checkbox">${panel.enabled ? '✓' : ''}</div>
        <span class="panel-toggle-label">${escapeHtml(this.config.getLocalizedPanelName(key, panel.name))}</span>
      </div>
    `).join('');
  }

  private getAvailableRegions(): Array<{ key: string; label: string }> {
    const feedKeys = new Set(Object.keys(FEEDS));
    const regions: Array<{ key: string; label: string }> = [
      { key: 'all', label: t('header.sourceRegionAll') }
    ];

    for (const [regionKey, regionDef] of Object.entries(SOURCE_REGION_MAP)) {
      if (regionKey === 'intel') {
        if (INTEL_SOURCES.length > 0) {
          regions.push({ key: regionKey, label: t(regionDef.labelKey) });
        }
        continue;
      }
      const hasFeeds = regionDef.feedKeys.some(fk => feedKeys.has(fk));
      if (hasFeeds) {
        regions.push({ key: regionKey, label: t(regionDef.labelKey) });
      }
    }

    return regions;
  }

  private getSourcesByRegion(): Map<string, string[]> {
    const map = new Map<string, string[]>();
    const feedKeys = new Set(Object.keys(FEEDS));

    for (const [regionKey, regionDef] of Object.entries(SOURCE_REGION_MAP)) {
      const sources: string[] = [];
      if (regionKey === 'intel') {
        INTEL_SOURCES.forEach(f => sources.push(f.name));
      } else {
        for (const fk of regionDef.feedKeys) {
          if (feedKeys.has(fk)) {
            FEEDS[fk]!.forEach(f => sources.push(f.name));
          }
        }
      }
      if (sources.length > 0) {
        map.set(regionKey, sources.sort((a, b) => a.localeCompare(b)));
      }
    }

    return map;
  }

  private getVisibleSourceNames(): string[] {
    let sources: string[];
    if (this.activeSourceRegion === 'all') {
      sources = this.config.getAllSourceNames();
    } else {
      const byRegion = this.getSourcesByRegion();
      sources = byRegion.get(this.activeSourceRegion) || [];
    }

    if (this.sourceFilter) {
      const lower = this.sourceFilter.toLowerCase();
      sources = sources.filter(s => s.toLowerCase().includes(lower));
    }

    return sources;
  }

  private renderRegionPills(): void {
    const bar = this.overlay.querySelector('#usRegionBar');
    if (!bar) return;

    const regions = this.getAvailableRegions();
    bar.innerHTML = regions.map(r =>
      `<button class="unified-settings-region-pill${this.activeSourceRegion === r.key ? ' active' : ''}" data-region="${r.key}">${escapeHtml(r.label)}</button>`
    ).join('');
  }

  private renderSourcesGrid(): void {
    const container = this.overlay.querySelector('#usSourceToggles');
    if (!container) return;

    const sources = this.getVisibleSourceNames();
    const disabled = this.config.getDisabledSources();

    container.innerHTML = sources.map(source => {
      const isEnabled = !disabled.has(source);
      const escaped = escapeHtml(source);
      return `
        <div class="source-toggle-item ${isEnabled ? 'active' : ''}" data-source="${escaped}">
          <div class="source-toggle-checkbox">${isEnabled ? '✓' : ''}</div>
          <span class="source-toggle-label">${escaped}</span>
        </div>
      `;
    }).join('');
  }

  private updateSourcesCounter(): void {
    const counter = this.overlay.querySelector('#usSourcesCounter');
    if (!counter) return;

    const disabled = this.config.getDisabledSources();
    const allSources = this.config.getAllSourceNames();
    const enabledTotal = allSources.length - disabled.size;

    counter.textContent = t('header.sourcesEnabled', { enabled: String(enabledTotal), total: String(allSources.length) });
  }
}
