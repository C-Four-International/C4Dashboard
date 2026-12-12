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

test('INTERNATIONAL_AIRPORTS fallback config is deduplicated and defines zoom thresholds', async () => {
  const {
    MONITORED_AIRPORTS,
    INTERNATIONAL_AIRPORTS,
    AIRPORT_MARKER_MIN_ZOOM,
    AIRPORT_LABEL_MIN_ZOOM,
    AIRPORT_SECONDARY_MIN_ZOOM,
  } = await loadAirportsConfig();

  assert.ok(INTERNATIONAL_AIRPORTS.length >= 180);
  assert.ok(INTERNATIONAL_AIRPORTS.length > MONITORED_AIRPORTS.length);
  assert.ok(AIRPORT_MARKER_MIN_ZOOM >= 4);
  assert.ok(AIRPORT_LABEL_MIN_ZOOM > AIRPORT_MARKER_MIN_ZOOM);
  assert.ok(AIRPORT_SECONDARY_MIN_ZOOM >= AIRPORT_LABEL_MIN_ZOOM);
});

test('public/data/international-airports.json contains complete OurAirports global catalog (Tier 1 + Tier 2)', () => {
  const catalogPath = path.join(repoRoot, 'public', 'data', 'international-airports.json');
  const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));

  assert.ok(Array.isArray(catalog.rows), 'catalog.rows should be an array');
  assert.ok(catalog.rows.length >= 3000, `Expected >= 3000 global airports, got ${catalog.rows.length}`);
  assert.ok(catalog.tier1Count >= 1000, `Expected >= 1000 Tier 1 hubs, got ${catalog.tier1Count}`);
  assert.ok(catalog.tier2Count >= 1500, `Expected >= 1500 Tier 2 regional/scheduled airports, got ${catalog.tier2Count}`);

  const seenIata = new Set();
  const regions = new Set();
  for (const row of catalog.rows) {
    assert.equal(row.length, 9);
    const [iata, , name, , country, lat, lon, regionCode, tier] = row;
    assert.match(iata, /^[A-Z]{3}$/);
    assert.ok(!seenIata.has(iata), `Duplicate IATA in catalog: ${iata}`);
    seenIata.add(iata);
    assert.ok(typeof name === 'string' && name.length > 0);
    assert.ok(typeof country === 'string' && country.length > 0);
    assert.ok(Number.isFinite(lat) && lat >= -90 && lat <= 90);
    assert.ok(Number.isFinite(lon) && lon >= -180 && lon <= 180);
    assert.ok(tier === 1 || tier === 2);
    regions.add(regionCode);
  }

  for (const r of ['a', 'e', 'p', 'm', 'f']) {
    assert.ok(regions.has(r), `Missing region code ${r}`);
  }

  // Verify broad coverage including secondary/regional international airports
  for (const code of [
    'JFK', 'IAD', 'SJC', 'OAK', 'RDU', 'BNA', 'STL', 'LHR', 'BHX', 'GLA',
    'STR', 'PMI', 'NAP', 'WAW', 'TPE', 'KHH', 'IKA', 'TLV', 'DXB', 'SLL',
    'HND', 'NGO', 'SGN', 'MLE', 'WLG', 'ADL', 'JNB', 'NBO',
  ]) {
    assert.ok(seenIata.has(code), `Missing expected international airport: ${code}`);
  }
});

test('DeckGLMap, Map, and MapPopup wire lazy full airport catalog, two-tier zoom reveal, and legend', () => {
  const deckSrc = fs.readFileSync(path.join(repoRoot, 'src', 'components', 'DeckGLMap.ts'), 'utf8');
  const mapSrc = fs.readFileSync(path.join(repoRoot, 'src', 'components', 'Map.ts'), 'utf8');
  const popupSrc = fs.readFileSync(path.join(repoRoot, 'src', 'components', 'MapPopup.ts'), 'utf8');

  assert.match(deckSrc, /loadInternationalAirportsCatalog/);
  assert.match(deckSrc, /getLoadedInternationalAirports/);
  assert.match(deckSrc, /AIRPORT_SECONDARY_MIN_ZOOM/);
  assert.match(deckSrc, /id: 'international-airports-layer'/);
  assert.match(deckSrc, /id: 'international-airports-labels-layer'/);
  assert.match(deckSrc, /'international-airports-layer': 'airport'/);
  assert.match(deckSrc, /case 'international-airports-layer':/);
  assert.match(deckSrc, /name: 'International Airports'/);
  assert.match(deckSrc, /shapes\.airport\(/);

  assert.match(mapSrc, /loadInternationalAirportsCatalog/);
  assert.match(mapSrc, /AIRPORT_SECONDARY_MIN_ZOOM/);
  assert.match(mapSrc, /airport-location-marker/);
  assert.match(mapSrc, /INTL AIRPORTS/);

  assert.match(popupSrc, /case 'airport':/);
  assert.match(popupSrc, /renderAirportPopup/);
});
