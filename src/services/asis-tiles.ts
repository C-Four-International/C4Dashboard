/**
 * UN FAO ASIS Satellite Imagery Tile Service & High-Performance Client Cache
 *
 * Provides optimized tile fetching, multi-tier caching, overview prewarming, and
 * seamless edge-opacity feathering for:
 *   - Drought Intensity (DI_A)
 *   - Vegetation Condition Index (VCI_M)
 *   - Agricultural Stress Index (ASI_A)
 *
 * Multi-tier caching architecture:
 *   1. Hot in-memory LRU ImageBitmap cache (~0ms instant render on pan/revisit)
 *   2. In-flight request deduplication (decoupled from individual tile aborts)
 *   3. Browser CacheStorage API (single opened cache handle; skips fallback responses)
 *
 * Visual edge fade (applied once per tile at decode time, cached in memory):
 *   1. Inward alpha-edge feathering (3.5px Chamfer distance smoothstep) softens FAO's
 *      binary-alpha coastlines/data boundaries with zero tile seams and zero dark halos.
 *   2. Seamless Web Mercator geographic extent fade melts FAO's hard rectangular cutoffs
 *      at +75°N, -56°S, and ±180° smoothly into the basemap across tile boundaries.
 */

export interface AsisTileBbox {
  west: number;
  south: number;
  east: number;
  north: number;
}

const MEMORY_TILE_CACHE = new Map<string, ImageBitmap>();
const MAX_MEMORY_TILES = 1200;
const IN_FLIGHT_FETCHES = new Map<string, Promise<ImageBitmap | null>>();
const PREWARMED_SERVICES = new Set<string>();

const CACHE_NAME = 'worldmonitor-agri-tiles-v1';
const CLIENT_TIMEOUT_MS = 10_000;

// Exact FAO ASIS global raster latitude coverage (-56.0057°S to +75.0045°N)
export const ASIS_COVERAGE_MIN_LAT = -56.01;
export const ASIS_COVERAGE_MAX_LAT = 75.01;

// Outer geographic extent fade bands (in degrees)
const NORTH_FADE_START_LAT = 66.0;
const NORTH_FADE_END_LAT = 75.0;
const SOUTH_FADE_START_LAT = -49.0;
const SOUTH_FADE_END_LAT = -56.0;
const WEST_FADE_END_LON = -180.0;
const WEST_FADE_START_LON = -172.0;
const EAST_FADE_START_LON = 172.0;
const EAST_FADE_END_LON = 180.0;

// Web Mercator z=1 global overview tiles matching DeckGL TileLayer exact bboxes
const MERCATOR_MAX_LAT = 85.0511287798066;
const Z1_OVERVIEW_BBOXES: readonly AsisTileBbox[] = [
  { west: -180, south: 0, east: 0, north: MERCATOR_MAX_LAT },
  { west: 0, south: 0, east: 180, north: MERCATOR_MAX_LAT },
  { west: -180, south: -MERCATOR_MAX_LAT, east: 0, north: 0 },
  { west: 0, south: -MERCATOR_MAX_LAT, east: 180, north: 0 },
];

let browserCachePromise: Promise<Cache | null> | null = null;
let scratchCanvas: OffscreenCanvas | HTMLCanvasElement | null = null;
let scratchCtx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null = null;

function getBrowserCache(): Promise<Cache | null> {
  if (typeof caches === 'undefined') return Promise.resolve(null);
  if (!browserCachePromise) {
    browserCachePromise = caches.open(CACHE_NAME).catch(() => {
      browserCachePromise = null;
      return null;
    });
  }
  return browserCachePromise;
}

export function isAsisBboxOutsideCoverage(bbox: AsisTileBbox): boolean {
  return bbox.north <= ASIS_COVERAGE_MIN_LAT || bbox.south >= ASIS_COVERAGE_MAX_LAT;
}

export function getAsisTileCacheKey(service: string, bbox: AsisTileBbox): string {
  const w = bbox.west.toFixed(4);
  const s = bbox.south.toFixed(4);
  const e = bbox.east.toFixed(4);
  const n = bbox.north.toFixed(4);
  return `${service}:${w},${s},${e},${n}`;
}

export function latToMercatorY(latDeg: number): number {
  const clamped = Math.max(-MERCATOR_MAX_LAT, Math.min(MERCATOR_MAX_LAT, latDeg));
  const rad = (clamped * Math.PI) / 180;
  return Math.log(Math.tan(Math.PI / 4 + rad / 2));
}

export function mercatorYToLat(mercY: number): number {
  return ((2 * Math.atan(Math.exp(mercY)) - Math.PI / 2) * 180) / Math.PI;
}

function cosineRamp(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return 0.5 * (1 - Math.cos(Math.PI * t));
}

/**
 * Pure geographic opacity fade multiplier in [0, 1] for any (lon, lat).
 * Depends solely on coordinates so adjacent tiles compute identical boundary alpha (zero seams).
 */
export function computeGeographicEdgeFade(lon: number, lat: number): number {
  let latFade = 1;
  if (lat > NORTH_FADE_START_LAT) {
    latFade = cosineRamp((NORTH_FADE_END_LAT - lat) / (NORTH_FADE_END_LAT - NORTH_FADE_START_LAT));
  } else if (lat < SOUTH_FADE_START_LAT) {
    latFade = cosineRamp((lat - SOUTH_FADE_END_LAT) / (SOUTH_FADE_START_LAT - SOUTH_FADE_END_LAT));
  }

  if (latFade <= 0) return 0;

  let lonFade = 1;
  if (lon < WEST_FADE_START_LON) {
    lonFade = cosineRamp((lon - WEST_FADE_END_LON) / (WEST_FADE_START_LON - WEST_FADE_END_LON));
  } else if (lon > EAST_FADE_START_LON) {
    lonFade = cosineRamp((EAST_FADE_END_LON - lon) / (EAST_FADE_END_LON - EAST_FADE_START_LON));
  }

  return latFade * lonFade;
}

/**
 * Applies two-stage edge opacity fading in-place to an RGBA pixel buffer:
 *  1. Inward Chamfer alpha-edge feathering (3.4px smoothstep) along opaque/transparent borders.
 *     Out-of-bounds pixels clamp to opaque so interior tile boundaries stay 100% seamless.
 *  2. Geographic outer-extent fade along +75°N, -56°S, and ±180° using exact Web Mercator Y.
 *
 * Returns true if any pixel remains visible (alpha > 0), false if the tile is fully transparent.
 */
export function applyAsisEdgeFadeToRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  bbox: AsisTileBbox,
): boolean {
  const totalPixels = width * height;
  if (totalPixels === 0) return false;

  // Quick scan: skip work on empty/1x1 transparent tiles
  let hasOpaque = false;
  let hasTransparent = false;
  for (let i = 3; i < rgba.length; i += 4) {
    const a = rgba[i] ?? 0;
    if (a > 0) hasOpaque = true;
    else hasTransparent = true;
    if (hasOpaque && hasTransparent) break;
  }
  if (!hasOpaque) return false;

  // Stage 1: Inward Chamfer 3x3 distance transform (10 = 1.0px, 14 = sqrt(2)px, cap 40 = 4.0px)
  const MAX_DIST = 40;
  let dist: Uint8Array | null = null;
  if (hasTransparent && width > 2 && height > 2) {
    dist = new Uint8Array(totalPixels);
    for (let p = 0; p < totalPixels; p++) {
      dist[p] = (rgba[p * 4 + 3] ?? 0) === 0 ? 0 : MAX_DIST;
    }

    // Forward pass (top-left -> bottom-right)
    for (let y = 0; y < height; y++) {
      const row = y * width;
      const prevRow = row - width;
      for (let x = 0; x < width; x++) {
        const idx = row + x;
        let d = dist[idx]!;
        if (d === 0) continue;
        if (x > 0) {
          const left = dist[idx - 1]! + 10;
          if (left < d) d = left;
        }
        if (y > 0) {
          const up = dist[prevRow + x]! + 10;
          if (up < d) d = up;
          if (x > 0) {
            const upLeft = dist[prevRow + x - 1]! + 14;
            if (upLeft < d) d = upLeft;
          }
          if (x + 1 < width) {
            const upRight = dist[prevRow + x + 1]! + 14;
            if (upRight < d) d = upRight;
          }
        }
        dist[idx] = d;
      }
    }

    // Backward pass (bottom-right -> top-left)
    for (let y = height - 1; y >= 0; y--) {
      const row = y * width;
      const nextRow = row + width;
      for (let x = width - 1; x >= 0; x--) {
        const idx = row + x;
        let d = dist[idx]!;
        if (d === 0) continue;
        if (x + 1 < width) {
          const right = dist[idx + 1]! + 10;
          if (right < d) d = right;
        }
        if (y + 1 < height) {
          const down = dist[nextRow + x]! + 10;
          if (down < d) d = down;
          if (x + 1 < width) {
            const downRight = dist[nextRow + x + 1]! + 14;
            if (downRight < d) d = downRight;
          }
          if (x > 0) {
            const downLeft = dist[nextRow + x - 1]! + 14;
            if (downLeft < d) d = downLeft;
          }
        }
        dist[idx] = d;
      }
    }
  }

  // Stage 2: Precompute exact Web Mercator row latitude fade and column longitude fade
  const needsGeoLatFade = bbox.north > NORTH_FADE_START_LAT || bbox.south < SOUTH_FADE_START_LAT;
  const needsGeoLonFade = bbox.west < WEST_FADE_START_LON || bbox.east > EAST_FADE_START_LON;

  const rowLatFade = needsGeoLatFade ? new Float32Array(height) : null;
  if (rowLatFade) {
    const mercNorth = latToMercatorY(bbox.north);
    const mercSouth = latToMercatorY(bbox.south);
    const mercSpan = mercNorth - mercSouth;
    for (let y = 0; y < height; y++) {
      const mercY = mercNorth - ((y + 0.5) / height) * mercSpan;
      const lat = mercatorYToLat(mercY);
      rowLatFade[y] = computeGeographicEdgeFade(0, lat);
    }
  }

  const colLonFade = needsGeoLonFade ? new Float32Array(width) : null;
  if (colLonFade) {
    const lonSpan = bbox.east - bbox.west;
    for (let x = 0; x < width; x++) {
      const lon = bbox.west + ((x + 0.5) / width) * lonSpan;
      colLonFade[x] = computeGeographicEdgeFade(lon, 0);
    }
  }

  // Combine inward feathering + geographic extent fade into the alpha channel
  let anyVisible = false;
  for (let y = 0; y < height; y++) {
    const rFade = rowLatFade ? rowLatFade[y]! : 1;
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const p = row + x;
      const aIdx = p * 4 + 3;
      const origAlpha = rgba[aIdx] ?? 0;
      if (origAlpha === 0) continue;

      let fade = rFade;
      if (colLonFade) fade *= colLonFade[x]!;

      if (dist) {
        const d = dist[p]!;
        if (d < 34) {
          // Smoothstep across 0.4px..3.4px inward from transparent edges
          const t = Math.max(0, Math.min(1, (d - 4) / 30));
          fade *= t * t * (3 - 2 * t);
        }
      }

      const nextAlpha = fade >= 0.999 ? origAlpha : Math.round(origAlpha * fade);
      rgba[aIdx] = nextAlpha;
      if (nextAlpha > 0) anyVisible = true;
    }
  }

  return anyVisible;
}

function getScratchContext(width: number, height: number) {
  if (!scratchCanvas || scratchCanvas.width !== width || scratchCanvas.height !== height) {
    if (typeof OffscreenCanvas !== 'undefined') {
      scratchCanvas = new OffscreenCanvas(width, height);
      scratchCtx = scratchCanvas.getContext('2d', { willReadFrequently: true });
    } else if (typeof document !== 'undefined') {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      scratchCanvas = canvas;
      scratchCtx = canvas.getContext('2d', { willReadFrequently: true });
    }
  }
  return scratchCtx;
}

async function decodeAndFeatherTile(blob: Blob, bbox: AsisTileBbox): Promise<ImageBitmap | null> {
  if (typeof createImageBitmap !== 'function') return null;

  const rawBitmap = await createImageBitmap(blob);

  // Skip 1x1 transparent fallback/empty tiles immediately
  if (rawBitmap.width <= 1 && rawBitmap.height <= 1) {
    rawBitmap.close?.();
    return null;
  }

  const ctx = getScratchContext(rawBitmap.width, rawBitmap.height);
  if (!ctx || !scratchCanvas) {
    return rawBitmap;
  }

  try {
    ctx.clearRect(0, 0, rawBitmap.width, rawBitmap.height);
    ctx.drawImage(rawBitmap, 0, 0);
    const imageData = ctx.getImageData(0, 0, rawBitmap.width, rawBitmap.height);
    const hasVisiblePixels = applyAsisEdgeFadeToRgba(
      imageData.data,
      rawBitmap.width,
      rawBitmap.height,
      bbox,
    );

    rawBitmap.close?.();

    if (!hasVisiblePixels) {
      return null;
    }

    ctx.putImageData(imageData, 0, 0);
    return await createImageBitmap(scratchCanvas);
  } catch {
    return rawBitmap;
  }
}

async function getFromBrowserCache(url: string): Promise<Response | null> {
  try {
    const cache = await getBrowserCache();
    if (!cache) return null;
    const match = await cache.match(url);
    return match || null;
  } catch {
    return null;
  }
}

async function saveToBrowserCache(url: string, response: Response): Promise<void> {
  try {
    const cache = await getBrowserCache();
    if (!cache) return;
    await cache.put(url, response);
  } catch {
    // Ignore cache storage errors (e.g. quota limits or non-secure contexts)
  }
}

function getFromMemoryCache(key: string): ImageBitmap | undefined {
  const hit = MEMORY_TILE_CACHE.get(key);
  if (!hit) return undefined;
  // Promote to MRU position
  MEMORY_TILE_CACHE.delete(key);
  MEMORY_TILE_CACHE.set(key, hit);
  return hit;
}

function putInMemoryCache(key: string, bitmap: ImageBitmap): void {
  if (MEMORY_TILE_CACHE.has(key)) {
    const existing = MEMORY_TILE_CACHE.get(key);
    if (existing && existing !== bitmap) existing.close?.();
    MEMORY_TILE_CACHE.delete(key);
  } else if (MEMORY_TILE_CACHE.size >= MAX_MEMORY_TILES) {
    const oldestKey = MEMORY_TILE_CACHE.keys().next().value;
    if (oldestKey) {
      const oldBitmap = MEMORY_TILE_CACHE.get(oldestKey);
      oldBitmap?.close?.();
      MEMORY_TILE_CACHE.delete(oldestKey);
    }
  }
  MEMORY_TILE_CACHE.set(key, bitmap);
}

function awaitWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T | null> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.resolve(null);
  return new Promise<T | null>((resolve) => {
    const onAbort = () => resolve(null);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(signal.aborted ? null : value);
      },
      () => {
        signal.removeEventListener('abort', onAbort);
        resolve(null);
      },
    );
  });
}

export async function fetchAsisTile(
  service: string,
  bbox: AsisTileBbox,
  signal?: AbortSignal,
): Promise<ImageBitmap | null> {
  // 0. Instant short-circuit for polar tiles outside FAO ASIS latitude coverage
  if (isAsisBboxOutsideCoverage(bbox)) return null;
  if (signal?.aborted) return null;

  const cacheKey = getAsisTileCacheKey(service, bbox);

  // 1. In-memory hot LRU cache hit (~0ms)
  const memHit = getFromMemoryCache(cacheKey);
  if (memHit) return memHit;

  // 2. In-flight request deduplication (decoupled from individual caller aborts)
  const inFlight = IN_FLIGHT_FETCHES.get(cacheKey);
  if (inFlight) return awaitWithAbort(inFlight, signal);

  const fetchPromise = (async (): Promise<ImageBitmap | null> => {
    const bboxStr = `${bbox.west.toFixed(4)},${bbox.south.toFixed(4)},${bbox.east.toFixed(4)},${bbox.north.toFixed(4)}`;
    const url = `/api/asis?service=${service}&bbox=${bboxStr}`;

    try {
      // 3. Try Browser CacheStorage (single cached handle)
      const cachedResp = await getFromBrowserCache(url);
      if (cachedResp && cachedResp.ok && cachedResp.headers.get('X-Tile-Cache') !== 'FALLBACK') {
        const blob = await cachedResp.blob();
        const bitmap = await decodeAndFeatherTile(blob, bbox);
        if (bitmap) {
          putInMemoryCache(cacheKey, bitmap);
        }
        return bitmap;
      }

      // 4. Network fetch via proxy with internal timeout so shared requests never cancel each other
      const fetchOptions: RequestInit = {};
      if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
        fetchOptions.signal = AbortSignal.timeout(CLIENT_TIMEOUT_MS);
      }
      const resp = await fetch(url, fetchOptions);
      if (!resp.ok) return null;

      const contentType = resp.headers.get('content-type') || '';
      if (!contentType.includes('image')) return null;

      const tileCacheStatus = resp.headers.get('X-Tile-Cache') || '';
      const isFallback = tileCacheStatus === 'FALLBACK';

      // Save cloned response in CacheStorage only when it is a genuine tile (not a transient fallback)
      if (!isFallback) {
        try {
          const clone = resp.clone();
          saveToBrowserCache(url, clone).catch(() => {});
        } catch {}
      }

      const blob = await resp.blob();
      const bitmap = await decodeAndFeatherTile(blob, bbox);
      if (bitmap) {
        putInMemoryCache(cacheKey, bitmap);
      }
      return bitmap;
    } catch {
      return null;
    } finally {
      IN_FLIGHT_FETCHES.delete(cacheKey);
    }
  })();

  IN_FLIGHT_FETCHES.set(cacheKey, fetchPromise);
  return awaitWithAbort(fetchPromise, signal);
}

/**
 * Pre-fetches the 4 z=1 global overview tiles in parallel when a user activates an ASIS
 * layer so DeckGL's TileLayer (`refinementStrategy: 'best-available'`) paints the full globe
 * immediately while higher-zoom tiles stream in.
 */
export function prewarmAsisOverviewTiles(service: string): void {
  if (PREWARMED_SERVICES.has(service)) return;
  PREWARMED_SERVICES.add(service);
  for (const bbox of Z1_OVERVIEW_BBOXES) {
    fetchAsisTile(service, bbox).catch(() => {});
  }
}

export function clearAsisTileCache(): void {
  for (const bitmap of MEMORY_TILE_CACHE.values()) {
    bitmap?.close?.();
  }
  MEMORY_TILE_CACHE.clear();
  IN_FLIGHT_FETCHES.clear();
  PREWARMED_SERVICES.clear();
  browserCachePromise = null;
  if (typeof caches !== 'undefined') {
    caches.delete(CACHE_NAME).catch(() => {});
  }
}

