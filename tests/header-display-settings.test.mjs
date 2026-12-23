import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('Header Display & Map Settings menu', () => {
  it('places round settings gear button directly to the left of the GitHub button with Light/Dark/Auto and Default/Satellite options', () => {
    const layoutSrc = readFileSync(resolve(process.cwd(), 'src/app/panel-layout.ts'), 'utf8');
    const gearIdx = layoutSrc.indexOf('id="headerDisplaySettingsBtn"');
    const githubIdx = layoutSrc.indexOf('title="GitHub Repository"');
    assert.ok(gearIdx > 0 && githubIdx > gearIdx, 'Gear button must appear to the left of the GitHub button');
    assert.ok(layoutSrc.includes('class="header-action-btn icon-circle header-settings-btn"'), 'Gear button should use round icon-circle styling');
    assert.ok(layoutSrc.includes('data-theme-pref="light"'), 'Menu should include Light color mode');
    assert.ok(layoutSrc.includes('data-theme-pref="dark"'), 'Menu should include Dark color mode');
    assert.ok(layoutSrc.includes('data-theme-pref="auto"'), 'Menu should include Auto color mode');
    assert.ok(layoutSrc.includes('data-map-style="default"'), 'Menu should include Default map design');
    assert.ok(layoutSrc.includes('data-map-style="satellite"'), 'Menu should include Satellite map design');
    assert.ok(
      layoutSrc.includes('this.ctx.isMobile ? \'\'') && layoutSrc.includes('header-settings-desktop-only'),
      'Map Design / Satellite toggle should be omitted on mobile viewports',
    );
    assert.ok(layoutSrc.includes('id="headerLanguageSelect"') && layoutSrc.includes('LANGUAGES.map('), 'Menu should include a language picker populated from internal i18n LANGUAGES');
  });

  it('supports Light, Dark, and Auto theme preferences in theme-manager and FOUC-free theme-init.js', () => {
    const themeMgrSrc = readFileSync(resolve(process.cwd(), 'src/utils/theme-manager.ts'), 'utf8');
    const themeInitSrc = readFileSync(resolve(process.cwd(), 'public/theme-init.js'), 'utf8');

    assert.ok(themeMgrSrc.includes("export type ThemePreference = 'light' | 'dark' | 'auto'"), 'ThemePreference should support light, dark, and auto');
    assert.ok(themeMgrSrc.includes('export function setThemePreference('), 'theme-manager should export setThemePreference');
    assert.ok(themeMgrSrc.includes('prefers-color-scheme: dark'), 'theme-manager should resolve Auto via prefers-color-scheme');
    assert.ok(themeMgrSrc.includes("export type MapBasemapStyle = 'default' | 'satellite'"), 'theme-manager should export MapBasemapStyle');
    assert.ok(themeMgrSrc.includes('setMapBasemapStyle'), 'theme-manager should persist and broadcast map style');
    assert.ok(themeInitSrc.includes("stored === 'auto'") && themeInitSrc.includes('prefers-color-scheme: dark'), 'theme-init.js should respect stored auto/dark/light before first paint');
  });

  it('wires full Satellite hybrid StyleSpecification and Dark/Light basemap switching in DeckGLMap', () => {
    const deckSrc = readFileSync(resolve(process.cwd(), 'src/components/DeckGLMap.ts'), 'utf8');
    const handlersSrc = readFileSync(resolve(process.cwd(), 'src/app/event-handlers.ts'), 'utf8');
    const css = readFileSync(resolve(process.cwd(), 'src/styles/main.css'), 'utf8');

    assert.ok(deckSrc.includes("window.addEventListener('map-style-changed'"), 'DeckGLMap should listen for map-style-changed');
    assert.ok(deckSrc.includes('dark-matter-gl-style/style.json'), 'DeckGLMap should define CARTO Dark Matter basemap for dark mode');
    assert.ok(deckSrc.includes('const SATELLITE_STYLE: maplibregl.StyleSpecification'), 'DeckGLMap should define a full MapLibre SATELLITE_STYLE specification');
    assert.ok(deckSrc.includes('World_Imagery/MapServer/tile'), 'SATELLITE_STYLE should load Esri World Imagery satellite tiles');
    assert.ok(deckSrc.includes('World_Boundaries_and_Places/MapServer/tile'), 'SATELLITE_STYLE should include Esri borders & place labels overlay');
    assert.ok(deckSrc.includes('this.maplibreMap.setStyle(nextStyle, { diff: false })'), 'applyFullMapStyle should pass { diff: false } so style.load fires reliably');
    assert.ok(deckSrc.includes('restoreOverlaysAfterStyleChange'), 'DeckGLMap should restore country boundaries and weather layers after style switch');
    assert.ok(handlersSrc.includes('setupHeaderDisplaySettingsMenu'), 'EventHandlerManager should wire the header settings gear menu');
    assert.ok(
      handlersSrc.includes("target.closest<HTMLElement>('button[data-theme-pref]')") &&
      handlersSrc.includes('menu.contains(themeBtn)'),
      'Theme click delegation must be scoped to buttons inside the menu so it never matches <html data-theme-pref="..."> and swallows Satellite clicks',
    );
    assert.ok(
      handlersSrc.includes("target.closest<HTMLElement>('button[data-map-style]')") &&
      handlersSrc.includes('menu.contains(styleBtn)'),
      'Map style click delegation must be scoped to buttons inside the menu',
    );
    assert.ok(
      handlersSrc.includes("document.getElementById('headerLanguageSelect')") &&
      handlersSrc.includes('void changeLanguage(nextLang)'),
      'EventHandlerManager should wire #headerLanguageSelect to internal i18n changeLanguage()',
    );
    assert.ok(css.includes('.header-settings-menu') && css.includes('.header-settings-seg-btn') && css.includes('.header-settings-select'), 'CSS should style the settings popover, segmented toggles, and language dropdown');
  });

  it('integrates Google pre-trained translation into language switching to translate the entire page', () => {
    const i18nSrc = readFileSync(resolve(process.cwd(), 'src/services/i18n.ts'), 'utf8');
    const pageTranslatorSrc = readFileSync(resolve(process.cwd(), 'src/services/page-translator.ts'), 'utf8');
    const apiTranslateSrc = readFileSync(resolve(process.cwd(), 'api/translate.js'), 'utf8');
    const apiTranslateUtilSrc = readFileSync(resolve(process.cwd(), 'api/_translate.js'), 'utf8');
    const appSrc = readFileSync(resolve(process.cwd(), 'src/App.ts'), 'utf8');

    assert.ok(
      i18nSrc.includes('startPageTranslation(') && i18nSrc.includes('stopPageTranslation('),
      'i18n should start/stop Google pre-trained full-page translation when initializing or changing language',
    );
    assert.ok(
      pageTranslatorSrc.includes('/api/translate') &&
      pageTranslatorSrc.includes('translate.googleapis.com/translate_a/single?client=gtx') &&
      pageTranslatorSrc.includes('MutationObserver'),
      'PageTranslator should batch-translate DOM text via Google pre-trained translation and observe dynamic updates',
    );
    assert.ok(
      apiTranslateSrc.includes('batchTranslateWithGoogle') && apiTranslateSrc.includes('Array.isArray(texts)'),
      'api/translate.js should support batch translation requests',
    );
    assert.ok(
      apiTranslateUtilSrc.includes('translation.googleapis.com/language/translate/v2') &&
      apiTranslateUtilSrc.includes('translate.googleapis.com/translate_a/single'),
      'api/_translate.js should use Google Cloud Translation v2 and Google pre-trained NMT',
    );
    assert.ok(appSrc.includes('refreshPageTranslation()'), 'App should trigger full-page translation sweep after layout mount');
  });
});
