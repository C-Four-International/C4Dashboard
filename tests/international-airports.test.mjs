import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

async function loadAirportsConfig() {
  const tsSource = fs
    .readFileSync(path.join(repoRoot, 'src', 'config', 'airports.ts'), 'utf8')
    .replace(/import\s+type\s+[\s\S]*?;\s*/g, '');
  const { code } = await esbuild.transform(tsSource, { loader: 'ts', format: 'esm' });
  return import(`data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`);
}

test('INTERNATIONAL_AIRPORTS contains deduplicated valid global airports and preserves MONITORED_AIRPORTS', async () => {
  const {
    MONITORED_AIRPORTS,
    INTERNATIONAL_AIRPORTS,
    AIRPORT_MARKER_MIN_ZOOM,
    AIRPORT_LABEL_MIN_ZOOM,
  } = await loadAirportsConfig();

  assert.ok(INTERNATIONAL_AIRPORTS.length >= 180, `Expected >= 180 airports, got ${INTERNATIONAL_AIRPORTS.length}`);
  assert.ok(INTERNATIONAL_AIRPORTS.length > MONITORED_AIRPORTS.length);
  assert.ok(AIRPORT_MARKER_MIN_ZOOM >= 4 && AIRPORT_LABEL_MIN_ZOOM > AIRPORT_MARKER_MIN_ZOOM);

  const seenIata = new Set();
  const regions = new Set();
  for (const ap of INTERNATIONAL_AIRPORTS) {
    assert.match(ap.iata, /^[A-Z]{3}$/, `Invalid IATA: ${ap.iata}`);
    assert.match(ap.icao, /^[A-Z0-9]{4}$/, `Invalid ICAO: ${ap.icao}`);
    assert.ok(!seenIata.has(ap.iata), `Duplicate IATA: ${ap.iata}`);
    seenIata.add(ap.iata);
    assert.ok(Number.isFinite(ap.lat) && ap.lat >= -90 && ap.lat <= 90, `Invalid lat for ${ap.iata}`);
    assert.ok(Number.isFinite(ap.lon) && ap.lon >= -180 && ap.lon <= 180, `Invalid lon for ${ap.iata}`);
    regions.add(ap.region);
  }

  // Ensure all 5 regions and key hubs are covered
  for (const region of ['americas', 'europe', 'apac', 'mena', 'africa']) {
    assert.ok(regions.has(region), `Missing region: ${region}`);
  }
  for (const keyHub of ['JFK', 'IAD', 'LHR', 'WAW', 'TPE', 'IKA', 'TLV', 'DXB', 'HND', 'SYD', 'JNB']) {
    assert.ok(seenIata.has(keyHub), `Missing key airport: ${keyHub}`);
  }
});

test('DeckGLMap, Map, and MapPopup wire zoom-gated international airport markers under the aviation layer', () => {
  const deckSrc = fs.readFileSync(path.join(repoRoot, 'src', 'components', 'DeckGLMap.ts'), 'utf8');
  const mapSrc = fs.readFileSync(path.join(repoRoot, 'src', 'components', 'Map.ts'), 'utf8');
  const popupSrc = fs.readFileSync(path.join(repoRoot, 'src', 'components', 'MapPopup.ts'), 'utf8');

  assert.match(deckSrc, /mapLayers\.flights && currentZoom >= AIRPORT_MARKER_MIN_ZOOM/);
  assert.match(deckSrc, /id: 'international-airports-layer'/);
  assert.match(deckSrc, /id: 'international-airports-labels-layer'/);
  assert.match(deckSrc, /'international-airports-layer': 'airport'/);
  assert.match(deckSrc, /case 'international-airports-layer':/);
  assert.match(deckSrc, /name: 'International Airports'/);
  assert.match(deckSrc, /shapes\.airport\(/);

  assert.match(mapSrc, /this\.state\.zoom >= AIRPORT_MARKER_MIN_ZOOM/);
  assert.match(mapSrc, /airport-location-marker/);
  assert.match(mapSrc, /INTL AIRPORTS/);

  assert.match(popupSrc, /case 'airport':/);
  assert.match(popupSrc, /renderAirportPopup/);
});
