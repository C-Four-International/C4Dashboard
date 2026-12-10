export interface EamShadedBand {
  startTs: number;
  endTs: number;
  count: number;
  e6bCount: number;
  prefixes: string[];
  groups: number[];
  intensity: number; // 0..1 normalized intensity
}

export interface EamExcludedDate {
  date: string;
  reasons: string[];
  count: number;
}

export interface EamActivityStats {
  windowBroadcasts: number;
  windowExcludedBroadcasts: number;
  windowExcludedDays: number;
  activeBands: number;
  maxBandCount: number;
  totalDatasetRaw?: number;
  totalDatasetFilteredOut?: number;
  latestBroadcastIso: string | null;
}

export interface EamActivityResponse {
  source: string;
  filter: string;
  windowDays: number;
  bucketHours: number;
  stats: EamActivityStats;
  excludedDates: EamExcludedDate[];
  bands: EamShadedBand[];
  rateLimit?: {
    checkedAt?: string | null;
    nextPollAfter?: string | null;
    cacheStatus?: string;
    stale?: boolean;
  };
}

const STORAGE_KEY = 'wm:eam-activity:v1';
const CLIENT_CACHE_TTL_MS = 60 * 60 * 1000; // 60 minutes — matches server rate-limit cadence
const FETCH_TIMEOUT_MS = 8_000;

interface CachedEntry {
  cachedAt: number;
  data: EamActivityResponse;
}

let memoryCache: CachedEntry | null = null;
let inFlightRequest: Promise<EamActivityResponse | null> | null = null;

function readLocalCache(): CachedEntry | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedEntry;
    if (
      parsed &&
      typeof parsed.cachedAt === 'number' &&
      parsed.data &&
      Array.isArray(parsed.data.bands)
    ) {
      return parsed;
    }
  } catch {
    // Ignore storage errors (private mode / quota)
  }
  return null;
}

function writeLocalCache(entry: CachedEntry): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entry));
  } catch {
    // Ignore quota errors
  }
}

async function fetchJsonWithTimeout(url: string): Promise<EamActivityResponse | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Partial<EamActivityResponse>;
    if (!data || !Array.isArray(data.bands)) return null;
    return data as EamActivityResponse;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Fetch filtered NEETINTEL EAM shaded bands with strict 60-minute client-side caching
 * and single-flight deduplication so browser clients never spam the API or upstream GitHub.
 */
export async function fetchEamActivityBands(options?: {
  days?: number;
  allowStale?: boolean;
}): Promise<EamActivityResponse | null> {
  const days = options?.days ?? 180;
  const now = Date.now();

  if (memoryCache && now - memoryCache.cachedAt < CLIENT_CACHE_TTL_MS && memoryCache.data.windowDays === days) {
    return memoryCache.data;
  }

  const stored = readLocalCache();
  if (stored && now - stored.cachedAt < CLIENT_CACHE_TTL_MS && stored.data.windowDays === days) {
    memoryCache = stored;
    return stored.data;
  }

  if (inFlightRequest) {
    return inFlightRequest;
  }

  inFlightRequest = (async () => {
    const candidates: string[] = [`/api/eam-activity?days=${encodeURIComponent(String(days))}`];

    const ovhGraphUrl = (import.meta.env.VITE_OVH_SPIKES_GRAPH_URL as string | undefined)?.trim();
    if (ovhGraphUrl) {
      candidates.push(`${ovhGraphUrl.replace(/\/$/, '')}/eam-activity.json`);
    }
    candidates.push('/data/eam-activity.json');

    for (const url of candidates) {
      const result = await fetchJsonWithTimeout(url);
      if (result && result.bands.length > 0) {
        const entry: CachedEntry = { cachedAt: Date.now(), data: result };
        memoryCache = entry;
        writeLocalCache(entry);
        return result;
      }
    }

    // Serve stale cache if upstream is temporarily unavailable
    if (options?.allowStale !== false) {
      if (memoryCache) return memoryCache.data;
      if (stored) {
        memoryCache = stored;
        return stored.data;
      }
    }
    return null;
  })().finally(() => {
    inFlightRequest = null;
  });

  return inFlightRequest;
}
