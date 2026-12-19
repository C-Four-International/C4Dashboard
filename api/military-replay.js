import { getCorsHeaders, isDisallowedOrigin } from './_cors.js';
import {
  REPLAY_DEFAULT_READ_LIMIT,
  REPLAY_INDEX_KEY,
  REPLAY_MAX_READ_LIMIT,
  REPLAY_RETENTION_DAYS,
  REPLAY_RETENTION_MS,
  downsampleArray,
  getReplayRedis,
  parseWindowMs,
} from './_military-replay-store.js';

export const config = { runtime: 'edge' };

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

export default async function handler(req) {
  const corsHeaders = getCorsHeaders(req, 'GET, OPTIONS');

  if (isDisallowedOrigin(req)) {
    return sendJson(403, { error: 'Origin not allowed' }, corsHeaders);
  }
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders });
  }
  if (req.method !== 'GET') {
    return sendJson(405, { error: 'Method not allowed' }, corsHeaders);
  }

  const reqUrl = new URL(req.url || 'http://localhost/api/military-replay');
  const windowParam = reqUrl.searchParams.get('window') || '24h';
  const rawLimit = Number(reqUrl.searchParams.get('limit') || REPLAY_DEFAULT_READ_LIMIT);
  const limit = Number.isFinite(rawLimit)
    ? Math.max(10, Math.min(REPLAY_MAX_READ_LIMIT, Math.floor(rawLimit)))
    : REPLAY_DEFAULT_READ_LIMIT;

  const redis = getReplayRedis();
  if (!redis) {
    return sendJson(200, {
      frames: [],
      meta: {
        count: 0,
        totalAvailable: 0,
        window: windowParam,
        retentionDays: REPLAY_RETENTION_DAYS,
        source: 'unconfigured',
      },
    }, corsHeaders, {
      'Cache-Control': 'public, max-age=30, s-maxage=60',
    });
  }

  try {
    const now = Date.now();
    const minWindowStart = now - REPLAY_RETENTION_MS;
    const requestedStart = Math.max(minWindowStart, now - parseWindowMs(windowParam));

    // Fetch ordered frame keys within [requestedStart, now]
    const allKeys = await redis.zrange(REPLAY_INDEX_KEY, requestedStart, now, { byScore: true });
    const keys = Array.isArray(allKeys) ? allKeys.map(String) : [];

    if (keys.length === 0) {
      return sendJson(200, {
        frames: [],
        meta: {
          count: 0,
          totalAvailable: 0,
          window: windowParam,
          retentionDays: REPLAY_RETENTION_DAYS,
          source: 'redis',
        },
      }, corsHeaders, {
        'Cache-Control': 'public, max-age=30, s-maxage=60, stale-while-revalidate=120',
      });
    }

    const sampledKeys = downsampleArray(keys, limit);
    const rawFrames = await redis.mget(...sampledKeys);
    const frames = [];
    for (const entry of Array.isArray(rawFrames) ? rawFrames : []) {
      if (!entry) continue;
      const parsed = typeof entry === 'string' ? JSON.parse(entry) : entry;
      if (parsed && Number.isFinite(parsed.timestamp) && parsed.timestamp >= minWindowStart) {
        frames.push(parsed);
      }
    }

    return sendJson(200, {
      frames,
      meta: {
        count: frames.length,
        totalAvailable: keys.length,
        window: windowParam,
        retentionDays: REPLAY_RETENTION_DAYS,
        source: 'redis',
      },
    }, corsHeaders, {
      'Cache-Control': 'public, max-age=30, s-maxage=60, stale-while-revalidate=120',
    });
  } catch (err) {
    return sendJson(500, {
      frames: [],
      error: err?.message || String(err),
    }, corsHeaders);
  }
}
