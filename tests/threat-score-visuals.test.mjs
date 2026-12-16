import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { getThreatScoreVisualStyle } from '../src/utils/threat-score-style.ts';

describe('Threat Score refined beacon visuals & legend sync', () => {
  it('produces compact, translucent, severity-scaled beacon styles across dark and light themes', () => {
    const low = getThreatScoreVisualStyle(0.2, false);
    const med = getThreatScoreVisualStyle(0.75, false);
    const high = getThreatScoreVisualStyle(1.2, false);
    const crit = getThreatScoreVisualStyle(2.1, false);
    const ext = getThreatScoreVisualStyle(4.0, false);

    assert.equal(low.level, 'low');
    assert.equal(med.level, 'medium');
    assert.equal(high.level, 'high');
    assert.equal(crit.level, 'critical');
    assert.equal(ext.level, 'extreme');

    // Compact radii (4.5px..9.5px) instead of chunky 14-32px solid icons
    assert.ok(low.radiusPx >= 4.5 && low.radiusPx < med.radiusPx);
    assert.ok(ext.radiusPx <= 9.5 && ext.radiusPx > crit.radiusPx);

    // Subtle translucent halos & fills so underlying map detail stays legible
    for (const style of [low, med, high, crit, ext]) {
      assert.ok(style.haloAlpha > 0 && style.haloAlpha <= 60, `Halo should be subtle, got ${style.haloAlpha}`);
      assert.ok(style.fillAlpha > 0 && style.fillAlpha <= 100, `Fill should be translucent, got ${style.fillAlpha}`);
      assert.ok(style.strokeAlpha > style.fillAlpha, 'Outer ring stroke should be crisper than translucent fill');
    }

    // Light theme uses higher-contrast darker hex swatches
    const lightCrit = getThreatScoreVisualStyle(2.0, true);
    assert.notEqual(lightCrit.hex, crit.hex);
  });

  it('uses layered ScatterplotLayer ring beacons and updates the legend away from solid Octagons', () => {
    const deckSrc = readFileSync(resolve(process.cwd(), 'src/components/DeckGLMap.ts'), 'utf8');

    const start = deckSrc.indexOf('private createThreatScoreLayer()');
    const end = deckSrc.indexOf('private createCablesLayer()', start);
    assert.ok(start > 0 && end > start);
    const section = deckSrc.slice(start, end);

    assert.ok(section.includes("id: 'threat-score-halo'"), 'Should render soft outer halo ScatterplotLayer');
    assert.ok(section.includes("id: 'threat-score-layer'"), 'Should render crisp translucent ring ScatterplotLayer');
    assert.ok(section.includes("id: 'threat-score-core'"), 'Should render pinpoint core ScatterplotLayer');
    assert.ok(!section.includes("getIcon: () => 'octagon'"), 'Should no longer render solid octagon IconLayer');
    assert.ok(!section.includes('Date.now()'), 'Should not use Date.now() in updateTriggers');

    // Legend updated to Ring Beacon
    assert.ok(deckSrc.includes('threatBeacon:'), 'Legend shapes should define threatBeacon SVG');
    assert.ok(deckSrc.includes("badge: 'Ring Beacon'"), 'Legend badge should be updated to Ring Beacon');
    assert.ok(!deckSrc.includes("shapes.octagon('#ef4444')"), 'Legend should no longer show solid red octagon for Threat Score');
  });

  it('wires Threat Score click popup with score breakdown and contributing reports', () => {
    const deckSrc = readFileSync(resolve(process.cwd(), 'src/components/DeckGLMap.ts'), 'utf8');
    const popupSrc = readFileSync(resolve(process.cwd(), 'src/components/MapPopup.ts'), 'utf8');
    const aggSrc = readFileSync(resolve(process.cwd(), 'src/services/aggregate-threat.ts'), 'utf8');
    const css = readFileSync(resolve(process.cwd(), 'src/styles/main.css'), 'utf8');

    assert.ok(deckSrc.includes("if (layerId === 'threat-score-layer')"), 'DeckGLMap handleClick should open popup on threat-score-layer click');
    assert.ok(deckSrc.includes("type: 'threatScore'"), 'DeckGLMap should pass threatScore popup type');
    assert.ok(popupSrc.includes('private renderThreatScorePopup('), 'MapPopup should implement renderThreatScorePopup');
    assert.ok(aggSrc.includes('topEvents: eventSummaries.slice(0, 5)'), 'aggregate-threat should include top contributing events');
    assert.ok(css.includes('.threat-popup-score-row'), 'CSS should style Threat Score popup');
  });
});
