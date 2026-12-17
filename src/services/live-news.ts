import { isDesktopRuntime, getRemoteApiBaseUrl } from '@/services/runtime';

const liveVideoCache = new Map<string, { videoId: string | null; timestamp: number }>();
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes for active streams
const OFFLINE_CACHE_TTL = 15 * 1000; // 15 seconds when offline so newly started streams are discovered quickly

function normalizeHandle(channelHandle: string): string {
  return channelHandle.trim().toLowerCase();
}

export async function fetchLiveVideoId(
  channelHandle: string,
  forceRefresh = false,
  excludeVideoIds?: string[],
): Promise<string | null> {
  const cacheKey = normalizeHandle(channelHandle);
  const excludes = (excludeVideoIds ?? []).filter((id) => /^[A-Za-z0-9_-]{11}$/.test(id));
  const bypassCache = forceRefresh || excludes.length > 0;

  const cached = liveVideoCache.get(cacheKey);
  if (!bypassCache && cached) {
    const ttl = cached.videoId ? CACHE_TTL : OFFLINE_CACHE_TTL;
    if (Date.now() - cached.timestamp < ttl) {
      return cached.videoId;
    }
  }

  try {
    const baseUrl = isDesktopRuntime() ? getRemoteApiBaseUrl() : '';
    const params = new URLSearchParams({ channel: channelHandle });
    if (forceRefresh) {
      params.set('force', 'true');
      params.set('_t', String(Date.now()));
    }
    if (excludes.length > 0) {
      params.set('exclude', excludes.join(','));
    }

    const res = await fetch(`${baseUrl}/api/youtube/live?${params.toString()}`, {
      cache: bypassCache ? 'no-store' : 'default',
    });
    if (!res.ok) throw new Error(`API error (${res.status})`);
    const data = await res.json();
    const videoId: string | null = typeof data.videoId === 'string' && /^[A-Za-z0-9_-]{11}$/.test(data.videoId)
      ? data.videoId
      : null;

    if (videoId || excludes.length === 0) {
      liveVideoCache.set(cacheKey, { videoId, timestamp: Date.now() });
    }
    return videoId;
  } catch (error) {
    console.warn(`[LiveNews] Failed to fetch live ID for ${channelHandle}:`, error);
    return null;
  }
}

export function clearLiveVideoCache(channelHandle?: string): void {
  if (channelHandle) {
    liveVideoCache.delete(normalizeHandle(channelHandle));
  } else {
    liveVideoCache.clear();
  }
}
