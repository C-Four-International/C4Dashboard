import { Panel } from './Panel';
import { WindowedList } from './VirtualList';
import type { NewsItem, ClusteredEvent, DeviationLevel, RelatedAsset, RelatedAssetContext } from '@/types';
import { THREAT_PRIORITY } from '@/services/threat-classifier';
import { formatTime, getCSSColor } from '@/utils';
import { escapeHtml, sanitizeUrl } from '@/utils/sanitize';
import { analysisWorker, enrichWithVelocityML, getClusterAssetContext, MAX_DISTANCE_KM, activityTracker, translateText } from '@/services';
import { getSourcePropagandaRisk, getSourceTier, getSourceType } from '@/config/feeds';
import { t, getCurrentLanguage } from '@/services/i18n';

/** Threshold for enabling virtual scrolling */
const VIRTUAL_SCROLL_THRESHOLD = 15;

const NON_LATIN_GLOBAL_REGEX = /[\u0400-\u04FF\u0600-\u06FF\u0750-\u077F\u0590-\u05FF\u4E00-\u9FFF\uAC00-\uD7AF\u3040-\u30FF\u0E00-\u0E7F\u0370-\u03FF]/g;
const ASCII_LATIN_GLOBAL_REGEX = /[A-Za-z]/g;
const ACCENTED_LATIN_REGEX = /[\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u024F\u1E00-\u1EFF]/;
const LOWERCASE_START_REGEX = /^[a-z\u00DF-\u00F6\u00F8-\u00FF\u0101-\u024F\u1E01-\u1EFF]/;

const ENGLISH_MARKER_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'these', 'those', 'after',
  'into', 'amid', 'amidst', 'against', 'between', 'about', 'while', 'through',
  'during', 'before', 'without', 'within', 'across', 'toward', 'towards', 'around',
  'behind', 'beyond', 'near', 'since', 'until', 'upon', 'says', 'said', 'warns',
  'warned', 'reported', 'killed', 'kills', 'strikes', 'struck', 'attacks', 'attacked',
  'troops', 'officials', 'lawmakers', 'court', 'world', 'country', 'countries',
  'state', 'states', 'house', 'senate', 'talks', 'meeting', 'summit', 'market',
  'markets', 'stocks', 'shares', 'prices', 'trade', 'tariff', 'tariffs', 'sanctions',
  'missiles', 'drones', 'ukrainian', 'russian', 'israeli', 'chinese', 'american',
  'british', 'turkish', 'iranian', 'have', 'had', 'will', 'would', 'could', 'should',
  'their', 'they', 'them', 'what', 'when', 'where', 'which', 'who', 'whose', 'why',
  'how', 'most', 'some', 'other', 'such', 'only', 'also', 'than', 'then', 'first',
  'last', 'next', 'new', 'high', 'low', 'year', 'years', 'week', 'weeks', 'month',
  'months', 'today', 'yesterday', 'tomorrow', 'breaking', 'update', 'news', 'leader',
  'leaders', 'ministers', 'defense', 'security', 'foreign', 'rates', 'growth',
  'power', 'food', 'health', 'law', 'election', 'protests', 'clash', 'clashes',
  'dead', 'injured', 'wounded', 'arrested', 'charged', 'accused', 'despite',
  'following', 'according', 'announces', 'announced', 'launches', 'launched',
  'targets', 'targeted', 'hits', 'south', 'north', 'east', 'west', 'southern',
  'northern', 'eastern', 'western', 'down', 'its', 'his', 'our', 'your', 'been',
  'were', 'are', 'over', 'under',
]);

const FOREIGN_STOPWORDS = new Set([
  'el', 'los', 'las', 'del', 'por', 'para', 'con', 'una', 'uno', 'unos', 'unas',
  'como', 'más', 'pero', 'tras', 'bajo', 'sobre', 'entre', 'hasta', 'desde', 'según',
  'contra', 'durante', 'mediante', 'hacia', 'donde', 'cuando', 'porque', 'aunque',
  'mientras', 'les', 'des', 'une', 'du', 'aux', 'dans', 'sur', 'pour', 'avec',
  'sans', 'sous', 'chez', 'vers', 'mais', 'où', 'donc', 'comme', 'très', 'après',
  'avant', 'depuis', 'pendant', 'contre', 'selon', 'cette', 'ces', 'ses', 'leur',
  'leurs', 'notre', 'votre', 'être', 'avoir', 'sont', 'ont', 'été', 'não', 'uma',
  'umas', 'dos', 'das', 'pelo', 'pela', 'pelos', 'pelas', 'nos', 'nas', 'aos', 'às',
  'numa', 'muito', 'também', 'após', 'até', 'já', 'só', 'quando', 'sem', 'segundo',
  'gli', 'della', 'dello', 'dei', 'degli', 'delle', 'nel', 'nello', 'nella', 'nei',
  'negli', 'nelle', 'sul', 'sullo', 'sulla', 'sui', 'sugli', 'sulle', 'dal', 'dallo',
  'dalla', 'dai', 'dagli', 'dalle', 'non', 'più', 'anche', 'sono', 'hanno', 'stata',
  'stati', 'questo', 'questa', 'questi', 'queste', 'quello', 'quella', 'quelli',
  'quelle', 'perché', 'mentre', 'contro', 'dopo', 'senza', 'sotto', 'sopra', 'der',
  'das', 'den', 'dem', 'ein', 'eine', 'einer', 'einem', 'einen', 'und', 'mit', 'von',
  'auf', 'für', 'nicht', 'sich', 'auch', 'als', 'nach', 'bei', 'aus', 'über', 'vor',
  'durch', 'gegen', 'zwischen', 'wird', 'werden', 'wurde', 'wurden', 'haben', 'sind',
  'waren', 'oder', 'aber', 'wenn', 'weil', 'dass', 'noch', 'nur', 'schon', 'mehr',
  'sehr', 'wie', 'ihr', 'zum', 'zur', 'vom', 'beim', 'het', 'een', 'voor', 'niet',
  'zijn', 'naar', 'ook', 'maar', 'bij', 'uit', 'veel', 'meer', 'tegen', 'tussen',
  'zonder', 'tijdens', 'volgens', 'wordt', 'worden', 'werd', 'heeft', 'hebben',
  'deze', 'dit', 'waar', 'wanneer', 'waarom', 'och', 'det', 'för', 'på', 'från',
  'inte', 'hade', 'vara', 'skulle', 'eller', 'när', 'där', 'här', 'vad', 'vem',
  'mycket', 'också', 'efter', 'över', 'mellan', 'utan', 'genom', 'enligt', 'için',
  'ile', 'fakat', 'ancak', 'veya', 'gibi', 'kadar', 'göre', 'karşı', 'sonra', 'önce',
  'üzere', 'olarak', 'oldu', 'olduğu', 'się', 'że', 'jak', 'przez', 'przy', 'przed',
  'między', 'według', 'wobec', 'podczas', 'jednak', 'tylko', 'już', 'jeszcze',
  'bardzo', 'więcej', 'jest', 'są', 'był', 'była', 'było', 'byli', 'będzie', 'mają',
]);

export function isNonEnglishPost(text?: string, lang?: string): boolean {
  if (!text) return false;

  const nonLatinMatches = text.match(NON_LATIN_GLOBAL_REGEX);
  const nonLatinCount = nonLatinMatches ? nonLatinMatches.length : 0;
  if (nonLatinCount > 0) {
    const asciiMatches = text.match(ASCII_LATIN_GLOBAL_REGEX);
    const asciiCount = asciiMatches ? asciiMatches.length : 0;
    const totalScriptChars = nonLatinCount + asciiCount;
    if (totalScriptChars > 0) {
      const ratio = nonLatinCount / totalScriptChars;
      if ((nonLatinCount >= 4 && ratio >= 0.35) || ratio >= 0.5) {
        return true;
      }
    }
  }

  const normalizedLang = (lang || '').toLowerCase();
  const isExplicitForeignLang = Boolean(normalizedLang && normalizedLang !== 'en' && normalizedLang !== 'auto');

  const tokens = text
    .split(/[\s,.;:!?()"'“”‘’«»\[\]{}\/\\|<>—–-]+/)
    .filter(Boolean);
  if (tokens.length === 0) return false;

  let englishMarkerCount = 0;
  let foreignStopwordCount = 0;
  let lowerAccentedWordCount = 0;

  for (const token of tokens) {
    const lower = token.toLowerCase();
    if (ENGLISH_MARKER_WORDS.has(lower)) {
      englishMarkerCount++;
    }
    if (FOREIGN_STOPWORDS.has(lower)) {
      foreignStopwordCount++;
    }
    if (LOWERCASE_START_REGEX.test(token) && ACCENTED_LATIN_REGEX.test(token)) {
      lowerAccentedWordCount++;
    }
  }

  if (englishMarkerCount >= 2 && englishMarkerCount >= foreignStopwordCount) {
    return false;
  }
  if (englishMarkerCount >= 1 && foreignStopwordCount === 0) {
    return false;
  }

  if (foreignStopwordCount >= 2 && (lowerAccentedWordCount >= 1 || foreignStopwordCount >= 3 || isExplicitForeignLang)) {
    return true;
  }
  if (lowerAccentedWordCount >= 3) {
    return true;
  }
  if (isExplicitForeignLang && lowerAccentedWordCount >= 2) {
    return true;
  }

  return false;
}

/** Prepared cluster data for rendering */
interface PreparedCluster {
  cluster: ClusteredEvent;
  isNew: boolean;
  shouldHighlight: boolean;
  showNewTag: boolean;
}

export interface SearchableNewsEntry {
  item: NewsItem;
  panelId: string;
  panelTitle: string;
  allSources?: string[];
}

export class NewsPanel extends Panel {
  private clusteredMode = true;
  private deviationEl: HTMLElement | null = null;
  private searchBadgeEl: HTMLElement | null = null;
  private panelTitle: string;
  private allNewsItems: NewsItem[] = [];
  private allClusters: ClusteredEvent[] | null = null;
  private activeSearchQuery = '';
  private isolatedNewsLink: string | null = null;
  private relatedAssetContext = new Map<string, RelatedAssetContext>();
  private onRelatedAssetClick?: (asset: RelatedAsset) => void;
  private onRelatedAssetsFocus?: (assets: RelatedAsset[], originLabel: string) => void;
  private onRelatedAssetsClear?: () => void;
  private isFirstRender = true;
  private windowedList: WindowedList<PreparedCluster> | null = null;
  private useVirtualScroll = true;
  private renderRequestId = 0;
  private boundScrollHandler: (() => void) | null = null;
  private boundClickHandler: (() => void) | null = null;


  constructor(id: string, title: string) {
    super({ id, title, showCount: true, trackActivity: true });
    this.panelTitle = title;
    this.createDeviationIndicator();
    this.createSearchBadge();
    this.setupActivityTracking();
    this.setupTranslationHandling();
    this.initWindowedList();
  }

  private setupTranslationHandling(): void {
    this.content.addEventListener('click', (e) => {
      const btn = (e.target as HTMLElement).closest('.item-translate-btn') as HTMLElement | null;
      if (btn) {
        e.preventDefault();
        e.stopPropagation();
        const text = btn.dataset.text;
        if (text) {
          void this.handleTranslate(btn, text);
        }
      }
    });
  }

  private initWindowedList(): void {
    this.windowedList = new WindowedList<PreparedCluster>(
      {
        container: this.content,
        chunkSize: 8, // Render 8 items per chunk
        bufferChunks: 1, // 1 chunk buffer above/below
      },
      (prepared) => this.renderClusterHtmlSafely(
        prepared.cluster,
        prepared.isNew,
        prepared.shouldHighlight,
        prepared.showNewTag
      ),
      () => this.bindRelatedAssetEvents()
    );
  }

  private setupActivityTracking(): void {
    // Register with activity tracker
    activityTracker.register(this.panelId);

    // Listen for new count changes
    activityTracker.onChange(this.panelId, (newCount) => {
      // Pulse if there are new items
      this.setNewBadge(newCount, newCount > 0);
    });

    // Mark as seen when panel content is scrolled
    this.boundScrollHandler = () => {
      activityTracker.markAsSeen(this.panelId);
    };
    this.content.addEventListener('scroll', this.boundScrollHandler);

    // Mark as seen on click anywhere in panel
    this.boundClickHandler = () => {
      activityTracker.markAsSeen(this.panelId);
    };
    this.element.addEventListener('click', this.boundClickHandler);
  }

  public setRelatedAssetHandlers(options: {
    onRelatedAssetClick?: (asset: RelatedAsset) => void;
    onRelatedAssetsFocus?: (assets: RelatedAsset[], originLabel: string) => void;
    onRelatedAssetsClear?: () => void;
  }): void {
    this.onRelatedAssetClick = options.onRelatedAssetClick;
    this.onRelatedAssetsFocus = options.onRelatedAssetsFocus;
    this.onRelatedAssetsClear = options.onRelatedAssetsClear;
  }

  private createDeviationIndicator(): void {
    const header = this.getElement().querySelector('.panel-header-left');
    if (header) {
      this.deviationEl = document.createElement('span');
      this.deviationEl.className = 'deviation-indicator';
      header.appendChild(this.deviationEl);
    }
  }

  private createSearchBadge(): void {
    const header = this.getElement().querySelector('.panel-header-left');
    if (header) {
      this.searchBadgeEl = document.createElement('span');
      this.searchBadgeEl.className = 'news-search-badge hidden';
      header.appendChild(this.searchBadgeEl);
    }
  }

  public getPanelId(): string {
    return this.panelId;
  }

  public getPanelTitle(): string {
    return this.panelTitle;
  }

  public getSearchableItems(): SearchableNewsEntry[] {
    const seen = new Set<string>();
    const results: SearchableNewsEntry[] = [];

    if (this.allClusters && this.allClusters.length > 0) {
      for (const cluster of this.allClusters) {
        const primaryItem =
          cluster.allItems.find((i) => i.link === cluster.primaryLink) ||
          cluster.allItems[0] || {
            source: cluster.primarySource,
            title: cluster.primaryTitle,
            link: cluster.primaryLink,
            pubDate: cluster.lastUpdated,
            isAlert: cluster.isAlert,
            threat: cluster.threat,
            lat: cluster.lat,
            lon: cluster.lon,
            lang: cluster.lang,
          };
        if (!primaryItem.link || seen.has(primaryItem.link)) continue;
        seen.add(primaryItem.link);
        const allSources = Array.from(
          new Set([
            cluster.primarySource,
            ...cluster.topSources.map((s) => s.name),
            ...cluster.allItems.map((i) => i.source),
          ].filter(Boolean)),
        );
        results.push({
          item: primaryItem,
          panelId: this.panelId,
          panelTitle: this.panelTitle,
          allSources,
        });
      }
      return results;
    }

    for (const item of this.allNewsItems) {
      if (!item.link || seen.has(item.link)) continue;
      seen.add(item.link);
      results.push({
        item,
        panelId: this.panelId,
        panelTitle: this.panelTitle,
      });
    }
    return results;
  }

  public setSearchFilter(query: string, isolatedLink: string | null = null): number {
    this.activeSearchQuery = query.trim().toLowerCase();
    this.isolatedNewsLink = isolatedLink;
    return this.applyActiveSearchFilter();
  }

  private matchesSearchTokens(haystack: string, tokens: string[]): boolean {
    if (tokens.length === 0) return true;
    const lower = haystack.toLowerCase();
    for (const token of tokens) {
      if (!lower.includes(token)) return false;
    }
    return true;
  }

  private applyActiveSearchFilter(): number {
    const hasFilter = this.activeSearchQuery.length > 0 || Boolean(this.isolatedNewsLink);
    const tokens = this.activeSearchQuery ? this.activeSearchQuery.split(/\s+/).filter(Boolean) : [];

    if (!hasFilter) {
      this.element.classList.remove('search-filtered', 'search-no-matches');
      if (this.searchBadgeEl) {
        this.searchBadgeEl.classList.add('hidden');
        this.searchBadgeEl.textContent = '';
      }
      if (this.allClusters && this.allClusters.length > 0) {
        this.renderClustersInternal(this.allClusters, false);
        return this.allClusters.reduce((sum, c) => sum + c.sourceCount, 0);
      }
      if (this.allNewsItems.length > 0) {
        this.renderFlat(this.allNewsItems);
        return this.allNewsItems.length;
      }
      return 0;
    }

    this.element.classList.add('search-filtered');

    if (this.allClusters && this.allClusters.length > 0) {
      const totalClusters = this.allClusters.length;
      const filtered = this.allClusters.filter((cluster) => {
        if (this.isolatedNewsLink) {
          return (
            cluster.primaryLink === this.isolatedNewsLink ||
            cluster.allItems.some((i) => i.link === this.isolatedNewsLink)
          );
        }
        const combined = [
          cluster.primaryTitle,
          cluster.primarySource,
          cluster.threat?.category || '',
          ...cluster.topSources.map((s) => s.name),
          ...cluster.allItems.map((i) => `${i.title} ${i.source} ${i.locationName || ''}`),
        ].join(' ');
        return this.matchesSearchTokens(combined, tokens);
      });

      this.element.classList.toggle('search-no-matches', filtered.length === 0);
      if (this.searchBadgeEl) {
        this.searchBadgeEl.classList.remove('hidden');
        this.searchBadgeEl.textContent = this.isolatedNewsLink
          ? 'ISOLATED'
          : `${filtered.length}/${totalClusters}`;
      }

      if (filtered.length === 0) {
        this.setCount(0);
        this.relatedAssetContext.clear();
        this.setContent(`<div class="panel-empty news-search-empty">No matching headlines</div>`);
      } else {
        this.renderClustersInternal(filtered, true);
      }
      return filtered.length;
    }

    const totalItems = this.allNewsItems.length;
    const filteredItems = this.allNewsItems.filter((item) => {
      if (this.isolatedNewsLink) {
        return item.link === this.isolatedNewsLink;
      }
      const combined = `${item.title} ${item.source} ${item.locationName || ''} ${item.threat?.category || ''}`;
      return this.matchesSearchTokens(combined, tokens);
    });

    this.element.classList.toggle('search-no-matches', filteredItems.length === 0);
    if (this.searchBadgeEl) {
      this.searchBadgeEl.classList.remove('hidden');
      this.searchBadgeEl.textContent = this.isolatedNewsLink
        ? 'ISOLATED'
        : `${filteredItems.length}/${totalItems}`;
    }

    if (filteredItems.length === 0) {
      this.setCount(0);
      this.relatedAssetContext.clear();
      this.setContent(`<div class="panel-empty news-search-empty">No matching headlines</div>`);
    } else {
      this.renderFlat(filteredItems);
    }
    return filteredItems.length;
  }


  private async handleTranslate(element: HTMLElement, text: string): Promise<void> {
    const currentLang = getCurrentLanguage();
    if (currentLang !== 'en') return;

    const sourceLang = element.dataset.lang || 'auto';
    const targetLang = 'en';

    const titleEl = element.closest('.item')?.querySelector('.item-title') as HTMLElement | null;
    if (!titleEl) return;

    // Toggle back to original text if already translated
    if (element.classList.contains('translated')) {
      const original = titleEl.dataset.original;
      if (original) {
        titleEl.textContent = original;
        element.classList.remove('translated');
        element.innerHTML = '文';
        element.title = 'Translate to English (Google API)';
      }
      return;
    }

    const originalText = titleEl.textContent || '';

    // Visual feedback
    element.innerHTML = '...';
    element.style.pointerEvents = 'none';

    try {
      const translated = await translateText(text, targetLang, sourceLang);
      if (translated && translated !== text) {
        titleEl.textContent = translated;
        titleEl.dataset.original = originalText;
        element.innerHTML = '✓';
        const srcLabel = sourceLang && sourceLang !== 'auto' ? ` (${sourceLang.toUpperCase()})` : '';
        element.title = `Original${srcLabel}: ${originalText}`;
        element.classList.add('translated');
      } else {
        element.innerHTML = '文';
      }
    } catch (e) {
      console.error('Translation failed', e);
      element.innerHTML = '文';
    } finally {
      element.style.pointerEvents = 'auto';
    }
  }


  public setDeviation(zScore: number, percentChange: number, level: DeviationLevel): void {
    if (!this.deviationEl) return;

    if (level === 'normal') {
      this.deviationEl.textContent = '';
      this.deviationEl.className = 'deviation-indicator';
      return;
    }

    const arrow = zScore > 0 ? '↑' : '↓';
    const sign = percentChange > 0 ? '+' : '';
    this.deviationEl.textContent = `${arrow}${sign}${percentChange}%`;
    this.deviationEl.className = `deviation-indicator ${level}`;
    this.deviationEl.title = `z-score: ${zScore} (vs 7-day avg)`;
  }

  public renderNews(items: NewsItem[], options?: { skipCluster?: boolean }): void {
    this.allNewsItems = items;
    if (items.length === 0) {
      this.allClusters = null;
      this.renderRequestId += 1; // Cancel in-flight clustering from previous renders.
      this.setDataBadge('unavailable');
      this.showError(t('common.noNewsAvailable'));
      return;
    }

    this.setDataBadge('live');

    // Always show flat items immediately for instant visual feedback,
    // then upgrade to clustered view in the background when ready.
    if (this.activeSearchQuery || this.isolatedNewsLink) {
      this.allClusters = null;
      this.applyActiveSearchFilter();
    } else {
      this.renderFlat(items);
    }

    if (this.clusteredMode && !options?.skipCluster) {
      void this.renderClustersAsync(items);
    }
  }

  public renderFilteredEmpty(message: string): void {
    this.allNewsItems = [];
    this.allClusters = null;
    this.renderRequestId += 1; // Cancel in-flight clustering from previous renders.
    this.setDataBadge('live');
    this.setCount(0);
    this.relatedAssetContext.clear();
    this.setContent(`<div class="panel-empty">${escapeHtml(message)}</div>`);
  }

  private async renderClustersAsync(items: NewsItem[]): Promise<void> {
    const requestId = ++this.renderRequestId;

    try {
      const clusters = await analysisWorker.clusterNews(items);
      if (requestId !== this.renderRequestId) return;
      const enriched = await enrichWithVelocityML(clusters);
      this.renderClusters(enriched);
    } catch (error) {
      if (requestId !== this.renderRequestId) return;
      // Keep already-rendered flat list visible when clustering fails.
      console.warn('[NewsPanel] Failed to cluster news, keeping flat list:', error);
    }
  }

  private renderFlat(items: NewsItem[]): void {
    this.setCount(items.length);

    const html = items
      .map(
        (item) => `
      <div class="item ${item.isAlert ? 'alert' : ''}" data-news-id="${escapeHtml(item.link)}" ${item.monitorColor ? `style="border-inline-start-color: ${escapeHtml(item.monitorColor)}"` : ''}>
        <div class="item-source">
          ${escapeHtml(item.source)}
          ${item.lang && item.lang !== getCurrentLanguage() ? `<span class="lang-badge">${item.lang.toUpperCase()}</span>` : ''}
          ${item.isAlert ? '<span class="alert-tag">ALERT</span>' : ''}
        </div>
        <a class="item-title" href="${sanitizeUrl(item.link)}" target="_blank" rel="noopener">${escapeHtml(item.title)}</a>
        <div class="item-time">
          ${formatTime(item.pubDate)}
          ${(getCurrentLanguage() === 'en' && isNonEnglishPost(item.title, item.lang))
            ? `<button class="item-translate-btn" title="Translate to English (Google API)" data-text="${escapeHtml(item.title)}" data-lang="${escapeHtml(item.lang || '')}">文</button>`
            : ''}
        </div>
      </div>
    `
      )
      .join('');

    this.setContent(html);
  }

  private renderClusters(clusters: ClusteredEvent[]): void {
    this.allClusters = clusters;
    if (this.activeSearchQuery || this.isolatedNewsLink) {
      this.applyActiveSearchFilter();
      return;
    }
    this.renderClustersInternal(clusters, false);
  }

  private renderClustersInternal(clusters: ClusteredEvent[], disableVirtual: boolean): void {
    // Sort by threat priority, then by time within same level
    const sorted = [...clusters].sort((a, b) => {
      const pa = THREAT_PRIORITY[a.threat?.level ?? 'info'];
      const pb = THREAT_PRIORITY[b.threat?.level ?? 'info'];
      if (pb !== pa) return pb - pa;
      return b.lastUpdated.getTime() - a.lastUpdated.getTime();
    });

    const totalItems = sorted.reduce((sum, c) => sum + c.sourceCount, 0);
    this.setCount(totalItems);
    this.relatedAssetContext.clear();


    const clusterIds = sorted.map(c => c.id);
    let newItemIds: Set<string>;

    if (this.isFirstRender) {
      // First render: mark all items as seen
      activityTracker.updateItems(this.panelId, clusterIds);
      activityTracker.markAsSeen(this.panelId);
      newItemIds = new Set();
      this.isFirstRender = false;
    } else {
      // Subsequent renders: track new items
      const newIds = activityTracker.updateItems(this.panelId, clusterIds);
      newItemIds = new Set(newIds);
    }

    // Prepare all clusters with their rendering data (defer HTML creation)
    const prepared: PreparedCluster[] = sorted.map(cluster => {
      const isNew = newItemIds.has(cluster.id);
      const shouldHighlight = activityTracker.shouldHighlight(this.panelId, cluster.id);
      const showNewTag = activityTracker.isNewItem(this.panelId, cluster.id) && isNew;

      return {
        cluster,
        isNew,
        shouldHighlight,
        showNewTag,
      };
    });

    // Use windowed rendering for large lists, direct render for small or filtered lists
    if (!disableVirtual && this.useVirtualScroll && sorted.length > VIRTUAL_SCROLL_THRESHOLD && this.windowedList) {
      this.windowedList.setItems(prepared);
    } else {
      // Direct render for small lists or active search filter so isolated items are always in DOM
      const html = prepared
        .map(p => this.renderClusterHtmlSafely(p.cluster, p.isNew, p.shouldHighlight, p.showNewTag))
        .join('');
      this.setContent(html);
      this.bindRelatedAssetEvents();
    }
  }

  private renderClusterHtmlSafely(
    cluster: ClusteredEvent,
    isNew: boolean,
    shouldHighlight: boolean,
    showNewTag: boolean
  ): string {
    try {
      return this.renderClusterHtml(cluster, isNew, shouldHighlight, showNewTag);
    } catch (error) {
      console.error('[NewsPanel] Failed to render cluster card:', error, cluster);
      const clusterId = typeof cluster?.id === 'string' ? cluster.id : 'unknown-cluster';
      return `
        <div class="item clustered item-render-error" data-cluster-id="${escapeHtml(clusterId)}">
          <div class="item-source">${t('common.error')}</div>
          <div class="item-title">Failed to display this cluster.</div>
        </div>
      `;
    }
  }

  /**
   * Render a single cluster to HTML string
   */
  private renderClusterHtml(
    cluster: ClusteredEvent,
    isNew: boolean,
    shouldHighlight: boolean,
    showNewTag: boolean
  ): string {
    const sourceBadge = cluster.sourceCount > 1
      ? `<span class="source-count">${t('components.newsPanel.sources', { count: String(cluster.sourceCount) })}</span>`
      : '';

    const velocity = cluster.velocity;
    const velocityBadge = velocity && velocity.level !== 'normal' && cluster.sourceCount > 1
      ? `<span class="velocity-badge ${velocity.level}">${velocity.trend === 'rising' ? '↑' : ''}+${velocity.sourcesPerHour}/hr</span>`
      : '';

    const sentimentIcon = velocity?.sentiment === 'negative' ? '⚠' : velocity?.sentiment === 'positive' ? '✓' : '';
    const sentimentBadge = sentimentIcon && Math.abs(velocity?.sentimentScore || 0) > 2
      ? `<span class="sentiment-badge ${velocity?.sentiment}">${sentimentIcon}</span>`
      : '';

    const newTag = showNewTag ? `<span class="new-tag">${t('common.new')}</span>` : '';
    const langBadge = cluster.lang && cluster.lang !== getCurrentLanguage()
      ? `<span class="lang-badge">${cluster.lang.toUpperCase()}</span>`
      : '';

    // Propaganda risk indicator for primary source
    const primaryPropRisk = getSourcePropagandaRisk(cluster.primarySource);
    const primaryPropBadge = primaryPropRisk.risk !== 'low'
      ? `<span class="propaganda-badge ${primaryPropRisk.risk}" title="${escapeHtml(primaryPropRisk.note || `State-affiliated: ${primaryPropRisk.stateAffiliated || 'Unknown'}`)}">${primaryPropRisk.risk === 'high' ? '⚠ State Media' : '! Caution'}</span>`
      : '';

    // Source credibility badge for primary source (T1=Wire, T2=Verified outlet)
    const primaryTier = getSourceTier(cluster.primarySource);
    const primaryType = getSourceType(cluster.primarySource);
    const tierLabel = primaryTier === 1 ? 'Wire' : ''; // Don't show "Major" - confusing with story importance
    const tierBadge = primaryTier <= 2
      ? `<span class="tier-badge tier-${primaryTier}" title="${primaryType === 'wire' ? 'Wire Service - Highest reliability' : primaryType === 'gov' ? 'Official Government Source' : 'Verified News Outlet'}">${primaryTier === 1 ? '★' : '●'}${tierLabel ? ` ${tierLabel}` : ''}</span>`
      : '';

    // Build "Also reported by" section for multi-source confirmation
    const otherSources = cluster.topSources.filter(s => s.name !== cluster.primarySource);
    const topSourcesHtml = otherSources.length > 0
      ? `<span class="also-reported">Also:</span>` + otherSources
        .map(s => {
          const propRisk = getSourcePropagandaRisk(s.name);
          const propBadge = propRisk.risk !== 'low'
            ? `<span class="propaganda-badge ${propRisk.risk}" title="${escapeHtml(propRisk.note || `State-affiliated: ${propRisk.stateAffiliated || 'Unknown'}`)}">${propRisk.risk === 'high' ? '⚠' : '!'}</span>`
            : '';
          return `<span class="top-source tier-${s.tier}">${escapeHtml(s.name)}${propBadge}</span>`;
        })
        .join('')
      : '';

    const assetContext = getClusterAssetContext(cluster);
    if (assetContext && assetContext.assets.length > 0) {
      this.relatedAssetContext.set(cluster.id, assetContext);
    }

    const relatedAssetsHtml = assetContext && assetContext.assets.length > 0
      ? `
        <div class="related-assets" data-cluster-id="${escapeHtml(cluster.id)}">
          <div class="related-assets-header">
            ${t('components.newsPanel.relatedAssetsNear', { location: escapeHtml(assetContext.origin.label) })}
            <span class="related-assets-range">(${MAX_DISTANCE_KM}km)</span>
          </div>
          <div class="related-assets-list">
            ${assetContext.assets.map(asset => `
              <button class="related-asset" data-cluster-id="${escapeHtml(cluster.id)}" data-asset-id="${escapeHtml(asset.id)}" data-asset-type="${escapeHtml(asset.type)}">
                <span class="related-asset-type">${escapeHtml(this.getLocalizedAssetLabel(asset.type))}</span>
                <span class="related-asset-name">${escapeHtml(asset.name)}</span>
                <span class="related-asset-distance">${Math.round(asset.distanceKm)}km</span>
              </button>
            `).join('')}
          </div>
        </div>
      `
      : '';

    // Category tag from threat classification
    const cat = cluster.threat?.category;
    const catLabel = cat && cat !== 'general' ? cat.charAt(0).toUpperCase() + cat.slice(1) : '';
    const threatVarMap: Record<string, string> = { critical: '--threat-critical', high: '--threat-high', medium: '--threat-medium', low: '--threat-low', info: '--threat-info' };
    const catColor = cluster.threat ? getCSSColor(threatVarMap[cluster.threat.level] || '--text-dim') : '';
    const categoryBadge = catLabel
      ? `<span class="category-tag" style="color:${catColor};border-color:${catColor}40;background:${catColor}20">${catLabel}</span>`
      : '';

    // Build class list for item
    const itemClasses = [
      'item',
      'clustered',
      cluster.isAlert ? 'alert' : '',
      shouldHighlight ? 'item-new-highlight' : '',
      isNew ? 'item-new' : '',
    ].filter(Boolean).join(' ');

    return `
      <div class="${itemClasses}" ${cluster.monitorColor ? `style="border-inline-start-color: ${escapeHtml(cluster.monitorColor)}"` : ''} data-cluster-id="${escapeHtml(cluster.id)}" data-news-id="${escapeHtml(cluster.primaryLink)}">
        <div class="item-source">
          ${tierBadge}
          ${escapeHtml(cluster.primarySource)}
          ${primaryPropBadge}
          ${langBadge}
          ${newTag}
          ${sourceBadge}
          ${velocityBadge}
          ${sentimentBadge}
          ${cluster.isAlert ? '<span class="alert-tag">ALERT</span>' : ''}
          ${categoryBadge}
        </div>
        <a class="item-title" href="${sanitizeUrl(cluster.primaryLink)}" target="_blank" rel="noopener">${escapeHtml(cluster.primaryTitle)}</a>
        <div class="cluster-meta">
          <span class="top-sources">${topSourcesHtml}</span>
          <span class="item-time">${formatTime(cluster.lastUpdated)}</span>
          ${(getCurrentLanguage() === 'en' && isNonEnglishPost(cluster.primaryTitle, cluster.lang))
            ? `<button class="item-translate-btn" title="Translate to English (Google API)" data-text="${escapeHtml(cluster.primaryTitle)}" data-lang="${escapeHtml(cluster.lang || '')}">文</button>`
            : ''}
        </div>
        ${relatedAssetsHtml}
      </div>
    `;
  }

  private bindRelatedAssetEvents(): void {
    const containers = this.content.querySelectorAll<HTMLDivElement>('.related-assets');
    containers.forEach((container) => {
      const clusterId = container.dataset.clusterId;
      if (!clusterId) return;
      const context = this.relatedAssetContext.get(clusterId);
      if (!context) return;

      container.addEventListener('mouseenter', () => {
        this.onRelatedAssetsFocus?.(context.assets, context.origin.label);
      });

      container.addEventListener('mouseleave', () => {
        this.onRelatedAssetsClear?.();
      });
    });

    const assetButtons = this.content.querySelectorAll<HTMLButtonElement>('.related-asset');
    assetButtons.forEach((button) => {
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        const clusterId = button.dataset.clusterId;
        const assetId = button.dataset.assetId;
        const assetType = button.dataset.assetType as RelatedAsset['type'] | undefined;
        if (!clusterId || !assetId || !assetType) return;
        const context = this.relatedAssetContext.get(clusterId);
        const asset = context?.assets.find(item => item.id === assetId && item.type === assetType);
        if (asset) {
          this.onRelatedAssetClick?.(asset);
        }
      });
    });

  }

  private getLocalizedAssetLabel(type: RelatedAsset['type']): string {
    const keyMap: Record<RelatedAsset['type'], string> = {
      pipeline: 'modals.countryBrief.infra.pipeline',
      cable: 'modals.countryBrief.infra.cable',
      datacenter: 'modals.countryBrief.infra.datacenter',
      base: 'modals.countryBrief.infra.base',
      nuclear: 'modals.countryBrief.infra.nuclear',
    };
    return t(keyMap[type]);
  }

  /**
   * Clean up resources
   */
  public destroy(): void {
    // Clean up windowed list
    this.windowedList?.destroy();
    this.windowedList = null;

    // Remove activity tracking listeners
    if (this.boundScrollHandler) {
      this.content.removeEventListener('scroll', this.boundScrollHandler);
      this.boundScrollHandler = null;
    }
    if (this.boundClickHandler) {
      this.element.removeEventListener('click', this.boundClickHandler);
      this.boundClickHandler = null;
    }

    // Unregister from activity tracker
    activityTracker.unregister(this.panelId);

    // Call parent destroy
    super.destroy();
  }
}
