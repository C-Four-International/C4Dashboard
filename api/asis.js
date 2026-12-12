import { getCorsHeaders, isDisallowedOrigin } from './_cors.js';

export const config = { runtime: 'edge' };

// Module-level in-memory LRU tile cache: 3,000 tiles (~18MB of RAM)
const MAX_CACHED_TILES = 3000;
const UPSTREAM_TIMEOUT_MS = 9000;
const TILE_CACHE = new Map();
const IN_FLIGHT_FETCHES = new Map();

// Exact FAO ASIS global raster latitude coverage (-56.0057°S to +75.0045°N)
const ASIS_MIN_LAT = -56.01;
const ASIS_MAX_LAT = 75.01;

// 1x1 transparent PNG fallback buffer for out-of-coverage or failed tiles
const TRANSPARENT_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00,
  0x0b, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x60, 0x00, 0x02, 0x00,
  0x00, 0x05, 0x00, 0x01, 0xe9, 0xfa, 0xdc, 0xd8, 0x00, 0x00, 0x00, 0x00,
  0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

export function __resetAsisCacheForTest() {
  TILE_CACHE.clear();
  IN_FLIGHT_FETCHES.clear();
}

function parseBbox(rawBbox) {
  const parts = String(rawBbox || '').split(',').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) {
    return null;
  }
  const [west, south, east, north] = parts;
  if (west >= east || south >= north) {
    return null;
  }
  return {
    west,
    south,
    east,
    north,
    normalized: parts.map((n) => n.toFixed(4)).join(','),
  };
}

function isOutsideAsisCoverage(bbox) {
  return bbox.north <= ASIS_MIN_LAT || bbox.south >= ASIS_MAX_LAT;
}

function computeEtag(service, normBbox) {
  let hash = 0;
  const str = `${service}:${normBbox}`;
  for (let i = 0; i < str.length; i++) {
    hash = (hash << 5) - hash + str.charCodeAt(i);
    hash |= 0;
  }
  return `"${Math.abs(hash).toString(16)}"`;
}

function getFromTileCache(key) {
  const entry = TILE_CACHE.get(key);
  if (!entry) return null;
  // Promote to MRU position
  TILE_CACHE.delete(key);
  TILE_CACHE.set(key, entry);
  return entry;
}

function putInTileCache(key, entry) {
  if (TILE_CACHE.has(key)) {
    TILE_CACHE.delete(key);
  } else if (TILE_CACHE.size >= MAX_CACHED_TILES) {
    const oldest = TILE_CACHE.keys().next().value;
    if (oldest) TILE_CACHE.delete(oldest);
  }
  TILE_CACHE.set(key, entry);
}

const LONG_CACHE_CONTROL = 'public, max-age=604800, s-maxage=2592000, stale-while-revalidate=86400';
const FALLBACK_CACHE_CONTROL = 'no-store';

function buildTileResponse(result, etag, cacheHeader, corsHeaders) {
  if (result.isFallback) {
    return new Response(TRANSPARENT_PNG, {
      status: 200,
      headers: {
        ...corsHeaders,
        'Content-Type': 'image/png',
        'Cache-Control': FALLBACK_CACHE_CONTROL,
        'X-Tile-Cache': 'FALLBACK',
      },
    });
  }

  return new Response(result.buffer, {
    status: 200,
    headers: {
      ...corsHeaders,
      'Content-Type': result.contentType || 'image/png',
      'Cache-Control': LONG_CACHE_CONTROL,
      ETag: etag,
      'X-Tile-Cache': cacheHeader,
    },
  });
}

export default async function handler(req) {
  const corsHeaders = getCorsHeaders(req);

  if (isDisallowedOrigin(req)) {
    return new Response('Origin not allowed', { status: 403, headers: corsHeaders });
  }

  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  const url = new URL(req.url);
  const service = url.searchParams.get('service');
  const rawBbox = url.searchParams.get('bbox');

  if (!service || !rawBbox) {
    return new Response('Missing service or bbox', { status: 400, headers: corsHeaders });
  }

  // Restrict proxy to valid FAO ASIS services to prevent abuse
  if (!['ASI_A', 'DI_A', 'VCI_M'].includes(service)) {
    return new Response('Invalid service', { status: 400, headers: corsHeaders });
  }

  const parsedBbox = parseBbox(rawBbox);
  if (!parsedBbox) {
    return new Response('Invalid bbox parameters', { status: 400, headers: corsHeaders });
  }

  const normBbox = parsedBbox.normalized;
  const cacheKey = `${service}:${normBbox}`;
  const etag = computeEtag(service, normBbox);

  // 0. Fast-path polar / out-of-coverage tiles without contacting FAO
  if (isOutsideAsisCoverage(parsedBbox)) {
    return new Response(TRANSPARENT_PNG, {
      status: 200,
      headers: {
        ...corsHeaders,
        'Content-Type': 'image/png',
        'Cache-Control': LONG_CACHE_CONTROL,
        ETag: etag,
        'X-Tile-Cache': 'HIT-EMPTY',
      },
    });
  }

  // 1. Conditional request check (HTTP 304 Not Modified)
  const clientEtag = req.headers.get('if-none-match');
  if (clientEtag && clientEtag === etag && TILE_CACHE.has(cacheKey)) {
    getFromTileCache(cacheKey);
    return new Response(null, {
      status: 304,
      headers: {
        ...corsHeaders,
        ETag: etag,
        'Cache-Control': LONG_CACHE_CONTROL,
        'X-Tile-Cache': 'HIT-NOT-MODIFIED',
      },
    });
  }

  // 2. In-memory LRU tile cache hit
  const cached = getFromTileCache(cacheKey);
  if (cached) {
    return buildTileResponse(cached, etag, 'HIT', corsHeaders);
  }

  // 3. Deduplicate in-flight fetch
  if (IN_FLIGHT_FETCHES.has(cacheKey)) {
    try {
      const result = await IN_FLIGHT_FETCHES.get(cacheKey);
      return buildTileResponse(result, etag, 'HIT-DEDUP', corsHeaders);
    } catch {
      // Fall through to independent retry
    }
  }

  // 4. Fetch from FAO ASIS ImageServer
  const targetUrl = `https://asis-esri.fao.org/image/rest/services/${service}/ImageServer/exportImage?bbox=${normBbox}&bboxSR=4326&imageSR=3857&size=256,256&format=png32&transparent=true&f=image`;

  const fetchPromise = (async () => {
    try {
      const response = await fetch(targetUrl, {
        headers: {
          'User-Agent': 'WorldMonitor/EdgeTileProxy (+https://worldmonitor.app)',
          Accept: 'image/png,image/*;q=0.8',
        },
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });

      if (!response.ok) {
        throw new Error(`Upstream HTTP ${response.status}`);
      }

      const contentType = response.headers.get('content-type') || 'image/png';
      if (!contentType.includes('image')) {
        throw new Error(`Unexpected content-type: ${contentType}`);
      }

      const arrayBuf = await response.arrayBuffer();
      const buffer = new Uint8Array(arrayBuf);

      const entry = { buffer, contentType, timestamp: Date.now(), isFallback: false };
      putInTileCache(cacheKey, entry);
      return entry;
    } catch {
      // Return transient fallback without poisoning LRU or long CDN/browser caches
      return { buffer: TRANSPARENT_PNG, contentType: 'image/png', timestamp: Date.now(), isFallback: true };
    } finally {
      IN_FLIGHT_FETCHES.delete(cacheKey);
    }
  })();

  IN_FLIGHT_FETCHES.set(cacheKey, fetchPromise);

  try {
    const result = await fetchPromise;
    return buildTileResponse(result, etag, 'MISS', corsHeaders);
  } catch {
    return new Response(TRANSPARENT_PNG, {
      status: 200,
      headers: {
        ...corsHeaders,
        'Content-Type': 'image/png',
        'Cache-Control': FALLBACK_CACHE_CONTROL,
        'X-Tile-Cache': 'FALLBACK',
      },
    });
  }
}
