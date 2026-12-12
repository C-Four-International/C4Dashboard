import { getCorsHeaders, isDisallowedOrigin } from './_cors.js';

export const config = { runtime: 'edge' };

// In-memory SWR cache for warm edge isolates
let cachedJammedJson = null;
let cachedEtag = null;
let cachedTimestamp = 0;
let inFlightRefresh = null;

const FRESH_TTL_MS = 90 * 1000;          // Serve immediately as HIT for 90s
const STALE_TTL_MS = 15 * 60 * 1000;     // Serve immediately & refresh in background up to 15m
const PRIMARY_TIMEOUT_MS = 4500;         // Per-upstream request timeout
const HEDGE_DELAY_MS = 1800;             // Start secondary upstream if primary stalls

const REGIONS = [
  { lat: 33.0, lon: 35.0, dist: 250 },
  { lat: 47.0, lon: 32.0, dist: 250 },
  { lat: 55.0, lon: 21.0, dist: 250 },
  { lat: 38.0, lon: 127.0, dist: 250 },
];

export function __resetGpsJammingCacheForTest() {
  cachedJammedJson = null;
  cachedEtag = null;
  cachedTimestamp = 0;
  inFlightRefresh = null;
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

/**
 * Fetch aircraft for a region using api.adsb.lol as primary (no 429 on parallel regional
 * fan-out) with a hedged fallback to opendata.adsb.fi if primary fails or stalls.
 */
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
      resolve(planes);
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
          // Empty result (valid quiet region); keep as fallback if secondary fails
          bestEmpty = planes;
          finish(planes, 'primary');
        }
      },
      () => handleFailure(true),
    );

    // If primary hasn't answered after HEDGE_DELAY_MS, fire fallback in parallel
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

async function refreshJammedPoints() {
  if (inFlightRefresh) return inFlightRefresh;

  inFlightRefresh = (async () => {
    const results = await Promise.allSettled(REGIONS.map(fetchRegionWithHedge));

    const jammedPoints = [];
    const seenHex = new Set();

    for (const res of results) {
      if (res.status !== 'fulfilled' || !Array.isArray(res.value)) continue;
      for (const plane of res.value) {
        if (!plane || !Number.isFinite(plane.lat) || !Number.isFinite(plane.lon)) continue;
        if (!(plane.nic < 8 || plane.nac_p < 9)) continue;

        if (plane.hex) {
          if (seenHex.has(plane.hex)) continue;
          seenHex.add(plane.hex);
        }

        const rawWeight = ((8 - (plane.nic || 0)) + (9 - (plane.nac_p || 0))) / 17;
        const lon = Math.round(plane.lon * 1000) / 1000;
        const lat = Math.round(plane.lat * 1000) / 1000;
        const weight = Math.round(Math.max(0.1, rawWeight) * 100) / 100;
        jammedPoints.push([lon, lat, weight]);
      }
    }

    const jsonString = JSON.stringify(jammedPoints);
    const etag = computeWeakEtag(jsonString);
    cachedJammedJson = jsonString;
    cachedEtag = etag;
    cachedTimestamp = Date.now();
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
  if (cachedJammedJson && age < FRESH_TTL_MS) {
    return buildJsonResponse(req, cachedJammedJson, cachedEtag, 'HIT', corsHeaders);
  }

  // 2. Stale-while-revalidate hit: return cached points immediately & refresh asynchronously
  if (cachedJammedJson && age < STALE_TTL_MS) {
    refreshJammedPoints().catch(() => {});
    return buildJsonResponse(req, cachedJammedJson, cachedEtag, 'STALE-REVALIDATING', corsHeaders);
  }

  // 3. Cold miss or expired beyond stale window: single-flight fetch
  try {
    const { jsonString, etag } = await refreshJammedPoints();
    return buildJsonResponse(req, jsonString, etag, 'MISS', corsHeaders);
  } catch (error) {
    if (cachedJammedJson) {
      return buildJsonResponse(req, cachedJammedJson, cachedEtag, 'STALE-ERROR', corsHeaders);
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
