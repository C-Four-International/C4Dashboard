import { getCorsHeaders, isDisallowedOrigin } from './_cors.js';

export const config = { runtime: 'edge' };

// In-memory SWR cache + rolling 60-minute per-cell aircraft observation store
let cachedPayloadJson = null;
let cachedEtag = null;
let cachedTimestamp = 0;
let inFlightRefresh = null;

// Map<cellKey, { q, r, lat, lon, region, aircraft: Map<hex, Observation> }>
const rollingCells = new Map();

const FRESH_TTL_MS = 90 * 1000;            // Serve immediately as HIT for 90s
const STALE_TTL_MS = 15 * 60 * 1000;       // Serve immediately & refresh in background up to 15m
const ROLLING_WINDOW_MS = 60 * 60 * 1000;  // 60-minute rolling aggregation window
const PRIMARY_TIMEOUT_MS = 4500;           // Per-upstream request timeout
const HEDGE_DELAY_MS = 1800;               // Start secondary upstream if primary stalls
const FETCH_CONCURRENCY = 5;               // Parallel regional fetch batch size

// Seamless Web Mercator flat-top hex grid (~70-85 km ground radius at mid-latitudes, H3 res-4 scale)
const EARTH_RADIUS_M = 6378137;
export const HEX_RADIUS_M = 90_000;
const SQRT3 = Math.sqrt(3);

// Active global GNSS jamming / spoofing corridors (250 NM radius each)
export const GPS_JAMMING_REGIONS = [
  { name: 'Levant / Eastern Med', lat: 33.5, lon: 35.0, dist: 250 },
  { name: 'Western Black Sea', lat: 43.5, lon: 29.0, dist: 250 },
  { name: 'Eastern Black Sea / Caucasus', lat: 41.5, lon: 39.5, dist: 250 },
  { name: 'Baltic / Kaliningrad', lat: 55.0, lon: 21.0, dist: 250 },
  { name: 'Gulf of Finland', lat: 60.0, lon: 26.0, dist: 250 },
  { name: 'Persian Gulf / Hormuz', lat: 26.5, lon: 54.0, dist: 250 },
  { name: 'Iraq / Western Iran', lat: 33.0, lon: 45.0, dist: 250 },
  { name: 'Red Sea / Bab el-Mandeb', lat: 15.5, lon: 42.5, dist: 250 },
  { name: 'Korean Peninsula', lat: 37.5, lon: 127.0, dist: 250 },
  { name: 'India / Pakistan Border', lat: 31.0, lon: 74.5, dist: 250 },
];

const GROUND_VEHICLE_CATEGORIES = new Set(['C1', 'C2', 'C3']);
const ADSB_TYPES = new Set(['adsb_icao', 'adsb_icao_nt', 'adsr_icao']);

export function __resetGpsJammingCacheForTest() {
  cachedPayloadJson = null;
  cachedEtag = null;
  cachedTimestamp = 0;
  inFlightRefresh = null;
  rollingCells.clear();
}

function latLonToMercator(lat, lon) {
  const clampedLat = Math.max(-82, Math.min(82, lat));
  const x = EARTH_RADIUS_M * ((lon * Math.PI) / 180);
  const y = EARTH_RADIUS_M * Math.log(Math.tan(Math.PI / 4 + (clampedLat * Math.PI) / 360));
  return { x, y };
}

function mercatorToLatLon(x, y) {
  const lon = (x / EARTH_RADIUS_M) * (180 / Math.PI);
  const lat = (2 * Math.atan(Math.exp(y / EARTH_RADIUS_M)) - Math.PI / 2) * (180 / Math.PI);
  return {
    lat: Math.round(lat * 1000) / 1000,
    lon: Math.round(lon * 1000) / 1000,
  };
}

export function latLonToHex(lat, lon) {
  const { x, y } = latLonToMercator(lat, lon);
  const qf = ((2 / 3) * x) / HEX_RADIUS_M;
  const rf = ((-1 / 3) * x + (SQRT3 / 3) * y) / HEX_RADIUS_M;
  const sf = -qf - rf;

  let q = Math.round(qf);
  let r = Math.round(rf);
  const s = Math.round(sf);

  const dq = Math.abs(q - qf);
  const dr = Math.abs(r - rf);
  const ds = Math.abs(s - sf);

  if (dq > dr && dq > ds) {
    q = -r - s;
  } else if (dr > ds) {
    r = -q - s;
  }

  const cx = HEX_RADIUS_M * 1.5 * q;
  const cy = HEX_RADIUS_M * SQRT3 * (r + q / 2);
  const center = mercatorToLatLon(cx, cy);
  return { key: `hex:${q}:${r}`, q, r, lat: center.lat, lon: center.lon };
}

/**
 * Evaluates a single ADS-B aircraft record using ICAO / GPSJam.org accuracy criteria.
 * Returns null if the aircraft should be excluded from GNSS quality statistics
 * (grounded, ground vehicle, non-ADS-B Mode-S/MLAT without ADS-B integrity fields).
 */
export function classifyAircraftGnss(plane) {
  if (!plane || !Number.isFinite(plane.lat) || !Number.isFinite(plane.lon)) return null;

  // Exclude grounded aircraft & airport surface vehicles (hangars/gates degrade GPS normally)
  if (plane.alt_baro === 'ground') return null;
  if (typeof plane.alt_baro === 'number' && plane.alt_baro < 500) return null;
  if (typeof plane.category === 'string' && GROUND_VEHICLE_CATEGORIES.has(plane.category.toUpperCase())) {
    return null;
  }

  const type = typeof plane.type === 'string' ? plane.type.toLowerCase() : 'adsb_icao';
  const hasNic = typeof plane.nic === 'number' && Number.isFinite(plane.nic);
  const hasNacp = typeof plane.nac_p === 'number' && Number.isFinite(plane.nac_p);

  if (ADSB_TYPES.has(type)) {
    if (!hasNic && !hasNacp) return null;
    // Standard GPSJam.org / DO-260B rule: NACp is the authoritative GPS accuracy metric
    // (NACp >= 8 is healthy <92.6m even if an older transponder omits NIC as 0).
    // Fall back to NIC < 7 only when NACp is absent.
    const degraded = hasNacp ? plane.nac_p < 8 : (hasNic && plane.nic > 0 && plane.nic < 7);
    const severe = hasNacp ? plane.nac_p <= 4 : (hasNic && plane.nic > 0 && plane.nic <= 4);
    return {
      degraded,
      severe,
      mlatFallback: false,
      nic: hasNic ? plane.nic : null,
      nacp: hasNacp ? plane.nac_p : null,
    };
  }

  // Commercial ADS-B v2 airliners that completely lose GPS often fall back to MLAT positioning
  // while explicitly reporting nic === 0 and nac_p === 0. Pure Mode-S/MLAT aircraft lack nac_p
  // (undefined) and must be excluded to prevent massive false positives.
  if (type === 'mlat') {
    const version = typeof plane.version === 'number' ? plane.version : 0;
    if (version >= 2 && hasNic && hasNacp && plane.nic === 0 && plane.nac_p === 0) {
      return {
        degraded: true,
        severe: true,
        mlatFallback: true,
        nic: 0,
        nacp: 0,
      };
    }
    return null;
  }

  return null;
}

function computeWeakEtag(payload) {
  let hash = 2166136261;
  for (let i = 0; i < payload.length; i++) {
    hash ^= payload.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `W/"${(hash >>> 0).toString(16)}-${payload.length}"`;
}

async function fetchAircraftFromUrl(url, externalSignal) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PRIMARY_TIMEOUT_MS);
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timer);
      throw new Error('Aborted');
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    const res = await fetch(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'WorldMonitor/GPSJammingEdge',
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const data = await res.json();
    const planes = data?.aircraft || data?.ac || [];
    if (!Array.isArray(planes)) {
      throw new Error('Invalid aircraft payload');
    }
    return planes;
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

async function fetchRegionWithHedge(r) {
  const primaryUrl = `https://api.adsb.lol/v2/lat/${r.lat}/lon/${r.lon}/dist/${r.dist}`;
  const fallbackUrl = `https://opendata.adsb.fi/api/v2/lat/${r.lat}/lon/${r.lon}/dist/${r.dist}`;

  const primaryController = new AbortController();
  const fallbackController = new AbortController();

  let hedgeTimer = null;
  let fallbackStarted = false;

  const startFallback = () => {
    if (fallbackStarted) return null;
    fallbackStarted = true;
    return fetchAircraftFromUrl(fallbackUrl, fallbackController.signal);
  };

  return new Promise((resolve) => {
    let settled = false;
    let pending = 1;
    let bestEmpty = null;

    const finish = (planes, winner) => {
      if (settled) return;
      settled = true;
      if (hedgeTimer) clearTimeout(hedgeTimer);
      if (winner === 'primary') fallbackController.abort();
      else if (winner === 'fallback') primaryController.abort();
      resolve({ region: r.name, planes });
    };

    const handleFailure = (isPrimary) => {
      pending--;
      if (isPrimary && !fallbackStarted && !settled) {
        if (hedgeTimer) {
          clearTimeout(hedgeTimer);
          hedgeTimer = null;
        }
        const fb = startFallback();
        if (fb) {
          pending++;
          fb.then(
            (planes) => {
              if (planes.length > 0) finish(planes, 'fallback');
              else {
                bestEmpty = planes;
                handleFailure(false);
              }
            },
            () => handleFailure(false),
          );
          return;
        }
      }
      if (pending <= 0 && !settled) {
        finish(bestEmpty || [], 'none');
      }
    };

    const primaryPromise = fetchAircraftFromUrl(primaryUrl, primaryController.signal);
    primaryPromise.then(
      (planes) => {
        if (planes.length > 0) {
          finish(planes, 'primary');
        } else {
          bestEmpty = planes;
          finish(planes, 'primary');
        }
      },
      () => handleFailure(true),
    );

    hedgeTimer = setTimeout(() => {
      if (settled || fallbackStarted) return;
      const fb = startFallback();
      if (!fb) return;
      pending++;
      fb.then(
        (planes) => {
          if (planes.length > 0) finish(planes, 'fallback');
          else {
            bestEmpty = planes;
            handleFailure(false);
          }
        },
        () => handleFailure(false),
      );
    }, HEDGE_DELAY_MS);
  });
}

async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let nextIdx = 0;

  async function worker() {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      results[idx] = await fn(items[idx]);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

function pruneRollingCells(now) {
  const cutoff = now - ROLLING_WINDOW_MS;
  for (const [cellKey, cell] of rollingCells.entries()) {
    for (const [hex, obs] of cell.aircraft.entries()) {
      if (obs.lastSeen < cutoff) {
        cell.aircraft.delete(hex);
      }
    }
    if (cell.aircraft.size === 0) {
      rollingCells.delete(cellKey);
    }
  }
}

function buildHexGridPayload(now) {
  const cells = [];
  const uniqueAircraft = new Set();

  for (const cell of rollingCells.values()) {
    let total = 0;
    let bad = 0;
    let severe = 0;
    let mlatFallback = 0;
    let nicSum = 0;
    let nicCount = 0;
    let nacpSum = 0;
    let nacpCount = 0;

    for (const [hex, obs] of cell.aircraft.entries()) {
      uniqueAircraft.add(hex);
      total++;
      if (obs.degraded) {
        bad++;
        if (obs.severe) severe++;
        if (obs.mlatFallback) mlatFallback++;
        if (obs.nic !== null) { nicSum += obs.nic; nicCount++; }
        if (obs.nacp !== null) { nacpSum += obs.nacp; nacpCount++; }
      }
    }

    if (bad === 0 || total === 0) continue;

    const ratio = bad / total;
    let severity = 'low';
    if (ratio >= 0.10 && (bad >= 2 || (severe >= 1 && total <= 4))) {
      severity = 'high';
    } else if (ratio >= 0.02 || severe >= 1) {
      severity = 'moderate';
    }

    cells.push({
      id: cell.key,
      q: cell.q,
      r: cell.r,
      lat: cell.lat,
      lon: cell.lon,
      bad,
      total,
      ratio: Math.round(ratio * 1000) / 1000,
      severity,
      avgNic: nicCount > 0 ? Math.round((nicSum / nicCount) * 10) / 10 : null,
      avgNacp: nacpCount > 0 ? Math.round((nacpSum / nacpCount) * 10) / 10 : null,
      mlatFallback,
      region: cell.region,
    });
  }

  // Sort highest severity & degradation ratio first
  const sevRank = { high: 3, moderate: 2, low: 1 };
  cells.sort((a, b) => (sevRank[b.severity] - sevRank[a.severity]) || (b.ratio - a.ratio) || (b.bad - a.bad));

  return {
    version: 2,
    updatedAt: now,
    windowMinutes: Math.round(ROLLING_WINDOW_MS / 60_000),
    hexRadiusMeters: HEX_RADIUS_M,
    totalAircraftSampled: uniqueAircraft.size,
    cells,
  };
}

async function refreshJammedCells() {
  if (inFlightRefresh) return inFlightRefresh;

  inFlightRefresh = (async () => {
    const now = Date.now();
    const regionResults = await mapWithConcurrency(
      GPS_JAMMING_REGIONS,
      FETCH_CONCURRENCY,
      fetchRegionWithHedge,
    );

    const seenInPass = new Set();

    for (const res of regionResults) {
      if (!res || !Array.isArray(res.planes)) continue;
      for (const plane of res.planes) {
        const cls = classifyAircraftGnss(plane);
        if (!cls) continue;

        const aircraftId = plane.hex
          ? String(plane.hex).trim().toLowerCase()
          : `${Math.round(plane.lat * 100)}:${Math.round(plane.lon * 100)}`;

        // Deduplicate overlapping regional queries within this poll pass
        if (seenInPass.has(aircraftId)) continue;
        seenInPass.add(aircraftId);

        const hex = latLonToHex(plane.lat, plane.lon);
        let cell = rollingCells.get(hex.key);
        if (!cell) {
          cell = {
            key: hex.key,
            q: hex.q,
            r: hex.r,
            lat: hex.lat,
            lon: hex.lon,
            region: res.region,
            aircraft: new Map(),
          };
          rollingCells.set(hex.key, cell);
        }

        const prev = cell.aircraft.get(aircraftId);
        // Preserve degraded observation if aircraft experienced jamming within this cell during the window
        const degraded = cls.degraded || Boolean(prev?.degraded);
        const severe = cls.severe || Boolean(prev?.severe);
        cell.aircraft.set(aircraftId, {
          degraded,
          severe,
          mlatFallback: cls.mlatFallback || Boolean(prev?.mlatFallback),
          nic: cls.degraded ? cls.nic : (prev?.degraded ? prev.nic : cls.nic),
          nacp: cls.degraded ? cls.nacp : (prev?.degraded ? prev.nacp : cls.nacp),
          lastSeen: now,
        });
      }
    }

    pruneRollingCells(now);
    const payload = buildHexGridPayload(now);
    const jsonString = JSON.stringify(payload);
    const etag = computeWeakEtag(jsonString);
    cachedPayloadJson = jsonString;
    cachedEtag = etag;
    cachedTimestamp = now;
    return { jsonString, etag };
  })().finally(() => {
    inFlightRefresh = null;
  });

  return inFlightRefresh;
}

function buildJsonResponse(req, jsonString, etag, cacheStatus, corsHeaders) {
  const clientEtag = req.headers.get('if-none-match');
  if (clientEtag && etag && clientEtag === etag) {
    return new Response(null, {
      status: 304,
      headers: {
        ETag: etag,
        'Cache-Control': 'public, max-age=30, s-maxage=120, stale-while-revalidate=300',
        'X-Cache': `${cacheStatus}-304`,
        ...corsHeaders,
      },
    });
  }

  return new Response(jsonString, {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'public, max-age=30, s-maxage=120, stale-while-revalidate=300',
      ...(etag ? { ETag: etag } : {}),
      'X-Cache': cacheStatus,
      ...corsHeaders,
    },
  });
}

export default async function handler(req) {
  const corsHeaders = getCorsHeaders(req, 'GET, OPTIONS');

  if (isDisallowedOrigin(req)) {
    return new Response(JSON.stringify({ error: 'Origin not allowed' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json', ...corsHeaders },
    });
  }

  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders });
  }
  if (req.method !== 'GET') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json', ...corsHeaders },
    });
  }

  const now = Date.now();
  const age = now - cachedTimestamp;

  // 1. Fresh cache hit
  if (cachedPayloadJson && age < FRESH_TTL_MS) {
    return buildJsonResponse(req, cachedPayloadJson, cachedEtag, 'HIT', corsHeaders);
  }

  // 2. Stale-while-revalidate hit: return cached cells immediately & refresh asynchronously
  if (cachedPayloadJson && age < STALE_TTL_MS) {
    refreshJammedCells().catch(() => {});
    return buildJsonResponse(req, cachedPayloadJson, cachedEtag, 'STALE-REVALIDATING', corsHeaders);
  }

  // 3. Cold miss or expired beyond stale window: single-flight fetch
  try {
    const { jsonString, etag } = await refreshJammedCells();
    return buildJsonResponse(req, jsonString, etag, 'MISS', corsHeaders);
  } catch (error) {
    if (cachedPayloadJson) {
      return buildJsonResponse(req, cachedPayloadJson, cachedEtag, 'STALE-ERROR', corsHeaders);
    }
    const isTimeout = error?.name === 'TimeoutError' || error?.name === 'AbortError';
    return new Response(JSON.stringify({
      error: isTimeout ? 'ADSB upstream timeout' : 'ADSB fetch failed',
      details: error?.message || String(error),
    }), {
      status: isTimeout ? 504 : 502,
      headers: { 'Content-Type': 'application/json', ...corsHeaders },
    });
  }
}
