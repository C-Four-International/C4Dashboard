#!/usr/bin/env node
/**
 * Generates a compact, complete global international & scheduled commercial airports
 * catalog (`public/data/international-airports.json`) from the public-domain (CC0)
 * OurAirports dataset (`airports.csv` + `countries.csv`).
 *
 * Includes:
 *  - Tier 1 (`tier = 1`): All `large_airport` entries with valid 3-letter IATA codes (~1,170 major hubs)
 *  - Tier 2 (`tier = 2`): All `medium_airport` entries with scheduled commercial service or
 *    "International" designation and valid 3-letter IATA codes (~2,160 regional international airports)
 *
 * Usage:
 *   node scripts/fetch-international-airports.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.resolve(__dirname, '..', 'public', 'data', 'international-airports.json');

const AIRPORTS_CSV_URL = 'https://davidmegginson.github.io/ourairports-data/airports.csv';
const COUNTRIES_CSV_URL = 'https://davidmegginson.github.io/ourairports-data/countries.csv';

const MENA_COUNTRIES = new Set([
  'AE', 'BH', 'DZ', 'EG', 'IL', 'IQ', 'IR', 'JO', 'KW', 'LB',
  'LY', 'MA', 'OM', 'PS', 'QA', 'SA', 'SY', 'TN', 'YE',
]);

const INTL_NAME_RE = /\b(?:international|intl|int'l|internacional|internazionale|intercontinental)\b/i;

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

function mapRegionCode(continent, isoCountry) {
  if (MENA_COUNTRIES.has(isoCountry)) return 'm'; // mena
  switch (continent) {
    case 'NA':
    case 'SA':
      return 'a'; // americas
    case 'EU':
      return 'e'; // europe
    case 'AF':
      return 'f'; // africa
    case 'AS':
    case 'OC':
    default:
      return 'p'; // apac
  }
}

async function main() {
  const headers = { 'User-Agent': 'C4Dashboard-WorldMonitor-AirportsSync/1.0 (+https://c4dash.org)' };
  const [airportsRes, countriesRes] = await Promise.all([
    fetch(AIRPORTS_CSV_URL, { headers, signal: AbortSignal.timeout(20_000) }),
    fetch(COUNTRIES_CSV_URL, { headers, signal: AbortSignal.timeout(20_000) }),
  ]);

  if (!airportsRes.ok) throw new Error(`Failed to fetch airports.csv: HTTP ${airportsRes.status}`);
  if (!countriesRes.ok) throw new Error(`Failed to fetch countries.csv: HTTP ${countriesRes.status}`);

  const [airportsCsv, countriesCsv] = await Promise.all([airportsRes.text(), countriesRes.text()]);

  // Build ISO2 -> Country Name map
  const countryNames = new Map();
  const countryLines = countriesCsv.split(/\r?\n/);
  for (let i = 1; i < countryLines.length; i++) {
    if (!countryLines[i]) continue;
    const cols = parseCsvLine(countryLines[i]);
    const code = (cols[1] || '').trim().toUpperCase();
    const name = (cols[2] || '').trim();
    if (code && name) countryNames.set(code, name);
  }

  // Parse airports.csv
  // Columns: id(0), ident(1), type(2), name(3), latitude_deg(4), longitude_deg(5), elevation_ft(6),
  // continent(7), iso_country(8), iso_region(9), municipality(10), scheduled_service(11),
  // icao_code(12), iata_code(13), gps_code(14), local_code(15)...
  const byIata = new Map();
  const lines = airportsCsv.split(/\r?\n/);

  for (let i = 1; i < lines.length; i++) {
    if (!lines[i]) continue;
    const cols = parseCsvLine(lines[i]);
    const ident = (cols[1] || '').trim().toUpperCase();
    const type = (cols[2] || '').trim();
    const name = (cols[3] || '').trim();
    const lat = Number(cols[4]);
    const lon = Number(cols[5]);
    const continent = (cols[7] || '').trim().toUpperCase();
    const isoCountry = (cols[8] || '').trim().toUpperCase();
    const city = (cols[10] || '').trim();
    const scheduled = (cols[11] || '').trim().toLowerCase() === 'yes';
    const rawIcao = (cols[12] || cols[14] || ident).trim().toUpperCase();
    const iata = (cols[13] || '').trim().toUpperCase();

    if (!/^[A-Z]{3}$/.test(iata)) continue;
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) continue;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;

    const isLarge = type === 'large_airport';
    const isMedium = type === 'medium_airport';
    const isIntl = INTL_NAME_RE.test(name);

    if (!isLarge && !(isMedium && (scheduled || isIntl))) continue;

    const tier = isLarge ? 1 : 2;
    const icao = /^[A-Z0-9]{4}$/.test(rawIcao) ? rawIcao : ident.slice(0, 4);
    const country = countryNames.get(isoCountry) || isoCountry;
    const regionCode = mapRegionCode(continent, isoCountry);

    const existing = byIata.get(iata);
    // Prefer Tier 1 (large_airport) over Tier 2 if duplicate IATA exists
    if (!existing || tier < existing.tier) {
      byIata.set(iata, {
        iata,
        icao,
        name,
        city: city || name,
        country,
        lat: Number(lat.toFixed(4)),
        lon: Number(lon.toFixed(4)),
        regionCode,
        tier,
      });
    }
  }

  const sorted = Array.from(byIata.values()).sort((a, b) => a.tier - b.tier || a.iata.localeCompare(b.iata));
  const tier1Count = sorted.filter((a) => a.tier === 1).length;
  const tier2Count = sorted.filter((a) => a.tier === 2).length;

  const payload = {
    source: 'OurAirports (Public Domain CC0)',
    sourceUrl: 'https://ourairports.com/data/',
    generatedAt: new Date().toISOString(),
    count: sorted.length,
    tier1Count,
    tier2Count,
    regionMap: { a: 'americas', e: 'europe', p: 'apac', m: 'mena', f: 'africa' },
    fields: ['iata', 'icao', 'name', 'city', 'country', 'lat', 'lon', 'region', 'tier'],
    rows: sorted.map((a) => [a.iata, a.icao, a.name, a.city, a.country, a.lat, a.lon, a.regionCode, a.tier]),
  };

  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, JSON.stringify(payload) + '\n', 'utf8');

  const sizeKb = (fs.statSync(OUT_PATH).size / 1024).toFixed(1);
  console.log(
    `[OurAirports] Wrote ${sorted.length} airports (Tier 1 major: ${tier1Count}, Tier 2 regional/scheduled: ${tier2Count}) -> ${OUT_PATH} (${sizeKb} KB)`,
  );
}

main().catch((err) => {
  console.error('[OurAirports] Failed:', err?.message || err);
  process.exit(1);
});
