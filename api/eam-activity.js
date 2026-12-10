import { getCorsHeaders, isDisallowedOrigin } from './_cors.js';
import {
  DEFAULT_LOOKBACK_DAYS,
  DEFAULT_NEETINTEL_SOURCE_URL,
  DEFAULT_POLL_INTERVAL_MS,
  createRateLimitedNeetintelFetcher,
} from './_neetintel-eam.js';

export const config = { runtime: 'edge' };

let sharedFetcher = null;

function getSharedFetcher() {
  if (!sharedFetcher) {
    const env = typeof process !== 'undefined' ? process.env : {};
    sharedFetcher = createRateLimitedNeetintelFetcher({
      sourceUrl: env.NEETINTEL_EAM_SOURCE_URL || DEFAULT_NEETINTEL_SOURCE_URL,
      pollIntervalMs: Number(env.NEETINTEL_EAM_CACHE_TTL_MS || DEFAULT_POLL_INTERVAL_MS),
      githubToken: env.GITHUB_TOKEN || '',
    });
  }
  return sharedFetcher;
}

export function resetEamActivityFetcherForTests(customFetcher = null) {
  sharedFetcher = customFetcher;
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

  const url = new URL(req.url, 'http://localhost');
  const rawDays = Number(url.searchParams.get('days') || DEFAULT_LOOKBACK_DAYS);
  const days = Number.isFinite(rawDays) ? Math.max(7, Math.min(365, Math.round(rawDays))) : DEFAULT_LOOKBACK_DAYS;

  try {
    const fetcher = getSharedFetcher();
    const payload = await fetcher.getBands({ days });

    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=1800, s-maxage=3600, stale-while-revalidate=86400',
        ...corsHeaders,
      },
    });
  } catch (err) {
    return new Response(
      JSON.stringify({
        error: 'Failed to load NEETINTEL EAM activity',
        message: err instanceof Error ? err.message : 'Unknown error',
        bands: [],
      }),
      {
        status: 502,
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
          ...corsHeaders,
        },
      },
    );
  }
}
