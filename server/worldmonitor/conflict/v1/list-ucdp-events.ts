// @ts-nocheck
/**
 * RPC: listUcdpEvents -- Port from api/ucdp-events.js
 *
 * Queries the UCDP GED / Monthly Candidate API (`YY.0.M` + `YY.1`) with
 * incremental `StartDate` watermarking, 6-hour cooldown, and shared SQLite
 * deduplication/caching in `activity_spikes.db` (same DB as OVH Activity Spikes).
 * Falls back gracefully to Redis / in-memory cache on Edge runtimes without SQLite.
 */

import type {
  ServerContext,
  ListUcdpEventsRequest,
  ListUcdpEventsResponse,
  UcdpViolenceEvent,
  UcdpViolenceType,
} from '../../../../src/generated/server/worldmonitor/conflict/v1/service_server';
import { cachedFetchJson, setCachedJson } from '../../../_shared/redis';
import { CHROME_UA } from '../../../_shared/constants';
import {
  buildUcdpVersionCandidates,
  openSharedUcdpDatabase,
  queryCachedUcdpEvents,
  syncUcdpEventsToSqlite,
  UCDP_INITIAL_LOOKBACK_DAYS,
  UCDP_MAX_INITIAL_PAGES,
  UCDP_PAGE_SIZE,
} from '../../../_shared/ucdp-sqlite-store.mjs';

const TRAILING_WINDOW_MS = UCDP_INITIAL_LOOKBACK_DAYS * 24 * 60 * 60 * 1000;
const UCDP_ACCESS_TOKEN = (process.env.UCDP_ACCESS_TOKEN || process.env.UC_DP_KEY || '').trim();

const CACHE_KEY = 'ucdp:gedevents:sebuf:v2';
const CACHE_TTL_FULL = 6 * 60 * 60; // 6 hours for complete results
const CACHE_TTL_PARTIAL = 10 * 60; // 10 minutes for partial results

// In-memory fallback cache (used when SQLite is unavailable, e.g. Vercel Edge)
let fallbackCache: { data: UcdpViolenceEvent[] | null; timestamp: number; ttlMs: number } = {
  data: null,
  timestamp: 0,
  ttlMs: CACHE_TTL_FULL * 1000,
};

const VIOLENCE_TYPE_MAP: Record<number, UcdpViolenceType> = {
  1: 'UCDP_VIOLENCE_TYPE_STATE_BASED',
  2: 'UCDP_VIOLENCE_TYPE_NON_STATE',
  3: 'UCDP_VIOLENCE_TYPE_ONE_SIDED',
};

let lastFailureTimestamp = 0;
const NEGATIVE_CACHE_MS = 15 * 60 * 1000; // 15-minute backoff after failure

let discoveredVersion: string | null = null;
let discoveredVersionTimestamp = 0;
const VERSION_CACHE_MS = 24 * 60 * 60 * 1000; // 24 hours

async function fetchGedPage(version: string, page: number, pageSize = UCDP_PAGE_SIZE, startDate?: string): Promise<any> {
  const params = new URLSearchParams({
    pagesize: String(pageSize),
    page: String(page),
  });
  if (startDate) params.set('StartDate', startDate);

  const response = await fetch(
    `https://ucdpapi.pcr.uu.se/api/gedevents/${version}?${params.toString()}`,
    {
      headers: {
        Accept: 'application/json',
        'User-Agent': CHROME_UA,
        ...(UCDP_ACCESS_TOKEN ? { 'x-ucdp-access-token': UCDP_ACCESS_TOKEN } : {}),
      },
      signal: AbortSignal.timeout(15000),
    },
  );
  if (!response.ok) {
    const err: any = new Error(`UCDP GED API error (${version}, page ${page}): ${response.status}`);
    err.status = response.status;
    throw err;
  }
  return response.json();
}

async function discoverGedVersion(): Promise<string> {
  if (discoveredVersion && Date.now() - discoveredVersionTimestamp < VERSION_CACHE_MS) {
    return discoveredVersion;
  }

  const { all } = buildUcdpVersionCandidates(new Date());
  for (const version of all) {
    try {
      const probe = await fetchGedPage(version, 0, 1);
      if (Array.isArray(probe?.Result)) {
        discoveredVersion = version;
        discoveredVersionTimestamp = Date.now();
        return version;
      }
    } catch (err: any) {
      if (err?.status === 401 || err?.status === 403 || err?.status === 429) {
        throw err;
      }
    }
  }

  throw new Error('No valid UCDP GED or Candidate version found');
}

async function fetchUcdpEdgeFallback(req: ListUcdpEventsRequest): Promise<UcdpViolenceEvent[]> {
  if (lastFailureTimestamp && Date.now() - lastFailureTimestamp < NEGATIVE_CACHE_MS) {
    return fallbackCache.data || [];
  }

  try {
    const version = await discoverGedVersion();
    const startDate = new Date(Date.now() - TRAILING_WINDOW_MS).toISOString().slice(0, 10);
    const page0 = await fetchGedPage(version, 0, UCDP_PAGE_SIZE, startDate);
    const totalPages = Math.max(1, Number(page0?.TotalPages ?? page0?.total_pages) || 1);
    const newestPage = totalPages - 1;

    const allEvents: any[] = Array.isArray(page0?.Result) ? [...page0.Result] : [];
    let failedPages = 0;

    for (let offset = 0; offset < UCDP_MAX_INITIAL_PAGES - 1 && newestPage - offset > 0; offset++) {
      const page = newestPage - offset;
      try {
        const rawData = await fetchGedPage(version, page, UCDP_PAGE_SIZE, startDate);
        if (Array.isArray(rawData?.Result)) {
          allEvents.push(...rawData.Result);
        }
      } catch {
        failedPages++;
      }
    }

    // Deduplicate by event ID
    const byId = new Map<string, UcdpViolenceEvent>();
    for (const e of allEvents) {
      const id = String(e?.id || '');
      if (!id) continue;
      const dateStart = Date.parse(e.date_start) || 0;
      if (!dateStart) continue;
      byId.set(id, {
        id,
        dateStart,
        dateEnd: Date.parse(e.date_end) || dateStart,
        location: {
          latitude: Number(e.latitude) || 0,
          longitude: Number(e.longitude) || 0,
        },
        country: e.country || '',
        sideA: (e.side_a || '').substring(0, 200),
        sideB: (e.side_b || '').substring(0, 200),
        deathsBest: Number(e.best) || 0,
        deathsLow: Number(e.low) || 0,
        deathsHigh: Number(e.high) || 0,
        violenceType: VIOLENCE_TYPE_MAP[e.type_of_violence] || 'UCDP_VIOLENCE_TYPE_UNSPECIFIED',
        sourceOriginal: (e.source_original || '').substring(0, 300),
      });
    }

    let mapped = Array.from(byId.values()).sort((a, b) => b.dateStart - a.dateStart);

    const ttl = failedPages > 0 ? CACHE_TTL_PARTIAL : CACHE_TTL_FULL;
    if (mapped.length > 0) {
      await setCachedJson(CACHE_KEY, mapped, ttl).catch(() => {});
      fallbackCache = { data: mapped, timestamp: Date.now(), ttlMs: ttl * 1000 };
    }

    if (req.country) {
      mapped = mapped.filter((e) => e.country === req.country);
    }

    lastFailureTimestamp = 0;
    return mapped;
  } catch {
    lastFailureTimestamp = Date.now();
    return fallbackCache.data || [];
  }
}

export async function listUcdpEvents(
  _ctx: ServerContext,
  req: ListUcdpEventsRequest,
): Promise<ListUcdpEventsResponse> {
  // Primary path (VPS / Node 22.5+): shared Activity Spikes SQLite DB with incremental sync & dedup
  const db = await openSharedUcdpDatabase();
  if (db) {
    await syncUcdpEventsToSqlite(db, {
      token: UCDP_ACCESS_TOKEN,
      userAgent: CHROME_UA,
    }).catch(() => {});

    const events = queryCachedUcdpEvents(db, {
      country: req.country || '',
    });

    if (events.length > 0) {
      return { events, pagination: undefined };
    }
  }

  // Secondary path (Edge / non-SQLite runtimes): in-memory + Redis cache
  if (fallbackCache.data && Date.now() - fallbackCache.timestamp < fallbackCache.ttlMs) {
    let events = fallbackCache.data;
    if (req.country) events = events.filter((e) => e.country === req.country);
    return { events, pagination: undefined };
  }

  const cached = await cachedFetchJson<UcdpViolenceEvent[]>(CACHE_KEY, CACHE_TTL_FULL, async () => {
    const events = await fetchUcdpEdgeFallback({ country: '' });
    return events.length > 0 ? events : null;
  });

  if (cached && Array.isArray(cached) && cached.length > 0) {
    let events = cached;
    if (req.country) events = events.filter((e) => e.country === req.country);
    return { events, pagination: undefined };
  }

  if (fallbackCache.data) {
    let events = fallbackCache.data;
    if (req.country) events = events.filter((e) => e.country === req.country);
    return { events, pagination: undefined };
  }

  return { events: [], pagination: undefined };
}
