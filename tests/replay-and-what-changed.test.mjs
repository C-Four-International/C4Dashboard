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

    // DeckGLMap multi-layer replay & solar terminator support
    assert.ok(deckSrc.includes('public setReplayState('));
    assert.ok(deckSrc.includes('public getReplayTimelineSummary('));
    assert.ok(deckSrc.includes('public getFireDataSnapshot('));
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
