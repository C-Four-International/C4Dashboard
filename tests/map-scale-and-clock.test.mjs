import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  computeDynamicMapScale,
  getRoundScaleDistance,
  haversineMeters,
  metersPerPixelAtLatZoom,
} from '../src/utils/map-scale.ts';

describe('Dynamic map scale math', () => {
  it('computes accurate ground meters-per-pixel at equator vs high latitude', () => {
    const eqZ1 = metersPerPixelAtLatZoom(0, 1);
    const lat60Z1 = metersPerPixelAtLatZoom(60, 1);
    // At 60N, cos(60°) = 0.5 -> half the ground meters per pixel
    assert.ok(Math.abs(lat60Z1 / eqZ1 - 0.5) < 1e-6);
    // Zooming in by 1 level halves meters per pixel
    const eqZ2 = metersPerPixelAtLatZoom(0, 2);
    assert.ok(Math.abs(eqZ2 / eqZ1 - 0.5) < 1e-6);
  });

  it('computes accurate Haversine distance (1° longitude at equator ≈ 111.32 km)', () => {
    const meters = haversineMeters(0, 0, 1, 0);
    assert.ok(Math.abs(meters - 111319.5) < 50, `Expected ~111319m, got ${meters}`);
  });

  it('rounds distances cleanly to 1, 2, 3, or 5 × 10^n increments', () => {
    assert.equal(getRoundScaleDistance(4800), 3000);
    assert.equal(getRoundScaleDistance(5200), 5000);
    assert.equal(getRoundScaleDistance(240), 200);
    assert.equal(getRoundScaleDistance(18), 10);
  });

  it('formats metric (km / m) and imperial (mi / ft) labels and bounded bar widths', () => {
    const globalMetric = computeDynamicMapScale(metersPerPixelAtLatZoom(20, 2), 96, 'metric');
    assert.match(globalMetric.label, /^\d[\d,]* km$/);
    assert.ok(globalMetric.widthPx >= 24 && globalMetric.widthPx <= 96);

    const streetMetric = computeDynamicMapScale(metersPerPixelAtLatZoom(40, 14), 96, 'metric');
    assert.match(streetMetric.label, /^\d+ m$/);
    assert.ok(streetMetric.widthPx >= 24 && streetMetric.widthPx <= 96);

    const regionalImperial = computeDynamicMapScale(metersPerPixelAtLatZoom(38, 6), 96, 'imperial');
    assert.match(regionalImperial.label, /^\d[\d,]* mi$/);

    const closeImperial = computeDynamicMapScale(metersPerPixelAtLatZoom(38, 15), 96, 'imperial');
    assert.match(closeImperial.label, /^\d[\d,]* ft$/);
  });
});

describe('UI wiring for scale control and header clock font', () => {
  it('places map-scale-control directly after zoom-controls in DeckGLMap and wires move/resize listeners', () => {
    const deckSrc = readFileSync(resolve(process.cwd(), 'src/components/DeckGLMap.ts'), 'utf8');
    const resetIdx = deckSrc.indexOf('zoom-reset');
    const scaleIdx = deckSrc.indexOf('class="map-scale-control"');
    assert.ok(resetIdx > 0 && scaleIdx > resetIdx, 'map-scale-control should follow the home/reset button');
    assert.ok(deckSrc.includes("this.maplibreMap?.on('move'"), 'DeckGLMap should update scale on move');
    assert.ok(deckSrc.includes('this.updateScaleBar()'), 'DeckGLMap should invoke updateScaleBar');
  });

  it('uses var(--font-body) with tabular-nums on .header-clock to match the rest of the page', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/styles/main.css'), 'utf8');
    const clockBlock = css.match(/\.header-clock\s*\{[^}]+\}/);
    assert.ok(clockBlock, '.header-clock CSS rule should exist');
    assert.ok(clockBlock[0].includes('font-family: var(--font-body);'), '.header-clock should use var(--font-body)');
    assert.ok(!clockBlock[0].includes('var(--font-mono)'), '.header-clock should no longer use var(--font-mono)');
    assert.ok(clockBlock[0].includes('font-variant-numeric: tabular-nums;'), '.header-clock should use tabular-nums');
    assert.ok(css.includes('.deckgl-controls .map-scale-control'), 'CSS should style .deckgl-controls .map-scale-control');

    const handlersSrc = readFileSync(resolve(process.cwd(), 'src/app/event-handlers.ts'), 'utf8');
    assert.ok(handlersSrc.includes("hourCycle: 'h23'"), 'Header clock should format local time in 24-hour h23 format');
    assert.ok(handlersSrc.includes('${utcText} | ${localText}'), 'Header clock should render UTC | local time');
  });
});
