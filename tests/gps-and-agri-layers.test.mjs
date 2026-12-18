import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import gpsJammingHandler, {
  __resetGpsJammingCacheForTest,
  classifyAircraftGnss,
  GPS_JAMMING_REGIONS,
  latLonToHex,
} from '../api/gps-jamming.js';
import asisHandler, { __resetAsisCacheForTest } from '../api/asis.js';
import {
  computeGeographicEdgeFade,
  applyAsisEdgeFadeToRgba,
  isAsisBboxOutsideCoverage,
  latToMercatorY,
  mercatorYToLat,
} from '../src/services/asis-tiles.ts';

const originalFetch = globalThis.fetch;

describe('GPS Jamming API optimization & hex-grid accuracy', () => {
  beforeEach(() => {
    __resetGpsJammingCacheForTest();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('excludes healthy NACp=8/NIC=8 flights, grounded aircraft, and non-ADS-B MLAT tracks while keeping real jamming', () => {
    // Healthy ADS-B v0/v2 airliners (NIC=8, NACp=8 is normal GPS, NOT jammed)
    assert.deepEqual(
      classifyAircraftGnss({ hex: 'kal955', type: 'adsb_icao', lat: 37.5, lon: 127.0, alt_baro: 25000, nic: 8, nac_p: 8 }),
      { degraded: false, severe: false, mlatFallback: false, nic: 8, nacp: 8 },
    );
    // Transponder with NIC=0 (unpopulated) but healthy NACp=9 (<30m) is NOT jammed
    assert.deepEqual(
      classifyAircraftGnss({ hex: 'oknic0', type: 'adsb_icao', lat: 40.8, lon: 38.8, alt_baro: 35000, nic: 0, nac_p: 9 }),
      { degraded: false, severe: false, mlatFallback: false, nic: 0, nacp: 9 },
    );
    // Grounded aircraft & low-altitude ground vehicles excluded completely
    assert.equal(classifyAircraftGnss({ hex: 'gnd1', type: 'adsb_icao', lat: 37.5, lon: 127.0, alt_baro: 'ground', nic: 0, nac_p: 0 }), null);
    assert.equal(classifyAircraftGnss({ hex: 'gnd2', type: 'adsb_icao', lat: 37.5, lon: 127.0, alt_baro: 250, nic: 0, nac_p: 0 }), null);
    assert.equal(classifyAircraftGnss({ hex: 'tug1', type: 'adsb_icao', lat: 37.5, lon: 127.0, alt_baro: 1000, category: 'C2', nic: 0, nac_p: 0 }), null);
    // Pure Mode-S MLAT without ADS-B NACp excluded
    assert.equal(classifyAircraftGnss({ hex: 'mlat1', type: 'mlat', lat: 55.0, lon: 21.0, alt_baro: 36000, nic: 0, version: 2 }), null);
    // ADS-B v2 airliner forced onto MLAT with explicit nic=0 & nac_p=0 counted as severe GPS-loss fallback
    assert.deepEqual(
      classifyAircraftGnss({ hex: 'wmt791', type: 'mlat', lat: 55.0, lon: 21.0, alt_baro: 38000, nic: 0, nac_p: 0, version: 2 }),
      { degraded: true, severe: true, mlatFallback: true, nic: 0, nacp: 0 },
    );
    // Genuine airborne ADS-B jamming (NIC < 7 or NACp < 8)
    assert.deepEqual(
      classifyAircraftGnss({ hex: 'thy097', type: 'adsb_icao', lat: 33.5, lon: 35.0, alt_baro: 32000, nic: 0, nac_p: 0 }),
      { degraded: true, severe: true, mlatFallback: false, nic: 0, nacp: 0 },
    );
  });

  it('aggregates hex-cell ratios from api.adsb.lol primary, deduplicates hex, and supports 304 ETag', async () => {
    const calledUrls = [];
    globalThis.fetch = async (url) => {
      calledUrls.push(String(url));
      return new Response(
        JSON.stringify({
          ac: [
            { hex: 'abc123', type: 'adsb_icao', lat: 33.123456, lon: 35.987654, alt_baro: 32000, nic: 0, nac_p: 0 },
            { hex: 'abc124', type: 'adsb_icao', lat: 33.13, lon: 35.99, alt_baro: 34000, nic: 2, nac_p: 3 },
            // Duplicate hex from overlapping region should be deduplicated
            { hex: 'abc123', type: 'adsb_icao', lat: 33.123456, lon: 35.987654, alt_baro: 32000, nic: 0, nac_p: 0 },
            // Healthy GPS aircraft in same hex cell contributes to denominator (total=4, bad=2 => 50%)
            { hex: 'good01', type: 'adsb_icao', lat: 33.14, lon: 35.98, alt_baro: 35000, nic: 8, nac_p: 8 },
            { hex: 'good02', type: 'adsb_icao', lat: 33.11, lon: 35.97, alt_baro: 36000, nic: 9, nac_p: 10 },
            // Grounded aircraft should be ignored entirely
            { hex: 'gnd01', type: 'adsb_icao', lat: 33.12, lon: 35.98, alt_baro: 'ground', nic: 0, nac_p: 0 },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const req1 = new Request('https://c4dash.org/api/gps-jamming', { method: 'GET' });
    const res1 = await gpsJammingHandler(req1);
    assert.equal(res1.status, 200);
    assert.equal(res1.headers.get('X-Cache'), 'MISS');
    const etag = res1.headers.get('ETag');
    assert.ok(etag, 'Response should include ETag');

    assert.equal(calledUrls.length, GPS_JAMMING_REGIONS.length);
    assert.ok(calledUrls.every((u) => u.startsWith('https://api.adsb.lol/')));

    const payload = await res1.json();
    assert.equal(payload.version, 2);
    assert.equal(payload.totalAircraftSampled, 4);
    assert.equal(payload.cells.length, 1);
    const cell = payload.cells[0];
    assert.equal(cell.bad, 2);
    assert.equal(cell.total, 4);
    assert.equal(cell.ratio, 0.5);
    assert.equal(cell.severity, 'high');
    assert.equal(cell.id, latLonToHex(33.123456, 35.987654).key);

    // Second request hits cache without calling upstream
    const req2 = new Request('https://c4dash.org/api/gps-jamming', { method: 'GET' });
    const res2 = await gpsJammingHandler(req2);
    assert.equal(res2.status, 200);
    assert.equal(res2.headers.get('X-Cache'), 'HIT');
    assert.equal(calledUrls.length, GPS_JAMMING_REGIONS.length);

    // Conditional request with matching ETag returns 304
    const req3 = new Request('https://c4dash.org/api/gps-jamming', {
      method: 'GET',
      headers: { 'If-None-Match': etag },
    });
    const res3 = await gpsJammingHandler(req3);
    assert.equal(res3.status, 304);
  });

  it('deduplicates concurrent cold requests via single-flight refresh', async () => {
    let fetchCount = 0;
    globalThis.fetch = async () => {
      fetchCount++;
      await new Promise((r) => setTimeout(r, 15));
      return new Response(
        JSON.stringify({ ac: [{ hex: `hex-${fetchCount}`, type: 'adsb_icao', lat: 43.5, lon: 29.0, alt_baro: 31000, nic: 2, nac_p: 2 }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const responses = await Promise.all([
      gpsJammingHandler(new Request('https://c4dash.org/api/gps-jamming')),
      gpsJammingHandler(new Request('https://c4dash.org/api/gps-jamming')),
      gpsJammingHandler(new Request('https://c4dash.org/api/gps-jamming')),
    ]);

    assert.ok(responses.every((r) => r.status === 200));
    assert.equal(fetchCount, GPS_JAMMING_REGIONS.length);
  });

  it('falls back to opendata.adsb.fi when api.adsb.lol fails', async () => {
    const calledHosts = [];
    globalThis.fetch = async (url) => {
      const u = String(url);
      calledHosts.push(new URL(u).host);
      if (u.includes('api.adsb.lol')) {
        return new Response('Upstream error', { status: 503 });
      }
      return new Response(
        JSON.stringify({ aircraft: [{ hex: 'fb001', type: 'adsb_icao', lat: 55.1, lon: 21.2, alt_baro: 33000, nic: 1, nac_p: 3 }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const res = await gpsJammingHandler(new Request('https://c4dash.org/api/gps-jamming'));
    assert.equal(res.status, 200);
    const payload = await res.json();
    assert.equal(payload.cells.length, 1);
    assert.ok(calledHosts.includes('api.adsb.lol'));
    assert.ok(calledHosts.includes('opendata.adsb.fi'));
  });
});

describe('FAO ASIS Tile Proxy optimization', () => {
  beforeEach(() => {
    __resetAsisCacheForTest();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('short-circuits polar out-of-coverage tiles without contacting FAO', async () => {
    let fetchCalled = false;
    globalThis.fetch = async () => {
      fetchCalled = true;
      return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    };

    const antarcticaReq = new Request('https://c4dash.org/api/asis?service=ASI_A&bbox=-90,-85,0,-60');
    const res1 = await asisHandler(antarcticaReq);
    assert.equal(res1.status, 200);
    assert.equal(res1.headers.get('X-Tile-Cache'), 'HIT-EMPTY');
    assert.equal(fetchCalled, false);

    const arcticReq = new Request('https://c4dash.org/api/asis?service=VCI_M&bbox=0,76,90,85');
    const res2 = await asisHandler(arcticReq);
    assert.equal(res2.status, 200);
    assert.equal(res2.headers.get('X-Tile-Cache'), 'HIT-EMPTY');
    assert.equal(fetchCalled, false);
  });

  it('does not poison cache on upstream failure and serves HIT / 304 once upstream succeeds', async () => {
    let attempt = 0;
    const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
    globalThis.fetch = async () => {
      attempt++;
      if (attempt === 1) {
        return new Response('Service Unavailable', { status: 503 });
      }
      return new Response(fakePng, { status: 200, headers: { 'Content-Type': 'image/png' } });
    };

    const url = 'https://c4dash.org/api/asis?service=DI_A&bbox=0,0,90,45';

    // First attempt fails -> returns FALLBACK with Cache-Control: no-store
    const resFail = await asisHandler(new Request(url));
    assert.equal(resFail.status, 200);
    assert.equal(resFail.headers.get('X-Tile-Cache'), 'FALLBACK');
    assert.equal(resFail.headers.get('Cache-Control'), 'no-store');

    // Second attempt retries upstream and caches cleanly
    const resMiss = await asisHandler(new Request(url));
    assert.equal(resMiss.status, 200);
    assert.equal(resMiss.headers.get('X-Tile-Cache'), 'MISS');
    const etag = resMiss.headers.get('ETag');
    assert.ok(etag);
    assert.equal(attempt, 2);

    // Third attempt hits LRU cache
    const resHit = await asisHandler(new Request(url));
    assert.equal(resHit.status, 200);
    assert.equal(resHit.headers.get('X-Tile-Cache'), 'HIT');
    assert.equal(attempt, 2);

    // Conditional request returns 304
    const res304 = await asisHandler(new Request(url, { headers: { 'If-None-Match': etag } }));
    assert.equal(res304.status, 304);
    assert.equal(res304.headers.get('X-Tile-Cache'), 'HIT-NOT-MODIFIED');
  });
});

describe('ASIS Edge Opacity Fade', () => {
  it('computes smooth geographic fade that is 1 in interior, 0 at outer edges, and seamless across borders', () => {
    assert.equal(computeGeographicEdgeFade(15, 35), 1);
    assert.equal(computeGeographicEdgeFade(0, 75), 0);
    assert.equal(computeGeographicEdgeFade(0, 80), 0);
    assert.equal(computeGeographicEdgeFade(0, -56), 0);
    assert.equal(computeGeographicEdgeFade(-180, 10), 0);
    assert.equal(computeGeographicEdgeFade(180, 10), 0);

    // Monotonic smooth fade approaching northern cutoff
    const f66 = computeGeographicEdgeFade(10, 66);
    const f70 = computeGeographicEdgeFade(10, 70);
    const f73 = computeGeographicEdgeFade(10, 73);
    const f75 = computeGeographicEdgeFade(10, 75);
    assert.equal(f66, 1);
    assert.ok(f70 > 0.2 && f70 < 0.85, `Expected smooth midpoint fade at 70N, got ${f70}`);
    assert.ok(f73 > 0 && f73 < f70, `Expected decreasing fade at 73N, got ${f73}`);
    assert.equal(f75, 0);

    // Mercator Y round-trip accuracy
    assert.ok(Math.abs(mercatorYToLat(latToMercatorY(70.5)) - 70.5) < 1e-6);

    // Coverage helper matches proxy bounds
    assert.equal(isAsisBboxOutsideCoverage({ west: 0, south: -85, east: 90, north: -60 }), true);
    assert.equal(isAsisBboxOutsideCoverage({ west: 0, south: 76, east: 90, north: 85 }), true);
    assert.equal(isAsisBboxOutsideCoverage({ west: 0, south: 0, east: 90, north: 45 }), false);
  });

  it('feathers opaque-to-transparent boundaries cleanly while keeping interior tile borders seamless', () => {
    const w = 16;
    const h = 16;
    const rgba = new Uint8ClampedArray(w * h * 4);

    // Fill right half (x >= 8) with opaque green land; left half (x < 8) is transparent ocean
    for (let y = 0; y < h; y++) {
      for (let x = 8; x < w; x++) {
        const i = (y * w + x) * 4;
        rgba[i] = 47;
        rgba[i + 1] = 205;
        rgba[i + 2] = 0;
        rgba[i + 3] = 255;
      }
    }

    const interiorBbox = { west: 0, south: 10, east: 20, north: 30 };
    const visible = applyAsisEdgeFadeToRgba(rgba, w, h, interiorBbox);
    assert.equal(visible, true);

    // Ocean pixels stay strictly transparent (zero dark halo)
    assert.equal(rgba[(8 * w + 7) * 4 + 3], 0);
    // Coastline edge pixel (x = 8, 1px from ocean) is softly faded
    const edge1Alpha = rgba[(8 * w + 8) * 4 + 3];
    const edge2Alpha = rgba[(8 * w + 9) * 4 + 3];
    const deepAlpha = rgba[(8 * w + 12) * 4 + 3];
    assert.ok(edge1Alpha > 0 && edge1Alpha < 100, `Expected soft 1px edge alpha, got ${edge1Alpha}`);
    assert.ok(edge2Alpha > edge1Alpha && edge2Alpha < 255, `Expected smooth ramp at 2px, got ${edge2Alpha}`);
    assert.equal(deepAlpha, 255, 'Deep interior pixels should remain full opacity');

    // Right tile border (x = 15, y = 8) has no transparent neighbor -> MUST stay 255 (zero tile seam!)
    assert.equal(rgba[(8 * w + 15) * 4 + 3], 255);

    // Fully transparent tile short-circuits cleanly
    const empty = new Uint8ClampedArray(w * h * 4);
    assert.equal(applyAsisEdgeFadeToRgba(empty, w, h, interiorBbox), false);
  });

  it('applies seamless northern latitude fade across a high-latitude tile', () => {
    const w = 16;
    const h = 32;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < rgba.length; i += 4) {
      rgba[i] = 180;
      rgba[i + 1] = 180;
      rgba[i + 2] = 180;
      rgba[i + 3] = 255;
    }

    // Tile spanning 60N to 78N
    const visible = applyAsisEdgeFadeToRgba(rgba, w, h, { west: 20, south: 60, east: 40, north: 78 });
    assert.equal(visible, true);

    const topAlpha = rgba[(0 * w + 8) * 4 + 3];       // ~77.8N -> faded to 0
    const midAlpha = rgba[(14 * w + 8) * 4 + 3];      // ~71N -> smoothly faded
    const bottomAlpha = rgba[(31 * w + 8) * 4 + 3];   // ~60.3N -> full 255
    assert.equal(topAlpha, 0);
    assert.ok(midAlpha > 20 && midAlpha < 235, `Expected intermediate fade near 71N, got ${midAlpha}`);
    assert.equal(bottomAlpha, 255);
  });
});

describe('DeckGLMap layer optimization wiring', () => {
  it('wires minZoom=1, maxZoom=6, debounceTime, overview prewarming, and GPS heatmap memoization', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/components/DeckGLMap.ts'), 'utf8');
    assert.ok(src.includes('minZoom: 1'), 'ASIS TileLayer should use minZoom: 1');
    assert.ok(src.includes('maxZoom: 6'), 'ASIS TileLayer should cap maxZoom: 6');
    assert.ok(src.includes('debounceTime: 40'), 'ASIS TileLayer should debounce rapid zoom ticks');
    assert.ok(src.includes('prewarmAsisOverviewTiles'), 'DeckGLMap should prewarm z=1 overview tiles');
    assert.ok(src.includes('ASIS_COVERAGE_MIN_LAT'), 'DeckGLMap should constrain ASIS extent to exact FAO coverage');
    assert.ok(src.includes('getCachedGpsJammingData'), 'DeckGLMap should hydrate GPS jamming synchronously from snapshot');
    assert.ok(src.includes('gpsJammingLayerDataRef'), 'DeckGLMap should memoize GPS jamming hex grid PolygonLayer across frames');
    assert.ok(src.includes("'gps-jamming-hex-layer'"), 'DeckGLMap should render pickable GPS jamming hex cells');
  });
});
