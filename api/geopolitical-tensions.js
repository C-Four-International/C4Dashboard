import { getCorsHeaders, isDisallowedOrigin } from './_cors.js';
import {
  fetchGeopoliticalTensionsEdgeFallback,
  openSharedTensionsDatabase,
  queryCachedGeopoliticalTensions,
  syncGeopoliticalTensionsToSqlite,
} from '../server/_shared/geopolitical-tensions-store.mjs';

export const config = { runtime: 'edge' };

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
  const rawDays = Number(url.searchParams.get('days') || 180);
  const days = Number.isFinite(rawDays) ? Math.max(7, Math.min(365, Math.round(rawDays))) : 180;
  const sinceMs = Date.now() - days * 24 * 60 * 60 * 1000;

  try {
    const db = await openSharedTensionsDatabase();
    let events = [];
    let storage = 'edge-memory';

    if (db) {
      await syncGeopoliticalTensionsToSqlite(db, { lookbackDays: days }).catch(() => {});
      events = queryCachedGeopoliticalTensions(db, { sinceMs });
      storage = 'sqlite';
    } else {
      events = await fetchGeopoliticalTensionsEdgeFallback({ lookbackDays: days });
    }

    return new Response(
      JSON.stringify({
        source: 'Wikipedia Current Events (non-fatal geopolitical tensions)',
        filter: 'NATO/US, Iran/Israel, Ukraine/Russia, Taiwan/China, North Korea (non-fatal only)',
        windowDays: days,
        storage,
        count: events.length,
        events,
        generatedAt: new Date().toISOString(),
      }),
      {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'public, max-age=1800, s-maxage=3600, stale-while-revalidate=86400',
          ...corsHeaders,
        },
      },
    );
  } catch (err) {
    return new Response(
      JSON.stringify({
        error: 'Failed to load non-fatal geopolitical tensions',
        message: err instanceof Error ? err.message : 'Unknown error',
        events: [],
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
