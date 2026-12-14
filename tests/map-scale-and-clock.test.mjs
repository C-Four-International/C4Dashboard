import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  MAX_MEASURE_POINTS,
  computeDynamicMapScale,
  computeGreatCircleMidpoint,
  computeInitialBearingDeg,
  computeMultiPointMeasurement,
  formatMeasureCoord,
  formatMeasuredDistance,
  getMeasurePointLabel,
  getRoundScaleDistance,
  haversineMeters,
  interpolateGreatCirclePaths,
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
    assert.ok(handlersSrc.includes('header-clock-utc'), 'Header clock should wrap UTC segment in a dedicated span');
    assert.ok(handlersSrc.includes('header-clock-local'), 'Header clock should wrap local time segment in a dedicated span');
    assert.ok(css.includes('.header-clock-local {'), 'Mobile CSS should hide local time segment on small viewports');

    const panelLayoutSrc = readFileSync(resolve(process.cwd(), 'src/app/panel-layout.ts'), 'utf8');
    assert.ok(panelLayoutSrc.includes('<span class="footer-donate-short">Support us by Donating</span>'), 'Footer should include shortened mobile donation label');
    assert.ok(css.includes('.footer-donate-short'), 'CSS should toggle shortened donation text on mobile');
  });
});

describe('Geodesic distance measurement tool & country-bounds isolation', () => {
  it('computes accurate bearings, formatted distances, and antimeridian-safe great-circle arcs', () => {
    // Cardinal bearings from equator
    assert.ok(Math.abs(computeInitialBearingDeg(0, 0, 0, 10) - 0) < 0.01);
    assert.ok(Math.abs(computeInitialBearingDeg(0, 0, 10, 0) - 90) < 0.01);
    assert.ok(Math.abs(computeInitialBearingDeg(0, 0, 0, -10) - 180) < 0.01);
    assert.ok(Math.abs(computeInitialBearingDeg(0, 0, -10, 0) - 270) < 0.01);

    // Distance formatting across metric, imperial, and nautical
    const metricFmt = formatMeasuredDistance(1_000_000, 'metric', 90);
    assert.equal(metricFmt.primary, '1,000 km');
    assert.match(metricFmt.secondary, /mi$/);
    assert.match(metricFmt.nautical, /nm$/);
    assert.equal(metricFmt.bearingLabel, '090° E');

    const imperialFmt = formatMeasuredDistance(1_609.344 * 100, 'imperial', 0);
    assert.equal(imperialFmt.primary, '100.0 mi');
    assert.match(imperialFmt.secondary, /km$/);

    // Coordinate formatting
    assert.equal(formatMeasureCoord(-77.04, 38.9), '38.90°N, 77.04°W');

    // Trans-Pacific great-circle arc (Tokyo -> Los Angeles) must split cleanly across ±180°
    const transPacific = interpolateGreatCirclePaths(139.69, 35.68, -118.24, 34.05, 64);
    assert.equal(transPacific.length, 2, 'Antimeridian crossing should split into 2 clean polylines');
    for (const seg of transPacific) {
      for (let i = 1; i < seg.length; i++) {
        assert.ok(
          Math.abs(seg[i][0] - seg[i - 1][0]) <= 180,
          'No single polyline segment should jump across the antimeridian',
        );
      }
    }

    // Midpoint stays valid
    const mid = computeGreatCircleMidpoint(-74.0, 40.7, -0.1, 51.5);
    assert.ok(mid[1] > 46 && mid[1] < 55, `Expected northern great-circle midpoint lat, got ${mid[1]}`);
  });

  it('wires scale right-click context menu and isolates measurement from country bounding boxes', () => {
    const deckSrc = readFileSync(resolve(process.cwd(), 'src/components/DeckGLMap.ts'), 'utf8');
    const css = readFileSync(resolve(process.cwd(), 'src/styles/main.css'), 'utf8');

    // Right-click menu wired on scale control
    assert.ok(deckSrc.includes("addEventListener('contextmenu'"), 'Scale button should handle contextmenu');
    assert.ok(deckSrc.includes('data-scale-action="measure-toggle"'), 'Menu should include Measure Distance action');

    // Country bounding box non-interference invariants
    assert.ok(
      deckSrc.includes('if (this.measureActive) {\n      this.handleMeasureClick(info);\n      return;\n    }') ||
      deckSrc.includes('if (this.measureActive) {\r\n      this.handleMeasureClick(info);\r\n      return;\r\n    }'),
      'handleClick should intercept clicks only while measureActive is true before onCountryClick',
    );
    assert.ok(
      deckSrc.includes('if (!this.onCountryClick || this.measureActive) return;'),
      'setupCountryHover should pause country hover fill while actively picking points',
    );

    // Every measurement DeckGL layer must be non-pickable so clicks pass through to country polygons
    const measureSectionStart = deckSrc.indexOf('private createMeasureLayers()');
    const measureSectionEnd = deckSrc.indexOf('private createThreatScoreLayer()', measureSectionStart);
    assert.ok(measureSectionStart > 0 && measureSectionEnd > measureSectionStart);
    const measureSection = deckSrc.slice(measureSectionStart, measureSectionEnd);
    const pickableFalseCount = (measureSection.match(/pickable:\s*false/g) || []).length;
    assert.equal(pickableFalseCount, 4, 'All 4 measurement layers must set pickable: false');
    assert.ok(!measureSection.includes('sdf: true'), 'Measurement TextLayer must not use SDF text');

    // Styles exist for menu and HUD
    assert.ok(css.includes('.deckgl-controls .map-scale-menu'));
    assert.ok(css.includes('.deckgl-controls .map-measure-hud'));
    assert.ok(css.includes('.deckgl-controls .map-measure-legs'));
    assert.ok(deckSrc.includes('data-measure-action="add"'), 'HUD should allow adding up to 5 more points');
    assert.ok(deckSrc.includes('data-scale-action="measure-add-point"'), 'Scale context menu should expose Add Point option');
  });

  it('supports 2 initial points plus up to 5 additional points (7 max) with accurate multi-leg totals', () => {
    assert.equal(MAX_MEASURE_POINTS, 7);
    assert.equal(getMeasurePointLabel(0), 'A');
    assert.equal(getMeasurePointLabel(1), 'B');
    assert.equal(getMeasurePointLabel(6), 'G');

    // 7 points along equator spaced 1° apart -> 6 legs, ~667.9 km total, 0 remaining
    const pts = [
      [0, 0], [1, 0], [2, 0], [3, 0], [4, 0], [5, 0], [6, 0],
    ];
    const m = computeMultiPointMeasurement(pts, 'metric');
    assert.equal(m.legs.length, 6);
    assert.equal(m.remainingPoints, 0);
    assert.equal(m.legs[0].fromLabel, 'A');
    assert.equal(m.legs[0].toLabel, 'B');
    assert.equal(m.legs[5].fromLabel, 'F');
    assert.equal(m.legs[5].toLabel, 'G');
    assert.ok(Math.abs(m.totalMeters - 6 * 111319.5) < 300, `Expected ~667.9km, got ${m.totalMeters}`);

    // 2 points leaves 5 remaining additional points
    const twoPts = computeMultiPointMeasurement([[0, 0], [1, 0]], 'metric');
    assert.equal(twoPts.legs.length, 1);
    assert.equal(twoPts.remainingPoints, 5);
  });
});
