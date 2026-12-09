export type PlatformStatusLevel =
  | 'operational'
  | 'degraded'
  | 'outage'
  | 'maintenance'
  | 'unknown';

export interface PlatformStatusDetails {
  monitorsTotal?: number;
  monitorsUp?: number;
  monitorsDegraded?: number;
  monitorsDown?: number;
  monitorsPaused?: number;
  activeIncidents?: number;
  latestIncident?: string | null;
  badgeHex?: string | null;
}

export interface PlatformStatusResponse {
  status: PlatformStatusLevel;
  label: string;
  color: string;
  statusPageUrl: string;
  source: string;
  checkedAt: string;
  details?: PlatformStatusDetails;
}

export const PLATFORM_STATUS_PAGE_URL = 'https://status.c4dash.org';
const PLATFORM_STATUS_ENDPOINT = '/api/platform-status';
const FETCH_TIMEOUT_MS = 6_000;

const VALID_LEVELS: ReadonlySet<string> = new Set([
  'operational',
  'degraded',
  'outage',
  'maintenance',
  'unknown',
]);

function normalizeStatusLevel(value: unknown): PlatformStatusLevel {
  if (typeof value === 'string' && VALID_LEVELS.has(value)) {
    return value as PlatformStatusLevel;
  }
  return 'unknown';
}

export async function fetchPlatformStatus(): Promise<PlatformStatusResponse> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const res = await fetch(PLATFORM_STATUS_ENDPOINT, {
      method: 'GET',
      cache: 'no-cache',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });

    // On the static fallback VM, /api/* returns HTTP 503 with { fallback: true }
    if (res.status === 503) {
      let isFallback = true;
      try {
        const body = (await res.json()) as { fallback?: boolean };
        if (body && body.fallback === false) isFallback = false;
      } catch {
        // Non-JSON 503 still indicates degraded/fallback state
      }
      return {
        status: 'degraded',
        label: isFallback
          ? 'Fallback dashboard active — view status.c4dash.org'
          : 'Service degraded — view status.c4dash.org',
        color: '#f59e0b',
        statusPageUrl: PLATFORM_STATUS_PAGE_URL,
        source: 'fallback-mode',
        checkedAt: new Date().toISOString(),
      };
    }

    if (!res.ok) {
      return {
        status: 'unknown',
        label: 'Platform status unavailable — view status.c4dash.org',
        color: '#94a3b8',
        statusPageUrl: PLATFORM_STATUS_PAGE_URL,
        source: 'error',
        checkedAt: new Date().toISOString(),
      };
    }

    const data = (await res.json()) as Partial<PlatformStatusResponse>;
    const status = normalizeStatusLevel(data.status);
    return {
      status,
      label: typeof data.label === 'string' && data.label.trim()
        ? data.label
        : 'Platform Status',
      color: typeof data.color === 'string' && data.color.trim()
        ? data.color
        : '#94a3b8',
      statusPageUrl: typeof data.statusPageUrl === 'string' && data.statusPageUrl.trim()
        ? data.statusPageUrl
        : PLATFORM_STATUS_PAGE_URL,
      source: typeof data.source === 'string' ? data.source : 'phare',
      checkedAt: typeof data.checkedAt === 'string' ? data.checkedAt : new Date().toISOString(),
      details: data.details,
    };
  } catch {
    return {
      status: 'unknown',
      label: 'Platform status unavailable — view status.c4dash.org',
      color: '#94a3b8',
      statusPageUrl: PLATFORM_STATUS_PAGE_URL,
      source: 'error',
      checkedAt: new Date().toISOString(),
    };
  } finally {
    clearTimeout(timeout);
  }
}
