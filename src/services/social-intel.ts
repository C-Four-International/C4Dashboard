import { createCircuitBreaker } from '@/utils';

export interface SocialSourcePost {
  id: string;
  platform: 'bluesky' | 'telegram';
  author: string;
  authorName?: string;
  url: string;
  publishedAt: string;
  freshness: string;
  rawText: string;
  cleanedText: string;
  translatedText?: string | null;
  isTranslated?: boolean;
}

export interface TranslationResult {
  originalText: string;
  translatedText: string;
  targetLanguage: string;
  provider: string;
}

/**
 * Client API hook for Google pre-trained translation.
 * Calls /api/translate with fallback to /api/social-intel?action=translate.
 */
export async function translateSnippetWithGoogle(
  text: string,
  target = 'en',
): Promise<string> {
  if (!text || !text.trim()) return '';

  try {
    const res = await fetch(
      `/api/translate?text=${encodeURIComponent(text)}&target=${encodeURIComponent(target)}`,
      {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(10000),
      },
    );

    if (res.ok) {
      const data = (await res.json()) as TranslationResult;
      if (data?.translatedText) {
        return data.translatedText;
      }
    }
  } catch {
    // Try fallback endpoint
    try {
      const fbRes = await fetch(
        `/api/social-intel?action=translate&text=${encodeURIComponent(text)}&target=${encodeURIComponent(target)}`,
        {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(10000),
        },
      );
      if (fbRes.ok) {
        const fbData = (await fbRes.json()) as TranslationResult;
        if (fbData?.translatedText) {
          return fbData.translatedText;
        }
      }
    } catch {
      // Return original text if both fail
    }
  }

  return text;
}

export interface SocialIntelBriefing {
  id: string;
  briefing: string;
  wordCount: number;
  createdAt: string;
  freshness: string;
  sources: SocialSourcePost[];
  platforms: Array<'bluesky' | 'telegram'>;
  corroborationScore: number;
  isMultiSource: boolean;
}

export interface SocialIntelResponse {
  briefings: SocialIntelBriefing[];
  totalPostsScraped: number;
  totalSubstantivePosts: number;
  generatedAt: string;
  cachedUntil: string;
  cacheExpiresInSeconds: number;
  modelUsed: string;
  sourcesMonitored: {
    bluesky: string[];
    telegram: string[];
  };
  warning?: string;
  isStale?: boolean;
}

const STORAGE_CACHE_KEY = 'worldmonitor:social-intel:cache:v1';
export const SOCIAL_INTEL_CACHE_TTL_MS = 3 * 60 * 60 * 1000; // 3 hours
const CACHE_TTL_MS = SOCIAL_INTEL_CACHE_TTL_MS;

const defaultEmptyResponse: SocialIntelResponse = {
  briefings: [],
  totalPostsScraped: 0,
  totalSubstantivePosts: 0,
  generatedAt: new Date().toISOString(),
  cachedUntil: new Date().toISOString(),
  cacheExpiresInSeconds: 0,
  modelUsed: 'none',
  sourcesMonitored: {
    bluesky: [],
    telegram: [],
  },
};

const socialIntelCircuitBreaker = createCircuitBreaker<SocialIntelResponse>({
  name: 'Social Media Intel',
  maxFailures: 3,
  cooldownMs: 60_000,
  cacheTtlMs: CACHE_TTL_MS,
  persistCache: false,
});

/**
 * Determines whether a SocialIntelResponse is stale based on its actual server timestamps
 * (`cachedUntil`, `generatedAt`) or degraded/empty state.
 */
export function isSocialIntelDataStale(
  data: SocialIntelResponse | null | undefined,
  now = Date.now(),
): boolean {
  if (!data || !Array.isArray(data.briefings) || data.briefings.length === 0) {
    return true;
  }
  if (data.isStale || data.warning) {
    return true;
  }

  const cachedUntilMs = data.cachedUntil ? Date.parse(data.cachedUntil) : NaN;
  if (Number.isFinite(cachedUntilMs)) {
    return now >= cachedUntilMs;
  }

  const generatedAtMs = data.generatedAt ? Date.parse(data.generatedAt) : NaN;
  if (Number.isFinite(generatedAtMs)) {
    return now - generatedAtMs >= CACHE_TTL_MS;
  }

  return true;
}

function getStoredCache(allowStale = false): SocialIntelResponse | null {
  try {
    const raw = localStorage.getItem(STORAGE_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { data: SocialIntelResponse; expiresAt: number };
    if (!parsed?.data) return null;
    if (allowStale) {
      return parsed.data;
    }
    const withinExpiry = Boolean(parsed.expiresAt && parsed.expiresAt > Date.now());
    if (withinExpiry && !isSocialIntelDataStale(parsed.data)) {
      return parsed.data;
    }
  } catch {
    // Ignore storage parse errors
  }
  return null;
}

export function getCachedSocialIntelBriefings(allowStale = true): SocialIntelResponse | null {
  return getStoredCache(allowStale);
}

function setStoredCache(data: SocialIntelResponse): void {
  try {
    // Anchor expiry to the server's actual cachedUntil / generatedAt timestamp
    // so stale or near-expiry responses are never extended for another full 3h TTL.
    const now = Date.now();
    const cachedUntilMs = data.cachedUntil ? Date.parse(data.cachedUntil) : NaN;
    const generatedAtMs = data.generatedAt ? Date.parse(data.generatedAt) : NaN;
    let expiresAt = now + CACHE_TTL_MS;
    if (Number.isFinite(cachedUntilMs)) {
      expiresAt = Math.min(expiresAt, cachedUntilMs);
    } else if (Number.isFinite(generatedAtMs)) {
      expiresAt = Math.min(expiresAt, generatedAtMs + CACHE_TTL_MS);
    }

    const payload = {
      data,
      expiresAt,
    };
    localStorage.setItem(STORAGE_CACHE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota errors
  }
}

export async function fetchSocialIntelBriefings(forceRefresh = false): Promise<SocialIntelResponse> {
  if (forceRefresh) {
    socialIntelCircuitBreaker.clearCache();
  } else {
    // Check client storage cache (must be both unexpired and non-stale by server timestamps)
    const cached = getStoredCache(false);
    if (cached && cached.briefings && cached.briefings.length > 0) {
      return cached;
    }
    // Local cache is missing or stale — clear circuit breaker cache so it fetches fresh from server
    socialIntelCircuitBreaker.clearCache();
  }

  return socialIntelCircuitBreaker.execute(async () => {
    const url = `/api/social-intel${forceRefresh ? '?fresh=1' : ''}`;
    try {
      const res = await fetch(url, {
        cache: 'no-cache',
        headers: {
          'Accept': 'application/json',
          ...(forceRefresh ? { 'Cache-Control': 'no-cache' } : {}),
        },
        signal: AbortSignal.timeout(12000),
      });

      if (!res.ok) {
        // Fall back to stale cache on 504 Gateway Timeout or server errors
        const stale = getStoredCache(true);
        if (stale && stale.briefings && stale.briefings.length > 0) {
          console.warn(`[SocialIntel] HTTP ${res.status} received, serving stale cached briefings.`);
          return { ...stale, isStale: true };
        }
        throw new Error(`Social intel service error: HTTP ${res.status}`);
      }

      const data = (await res.json()) as SocialIntelResponse;
      const cacheHeader = (res.headers.get('X-Cache-Status') || '').toUpperCase();
      if (cacheHeader.includes('STALE') || cacheHeader.includes('DEGRADED')) {
        data.isStale = true;
      }

      if (data && Array.isArray(data.briefings) && data.briefings.length > 0 && !data.isStale) {
        setStoredCache(data);
      }
      return data;
    } catch (err) {
      // Fall back to stale cache on network/timeout aborts
      const stale = getStoredCache(true);
      if (stale && stale.briefings && stale.briefings.length > 0) {
        console.warn('[SocialIntel] Fetch failed, serving stale cached briefings:', err);
        return { ...stale, isStale: true };
      }
      throw err;
    }
  }, defaultEmptyResponse);
}

