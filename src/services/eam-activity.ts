export interface EamShadedBand {
  startTs: number;
  endTs: number;
  count: number;
  e6bCount: number;
  prefixes: string[];
  groups: number[];
  intensity: number; // 0..1 normalized intensity
}

export interface EamHeatmapCluster {
  startTs: number;
  endTs: number;
  clusterHours: number;
  count: number;
  e6bCount: number;
  ratePerDay: number;
  prefixes: string[];
  density: number; // 0..1 smoothed thermal density for heatmap color/opacity
  tier: 'low' | 'moderate' | 'elevated' | 'peak';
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

const HOUR_MS = 60 * 60 * 1000;

/**
 * Choose a zoom-appropriate cluster width (in hours) based on the visible timeline span
 * so the EAM heatmap stays readable as cohesive density clusters at every zoom level.
 */
export function selectEamClusterHours(visibleSpanMs: number): number {
  const visibleDays = visibleSpanMs / (24 * HOUR_MS);
  if (visibleDays > 90) return 72; // 3-day density clusters at 6-month overview
  if (visibleDays > 45) return 48; // 2-day clusters
  if (visibleDays > 18) return 24; // 1-day clusters
  if (visibleDays > 7) return 12; // 12-hour clusters
  return 6; // Raw 6-hour granularity when zoomed in <= 7 days
}

/**
 * Cluster raw 6-hour EAM bands into contiguous heatmap bins sized to the current zoom window,
 * computing normalized thermal density (0..1) and severity tiers across the full dataset.
 */
export function clusterEamBandsForHeatmap(
  bands: readonly EamShadedBand[],
  visStartMs: number,
  visEndMs: number,
): EamHeatmapCluster[] {
  if (!bands.length || !Number.isFinite(visStartMs) || !Number.isFinite(visEndMs) || visEndMs <= visStartMs) {
    return [];
  }

  const clusterHours = selectEamClusterHours(visEndMs - visStartMs);
  const clusterMs = clusterHours * HOUR_MS;
  const daysPerCluster = clusterHours / 24;

  // Aggregate across all bands first so density scaling stays consistent while panning/zooming
  const allBins = new Map<
    number,
    {
      startTs: number;
      endTs: number;
      count: number;
      e6bCount: number;
      prefixCounts: Map<string, number>;
    }
  >();

  for (const b of bands) {
    const binStart = Math.floor(b.startTs / clusterMs) * clusterMs;
    let bin = allBins.get(binStart);
    if (!bin) {
      bin = {
        startTs: binStart,
        endTs: binStart + clusterMs,
        count: 0,
        e6bCount: 0,
        prefixCounts: new Map(),
      };
      allBins.set(binStart, bin);
    }
    bin.count += b.count;
    bin.e6bCount += b.e6bCount;
    for (const p of b.prefixes) {
      bin.prefixCounts.set(p, (bin.prefixCounts.get(p) ?? 0) + 1);
    }
  }

  const sortedAll = Array.from(allBins.values()).sort((a, b) => a.startTs - b.startTs);
  if (sortedAll.length === 0) return [];

  // Reference peak at 95th percentile (with floor) so extreme outliers don't flatten normal surges
  const sortedCounts = sortedAll.map((b) => b.count).sort((a, b) => a - b);
  const p95Idx = Math.min(sortedCounts.length - 1, Math.floor(sortedCounts.length * 0.95));
  const refMax = Math.max(4, sortedCounts[p95Idx] ?? sortedCounts[sortedCounts.length - 1] ?? 1);

  // Light adjacent-bin smoothing (0.18 / 0.64 / 0.18) for visual heat continuity across neighboring clusters
  const binByStart = new Map(sortedAll.map((b) => [b.startTs, b]));

  const visibleClusters: EamHeatmapCluster[] = [];
  for (const bin of sortedAll) {
    if (bin.endTs < visStartMs || bin.startTs > visEndMs) continue;

    const prevCount = binByStart.get(bin.startTs - clusterMs)?.count ?? 0;
    const nextCount = binByStart.get(bin.startTs + clusterMs)?.count ?? 0;
    const smoothedCount = bin.count * 0.68 + (prevCount + nextCount) * 0.16;
    const rawDensity = Math.min(1, smoothedCount / refMax);
    const density = Number(Math.pow(rawDensity, 0.92).toFixed(3));

    const tier: EamHeatmapCluster['tier'] =
      density >= 0.8 ? 'peak' : density >= 0.55 ? 'elevated' : density >= 0.28 ? 'moderate' : 'low';

    const topPrefixes = Array.from(bin.prefixCounts.entries())
      .sort((a, c) => c[1] - a[1])
      .slice(0, 4)
      .map(([prefix]) => prefix);

    visibleClusters.push({
      startTs: bin.startTs,
      endTs: bin.endTs,
      clusterHours,
      count: bin.count,
      e6bCount: bin.e6bCount,
      ratePerDay: Number((bin.count / daysPerCluster).toFixed(1)),
      prefixes: topPrefixes,
      density,
      tier,
    });
  }

  return visibleClusters;
}

