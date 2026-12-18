import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  clearVisitBaseline,
  computeWhatChangedDiff,
  COOKIE_CONSENT_STORAGE_KEY,
  formatElapsedSince,
  formatWhatChangedMarkdown,
  hasMeaningfulSnapshotData,
  hasSessionStorageConsent,
  loadVisitBaseline,
  sanitizeVisitBaseline,
  saveVisitBaseline,
  WHAT_CHANGED_STORAGE_KEY,
} from '../src/services/what-changed.ts';
import { MilitaryReplayStore } from '../src/services/military-replay.ts';
import { ShipTrafficReplayStore } from '../src/services/ship-traffic-replay.ts';

describe('What Changed (Change-Since-Last-Visit Diff) engine', () => {
  it('formats elapsed durations cleanly across minutes, hours, and days', () => {
    assert.equal(formatElapsedSince(15_000), 'just now');
    assert.equal(formatElapsedSince(12 * 60_000), '12m ago');
    assert.equal(formatElapsedSince(3 * 3_600_000 + 25 * 60_000), '3h 25m ago');
    assert.equal(formatElapsedSince(2 * 86_400_000 + 5 * 3_600_000), '2d 5h ago');
  });

  it('handles first visit cleanly with zero false-positive changes', () => {
    const current = sanitizeVisitBaseline({
      savedAt: Date.UTC(2026, 11, 16, 18, 0, 0),
      ciiScores: { UA: { code: 'UA', name: 'Ukraine', score: 74, level: 'high' } },
      hotspotLevels: { kyiv: 'high' },
      cableHealth: { 'sea-me-we-5': { status: 'ok', score: 95 } },
      outageIds: ['o1'],
      earthquakeIds: ['eq1'],
      conflictIds: ['c1'],
      protestIds: ['p1'],
      cyberThreatIds: ['cy1'],
      headlineKeys: ['h1'],
      fireCount: 120,
      fireRegions: { California: 40 },
      militaryFlightCount: 20,
      militaryVesselCount: 8,
    });
    assert.ok(current);

    const report = computeWhatChangedDiff(null, current, {
      outages: [],
      earthquakes: [],
      conflicts: [],
      protests: [],
      cyberThreats: [],
      headlines: [],
    });

    assert.equal(report.hasBaseline, false);
    assert.equal(report.totalChanges, 0);
    assert.equal(report.currentFireCount, 120);
  });

  it('detects CII score deltas, hotspot escalations, degraded cables, new events, and wildfire surges', () => {
    const prevTime = Date.UTC(2026, 11, 16, 12, 0, 0);
    const curTime = Date.UTC(2026, 11, 16, 18, 30, 0);

    const prev = sanitizeVisitBaseline({
      savedAt: prevTime,
      ciiScores: {
        IR: { code: 'IR', name: 'Iran', score: 62, level: 'elevated' },
        UA: { code: 'UA', name: 'Ukraine', score: 78, level: 'high' },
        FR: { code: 'FR', name: 'France', score: 25, level: 'normal' },
      },
      hotspotLevels: { hormuz: 'elevated', taiwan: 'normal' },
      cableHealth: { 'aae-1': { status: 'ok', score: 98 } },
      outageIds: ['out-old'],
      earthquakeIds: ['eq-old'],
      conflictIds: ['cf-old'],
      protestIds: ['pr-old'],
      cyberThreatIds: ['cy-old'],
      headlineKeys: ['hd-old'],
      fireCount: 200,
      fireRegions: { California: 50, Siberia: 30 },
      militaryFlightCount: 14,
      militaryVesselCount: 6,
    });

    const curr = sanitizeVisitBaseline({
      savedAt: curTime,
      ciiScores: {
        IR: { code: 'IR', name: 'Iran', score: 76, level: 'high' },     // +14 (included)
        UA: { code: 'UA', name: 'Ukraine', score: 72, level: 'high' }, // -6 (included)
        FR: { code: 'FR', name: 'France', score: 26, level: 'normal' }, // +1 (below threshold)
      },
      hotspotLevels: { hormuz: 'high', taiwan: 'normal' },
      cableHealth: { 'aae-1': { status: 'fault', score: 20 } },
      outageIds: ['out-old', 'out-new'],
      earthquakeIds: ['eq-old', 'eq-new'],
      conflictIds: ['cf-old', 'cf-new'],
      protestIds: ['pr-old', 'pr-new'],
      cyberThreatIds: ['cy-old', 'cy-new'],
      headlineKeys: ['hd-old', 'hd-new'],
      fireCount: 265,
      fireRegions: { California: 95, Siberia: 32 },
      militaryFlightCount: 24,
      militaryVesselCount: 9,
    });

    const report = computeWhatChangedDiff(prev, curr, {
      outages: [
        { id: 'out-old', title: 'Old Outage', detail: '', category: 'outage', severity: 'medium' },
        { id: 'out-new', title: 'Red Sea Backbone Cut', detail: 'total', category: 'outage', severity: 'high', lat: 13.5, lon: 43.0 },
      ],
      earthquakes: [
        { id: 'eq-old', title: 'Old Quake', detail: '', category: 'earthquake', severity: 'medium' },
        { id: 'eq-new', title: 'M6.2 Earthquake', detail: 'Offshore Japan', category: 'earthquake', severity: 'high', lat: 36.1, lon: 141.2 },
      ],
      conflicts: [
        { id: 'cf-new', title: 'Shelling reported', detail: 'Donetsk', category: 'conflict', severity: 'high', lat: 48.0, lon: 37.8 },
      ],
      protests: [
        { id: 'pr-new', title: 'Mass demonstrations', detail: 'Capital', category: 'protest', severity: 'medium', lat: 35.7, lon: 51.4 },
      ],
      cyberThreats: [
        { id: 'cy-new', title: 'C2 Beacon Surge', detail: 'critical', category: 'cyber', severity: 'high', lat: 52.5, lon: 13.4 },
      ],
      headlines: [
        { id: 'hd-old', title: 'Old Story', detail: 'Reuters', category: 'headline', severity: 'info' },
        { id: 'hd-new', title: 'Emergency UN Security Council session called', detail: 'AP · 4 sources', category: 'headline', severity: 'high' },
      ],
      cableNames: { 'aae-1': 'AAE-1 Submarine Cable' },
    });

    assert.equal(report.hasBaseline, true);
    assert.equal(report.elapsedLabel, '6h 30m ago');
    assert.equal(report.ciiDeltas.length, 2);
    assert.equal(report.ciiDeltas[0].code, 'IR');
    assert.equal(report.ciiDeltas[0].delta, 14);
    assert.equal(report.ciiDeltas[1].code, 'UA');
    assert.equal(report.ciiDeltas[1].delta, -6);

    assert.equal(report.hotspotDeltas.length, 1);
    assert.equal(report.hotspotDeltas[0].id, 'hormuz');

    assert.equal(report.degradedCables.length, 1);
    assert.equal(report.degradedCables[0].name, 'AAE-1 Submarine Cable');

    assert.equal(report.newOutages.length, 1);
    assert.equal(report.newEarthquakes.length, 1);
    assert.equal(report.newConflicts.length, 1);
    assert.equal(report.newProtests.length, 1);
    assert.equal(report.newCyberThreats.length, 1);
    assert.equal(report.newHeadlines.length, 1);

    assert.equal(report.fireDelta, 65);
    assert.equal(report.fireRegionDeltas.length, 1);
    assert.equal(report.fireRegionDeltas[0].region, 'California');
    assert.equal(report.militaryFlightDelta, 10);
    assert.equal(report.militaryVesselDelta, 3);
    assert.ok(report.totalChanges >= 10);

    const md = formatWhatChangedMarkdown(report);
    assert.ok(md.includes('# C⁴ Monitoring Dashboard — What Changed Digest'));
    assert.ok(md.includes('**Iran** (IR): 62 → 76 (+14, high)'));
    assert.ok(md.includes('AAE-1 Submarine Cable'));
    assert.ok(md.includes('M6.2 Earthquake'));
    assert.ok(md.includes('Wildfire Activity (+65 detections)'));
  });
});

describe('Multi-Layer Timeline Replay & What Changed wiring', () => {
  it('wires 24h/48h/7d windows, play/pause, speed, sparkline, and map replay state across PlaybackControl & DeckGLMap', () => {
    const playbackSrc = readFileSync(resolve(process.cwd(), 'src/components/PlaybackControl.ts'), 'utf8');
    const deckSrc = readFileSync(resolve(process.cwd(), 'src/components/DeckGLMap.ts'), 'utf8');
    const handlersSrc = readFileSync(resolve(process.cwd(), 'src/app/event-handlers.ts'), 'utf8');
    const appSrc = readFileSync(resolve(process.cwd(), 'src/App.ts'), 'utf8');
    const css = readFileSync(resolve(process.cwd(), 'src/styles/main.css'), 'utf8');

    // PlaybackControl features
    assert.ok(playbackSrc.includes('data-window="24h"'));
    assert.ok(playbackSrc.includes('data-window="48h"'));
    assert.ok(playbackSrc.includes('data-window="7d"'));
    assert.ok(playbackSrc.includes('data-action="play-pause"'));
    assert.ok(playbackSrc.includes('data-action="speed"'));
    assert.ok(playbackSrc.includes('playback-sparkline'));
    assert.ok(playbackSrc.includes('onTimelineChange('));

    // DeckGLMap multi-layer replay, military replay interpolation/trails & solar terminator support
    assert.ok(deckSrc.includes('public setReplayState('));
    assert.ok(deckSrc.includes('public hydrateMilitaryReplaySnapshots('));
    assert.ok(deckSrc.includes('public hydrateShipTrafficReplaySnapshots('));
    assert.ok(deckSrc.includes('public getReplayTimelineSummary('));
    assert.ok(deckSrc.includes('public getFireDataSnapshot('));
    assert.ok(deckSrc.includes('military-replay-trails-layer'));
    assert.ok(deckSrc.includes('military-replay-origins-layer'));
    assert.ok(deckSrc.includes('ais-density-pulse-layer'));
    assert.ok(deckSrc.includes('ais-disruptions-pulse-layer'));
    assert.ok(deckSrc.includes('this.militaryReplayStore.evaluateAt('));
    assert.ok(deckSrc.includes('this.shipTrafficReplayStore.evaluateAt('));
    assert.ok(deckSrc.includes('this.replayState?.active ? this.replayState.cursorMs : Date.now()'));
    assert.ok(deckSrc.includes('map-replay-banner'));

    // App & EventHandlers wiring for both Replay & What Changed into visible #mapHeaderActions bar
    const layoutSrc = readFileSync(resolve(process.cwd(), 'src/app/panel-layout.ts'), 'utf8');
    assert.ok(layoutSrc.includes('id="mapHeaderActions"'), 'Visible map header bar must define #mapHeaderActions');
    assert.ok(handlersSrc.includes("querySelector('#mapHeaderActions')"), 'Replay and What Changed must mount into visible #mapHeaderActions');
    assert.ok(handlersSrc.includes('setupWhatChanged(): void'));
    assert.ok(handlersSrc.includes('refreshWhatChanged('));
    assert.ok(handlersSrc.includes('persistExitVisitBaseline()'));
    assert.ok(handlersSrc.includes("document.addEventListener('visibilitychange', this.boundWhatChangedVisibilityHandler)"));
    assert.ok(handlersSrc.includes("window.addEventListener('pagehide', this.boundBeforeUnloadHandler)"));
    assert.ok(handlersSrc.includes("window.addEventListener('beforeunload', this.boundBeforeUnloadHandler)"));
    assert.equal(hasMeaningfulSnapshotData(sanitizeVisitBaseline({ savedAt: Date.now() })), false);
    assert.equal(hasMeaningfulSnapshotData(sanitizeVisitBaseline({ savedAt: Date.now(), fireCount: 5 })), true);
    assert.ok(handlersSrc.includes('filterNewsPanelsForReplay('));
    assert.ok(appSrc.includes('this.eventHandlers.setupWhatChanged()'));
    assert.ok(appSrc.includes('this.eventHandlers.refreshWhatChanged(true)'));

    // CSS styles present
    assert.ok(css.includes('.map-replay-banner'));
    assert.ok(css.includes('.what-changed-btn'));
    assert.ok(css.includes('.what-changed-modal'));

    // Cookie consent gating for session saving, granular analytics/advertising, gtag, and persistent UI triggers
    const cookieConsentSrc = readFileSync(resolve(process.cwd(), 'src/components/CookieConsent.ts'), 'utf8');
    const modalSrc = readFileSync(resolve(process.cwd(), 'src/components/WhatChangedModal.ts'), 'utf8');
    const mainSrc = readFileSync(resolve(process.cwd(), 'src/main.ts'), 'utf8');
    const indexHtml = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');
    const gaInitJs = readFileSync(resolve(process.cwd(), 'public/ga-init.js'), 'utf8');

    assert.ok(cookieConsentSrc.includes('COOKIE_CONSENT_CHANGE_EVENT'));
    assert.ok(cookieConsentSrc.includes('https://www.c-four.org/privacy-policy.html#cookies'));
    assert.ok(cookieConsentSrc.includes('public static hasConsent(): boolean'));
    assert.ok(cookieConsentSrc.includes('public static openPreferences('));
    assert.ok(cookieConsentSrc.includes('cookieToggleFunctional'));
    assert.ok(cookieConsentSrc.includes('cookieToggleAnalytics'));
    assert.ok(cookieConsentSrc.includes('cookieToggleAdvertising'));

    assert.ok(layoutSrc.includes('id="footerCookieSettingsBtn"'));
    assert.ok(layoutSrc.includes('id="headerCookieSettingsBtn"'));
    assert.ok(handlersSrc.includes('CookieConsent.openPreferences()'));
    assert.ok(handlersSrc.includes('if (!CookieConsent.hasConsent())'));
    assert.ok(handlersSrc.includes('COOKIE_CONSENT_CHANGE_EVENT'));
    assert.ok(handlersSrc.includes('teardownWhatChanged('));
    assert.ok(modalSrc.includes('this.buttonEl.remove()'));

    // gtag.js must not load or configure before explicit analytics/advertising consent
    assert.equal(indexHtml.includes('https://www.googletagmanager.com/gtag/js'), false);
    assert.equal(gaInitJs.includes("gtag('config'"), false);
    assert.ok(mainSrc.includes('ensureGtagScriptLoaded()'));
    assert.ok(mainSrc.includes('applyTrackingConsent('));
    assert.ok(mainSrc.includes('disableAnalytics()'));
  });

  it('blocks session baseline persistence unless functional/all cookie consent is accepted', () => {
    const store = new Map();
    const originalLocalStorage = globalThis.localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      writable: true,
      value: {
        getItem: (key) => (store.has(key) ? store.get(key) : null),
        setItem: (key, val) => { store.set(key, String(val)); },
        removeItem: (key) => { store.delete(key); },
      },
    });

    try {
      const sample = sanitizeVisitBaseline({
        savedAt: Date.UTC(2026, 11, 16, 20, 0, 0),
        fireCount: 42,
      });
      assert.ok(sample);

      // Pending (null) consent: blocked
      assert.equal(hasSessionStorageConsent(), false);
      assert.equal(saveVisitBaseline(sample), false);
      assert.equal(store.has(WHAT_CHANGED_STORAGE_KEY), false);
      assert.equal(loadVisitBaseline(), null);

      // Rejected consent: blocked (even if a legacy baseline exists)
      store.set(WHAT_CHANGED_STORAGE_KEY, JSON.stringify(sample));
      store.set(COOKIE_CONSENT_STORAGE_KEY, 'rejected');
      assert.equal(hasSessionStorageConsent(), false);
      assert.equal(loadVisitBaseline(), null);
      assert.equal(saveVisitBaseline(sample), false);
      clearVisitBaseline();
      assert.equal(store.has(WHAT_CHANGED_STORAGE_KEY), false);

      // Granular JSON consent with analytics/advertising enabled but functional disabled: blocked
      store.set(
        COOKIE_CONSENT_STORAGE_KEY,
        JSON.stringify({ version: 2, updatedAt: Date.now(), functional: false, analytics: true, advertising: true }),
      );
      assert.equal(hasSessionStorageConsent(), false);
      assert.equal(saveVisitBaseline(sample), false);

      // Granular JSON consent with functional enabled only: allowed
      store.set(
        COOKIE_CONSENT_STORAGE_KEY,
        JSON.stringify({ version: 2, updatedAt: Date.now(), functional: true, analytics: false, advertising: false }),
      );
      assert.equal(hasSessionStorageConsent(), true);
      assert.equal(saveVisitBaseline(sample), true);
      assert.equal(store.has(WHAT_CHANGED_STORAGE_KEY), true);
      const loadedGranular = loadVisitBaseline();
      assert.ok(loadedGranular);
      assert.equal(loadedGranular.fireCount, 42);

      // Legacy 'accepted' string: still supported
      store.set(COOKIE_CONSENT_STORAGE_KEY, 'accepted');
      assert.equal(hasSessionStorageConsent(), true);
      const loadedLegacy = loadVisitBaseline();
      assert.ok(loadedLegacy);
      assert.equal(loadedLegacy.fireCount, 42);
    } finally {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        writable: true,
        value: originalLocalStorage,
      });
    }
  });
});

describe('Military Activity Replay Engine', () => {
  it('interpolates military flight and vessel positions, headings, and trails between recorded frames', () => {
    const store = new MilitaryReplayStore();
    const t0 = Date.UTC(2026, 11, 17, 12, 0, 0);
    const t1 = Date.UTC(2026, 11, 17, 13, 0, 0);
    const tMid = Date.UTC(2026, 11, 17, 12, 30, 0);

    const baseFlight = {
      id: 'f-1',
      callsign: 'FORTE11',
      hexCode: 'AE5420',
      aircraftType: 'reconnaissance',
      operator: 'usaf',
      operatorCountry: 'USA',
      lat: 44.0,
      lon: 32.0,
      altitude: 50000,
      heading: 90,
      speed: 320,
      onGround: false,
      lastSeen: new Date(t0),
      confidence: 'high',
    };
    const baseVessel = {
      id: 'v-1',
      mmsi: '369970001',
      name: 'USS TEST',
      vesselType: 'destroyer',
      operator: 'usn',
      operatorCountry: 'USA',
      lat: 26.0,
      lon: 56.0,
      heading: 180,
      speed: 18,
      lastAisUpdate: new Date(t0),
      confidence: 'high',
    };

    store.recordFlights([baseFlight], t0);
    store.recordVessels([baseVessel], t0);
    store.recordFlights([{ ...baseFlight, lat: 46.0, lon: 34.0, altitude: 54000, lastSeen: new Date(t1) }], t1);
    store.recordVessels([{ ...baseVessel, lat: 25.0, lon: 56.0, lastAisUpdate: new Date(t1) }], t1);

    const mid = store.evaluateAt(tMid, 24 * 3_600_000);
    assert.equal(mid.source, 'interpolated');
    assert.equal(mid.flights.length, 1);
    assert.equal(mid.vessels.length, 1);
    assert.ok(Math.abs(mid.flights[0].lat - 45.0) < 0.01);
    assert.ok(Math.abs(mid.flights[0].lon - 33.0) < 0.01);
    assert.equal(mid.flights[0].altitude, 52000);
    assert.ok(Math.abs(mid.vessels[0].lat - 25.5) < 0.01);
    assert.ok(mid.trails.length >= 2);
    // Trails use DeckGL [lon, lat] coordinate order and expose origin metadata
    const fltTrail = mid.trails.find((tr) => tr.kind === 'flight');
    assert.ok(fltTrail);
    assert.deepEqual(fltTrail.path[0], [32.0, 44.0]);
    assert.deepEqual(fltTrail.origin, [32.0, 44.0]);
    assert.equal(fltTrail.originEstimated, false);
    assert.equal(fltTrail.label, 'FORTE11');
    assert.ok(Math.abs(fltTrail.path[fltTrail.path.length - 1][0] - 33.0) < 0.01);
  });

  it('keeps origin fixed while growing full movement track from origin to cursor', () => {
    const store = new MilitaryReplayStore();
    const tLive = Date.UTC(2026, 11, 17, 18, 0, 0);

    // Back-projection from single live frame
    store.recordFlights([
      {
        id: 'f-air',
        callsign: 'RCH401',
        hexCode: 'AE1234',
        aircraftType: 'transport',
        operator: 'usaf',
        operatorCountry: 'USA',
        lat: 35.0,
        lon: 140.0,
        altitude: 34000,
        heading: 0, // Flying due North
        speed: 400,
        onGround: false,
        lastSeen: new Date(tLive),
        confidence: 'high',
      },
      {
        id: 'f-gnd',
        callsign: 'GND01',
        hexCode: 'AE9999',
        aircraftType: 'transport',
        operator: 'usaf',
        operatorCountry: 'USA',
        lat: 35.0,
        lon: 140.0,
        altitude: 0,
        heading: 0,
        speed: 0,
        onGround: true,
        lastSeen: new Date(tLive),
        confidence: 'high',
      },
    ], tLive);

    const threeHoursEarlier = store.evaluateAt(tLive - 3 * 3_600_000, 24 * 3_600_000);
    const oneHourEarlier = store.evaluateAt(tLive - 3_600_000, 24 * 3_600_000);
    assert.equal(oneHourEarlier.source, 'projected');
    // Grounded aircraft drops out beyond 15m lookback; airborne aircraft projects south
    assert.equal(oneHourEarlier.flights.length, 1);
    assert.equal(oneHourEarlier.flights[0].hexCode, 'AE1234');
    assert.ok(oneHourEarlier.flights[0].lat < 30.0, 'Northbound flight should project south when rewinding 1h');
    assert.equal(oneHourEarlier.trails.length, 1);

    // Origin remains anchored at the same start coordinate while track grows northward toward live
    const t3Origin = threeHoursEarlier.trails[0].origin;
    const t1Origin = oneHourEarlier.trails[0].origin;
    assert.ok(Math.abs(t3Origin[0] - t1Origin[0]) < 0.01 && Math.abs(t3Origin[1] - t1Origin[1]) < 0.01, 'Track origin must stay anchored as replay advances');
    assert.deepEqual(oneHourEarlier.trails[0].path[0], t1Origin);
    assert.ok(
      oneHourEarlier.trails[0].path[oneHourEarlier.trails[0].path.length - 1][1] >
      threeHoursEarlier.trails[0].path[threeHoursEarlier.trails[0].path.length - 1][1],
      'Track head should advance northward as replay cursor moves forward',
    );
    assert.equal(oneHourEarlier.trails[0].originEstimated, true);

    // Antimeridian crossing interpolation (179°E -> 179°W)
    const antimeridianStore = new MilitaryReplayStore();
    const tA = Date.UTC(2026, 11, 17, 10, 0, 0);
    const tB = Date.UTC(2026, 11, 17, 11, 0, 0);
    antimeridianStore.hydrateFrames([
      {
        timestamp: tB,
        flights: [{
          id: 'pac', callsign: 'PAC1', hexCode: 'AE7777', aircraftType: 'patrol', operator: 'usn',
          operatorCountry: 'USA', lat: 20, lon: -179, altitude: 25000, heading: 90, speed: 300,
          onGround: false, lastSeen: new Date(tB), confidence: 'high',
        }],
        vessels: [],
      },
      {
        timestamp: tA,
        flights: [{
          id: 'pac', callsign: 'PAC1', hexCode: 'AE7777', aircraftType: 'patrol', operator: 'usn',
          operatorCountry: 'USA', lat: 20, lon: 179, altitude: 25000, heading: 90, speed: 300,
          onGround: false, lastSeen: new Date(tA), confidence: 'high',
        }],
        vessels: [],
      },
    ]);

    const midPac = antimeridianStore.evaluateAt((tA + tB) / 2, 24 * 3_600_000);
    assert.equal(midPac.source, 'interpolated');
    assert.ok(Math.abs(Math.abs(midPac.flights[0].lon) - 180) < 0.01, 'Should interpolate across antimeridian near ±180°');
  });
});

describe('Ship Traffic (AIS) Replay & Density Pulsation Handler', () => {
  it('interpolates density changes across frames and drives stronger pulsation on surging chokepoints', () => {
    const store = new ShipTrafficReplayStore();
    const t0 = Date.UTC(2026, 11, 17, 10, 0, 0);
    const t1 = Date.UTC(2026, 11, 17, 12, 0, 0);
    const tMid = Date.UTC(2026, 11, 17, 11, 0, 0);

    const calmZone0 = { id: 'calm-lane', name: 'North Atlantic', lat: 45, lon: -30, intensity: 0.4, deltaPct: 2, shipsPerDay: 100 };
    const surgeZone0 = { id: 'hormuz', name: 'Strait of Hormuz', lat: 26.5, lon: 56.2, intensity: 0.3, deltaPct: 5, shipsPerDay: 90 };
    const surgeZone1 = { id: 'hormuz', name: 'Strait of Hormuz', lat: 26.5, lon: 56.2, intensity: 0.9, deltaPct: 48, shipsPerDay: 180 };
    const disruption = {
      id: 'dis-1', name: 'Hormuz Congestion', type: 'chokepoint_congestion',
      lat: 26.5, lon: 56.2, severity: 'high', changePct: 40, windowHours: 6, vesselCount: 55, description: 'Congestion',
    };

    store.recordSnapshot([disruption], [calmZone0, surgeZone0], t0);
    store.recordSnapshot([{ ...disruption, vesselCount: 75 }], [calmZone0, surgeZone1], t1);

    const mid = store.evaluateAt(tMid, 24 * 3_600_000);
    assert.equal(mid.source, 'interpolated');
    assert.equal(mid.density.length, 2);
    const hormuz = mid.density.find((z) => z.id === 'hormuz');
    const calm = mid.density.find((z) => z.id === 'calm-lane');
    assert.ok(hormuz && calm);
    assert.ok(Math.abs(hormuz.intensity - 0.6) < 0.01);
    assert.equal(hormuz.shipsPerDay, 135);
    assert.ok(hormuz.changeRate > 0.5, 'Surging zone should report strong positive changeRate');
    assert.equal(calm.changeRate, 0);
    assert.ok(hormuz.radiusScale >= 1 && hormuz.haloScale > 1);
    assert.equal(mid.disruptions.length, 1);
    assert.equal(mid.disruptions[0].vesselCount, 65);
    assert.ok(mid.disruptions[0].haloScale > 1);

    // Pulsation phase advances smoothly across cursor ticks
    const midNext = store.evaluateAt(tMid + 10 * 60_000, 24 * 3_600_000);
    const hormuzNext = midNext.density.find((z) => z.id === 'hormuz');
    assert.ok(hormuzNext);
    assert.notEqual(hormuzNext.pulsePhase, hormuz.pulsePhase);
  });

  it('synthesizes density ramp-up and honors disruption windowHours before earliest recorded frame', () => {
    const store = new ShipTrafficReplayStore();
    const tAnchor = Date.UTC(2026, 11, 17, 18, 0, 0);
    store.hydrateFrames([{
      timestamp: tAnchor,
      density: [{ id: 'suez', name: 'Suez Canal', lat: 30.5, lon: 32.3, intensity: 0.85, deltaPct: 50, shipsPerDay: 140 }],
      disruptions: [{
        id: 'suez-gap', name: 'Suez AIS Gap', type: 'gap_spike',
        lat: 30.5, lon: 32.3, severity: 'elevated', changePct: 30, windowHours: 4, description: 'Gap spike',
      }],
    }]);

    // 10h before anchor -> disruption (windowHours=4) should not be active yet; density should be lower than anchor
    const tenHoursEarlier = store.evaluateAt(tAnchor - 10 * 3_600_000, 24 * 3_600_000);
    assert.equal(tenHoursEarlier.source, 'synthesized');
    assert.equal(tenHoursEarlier.disruptions.length, 0);
    assert.ok(tenHoursEarlier.density[0].intensity < 0.85);
    assert.ok(tenHoursEarlier.density[0].haloAlpha >= 0);

    // 2h before anchor -> disruption is active and pulsing
    const twoHoursEarlier = store.evaluateAt(tAnchor - 2 * 3_600_000, 24 * 3_600_000);
    assert.equal(twoHoursEarlier.disruptions.length, 1);
    assert.ok(twoHoursEarlier.disruptions[0].haloScale > 1);
  });
});
