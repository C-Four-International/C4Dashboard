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

  it('wires non-destructive Satellite imagery layer in DeckGLMap and menu handlers in event-handlers', () => {
    const deckSrc = readFileSync(resolve(process.cwd(), 'src/components/DeckGLMap.ts'), 'utf8');
    const handlersSrc = readFileSync(resolve(process.cwd(), 'src/app/event-handlers.ts'), 'utf8');
    const css = readFileSync(resolve(process.cwd(), 'src/styles/main.css'), 'utf8');

    assert.ok(deckSrc.includes("window.addEventListener('map-style-changed'"), 'DeckGLMap should listen for map-style-changed');
    assert.ok(deckSrc.includes('dark-matter-gl-style/style.json'), 'DeckGLMap should define CARTO Dark Matter basemap for dark mode');
    assert.ok(deckSrc.includes('this.maplibreMap.setStyle(this.getVectorStyleUrl(theme))'), 'switchBasemap should switch MapLibre style between Dark Matter and Voyager');
    assert.ok(deckSrc.includes('restoreOverlaysAfterStyleChange'), 'DeckGLMap should restore country boundaries, satellite, and weather layers after style switch');
    const satStart = deckSrc.indexOf('private applyMapBasemapStyle(');
    const satEnd = deckSrc.indexOf('private updateCountryLayerPaint(', satStart);
    assert.ok(satStart > 0 && satEnd > satStart);
    const satBody = deckSrc.slice(satStart, satEnd);
    assert.ok(satBody.includes('if (!this.maplibreMap || !this.mapStyleReady) return;'), 'applyMapBasemapStyle should gate on mapStyleReady rather than isStyleLoaded()');
    assert.ok(!satBody.includes('if (!this.maplibreMap.isStyleLoaded())'), 'applyMapBasemapStyle must not block on isStyleLoaded() while tiles are pending');
    assert.ok(deckSrc.includes("const LAYER_ID = 'satellite-basemap-layer'"), 'DeckGLMap should toggle satellite-basemap-layer non-destructively');
    assert.ok(deckSrc.includes('World_Imagery/MapServer/tile'), 'DeckGLMap should load Esri World Imagery satellite tiles');
    assert.ok(deckSrc.includes("if (this.maplibreMap.getLayer('boundary_country_outline'))"), 'Satellite layer should sit beneath borders and place labels');
    assert.ok(handlersSrc.includes('setupHeaderDisplaySettingsMenu'), 'EventHandlerManager should wire the header settings gear menu');
    assert.ok(css.includes('.header-settings-menu') && css.includes('.header-settings-seg-btn'), 'CSS should style the settings popover and segmented toggles');
  });
});
