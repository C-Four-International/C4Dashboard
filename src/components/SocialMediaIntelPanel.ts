import { Panel } from './Panel';
import { isNonEnglishPost } from './NewsPanel';
import { escapeHtml, sanitizeUrl } from '@/utils/sanitize';
import { replaceChildren, rawHtml } from '@/utils/dom-utils';
import { t, getCurrentLanguage } from '@/services/i18n';
import {
  fetchSocialIntelBriefings,
  getCachedSocialIntelBriefings,
  isSocialIntelDataStale,
  type SocialIntelBriefing,
  type SocialSourcePost,
  type SocialIntelResponse,
} from '@/services/social-intel';

type IntelFilter = 'all' | 'multisource' | 'bluesky' | 'telegram';

export class SocialMediaIntelPanel extends Panel {
  private briefings: SocialIntelBriefing[] = [];
  private filter: IntelFilter = 'all';
  private searchQuery = '';
  private expandedBriefings = new Set<string>();
  private isRefreshing = false;
  private responseMeta: SocialIntelResponse | null = null;

  constructor() {
    super({
      id: 'social-intel',
      title: t('panels.socialIntel') || 'Social Media Intel',
      showCount: true,
      trackActivity: true,
      infoTooltip: t('components.socialIntel.infoTooltip') || 'Live OSINT and breaking news monitor for Bluesky and Telegram. Cleans noise locally, clusters correlated events with Google AI Studio text-embedding-004, cross-references multi-source reporting, and generates air-gapped factual briefings under 25 words (cached for 3 hours).',
    });

    this.init();
  }

  private async init(): Promise<void> {
    const cached = getCachedSocialIntelBriefings(true);
    if (cached && cached.briefings && cached.briefings.length > 0) {
      this.responseMeta = cached;
      this.briefings = cached.briefings;
      this.setCount(this.briefings.length);
      this.setDataBadge('cached');
      this.render();

      // If cached data is stale on page load, automatically trigger a live reload in the background
      if (isSocialIntelDataStale(cached)) {
        await this.loadData(true);
      }
      return;
    }

    await this.loadData(false);
  }

  public async refresh(): Promise<void> {
    await this.loadData(true);
  }

  private formatRelativeFreshness(isoDate: string | undefined, fallback: string): string {
    if (!isoDate) return fallback;
    const ts = Date.parse(isoDate);
    if (!Number.isFinite(ts)) return fallback;
    const diffMins = Math.max(0, Math.floor((Date.now() - ts) / 60000));
    if (diffMins < 1) return 'Just now';
    if (diffMins < 60) return `${diffMins}m ago`;
    const diffHrs = Math.floor(diffMins / 60);
    if (diffHrs < 24) return `${diffHrs}h ago`;
    const diffDays = Math.floor(diffHrs / 24);
    return `${diffDays}d ago`;
  }

  public override showLoading(message = t('components.socialIntel.loading') || 'Correlating OSINT and breaking news...'): void {
    replaceChildren(
      this.content,
      rawHtml(`
        <div class="social-intel-loading-container">
          <div class="social-intel-spinner-badge">
            <svg class="social-intel-spinner-wheel" width="30" height="30" viewBox="0 0 36 36" fill="none" aria-hidden="true">
              <circle cx="18" cy="18" r="14" stroke="rgba(0, 0, 0, 0.15)" stroke-width="3" />
              <path d="M18 4a14 14 0 0 1 14 14" stroke="#000000" stroke-width="3" stroke-linecap="round" />
            </svg>
          </div>
          <div class="social-intel-loading-text">${escapeHtml(message)}</div>
        </div>
      `),
    );
  }

  private async loadData(forceRefresh = false): Promise<void> {
    if (this.isRefreshing) return;
    this.isRefreshing = true;

    const refreshBtn = this.content.querySelector('#social-intel-refresh-btn');
    if (refreshBtn) {
      refreshBtn.classList.add('loading');
    }

    if (this.briefings.length === 0) {
      this.showLoading();
    } else {
      this.setDataBadge('cached');
    }

    try {
      let data = await fetchSocialIntelBriefings(forceRefresh);

      // If initial load returned stale or degraded server data, automatically retry with a forced live refresh
      if (!forceRefresh && isSocialIntelDataStale(data)) {
        if (data.briefings && data.briefings.length > 0) {
          this.responseMeta = data;
          this.briefings = data.briefings;
          this.setCount(this.briefings.length);
          this.setDataBadge('cached');
          this.render();
          const btn = this.content.querySelector('#social-intel-refresh-btn');
          if (btn) btn.classList.add('loading');
        }
        const freshData = await fetchSocialIntelBriefings(true);
        if (freshData.briefings && freshData.briefings.length > 0) {
          data = freshData;
          forceRefresh = true;
        }
      }

      this.responseMeta = data;
      this.briefings = data.briefings || [];
      this.setCount(this.briefings.length);

      const cacheState = (forceRefresh && !isSocialIntelDataStale(data)) ? 'live' : 'cached';
      this.setDataBadge(cacheState);

      this.render();
    } catch (err: any) {
      console.error('[SocialMediaIntelPanel] Load error:', err);
      if (this.briefings.length === 0) {
        this.showError(t('common.failedToLoad') || 'Failed to load social media intelligence briefings.');
      } else {
        this.setDataBadge('unavailable');
      }
    } finally {
      this.isRefreshing = false;
      const btn = this.content.querySelector('#social-intel-refresh-btn');
      if (btn) {
        btn.classList.remove('loading');
      }
    }
  }

  private getFilteredBriefings(): SocialIntelBriefing[] {
    const query = this.searchQuery.trim().toLowerCase();

    return this.briefings.filter((b) => {
      // Platform / corroboration filter
      if (this.filter === 'multisource' && !b.isMultiSource) return false;
      if (this.filter === 'bluesky' && !b.platforms.includes('bluesky')) return false;
      if (this.filter === 'telegram' && !b.platforms.includes('telegram')) return false;

      // Keyword search query
      if (query) {
        const textMatch = b.briefing.toLowerCase().includes(query);
        const sourceMatch = b.sources.some(
          (s) =>
            s.author.toLowerCase().includes(query) ||
            s.cleanedText.toLowerCase().includes(query) ||
            (s.translatedText && s.translatedText.toLowerCase().includes(query)),
        );
        if (!textMatch && !sourceMatch) return false;
      }

      return true;
    });
  }

  private render(): void {
    const inner = this.content.querySelector('.social-intel-panel-inner');
    if (!inner) {
      this.renderFull();
      return;
    }

    this.updateToolbar();
    this.updateCardsList();
    this.updateFooter();
  }

  private renderFull(): void {
    const blueskyCount = this.briefings.filter((b) => b.platforms.includes('bluesky')).length;
    const telegramCount = this.briefings.filter((b) => b.platforms.includes('telegram')).length;
    const corroboratedCount = this.briefings.filter((b) => b.isMultiSource).length;

    const filtersHtml = `
      <div class="social-intel-toolbar" id="social-intel-toolbar">
        <div class="social-intel-filter-chips">
          <button class="social-chip ${this.filter === 'all' ? 'active' : ''}" data-filter="all">
            All (${this.briefings.length})
          </button>
          <button class="social-chip ${this.filter === 'multisource' ? 'active' : ''}" data-filter="multisource" title="Events corroborated by >= 2 independent sources">
            ⚡ Corroborated (${corroboratedCount})
          </button>
          <button class="social-chip ${this.filter === 'bluesky' ? 'active' : ''}" data-filter="bluesky">
            🦋 Bluesky (${blueskyCount})
          </button>
          <button class="social-chip ${this.filter === 'telegram' ? 'active' : ''}" data-filter="telegram">
            ✈️ Telegram (${telegramCount})
          </button>
        </div>
        <div class="social-intel-controls">
          <div class="social-intel-search-wrapper">
            <input
              type="text"
              class="social-intel-search-input"
              id="social-intel-search-input"
              placeholder="Search intel..."
              value="${escapeHtml(this.searchQuery)}"
            />
            <button
              class="social-search-clear"
              id="social-search-clear"
              style="display: ${this.searchQuery ? '' : 'none'};"
              title="Clear search"
              aria-label="Clear search"
            >×</button>
          </div>
          <button
            class="social-intel-refresh-btn ${this.isRefreshing ? 'loading' : ''}"
            id="social-intel-refresh-btn"
            title="Refresh intel feed (3h cache)"
            aria-label="Refresh intel feed"
          ><span class="social-refresh-icon"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#000000" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8" /><path d="M21 3v5h-5" /></svg></span><svg class="social-loading-wheel" width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="9" stroke="rgba(0, 0, 0, 0.18)" stroke-width="2.5" /><path d="M12 3a9 9 0 0 1 9 9" stroke="#000000" stroke-width="2.5" stroke-linecap="round" /></svg></button>
        </div>
      </div>
    `;

    const filtered = this.getFilteredBriefings();
    const contentHtml = `
      <div class="social-intel-cards-list" id="social-intel-cards-list">
        ${filtered.length === 0 ? this.renderEmptyState() : filtered.map((b) => this.renderBriefingCard(b)).join('')}
      </div>
    `;

    const metaFooter = this.responseMeta ? `
      <div class="social-intel-footer" id="social-intel-footer">
        <span class="social-footer-stat">Model: ${escapeHtml(this.responseMeta.modelUsed || 'AI Studio Low-Cost')}</span>
        <span class="social-footer-stat">Monitored: ${this.responseMeta.sourcesMonitored?.bluesky?.length || 10} Bluesky · ${this.responseMeta.sourcesMonitored?.telegram?.length || 8} Telegram</span>
      </div>
    ` : '';

    this.content.innerHTML = `
      <div class="social-intel-panel-inner">
        ${filtersHtml}
        ${contentHtml}
        ${metaFooter}
      </div>
    `;

    this.attachEventListeners();
  }

  private renderEmptyState(): string {
    const isSearch = !!this.searchQuery.trim();
    return `
      <div class="social-intel-empty-state">
        <div class="social-empty-icon">📡</div>
        <div class="social-empty-title">${isSearch ? 'No matching briefings' : 'Monitoring OSINT Channels'}</div>
        <div class="social-empty-sub">
          ${isSearch ? 'Try clearing your search query or switching filters.' : 'Scraping prominent Bluesky and Telegram OSINT feeds for corroborated breaking events.'}
        </div>
      </div>
    `;
  }

  private updateToolbar(): void {
    const blueskyCount = this.briefings.filter((b) => b.platforms.includes('bluesky')).length;
    const telegramCount = this.briefings.filter((b) => b.platforms.includes('telegram')).length;
    const corroboratedCount = this.briefings.filter((b) => b.isMultiSource).length;

    const allBtn = this.content.querySelector<HTMLElement>('.social-chip[data-filter="all"]');
    if (allBtn) allBtn.textContent = `All (${this.briefings.length})`;

    const multiBtn = this.content.querySelector<HTMLElement>('.social-chip[data-filter="multisource"]');
    if (multiBtn) multiBtn.textContent = `⚡ Corroborated (${corroboratedCount})`;

    const blueskyBtn = this.content.querySelector<HTMLElement>('.social-chip[data-filter="bluesky"]');
    if (blueskyBtn) blueskyBtn.textContent = `🦋 Bluesky (${blueskyCount})`;

    const telegramBtn = this.content.querySelector<HTMLElement>('.social-chip[data-filter="telegram"]');
    if (telegramBtn) telegramBtn.textContent = `✈️ Telegram (${telegramCount})`;

    this.content.querySelectorAll<HTMLElement>('.social-chip').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.filter === this.filter);
    });

    const searchInput = this.content.querySelector<HTMLInputElement>('#social-intel-search-input');
    if (searchInput && document.activeElement !== searchInput && searchInput.value !== this.searchQuery) {
      searchInput.value = this.searchQuery;
    }

    const clearBtn = this.content.querySelector<HTMLElement>('#social-search-clear');
    if (clearBtn) {
      clearBtn.style.display = this.searchQuery ? '' : 'none';
    }
  }

  private updateCardsList(): void {
    const cardsList = this.content.querySelector('#social-intel-cards-list');
    if (!cardsList) {
      this.render();
      return;
    }

    const filtered = this.getFilteredBriefings();
    if (filtered.length === 0) {
      cardsList.innerHTML = this.renderEmptyState();
    } else {
      cardsList.innerHTML = filtered.map((b) => this.renderBriefingCard(b)).join('');
    }
  }

  private updateFooter(): void {
    const footer = this.content.querySelector<HTMLElement>('#social-intel-footer');
    if (!this.responseMeta) {
      footer?.remove();
      return;
    }

    const footerInner = `
      <span class="social-footer-stat">Model: ${escapeHtml(this.responseMeta.modelUsed || 'AI Studio Low-Cost')}</span>
      <span class="social-footer-stat">Monitored: ${this.responseMeta.sourcesMonitored?.bluesky?.length || 10} Bluesky · ${this.responseMeta.sourcesMonitored?.telegram?.length || 8} Telegram</span>
    `;

    if (footer) {
      footer.innerHTML = footerInner;
    } else {
      const inner = this.content.querySelector('.social-intel-panel-inner');
      if (inner) {
        const div = document.createElement('div');
        div.className = 'social-intel-footer';
        div.id = 'social-intel-footer';
        div.innerHTML = footerInner;
        inner.appendChild(div);
      }
    }
  }

  private renderBriefingCard(b: SocialIntelBriefing): string {
    const isExpanded = this.expandedBriefings.has(b.id);
    const platformIcons = b.platforms.map((p) => (p === 'bluesky' ? '🦋' : '✈️')).join(' ');

    const corroborationBadge = b.isMultiSource
      ? `<span class="social-corroboration-badge verified" title="Corroborated by ${b.corroborationScore} independent sources">✓ ${b.corroborationScore} Sources Verified</span>`
      : `<span class="social-corroboration-badge single" title="Single monitored source reporting">Single Monitor Signal</span>`;

    return `
      <article class="social-intel-card ${b.isMultiSource ? 'card-corroborated' : ''}" data-id="${escapeHtml(b.id)}">
        <div class="social-intel-card-header">
          <div class="social-card-meta-left">
            <span class="social-freshness-dot"></span>
            <span class="social-freshness-text" title="Generated ${escapeHtml(b.createdAt)}">${escapeHtml(this.formatRelativeFreshness(b.createdAt, b.freshness))}</span>
            <span class="social-wordcount-chip">${b.wordCount} words</span>
          </div>
          <div class="social-card-meta-right">
            ${corroborationBadge}
            <span class="social-platform-icons">${platformIcons}</span>
          </div>
        </div>

        <div class="social-briefing-text">
          ${escapeHtml(b.briefing)}
        </div>

        <div class="social-card-actions">
          <button
            type="button"
            class="social-expand-sources-btn ${isExpanded ? 'expanded' : ''}"
            data-action="toggle-expand"
            data-id="${escapeHtml(b.id)}"
            aria-expanded="${isExpanded ? 'true' : 'false'}"
          >
            <span>${b.sources.length} ${b.sources.length === 1 ? 'Source' : 'Sources'}</span>
            <span class="social-chevron">${isExpanded ? '▲' : '▼'}</span>
          </button>
        </div>

        ${isExpanded ? this.renderSourcesDrawer(b.sources) : ''}
      </article>
    `;
  }

  private renderSourcesDrawer(sources: SocialSourcePost[]): string {
    return `
      <div class="social-sources-drawer">
        <div class="social-sources-title">CORROBORATING SOURCES & LINKS</div>
        <div class="social-sources-list">
          ${sources
            .map((s) => {
              const platformLabel = s.platform === 'bluesky' ? '🦋 Bluesky' : '✈️ Telegram';
              const cleanSnippet = s.cleanedText.length > 220 ? `${s.cleanedText.slice(0, 220)}...` : s.cleanedText;
              const hasTranslation = !!(
                getCurrentLanguage() === 'en' &&
                s.isTranslated &&
                s.translatedText &&
                s.translatedText !== s.cleanedText &&
                isNonEnglishPost(s.cleanedText)
              );
              const translatedSnippet = hasTranslation && s.translatedText
                ? (s.translatedText.length > 240 ? `${s.translatedText.slice(0, 240)}...` : s.translatedText)
                : '';

              return `
                <div class="social-source-item" data-platform="${s.platform}">
                  <div class="social-source-header">
                    <div class="social-source-author-wrap">
                      <span class="social-source-platform-tag ${s.platform}">${platformLabel}</span>
                      <span class="social-source-author">${escapeHtml(s.author)}</span>
                    </div>
                    <div class="social-source-right">
                      <span class="social-source-freshness">${escapeHtml(this.formatRelativeFreshness(s.publishedAt, s.freshness))}</span>
                      <a
                        href="${sanitizeUrl(s.url)}"
                        target="_blank"
                        rel="noopener noreferrer"
                        class="social-source-link"
                        title="Open original post on ${s.platform}"
                        data-action="view-source"
                      >
                        Open Post ↗
                      </a>
                    </div>
                  </div>
                  <div class="social-source-snippet">
                    ${
                      hasTranslation
                        ? `
                          <div class="social-source-translation-meta">
                            <span class="social-source-translation-badge" title="Translated using Google pre-trained translation API">
                              🌐 Translated to English
                            </span>
                          </div>
                          <div class="social-source-translated-text">
                            "${escapeHtml(translatedSnippet)}"
                          </div>
                          <details class="social-source-orig-details">
                            <summary class="social-source-orig-summary">Original post snippet</summary>
                            <div class="social-source-orig-text">"${escapeHtml(cleanSnippet)}"</div>
                          </details>
                        `
                        : `"${escapeHtml(cleanSnippet)}"`
                    }
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      </div>
    `;
  }

  private attachEventListeners(): void {
    // 1. Filter chips
    const toolbar = this.content.querySelector('#social-intel-toolbar');
    toolbar?.querySelectorAll<HTMLElement>('.social-chip').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const f = btn.dataset.filter as IntelFilter;
        if (f && f !== this.filter) {
          this.filter = f;
          toolbar.querySelectorAll('.social-chip').forEach((b) => {
            b.classList.toggle('active', (b as HTMLElement).dataset.filter === this.filter);
          });
          this.updateCardsList();
        }
      });
    });

    // 2. Search input & clear button
    const searchInput = this.content.querySelector<HTMLInputElement>('#social-intel-search-input');
    const clearBtn = this.content.querySelector<HTMLElement>('#social-search-clear');

    searchInput?.addEventListener('input', (e) => {
      this.searchQuery = (e.target as HTMLInputElement).value;
      if (clearBtn) {
        clearBtn.style.display = this.searchQuery ? '' : 'none';
      }
      this.updateCardsList();
    });

    searchInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.searchQuery) {
        e.stopPropagation();
        this.searchQuery = '';
        if (searchInput) {
          searchInput.value = '';
        }
        if (clearBtn) {
          clearBtn.style.display = 'none';
        }
        this.updateCardsList();
      }
    });

    // 3. Clear search button
    clearBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.searchQuery = '';
      if (searchInput) {
        searchInput.value = '';
        searchInput.focus();
      }
      if (clearBtn) {
        clearBtn.style.display = 'none';
      }
      this.updateCardsList();
    });

    // 4. Refresh button
    const refreshBtn = this.content.querySelector('#social-intel-refresh-btn');
    refreshBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      void this.loadData(true);
    });

    // 5. Expand / Collapse drawers
    const list = this.content.querySelector('#social-intel-cards-list');
    list?.addEventListener('click', (e) => {
      const target = (e.target as HTMLElement).closest('[data-action="toggle-expand"]') as HTMLElement | null;
      if (target) {
        e.preventDefault();
        e.stopPropagation();
        const id = target.dataset.id;
        if (id) {
          this.toggleExpand(id, target);
        }
      }
    });
  }

  private toggleExpand(id: string, buttonEl?: HTMLElement): void {
    const isCurrentlyExpanded = this.expandedBriefings.has(id);
    if (isCurrentlyExpanded) {
      this.expandedBriefings.delete(id);
    } else {
      this.expandedBriefings.add(id);
    }

    const card = buttonEl
      ? buttonEl.closest('.social-intel-card')
      : this.content.querySelector(`.social-intel-card[data-id="${id}"]`);

    if (card) {
      const btn = buttonEl || card.querySelector<HTMLElement>('[data-action="toggle-expand"]');
      const isExpandedNow = !isCurrentlyExpanded;
      if (btn) {
        btn.classList.toggle('expanded', isExpandedNow);
        btn.setAttribute('aria-expanded', isExpandedNow ? 'true' : 'false');
        const chevron = btn.querySelector('.social-chevron');
        if (chevron) {
          chevron.textContent = isExpandedNow ? '▲' : '▼';
        }
      }

      const existingDrawer = card.querySelector('.social-sources-drawer');
      if (isExpandedNow) {
        if (!existingDrawer) {
          const briefing = this.briefings.find((b) => b.id === id);
          if (briefing) {
            const drawerContainer = document.createElement('div');
            drawerContainer.innerHTML = this.renderSourcesDrawer(briefing.sources);
            const drawerEl = drawerContainer.firstElementChild;
            if (drawerEl) {
              card.appendChild(drawerEl);
            }
          }
        } else {
          (existingDrawer as HTMLElement).style.display = '';
        }
      } else if (existingDrawer) {
        existingDrawer.remove();
      }
      return;
    }

    this.render();
  }
}
