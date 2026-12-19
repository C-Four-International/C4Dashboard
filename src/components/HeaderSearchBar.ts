import type { AppContext } from '@/app/app-context';
import type { MapLayers } from '@/types';
import type { MapView } from '@/components/MapContainer';
import type { MapLayerDefinition, MapLocationTarget, MapSearchableItem } from '@/components/DeckGLMap';
import type { SearchableNewsEntry } from '@/components/NewsPanel';
import { CURATED_COUNTRIES, TIER1_COUNTRIES } from '@/config/countries';
import { getAllCountryCodes, getCountryBbox, getCountryNameByCode } from '@/services/country-geometry';
import { renderCountryFlagHtml } from '@/utils/country-flag';
import { escapeHtml, sanitizeUrl } from '@/utils/sanitize';
import { trackCountrySelected, trackSearchResultSelected, trackSearchUsed } from '@/services/analytics';

type SearchScope = 'all' | 'map' | 'locations' | 'news';

interface LocationCandidate {
  id: string;
  label: string;
  subtitle: string;
  icon: string;
  lat: number;
  lon: number;
  zoom?: number;
  countryCode?: string;
  bbox?: [number, number, number, number];
  view?: MapView;
  keywords: string;
}

type UnifiedSearchEntry =
  | { kind: 'map-item'; score: number; item: MapSearchableItem }
  | { kind: 'layer'; score: number; layer: MapLayerDefinition; keywords: string }
  | { kind: 'location'; score: number; location: LocationCandidate }
  | { kind: 'news'; score: number; news: SearchableNewsEntry };

const REGION_LOCATIONS: LocationCandidate[] = [
  { id: 'view:global', label: 'Global View', subtitle: 'Reset to worldwide view', icon: '🌍', lat: 20, lon: 0, zoom: 1.5, view: 'global', keywords: 'global world reset home earth' },
  { id: 'view:america', label: 'Americas', subtitle: 'North & Central America region', icon: '🌎', lat: 38, lon: -95, zoom: 3.2, view: 'america', keywords: 'america americas north america usa us' },
  { id: 'view:mena', label: 'Middle East & North Africa', subtitle: 'MENA strategic region', icon: '🕌', lat: 28, lon: 42, zoom: 4.0, view: 'mena', keywords: 'mena middle east mideast levant gulf persian' },
  { id: 'view:eu', label: 'Europe', subtitle: 'European theater', icon: '🏰', lat: 50, lon: 14, zoom: 4.0, view: 'eu', keywords: 'europe eu nato' },
  { id: 'view:asia', label: 'Asia-Pacific', subtitle: 'Indo-Pacific theater', icon: '🌏', lat: 28, lon: 105, zoom: 3.5, view: 'asia', keywords: 'asia pacific indo-pacific east asia' },
  { id: 'view:latam', label: 'Latin America', subtitle: 'South & Central America', icon: '🌎', lat: -15, lon: -60, zoom: 3.2, view: 'latam', keywords: 'latam latin america south america' },
  { id: 'view:africa', label: 'Africa', subtitle: 'African continent', icon: '🌍', lat: 5, lon: 20, zoom: 3.2, view: 'africa', keywords: 'africa sahel sub-saharan' },
  { id: 'view:oceania', label: 'Oceania', subtitle: 'Australia & Pacific Islands', icon: '🌏', lat: -25, lon: 135, zoom: 3.6, view: 'oceania', keywords: 'oceania australia pacific new zealand' },
];

const LAYER_SYNONYMS: Partial<Record<keyof MapLayers, string>> = {
  hotspots: 'intel crisis flashpoints',
  conflicts: 'war battles frontline conflict zones',
  bases: 'military bases installations',
  cables: 'undersea submarine internet cables',
  pipelines: 'oil gas energy pipelines',
  nuclear: 'reactors enrichment weapons nuclear',
  irradiators: 'gamma radiation irradiators',
  radiation: 'radnet epa cpm gamma chernobyl fukushima',
  outbreaks: 'disease who cdc virus epidemic pandemic',
  ais: 'ships vessels maritime ports tankers',
  flights: 'aviation airports delays notams planes tfr',
  military: 'aircraft fighter bomber warship carrier naval flights vessels',
  natural: 'earthquakes seismic volcano storms disasters',
  fires: 'wildfires thermal nasa firms satellite fires',
  weather: 'weather alerts storms nws severe',
  weatherRadar: 'radar precipitation rain clouds pressure',
  waterTemperature: 'sea surface temperature sst ocean nasa gibs',
  outages: 'internet outages cloudflare radar',
  cyberThreats: 'cyber malware c2 phishing ioc threats',
  bgpAnomalies: 'bgp routing hijack leak asn',
  protests: 'protests riots strikes unrest demonstrations',
  humanConflict: 'armed conflict battles violence acled gdelt',
  ucdpEvents: 'ucdp armed conflict violence',
  datacenters: 'ai data centers compute gpu',
  waterways: 'chokepoints straits canals suez hormuz panama malacca',
  economic: 'financial hubs exchanges central banks',
  spaceports: 'rockets launch pads space',
  minerals: 'critical minerals lithium cobalt rare earths mining',
  displacement: 'refugees displaced unhcr migration',
  climate: 'climate anomalies drought heatwave',
  tradeRoutes: 'shipping lanes maritime trade',
  gulfInvestments: 'gulf fdi sovereign wealth uae saudi',
  aqi: 'air quality pollution pm25 smog',
  gpsJamming: 'gps gnss electronic warfare jamming spoofing',
  dayNight: 'terminator solar night shadow',
  threatScore: 'threat level risk beacons',
  alertStatus: 'regional alert status warnings',
};

const COORD_REGEX = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/;

export interface HeaderSearchBarCallbacks {
  openCountryBriefByCode: (code: string, country: string) => void;
}

export class HeaderSearchBar {
  private ctx: AppContext;
  private callbacks: HeaderSearchBarCallbacks;

  private wrapEl: HTMLElement | null = null;
  private barEl: HTMLElement | null = null;
  private btnEl: HTMLButtonElement | null = null;
  private inputEl: HTMLInputElement | null = null;
  private countEl: HTMLElement | null = null;
  private clearEl: HTMLButtonElement | null = null;
  private resultsEl: HTMLElement | null = null;

  private isExpanded = false;
  private activeScope: SearchScope = 'all';
  private selectedIndex = 0;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private currentQuery = '';
  private currentEntries: UnifiedSearchEntry[] = [];
  private currentMatchedMapItems: MapSearchableItem[] = [];
  private scopeCounts: Record<SearchScope, number> = { all: 0, map: 0, locations: 0, news: 0 };
  private newsFilterSummary = { matched: 0, panels: 0 };
  private hasNewsFilterActive = false;

  private boundOutsideClick: ((e: MouseEvent) => void) | null = null;

  constructor(ctx: AppContext, callbacks: HeaderSearchBarCallbacks) {
    this.ctx = ctx;
    this.callbacks = callbacks;
  }

  public init(): void {
    this.wrapEl = document.getElementById('headerSearchWrap');
    this.barEl = document.getElementById('headerSearchBar');
    this.btnEl = document.getElementById('headerSearchBtn') as HTMLButtonElement | null;
    this.inputEl = document.getElementById('headerSearchInput') as HTMLInputElement | null;
    this.countEl = document.getElementById('headerSearchCount');
    this.clearEl = document.getElementById('headerSearchClear') as HTMLButtonElement | null;
    this.resultsEl = document.getElementById('headerSearchResults');

    if (!this.wrapEl || !this.barEl || !this.btnEl || !this.inputEl || !this.resultsEl) return;

    // Keep map banner "Restore" button synchronized with the header search state
    this.ctx.map?.setOnSearchIsolationClear(() => {
      if (this.hasNewsFilterActive) {
        this.clearNewsFilters();
      }
      this.currentQuery = '';
      if (this.inputEl) this.inputEl.value = '';
      this.updateControlVisibility();
      this.hideResults();
      this.collapse();
    });

    this.btnEl.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!this.isExpanded) {
        this.expand();
      } else if (!this.inputEl?.value.trim() && !this.hasActiveIsolation()) {
        this.collapse();
      } else {
        this.inputEl?.focus();
        this.inputEl?.select();
        this.showResults();
      }
    });

    this.inputEl.addEventListener('focus', () => {
      if (!this.isExpanded) this.expand();
      if (this.currentQuery || this.currentEntries.length > 0) {
        this.showResults();
      } else {
        this.renderIdlePrompt();
        this.showResults();
      }
    });

    this.inputEl.addEventListener('input', () => {
      const value = this.inputEl?.value ?? '';
      this.currentQuery = value.trim();
      this.updateControlVisibility();
      if (this.debounceTimer) clearTimeout(this.debounceTimer);
      this.debounceTimer = setTimeout(() => {
        this.debounceTimer = null;
        this.executeSearch(this.currentQuery);
      }, 100);
    });

    this.inputEl.addEventListener('keydown', (e) => this.handleInputKeydown(e));

    this.clearEl?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.clearAllAndCollapse();
    });

    this.resultsEl.addEventListener('click', (e) => this.handleResultsClick(e));

    this.boundOutsideClick = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (this.wrapEl?.contains(target)) return;
      if (this.resultsEl && !this.resultsEl.classList.contains('hidden')) {
        this.hideResults();
      }
      if (this.isExpanded && !this.currentQuery && !this.hasActiveIsolation()) {
        this.collapse();
      }
    };
    document.addEventListener('mousedown', this.boundOutsideClick);
  }

  public toggleFromShortcut(): void {
    if (this.isExpanded && document.activeElement === this.inputEl) {
      if (this.currentQuery || this.hasActiveIsolation()) {
        this.hideResults();
        this.inputEl?.blur();
      } else {
        this.collapse();
      }
    } else {
      this.expand();
    }
  }

  public expand(): void {
    if (!this.wrapEl || !this.btnEl || !this.inputEl) return;
    // Close header settings popover if open so popovers don't overlap
    const settingsMenu = document.getElementById('headerDisplaySettingsMenu');
    const settingsBtn = document.getElementById('headerDisplaySettingsBtn');
    if (settingsMenu && !settingsMenu.classList.contains('hidden')) {
      settingsMenu.classList.add('hidden');
      settingsBtn?.setAttribute('aria-expanded', 'false');
      settingsBtn?.classList.remove('active');
    }

    this.isExpanded = true;
    this.wrapEl.classList.add('expanded');
    this.btnEl.setAttribute('aria-expanded', 'true');
    this.updateControlVisibility();

    requestAnimationFrame(() => {
      this.inputEl?.focus();
      if (this.currentQuery) {
        this.executeSearch(this.currentQuery);
      } else {
        this.renderIdlePrompt();
        this.showResults();
      }
    });
  }

  public collapse(): void {
    if (!this.wrapEl || !this.btnEl) return;
    this.isExpanded = false;
    this.wrapEl.classList.remove('expanded');
    this.btnEl.setAttribute('aria-expanded', 'false');
    this.hideResults();
    this.inputEl?.blur();
  }

  public isOpen(): boolean {
    return this.isExpanded;
  }

  private hasActiveIsolation(): boolean {
    return Boolean(this.ctx.map?.hasSearchIsolation()) || this.hasNewsFilterActive;
  }

  private updateControlVisibility(): void {
    const hasQuery = this.currentQuery.length > 0;
    const active = hasQuery || this.hasActiveIsolation();
    this.wrapEl?.classList.toggle('has-active-filter', active);
    this.clearEl?.classList.toggle('hidden', !active);
    if (this.countEl) {
      if (hasQuery) {
        const total = this.scopeCounts.all;
        this.countEl.textContent = total > 99 ? '99+' : String(total);
        this.countEl.classList.remove('hidden');
      } else {
        this.countEl.classList.add('hidden');
      }
    }
  }

  private showResults(): void {
    this.resultsEl?.classList.remove('hidden');
  }

  private hideResults(): void {
    this.resultsEl?.classList.add('hidden');
  }

  private clearNewsFilters(): void {
    this.hasNewsFilterActive = false;
    this.newsFilterSummary = { matched: 0, panels: 0 };
    for (const panel of Object.values(this.ctx.newsPanels)) {
      panel.setSearchFilter('', null);
    }
  }

  public clearAllAndCollapse(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.currentQuery = '';
    this.currentEntries = [];
    this.currentMatchedMapItems = [];
    this.scopeCounts = { all: 0, map: 0, locations: 0, news: 0 };
    this.activeScope = 'all';
    this.selectedIndex = 0;

    if (this.inputEl) this.inputEl.value = '';
    this.clearNewsFilters();
    this.ctx.map?.clearSearchIsolation();
    this.updateControlVisibility();
    this.hideResults();
    this.collapse();
  }

  private handleInputKeydown(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (this.resultsEl && !this.resultsEl.classList.contains('hidden') && (this.currentQuery || this.hasActiveIsolation())) {
        this.hideResults();
        this.inputEl?.blur();
      } else {
        this.clearAllAndCollapse();
      }
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (this.currentEntries.length > 0) {
        this.selectedIndex = (this.selectedIndex + 1) % this.currentEntries.length;
        this.updateSelectedRow();
      }
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (this.currentEntries.length > 0) {
        this.selectedIndex = (this.selectedIndex - 1 + this.currentEntries.length) % this.currentEntries.length;
        this.updateSelectedRow();
      }
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      if (e.shiftKey && this.currentMatchedMapItems.length > 0 && this.currentQuery) {
        this.ctx.map?.isolateSearchMatches(this.currentQuery, this.currentMatchedMapItems);
        this.hideResults();
        this.updateControlVisibility();
        return;
      }
      const selected = this.currentEntries[this.selectedIndex];
      if (selected) {
        this.selectEntry(selected);
      }
    }
  }

  private updateSelectedRow(): void {
    if (!this.resultsEl) return;
    const rows = this.resultsEl.querySelectorAll<HTMLElement>('.header-search-item');
    rows.forEach((row, idx) => {
      const isSelected = idx === this.selectedIndex;
      row.classList.toggle('selected', isSelected);
      row.setAttribute('aria-selected', String(isSelected));
      if (isSelected) {
        row.scrollIntoView({ block: 'nearest' });
      }
    });
  }

  private buildLocationCandidates(rawQuery: string): LocationCandidate[] {
    const locations: LocationCandidate[] = [];

    // 1. Direct lat, lon coordinates
    const coordMatch = COORD_REGEX.exec(rawQuery);
    if (coordMatch) {
      const lat = parseFloat(coordMatch[1]!);
      const lon = parseFloat(coordMatch[2]!);
      if (lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
        locations.push({
          id: `coord:${lat},${lon}`,
          label: `Coordinates ${lat.toFixed(4)}, ${lon.toFixed(4)}`,
          subtitle: 'Fly to & pin exact coordinates on map',
          icon: '🎯',
          lat,
          lon,
          zoom: 7.5,
          keywords: rawQuery,
        });
      }
    }

    // 2. Map region views
    locations.push(...REGION_LOCATIONS);

    // 3. All world countries (from GeoJSON geometry + curated/tier1 registries)
    const seenCodes = new Set<string>();
    const regionDisplay = typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function'
      ? new Intl.DisplayNames(['en'], { type: 'region' })
      : null;

    const allCodes = [
      ...Object.keys(TIER1_COUNTRIES),
      ...Object.keys(CURATED_COUNTRIES),
      ...getAllCountryCodes(),
    ];

    for (const rawCode of allCodes) {
      const code = rawCode.toUpperCase();
      if (code.length !== 2 || seenCodes.has(code)) continue;
      seenCodes.add(code);

      const curated = CURATED_COUNTRIES[code];
      const name =
        TIER1_COUNTRIES[code] ||
        curated?.name ||
        getCountryNameByCode(code) ||
        (() => { try { return regionDisplay?.of(code) || null; } catch { return null; } })();
      if (!name) continue;

      const bbox = getCountryBbox(code);
      if (!bbox) continue;
      const centerLon = (bbox[0] + bbox[2]) / 2;
      const centerLat = (bbox[1] + bbox[3]) / 2;
      locations.push({
        id: `country:${code}`,
        label: name,
        subtitle: `Country (${code}) · Isolate & highlight border`,
        icon: '🏳',
        lat: centerLat,
        lon: centerLon,
        zoom: 4.8,
        countryCode: code,
        bbox,
        keywords: `${name} ${code} ${curated?.searchAliases?.join(' ') || ''} ${curated?.scoringKeywords?.join(' ') || ''}`,
      });
    }

    return locations;
  }

  private collectNewsEntries(): SearchableNewsEntry[] {
    const entries: SearchableNewsEntry[] = [];
    const seen = new Set<string>();

    for (const panel of Object.values(this.ctx.newsPanels)) {
      for (const entry of panel.getSearchableItems()) {
        const key = `${entry.panelId}::${entry.item.link}`;
        if (seen.has(key)) continue;
        seen.add(key);
        entries.push(entry);
      }
    }

    // Fallback to ctx.allNews if panels haven't finished rendering yet
    if (entries.length === 0 && this.ctx.allNews.length > 0) {
      for (const item of this.ctx.allNews) {
        if (!item.link || seen.has(item.link)) continue;
        seen.add(item.link);
        entries.push({
          item,
          panelId: 'politics',
          panelTitle: 'News Feed',
        });
      }
    }

    return entries;
  }

  private scoreText(tokens: string[], primary: string, secondary: string, extra = ''): number {
    const pLower = primary.toLowerCase();
    const sLower = secondary.toLowerCase();
    const full = `${pLower} ${sLower} ${extra.toLowerCase()}`;

    for (const token of tokens) {
      if (!full.includes(token)) return 0;
    }

    const joined = tokens.join(' ');
    if (pLower === joined) return 100;
    if (pLower.startsWith(joined)) return 70;
    if (pLower.includes(joined)) return 45;
    if (tokens.every((t) => pLower.includes(t))) return 32;
    if (sLower.includes(joined)) return 22;
    return 10;
  }

  private executeSearch(rawQuery: string): void {
    const query = rawQuery.trim();
    if (!query) {
      this.clearNewsFilters();
      this.currentEntries = [];
      this.currentMatchedMapItems = [];
      this.scopeCounts = { all: 0, map: 0, locations: 0, news: 0 };
      this.selectedIndex = 0;
      this.updateControlVisibility();
      this.renderIdlePrompt();
      this.showResults();
      return;
    }

    const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);

    // 1. Live-filter all News Aggregator Panels dynamically
    let newsMatchedPanels = 0;
    let newsMatchedTotal = 0;
    for (const panel of Object.values(this.ctx.newsPanels)) {
      const count = panel.setSearchFilter(query, null);
      if (count > 0) {
        newsMatchedPanels += 1;
        newsMatchedTotal += count;
      }
    }
    this.hasNewsFilterActive = true;
    this.newsFilterSummary = { matched: newsMatchedTotal, panels: newsMatchedPanels };

    // 2. Search Map Layers
    const layerDefs = this.ctx.map?.getLayerDefinitions() ?? [];
    const matchedLayers: Array<Extract<UnifiedSearchEntry, { kind: 'layer' }>> = [];
    for (const layer of layerDefs) {
      const synonyms = LAYER_SYNONYMS[layer.key] || '';
      const score = this.scoreText(tokens, layer.label, layer.key, synonyms);
      if (score > 0) {
        matchedLayers.push({ kind: 'layer', score: score + 5, layer, keywords: synonyms });
      }
    }
    matchedLayers.sort((a, b) => b.score - a.score);

    // 3. Search Map & Layer Items (static + live loaded)
    const allMapItems = this.ctx.map?.getSearchableItems() ?? [];
    const matchedMapItems: Array<Extract<UnifiedSearchEntry, { kind: 'map-item' }>> = [];
    for (const item of allMapItems) {
      const score = this.scoreText(
        tokens,
        item.title,
        `${item.category} ${item.subtitle}`,
        item.keywords || '',
      );
      if (score > 0) {
        matchedMapItems.push({ kind: 'map-item', score, item });
      }
    }
    matchedMapItems.sort((a, b) => b.score - a.score);
    this.currentMatchedMapItems = matchedMapItems.map((m) => m.item);

    // 4. Search Locations (coordinates, regions, all world countries)
    const locationCandidates = this.buildLocationCandidates(query);
    const matchedLocations: Array<Extract<UnifiedSearchEntry, { kind: 'location' }>> = [];
    for (const loc of locationCandidates) {
      const score = loc.id.startsWith('coord:')
        ? 120
        : this.scoreText(tokens, loc.label, loc.subtitle, loc.keywords);
      if (score > 0) {
        matchedLocations.push({ kind: 'location', score, location: loc });
      }
    }
    matchedLocations.sort((a, b) => b.score - a.score);

    // 5. Search News across ALL news aggregator panels
    const allNewsEntries = this.collectNewsEntries();
    const matchedNews: Array<Extract<UnifiedSearchEntry, { kind: 'news' }>> = [];
    for (const entry of allNewsEntries) {
      const score = this.scoreText(
        tokens,
        entry.item.title,
        `${entry.item.source} ${entry.panelTitle}`,
        `${entry.allSources?.join(' ') || ''} ${entry.item.locationName || ''} ${entry.item.threat?.category || ''}`,
      );
      if (score > 0) {
        matchedNews.push({ kind: 'news', score, news: entry });
      }
    }
    matchedNews.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const ta = a.news.item.pubDate instanceof Date ? a.news.item.pubDate.getTime() : 0;
      const tb = b.news.item.pubDate instanceof Date ? b.news.item.pubDate.getTime() : 0;
      return tb - ta;
    });

    this.scopeCounts = {
      map: matchedLayers.length + matchedMapItems.length,
      locations: matchedLocations.length,
      news: matchedNews.length,
      all: matchedLayers.length + matchedMapItems.length + matchedLocations.length + matchedNews.length,
    };

    // Build visible list based on activeScope
    let entries: UnifiedSearchEntry[] = [];
    if (this.activeScope === 'map') {
      entries = [...matchedLayers.slice(0, 12), ...matchedMapItems.slice(0, 36)];
    } else if (this.activeScope === 'locations') {
      entries = matchedLocations.slice(0, 30);
    } else if (this.activeScope === 'news') {
      entries = matchedNews.slice(0, 40);
    } else {
      entries = [
        ...matchedLocations.slice(0, 5),
        ...matchedLayers.slice(0, 5),
        ...matchedMapItems.slice(0, 12),
        ...matchedNews.slice(0, 12),
      ];
    }

    this.currentEntries = entries;
    this.selectedIndex = 0;
    this.updateControlVisibility();
    this.renderResults(matchedLocations, matchedLayers, matchedMapItems, matchedNews);
    this.showResults();
    trackSearchUsed(query.length, this.scopeCounts.all);
  }

  private highlightMatch(text: string, query: string): string {
    const escaped = escapeHtml(text);
    const tokens = query
      .trim()
      .split(/\s+/)
      .filter((t) => t.length >= 2)
      .slice(0, 5);
    if (tokens.length === 0) return escaped;
    const pattern = tokens.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    try {
      return escaped.replace(new RegExp(`(${pattern})`, 'gi'), '<mark>$1</mark>');
    } catch {
      return escaped;
    }
  }

  private renderIdlePrompt(): void {
    if (!this.resultsEl) return;
    const layers = (this.ctx.map?.getLayerDefinitions() ?? []).slice(0, 8);
    this.resultsEl.innerHTML = `
      <div class="header-search-idle">
        <div class="header-search-idle-title">DYNAMIC SEARCH &amp; ISOLATION</div>
        <div class="header-search-idle-hint">
          Type to filter <strong>all news panels</strong> live and search any <strong>location</strong>, <strong>map item</strong>, <strong>aircraft/vessel</strong>, or <strong>layer</strong>.
        </div>
        ${layers.length > 0 ? `
          <div class="header-search-quick-label">Quick isolate a map layer:</div>
          <div class="header-search-quick-chips">
            ${layers.map((l) => `
              <button type="button" class="header-search-chip" data-quick-layer="${escapeHtml(l.key)}" data-quick-label="${escapeHtml(l.label)}">
                <span>${escapeHtml(l.icon)}</span>
                <span>${escapeHtml(l.label)}</span>
              </button>
            `).join('')}
          </div>
        ` : ''}
        <div class="header-search-footer">
          <span><kbd>↑↓</kbd> Navigate</span>
          <span><kbd>↵</kbd> Isolate</span>
          <span><kbd>Shift+↵</kbd> Isolate all map matches</span>
          <span><kbd>Esc</kbd> Close</span>
        </div>
      </div>
    `;
  }

  private renderResults(
    matchedLocations: Array<Extract<UnifiedSearchEntry, { kind: 'location' }>>,
    matchedLayers: Array<Extract<UnifiedSearchEntry, { kind: 'layer' }>>,
    matchedMapItems: Array<Extract<UnifiedSearchEntry, { kind: 'map-item' }>>,
    matchedNews: Array<Extract<UnifiedSearchEntry, { kind: 'news' }>>,
  ): void {
    if (!this.resultsEl) return;

    const tabsHtml = `
      <div class="header-search-tabs" role="tablist">
        ${(['all', 'map', 'locations', 'news'] as SearchScope[]).map((scope) => {
          const labels: Record<SearchScope, string> = {
            all: 'All',
            map: 'Map & Layers',
            locations: 'Locations',
            news: 'News',
          };
          return `
            <button
              type="button"
              class="header-search-tab ${this.activeScope === scope ? 'active' : ''}"
              data-search-scope="${scope}"
              role="tab"
              aria-selected="${this.activeScope === scope}"
            >
              <span>${labels[scope]}</span>
              <span class="header-search-tab-count">${this.scopeCounts[scope]}</span>
            </button>
          `;
        }).join('')}
      </div>
    `;

    const actionBarHtml = `
      <div class="header-search-status-bar">
        <span class="header-search-status-text">
          ${this.newsFilterSummary.matched > 0
            ? `News filtered: <strong>${this.newsFilterSummary.matched}</strong> in <strong>${this.newsFilterSummary.panels}</strong> panel${this.newsFilterSummary.panels === 1 ? '' : 's'}`
            : 'News panels filtered (0 matches)'}
        </span>
        <div class="header-search-status-actions">
          ${this.currentMatchedMapItems.length > 0 ? `
            <button type="button" class="header-search-isolate-all-btn" data-isolate-all-map="true">
              Isolate ${this.currentMatchedMapItems.length} on Map
            </button>
          ` : ''}
          ${this.hasActiveIsolation() ? `
            <button type="button" class="header-search-restore-btn" data-restore-all="true">
              Restore All
            </button>
          ` : ''}
        </div>
      </div>
    `;

    if (this.currentEntries.length === 0) {
      this.resultsEl.innerHTML = `
        ${tabsHtml}
        ${actionBarHtml}
        <div class="header-search-empty">No matches for "${escapeHtml(this.currentQuery)}"</div>
      `;
      return;
    }

    let flatIdx = 0;
    const sections: string[] = [];

    const renderSection = (title: string, totalCount: number, items: UnifiedSearchEntry[]) => {
      if (items.length === 0) return;
      const rows = items.map((entry) => {
        const idx = flatIdx++;
        const selectedCls = idx === this.selectedIndex ? ' selected' : '';
        if (entry.kind === 'location') {
          const loc = entry.location;
          const iconHtml = loc.countryCode
            ? renderCountryFlagHtml(loc.countryCode, { size: 'sm', alt: loc.label, fallback: loc.icon })
            : escapeHtml(loc.icon);
          return `
            <div class="header-search-item${selectedCls}" data-result-idx="${idx}" role="option" aria-selected="${idx === this.selectedIndex}">
              <span class="header-search-item-icon">${iconHtml}</span>
              <div class="header-search-item-body">
                <div class="header-search-item-title">${this.highlightMatch(loc.label, this.currentQuery)}</div>
                <div class="header-search-item-sub">${this.highlightMatch(loc.subtitle, this.currentQuery)}</div>
              </div>
              ${loc.countryCode ? `<button type="button" class="header-search-mini-btn" data-brief-code="${escapeHtml(loc.countryCode)}" data-brief-name="${escapeHtml(loc.label)}" title="Open Country Intelligence Brief">Brief</button>` : ''}
              <span class="header-search-item-badge badge-location">${loc.countryCode ? 'Country' : 'Location'}</span>
            </div>
          `;
        }
        if (entry.kind === 'layer') {
          const l = entry.layer;
          return `
            <div class="header-search-item${selectedCls}" data-result-idx="${idx}" role="option" aria-selected="${idx === this.selectedIndex}">
              <span class="header-search-item-icon">${escapeHtml(l.icon)}</span>
              <div class="header-search-item-body">
                <div class="header-search-item-title">${this.highlightMatch(l.label, this.currentQuery)}</div>
                <div class="header-search-item-sub">Isolate this map layer (${l.enabled ? 'currently on' : 'currently off'})</div>
              </div>
              <span class="header-search-item-badge badge-layer">Layer</span>
            </div>
          `;
        }
        if (entry.kind === 'map-item') {
          const it = entry.item;
          return `
            <div class="header-search-item${selectedCls}" data-result-idx="${idx}" role="option" aria-selected="${idx === this.selectedIndex}">
              <span class="header-search-item-icon">${escapeHtml(it.icon)}</span>
              <div class="header-search-item-body">
                <div class="header-search-item-title">${this.highlightMatch(it.title, this.currentQuery)}</div>
                <div class="header-search-item-sub">${this.highlightMatch(it.subtitle, this.currentQuery)}</div>
              </div>
              <span class="header-search-item-badge badge-map">${escapeHtml(it.category)}</span>
            </div>
          `;
        }
        const n = entry.news;
        return `
          <div class="header-search-item${selectedCls}" data-result-idx="${idx}" role="option" aria-selected="${idx === this.selectedIndex}">
            <span class="header-search-item-icon">📰</span>
            <div class="header-search-item-body">
              <div class="header-search-item-title">${this.highlightMatch(n.item.title, this.currentQuery)}</div>
              <div class="header-search-item-sub">${this.highlightMatch(n.item.source, this.currentQuery)} · <strong>${escapeHtml(n.panelTitle)}</strong></div>
            </div>
            <a class="header-search-mini-link" href="${sanitizeUrl(n.item.link)}" target="_blank" rel="noopener" title="Open article in new tab">↗</a>
            <span class="header-search-item-badge badge-news">News</span>
          </div>
        `;
      }).join('');

      sections.push(`
        <div class="header-search-section">
          <div class="header-search-section-header">
            <span>${escapeHtml(title)}</span>
            <span class="header-search-section-count">${totalCount}</span>
          </div>
          ${rows}
        </div>
      `);
    };

    if (this.activeScope === 'all') {
      renderSection('Locations & Countries', matchedLocations.length, this.currentEntries.filter((e) => e.kind === 'location'));
      renderSection('Map Layers', matchedLayers.length, this.currentEntries.filter((e) => e.kind === 'layer'));
      renderSection('Map & Layer Items', matchedMapItems.length, this.currentEntries.filter((e) => e.kind === 'map-item'));
      renderSection('News Aggregator Panels', matchedNews.length, this.currentEntries.filter((e) => e.kind === 'news'));
    } else if (this.activeScope === 'map') {
      renderSection('Map Layers', matchedLayers.length, this.currentEntries.filter((e) => e.kind === 'layer'));
      renderSection('Map & Layer Items', matchedMapItems.length, this.currentEntries.filter((e) => e.kind === 'map-item'));
    } else if (this.activeScope === 'locations') {
      renderSection('Locations & Countries', matchedLocations.length, this.currentEntries);
    } else if (this.activeScope === 'news') {
      renderSection('News Aggregator Panels', matchedNews.length, this.currentEntries);
    }

    this.resultsEl.innerHTML = `
      ${tabsHtml}
      ${actionBarHtml}
      <div class="header-search-list">${sections.join('')}</div>
      <div class="header-search-footer">
        <span><kbd>↑↓</kbd> Navigate</span>
        <span><kbd>↵</kbd> Isolate</span>
        <span><kbd>Shift+↵</kbd> Isolate all map matches</span>
        <span><kbd>Esc</kbd> Close</span>
      </div>
    `;
  }

  private handleResultsClick(e: MouseEvent): void {
    const target = e.target as HTMLElement | null;
    if (!target) return;

    // External article link click: let browser open it without swallowing
    if (target.closest('a.header-search-mini-link')) {
      return;
    }

    // Scope tab click
    const tabBtn = target.closest<HTMLElement>('[data-search-scope]');
    if (tabBtn) {
      e.preventDefault();
      const scope = tabBtn.dataset.searchScope as SearchScope | undefined;
      if (scope && scope !== this.activeScope) {
        this.activeScope = scope;
        this.executeSearch(this.currentQuery);
      }
      this.inputEl?.focus();
      return;
    }

    // Quick layer chip in idle prompt
    const quickLayerBtn = target.closest<HTMLElement>('[data-quick-layer]');
    if (quickLayerBtn) {
      e.preventDefault();
      const key = quickLayerBtn.dataset.quickLayer as keyof MapLayers | undefined;
      const label = quickLayerBtn.dataset.quickLabel || key || '';
      if (key) {
        this.ctx.map?.isolateLayer(key, label);
        this.hideResults();
        this.updateControlVisibility();
      }
      return;
    }

    // Isolate all map matches button
    if (target.closest('[data-isolate-all-map]')) {
      e.preventDefault();
      if (this.currentMatchedMapItems.length > 0) {
        this.ctx.map?.isolateSearchMatches(this.currentQuery, this.currentMatchedMapItems);
        this.hideResults();
        this.updateControlVisibility();
      }
      return;
    }

    // Restore all button
    if (target.closest('[data-restore-all]')) {
      e.preventDefault();
      this.clearAllAndCollapse();
      return;
    }

    // Country Brief mini-button on country row
    const briefBtn = target.closest<HTMLElement>('[data-brief-code]');
    if (briefBtn) {
      e.preventDefault();
      e.stopPropagation();
      const code = briefBtn.dataset.briefCode;
      const name = briefBtn.dataset.briefName || code || '';
      if (code) {
        trackCountrySelected(code, name, 'search');
        this.hideResults();
        this.callbacks.openCountryBriefByCode(code, name);
      }
      return;
    }

    // Result row selection
    const row = target.closest<HTMLElement>('[data-result-idx]');
    if (row) {
      const idx = Number(row.dataset.resultIdx);
      const entry = this.currentEntries[idx];
      if (entry) {
        this.selectEntry(entry);
      }
    }
  }

  private selectEntry(entry: UnifiedSearchEntry): void {
    switch (entry.kind) {
      case 'map-item': {
        trackSearchResultSelected(entry.item.layerKey);
        this.ctx.map?.isolateSearchItem(entry.item);
        this.hideResults();
        this.updateControlVisibility();
        break;
      }
      case 'layer': {
        trackSearchResultSelected('layer');
        this.ctx.map?.isolateLayer(entry.layer.key, entry.layer.label);
        this.hideResults();
        this.updateControlVisibility();
        break;
      }
      case 'location': {
        const loc = entry.location;
        if (loc.view) {
          trackSearchResultSelected('view');
          this.ctx.map?.clearSearchIsolation();
          this.ctx.map?.setView(loc.view);
        } else {
          trackSearchResultSelected(loc.countryCode ? 'country' : 'location');
          const target: MapLocationTarget = {
            label: loc.label,
            lat: loc.lat,
            lon: loc.lon,
            zoom: loc.zoom,
            countryCode: loc.countryCode,
            bbox: loc.bbox,
          };
          this.ctx.map?.isolateLocation(target);
        }
        this.hideResults();
        this.updateControlVisibility();
        break;
      }
      case 'news': {
        trackSearchResultSelected('news');
        this.isolateNewsEntry(entry.news);
        this.hideResults();
        this.updateControlVisibility();
        break;
      }
    }
  }

  private isolateNewsEntry(entry: SearchableNewsEntry): void {
    const { item, panelId } = entry;
    const targetPanel = this.ctx.newsPanels[panelId];
    if (targetPanel) {
      targetPanel.setSearchFilter(this.currentQuery, item.link);
      this.hasNewsFilterActive = true;
    }

    // Scroll to the exact news aggregator panel & highlight the isolated headline
    const panelEl = document.querySelector(`[data-panel="${CSS.escape(panelId)}"]`);
    if (panelEl) {
      panelEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      panelEl.classList.add('flash-highlight');
      setTimeout(() => panelEl.classList.remove('flash-highlight'), 1600);
    }

    setTimeout(() => {
      const card =
        panelEl?.querySelector(`[data-news-id="${CSS.escape(item.link)}"]`) ||
        document.querySelector(`[data-news-id="${CSS.escape(item.link)}"]`);
      if (card) {
        card.scrollIntoView({ behavior: 'smooth', block: 'center' });
        card.classList.add('flash-highlight');
        setTimeout(() => card.classList.remove('flash-highlight'), 1800);
      }
    }, 120);

    // If the news item carries geo-coordinates, pin & isolate its location on the map too
    if (typeof item.lat === 'number' && typeof item.lon === 'number' && Number.isFinite(item.lat) && Number.isFinite(item.lon)) {
      this.ctx.map?.isolateLocation({
        label: item.locationName || item.title.slice(0, 40),
        lat: item.lat,
        lon: item.lon,
        zoom: 5.5,
      });
    }
  }

  public destroy(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.boundOutsideClick) {
      document.removeEventListener('mousedown', this.boundOutsideClick);
      this.boundOutsideClick = null;
    }
  }
}
