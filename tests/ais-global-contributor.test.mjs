import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('OpenWaters.io Contributor global AIS coverage & polling', () => {
  it('defaults both relay and direct browser OpenWaters streams to global bounding boxes within Contributor plan limits', () => {
    const relaySrc = readFileSync(resolve(process.cwd(), 'scripts/ais-relay.cjs'), 'utf8');
    const streamSrc = readFileSync(resolve(process.cwd(), 'src/services/aisstream.ts'), 'utf8');

    assert.ok(
      relaySrc.includes('const GLOBAL_CONTRIBUTOR_BBOXES = [[[-90, -180], [90, 180]]];') &&
      relaySrc.includes('return GLOBAL_CONTRIBUTOR_BBOXES;'),
      'ais-relay.cjs should default to global bounding box for Contributor tier',
    );
    assert.ok(
      relaySrc.includes("'StandardClassBPositionReport'") && relaySrc.includes("'ExtendedClassBPositionReport'"),
      'ais-relay.cjs should subscribe to Class B position reports alongside Class A for global ship/patrol coverage',
    );
    assert.ok(
      relaySrc.includes('militaryCandidateReports') && relaySrc.includes('isLikelyMilitaryCandidate('),
      'ais-relay.cjs should preserve military candidates separately so commercial global traffic cannot evict warships',
    );
    assert.ok(
      streamSrc.includes('GLOBAL_CONTRIBUTOR_BBOXES') && streamSrc.includes('return GLOBAL_CONTRIBUTOR_BBOXES;'),
      'aisstream.ts should default to global bounding box for Contributor tier',
    );
  });

  it('polls global AIS snapshots every 30s for both Ship Traffic and Military Activity without hammering external APIs', () => {
    const maritimeSrc = readFileSync(resolve(process.cwd(), 'src/services/maritime/index.ts'), 'utf8');
    const baseCfgSrc = readFileSync(resolve(process.cwd(), 'src/config/variants/base.ts'), 'utf8');
    const snapshotApiSrc = readFileSync(resolve(process.cwd(), 'api/ais-snapshot.js'), 'utf8');
    const milVesselsSrc = readFileSync(resolve(process.cwd(), 'src/services/military-vessels.ts'), 'utf8');

    assert.ok(maritimeSrc.includes('const SNAPSHOT_POLL_INTERVAL_MS = 30 * 1000;'), 'maritime service should poll relay snapshots every 30s');
    assert.ok(maritimeSrc.includes('EAGLE_CACHE_TTL_MS'), 'Eagle Intelligence chokepoint calls should remain cached across 30s AIS polls');
    assert.ok(
      maritimeSrc.includes("const querySuffix = includeCandidates ? '?candidates=true' : '';"),
      'Ship Traffic layer should always query the live relay snapshot even when Military layer is off',
    );
    assert.ok(baseCfgSrc.includes('ais: 30 * 1000,'), 'REFRESH_INTERVALS.ais should refresh every 30s');
    assert.ok(snapshotApiSrc.includes('const EDGE_CACHE_TTL_MS = 15 * 1000;'), 'Edge AIS snapshot cache should refresh every 15s');
    assert.ok(milVesselsSrc.includes('cacheTtlMs: 30 * 1000,'), 'Military vessel circuit breaker cache TTL should be 30s');
  });

  it('displays the AIS and ADS-B non-navigation disclaimer on popups and the Military Activity layer description menu', () => {
    const enJson = JSON.parse(readFileSync(resolve(process.cwd(), 'src/locales/en.json'), 'utf8'));
    const popupSrc = readFileSync(resolve(process.cwd(), 'src/components/MapPopup.ts'), 'utf8');
    const deckSrc = readFileSync(resolve(process.cwd(), 'src/components/DeckGLMap.ts'), 'utf8');
    const css = readFileSync(resolve(process.cwd(), 'src/styles/main.css'), 'utf8');

    const expectedPhrase = 'situational awareness and research purposes only and is not certified for navigation';
    assert.ok(enJson.popups.navigationDisclaimer.includes(expectedPhrase), 'en.json should define popups.navigationDisclaimer');
    assert.ok(
      enJson.components.deckgl.layerHelp.descriptions.militaryActivity.includes(expectedPhrase),
      'Military Activity layer description should include the AIS/ADS-B navigation disclaimer',
    );
    assert.ok(
      enJson.components.deckgl.layerHelp.descriptions.transportShipping.includes(expectedPhrase),
      'Ship Traffic layer description should include the AIS/ADS-B navigation disclaimer',
    );

    const disclaimerMatches = popupSrc.match(/popups\.navigationDisclaimer/g) || [];
    assert.ok(disclaimerMatches.length >= 5, 'All AIS and ADS-B popups (disruption, military flight, military vessel, flight cluster, vessel cluster) should render the disclaimer');
    assert.ok(deckSrc.includes(expectedPhrase), 'DeckGLMap Military Activity legend entries should include the navigation disclaimer');
    assert.ok(css.includes('.popup-disclaimer'), 'CSS should style .popup-disclaimer');
  });
});
