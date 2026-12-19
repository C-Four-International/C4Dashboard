import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('Cross-platform country flag rendering (Windows compatibility)', () => {
  it('provides renderCountryFlagHtml with SVG flag images and offline ISO badge fallback', () => {
    const utilSrc = readFileSync(resolve(process.cwd(), 'src/utils/country-flag.ts'), 'utf8');
    assert.ok(utilSrc.includes('export function normalizeCountryFlagCode('), 'Should normalize ISO-2 codes and regional-indicator flag emojis');
    assert.ok(utilSrc.includes('https://flagcdn.com/'), 'Should render SVG country flags via flagcdn');
    assert.ok(utilSrc.includes('export function renderCountryFlagHtml('), 'Should export renderCountryFlagHtml');
    assert.ok(utilSrc.includes('country-flag-code-fallback'), 'Should render a clean ISO badge fallback if flag image fails to load');
  });

  it('uses renderCountryFlagHtml instead of raw flag emojis in Intel Briefings and intel panels', () => {
    const briefSrc = readFileSync(resolve(process.cwd(), 'src/components/CountryBriefPage.ts'), 'utf8');
    const modalSrc = readFileSync(resolve(process.cwd(), 'src/components/CountryIntelModal.ts'), 'utf8');
    const searchSrc = readFileSync(resolve(process.cwd(), 'src/components/HeaderSearchBar.ts'), 'utf8');
    const geoHubsSrc = readFileSync(resolve(process.cwd(), 'src/components/GeoHubsPanel.ts'), 'utf8');
    const css = readFileSync(resolve(process.cwd(), 'src/styles/main.css'), 'utf8');

    assert.ok(briefSrc.includes("renderCountryFlagHtml(code"), 'CountryBriefPage should render SVG country flags via renderCountryFlagHtml');
    assert.ok(!briefSrc.includes('0x1f1e6'), 'CountryBriefPage should no longer rely on Unicode regional-indicator flag emojis');

    assert.ok(modalSrc.includes("renderCountryFlagHtml(code"), 'CountryIntelModal should render SVG country flags via renderCountryFlagHtml');
    assert.ok(!modalSrc.includes('0x1f1e6'), 'CountryIntelModal should no longer rely on Unicode regional-indicator flag emojis');

    assert.ok(searchSrc.includes('renderCountryFlagHtml(loc.countryCode'), 'HeaderSearchBar should render SVG country flags for country locations');
    assert.ok(geoHubsSrc.includes('renderCountryFlagHtml('), 'GeoHubsPanel should render SVG country flags');

    assert.ok(
      css.includes('.country-flag-icon') && css.includes('.country-flag-img') && css.includes('.country-flag-code-fallback'),
      'CSS should style cross-platform country flag icons and fallback badges',
    );
  });
});
