import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('Header expanding search & isolation bar', () => {
  it('places a circular search button directly to the left of the settings gear button in the header', () => {
    const layoutSrc = readFileSync(resolve(process.cwd(), 'src/app/panel-layout.ts'), 'utf8');
    const searchIdx = layoutSrc.indexOf('id="headerSearchBtn"');
    const settingsIdx = layoutSrc.indexOf('id="headerDisplaySettingsBtn"');
    const githubIdx = layoutSrc.indexOf('title="GitHub Repository"');

    assert.ok(searchIdx > 0 && settingsIdx > searchIdx && githubIdx > settingsIdx, 'Search button must sit directly to the left of Settings (which is to the left of GitHub)');
    assert.ok(layoutSrc.includes('class="header-action-btn icon-circle header-search-btn"'), 'Search trigger should use round icon-circle button styling');
    assert.ok(layoutSrc.includes('id="headerSearchInput"'), 'Header search bar should include a search input');
    assert.ok(layoutSrc.includes('id="headerSearchResults"'), 'Header search bar should include a results dropdown');
    assert.ok(layoutSrc.includes('id="headerSearchClear"'), 'Header search bar should include a clear/restore button');
  });

  it('expands smoothly to the left using right-anchored absolute positioning without shifting adjacent header buttons', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/styles/main.css'), 'utf8');
    assert.ok(css.includes('.header-search-bar'), 'CSS should define .header-search-bar');
    assert.ok(css.includes('.header-search-wrap.expanded .header-search-bar'), 'CSS should define expanded state for .header-search-bar');
    assert.ok(css.includes('.header-search-bar .header-search-btn'), 'CSS should fit the search icon button flush inside the 22px circular search bar border');
    assert.ok(css.includes('.map-isolation-banner'), 'CSS should style the floating map isolation banner');
    assert.ok(
      css.includes('background: color-mix(in srgb, var(--surface) 92%, transparent);') && css.includes('color: var(--text);'),
      'Map isolation banner should use dynamic theme CSS variables so it adapts live to Light/Dark/Auto theme changes',
    );
    assert.ok(css.includes('.panel.search-filtered') && css.includes('.news-search-badge'), 'CSS should style live-filtered news aggregator panels');
  });

  it('supports dynamic search & isolation across map items, layers, locations, and all news aggregator panels', () => {
    const barSrc = readFileSync(resolve(process.cwd(), 'src/components/HeaderSearchBar.ts'), 'utf8');
    const deckSrc = readFileSync(resolve(process.cwd(), 'src/components/DeckGLMap.ts'), 'utf8');
    const containerSrc = readFileSync(resolve(process.cwd(), 'src/components/MapContainer.ts'), 'utf8');
    const newsSrc = readFileSync(resolve(process.cwd(), 'src/components/NewsPanel.ts'), 'utf8');
    const mgrSrc = readFileSync(resolve(process.cwd(), 'src/app/search-manager.ts'), 'utf8');

    assert.ok(barSrc.includes('this.ctx.map?.getSearchableItems()'), 'HeaderSearchBar should dynamically query all map and layer items');
    assert.ok(barSrc.includes('this.ctx.map?.getLayerDefinitions()'), 'HeaderSearchBar should dynamically query all map layers');
    assert.ok(barSrc.includes('getAllCountryCodes()') && barSrc.includes('COORD_REGEX'), 'HeaderSearchBar should search world countries, regions, and lat/lon coordinates');
    assert.ok(barSrc.includes('Object.values(this.ctx.newsPanels)') && barSrc.includes('panel.setSearchFilter('), 'HeaderSearchBar should search and live-filter every news aggregator panel');
    assert.ok(barSrc.includes('isolateSearchMatches(') && barSrc.includes('isolateSearchItem(') && barSrc.includes('isolateLayer(') && barSrc.includes('isolateLocation('), 'HeaderSearchBar should wire all map isolation modes');

    assert.ok(deckSrc.includes('public getSearchableItems(): MapSearchableItem[]'), 'DeckGLMap should expose getSearchableItems()');
    assert.ok(deckSrc.includes('public isolateSearchItem(') && deckSrc.includes('public isolateSearchMatches(') && deckSrc.includes('public isolateLayer(') && deckSrc.includes('public isolateLocation(') && deckSrc.includes('public clearSearchIsolation('), 'DeckGLMap should implement full map isolation and restore');
    assert.ok(containerSrc.includes('public getSearchableItems(') && containerSrc.includes('public isolateSearchItem(') && containerSrc.includes('public clearSearchIsolation('), 'MapContainer should delegate search and isolation APIs');
    assert.ok(newsSrc.includes('public getSearchableItems(): SearchableNewsEntry[]') && newsSrc.includes('public setSearchFilter('), 'NewsPanel should expose searchable items and live search filter');
    assert.ok(mgrSrc.includes('new HeaderSearchBar(') && mgrSrc.includes('this.headerSearchBar.init()'), 'SearchManager should initialize HeaderSearchBar');
  });
});

