import { getCorsHeaders, isDisallowedOrigin } from './_cors.js';
import {
  REPLAY_INDEX_KEY,
  REPLAY_RETENTION_DAYS,
  REPLAY_RETENTION_SECONDS,
  frameKeyForTimestamp,
  getReplayRedis,
  pruneExpiredReplayFrames,
} from './_military-replay-store.js';

export const config = { runtime: 'edge' };

const ADSB_UPSTREAMS = [
  'https://opendata.adsb.fi/api/v2/mil',
  'https://api.adsb.lol/v2/mil',
];

function sendJson(status, obj, corsHeaders = {}, extraHeaders = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...corsHeaders,
      ...extraHeaders,
    },
  });
}

function isAuthorized(req) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const auth = req.headers?.get?.('authorization') || req.headers?.authorization || '';
  return auth === `Bearer ${secret}`;
}

function compactAdsbAircraft(plane, timestampMs) {
  if (!plane || !plane.hex) return null;
  const lat = Number(plane.lat);
  const lon = Number(plane.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) {
    return null;
  }

  const hexCode = String(plane.hex).toUpperCase();
  const callsign = String(plane.flight || '').trim();
  const onGround = plane.alt_baro === 'ground';
  const altitude = onGround ? 0 : (Number.isFinite(Number(plane.alt_baro)) ? Math.round(Number(plane.alt_baro)) : 0);
  const heading = Number.isFinite(Number(plane.track)) ? Math.round(Number(plane.track)) : 0;
  const speed = Number.isFinite(Number(plane.gs)) ? Math.round(Number(plane.gs)) : 0;

  return {
    id: `adsb-${hexCode}`,
    callsign: callsign || hexCode,
    hexCode,
    registration: plane.r || undefined,
    aircraftType: 'unknown',
    aircraftModel: plane.t || undefined,
    operator: 'other',
    operatorCountry: 'Unknown',
    lat: Math.round(lat * 10000) / 10000,
    lon: Math.round(lon * 10000) / 10000,
    altitude,
    heading,
    speed,
    onGround,
    squawk: plane.squawk || undefined,
    lastSeen: new Date(timestampMs).toISOString(),
    confidence: 'medium',
  };
}

async function fetchLiveMilitaryFlights(timestampMs) {
  const results = await Promise.allSettled(
    ADSB_UPSTREAMS.map(async (url) => {
      const resp = await fetch(url, {
        headers: {
          Accept: 'application/json',
          'User-Agent': 'WorldMonitor/ReplayCollector',
        },
        signal: AbortSignal.timeout(8000),
      });
      if (!resp.ok) return null;
      return resp.json();
    }),
  );

  const byHex = new Map();
  for (const res of results) {
    if (res.status !== 'fulfilled' || !res.value || !Array.isArray(res.value.ac)) continue;
    for (const plane of res.value.ac) {
      const compact = compactAdsbAircraft(plane, timestampMs);
      if (compact && !byHex.has(compact.hexCode)) {
        byHex.set(compact.hexCode, compact);
      }
    }
  }
  return Array.from(byHex.values());
}

async function fetchOptionalVessels() {
  const url = process.env.REPLAY_VESSEL_SOURCE_URL;
  if (!url) return [];
  try {
    const resp = await fetch(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'WorldMonitor/ReplayCollector',
      },
      signal: AbortSignal.timeout(6000),
    });
    if (!resp.ok) return [];
    const json = await resp.json();
    const list = Array.isArray(json) ? json : (Array.isArray(json?.vessels) ? json.vessels : []);
    return list.filter((v) => v && Number.isFinite(Number(v.lat)) && Number.isFinite(Number(v.lon)));
  } catch {
    return [];
  }
}

export default async function handler(req) {
  const corsHeaders = getCorsHeaders(req, 'GET, POST, OPTIONS');

  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders });
  }
  if (req.method !== 'GET' && req.method !== 'POST') {
    return sendJson(405, { error: 'Method not allowed' }, corsHeaders);
  }
  if (isDisallowedOrigin(req) && !isAuthorized(req)) {
    return sendJson(403, { error: 'Origin not allowed' }, corsHeaders);
  }
  if (!process.env.CRON_SECRET) {
    return sendJson(503, { error: 'CRON_SECRET is not configured' }, corsHeaders);
  }
  if (!isAuthorized(req)) {
    return sendJson(401, { error: 'Unauthorized' }, corsHeaders);
  }

  const redis = getReplayRedis();
  if (!redis) {
    return sendJson(503, { error: 'Upstash Redis is not configured' }, corsHeaders);
  }

  const timestamp = Date.now();
  try {
    const [flights, vessels] = await Promise.all([
      fetchLiveMilitaryFlights(timestamp),
      fetchOptionalVessels(),
    ]);

    if (flights.length === 0 && vessels.length === 0) {
      const pruned = await pruneExpiredReplayFrames(redis, timestamp);
      return sendJson(502, {
        recorded: false,
        error: 'No contacts returned from military replay upstreams',
        retentionDays: REPLAY_RETENTION_DAYS,
        ...pruned,
      }, corsHeaders);
    }

    const frame = { timestamp, flights, vessels };
    const key = frameKeyForTimestamp(timestamp);

    // Store frame with automatic 7-day TTL expiration and add to sorted-set index
    await redis.setex(key, REPLAY_RETENTION_SECONDS, frame);
    await redis.zadd(REPLAY_INDEX_KEY, { score: timestamp, member: key });

    // Prune index entries older than 7 days (and any overflow beyond REPLAY_MAX_FRAMES)
    const pruned = await pruneExpiredReplayFrames(redis, timestamp);

    return sendJson(200, {
      recorded: true,
      timestamp,
      flights: flights.length,
      vessels: vessels.length,
      retentionDays: REPLAY_RETENTION_DAYS,
      ...pruned,
    }, corsHeaders, {
      'Cache-Control': 'no-store',
    });
  } catch (err) {
    return sendJson(500, {
      recorded: false,
      error: err?.message || String(err),
    }, corsHeaders);
  }
}
