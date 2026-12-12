/**
 * Shared UCDP GED / Monthly Candidate Incremental Store backed by the
 * Activity Spikes SQLite database (`activity_spikes.db`).
 *
 * Prevents over-fetching across both `server/worldmonitor/conflict/v1/list-ucdp-events.ts`
 * and `scripts/ovh-activity-spikes/ovh-collector.mjs` via:
 *  1. Monthly Candidate (`YY.0.M`) + Annual (`YY.1`) sequential 1-row version discovery
 *     cached for 24 hours in SQLite (`ucdp_sync_state`).
 *  2. Incremental `StartDate` watermarking (only fetches new/revised events since
 *     `latest_event_ms - 7d` instead of re-downloading the full archive).
 *  3. Shared 6-hour poll cooldown + `Retry-After` exponential backoff persisted in SQLite.
 *  4. Deduplication via `PRIMARY KEY (id)` upsert (`ON CONFLICT(id) DO UPDATE`).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..', '..');

export const UCDP_PAGE_SIZE = 1000;
export const UCDP_INITIAL_LOOKBACK_DAYS = 180; // Matches 6-month Activity Spikes horizon
export const UCDP_RETENTION_DAYS = 365;
export const UCDP_OVERLAP_DAYS = 7; // Re-scan 7d before watermark to capture revisions
export const UCDP_POLL_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours (max 4 incremental checks/day)
export const UCDP_VERSION_CACHE_MS = 24 * 60 * 60 * 1000; // 24 hours
export const UCDP_MAX_BACKOFF_MS = 24 * 60 * 60 * 1000;
export const UCDP_MAX_INITIAL_PAGES = 6;
export const UCDP_MAX_INCREMENTAL_PAGES = 3;
export const UCDP_MAX_ANNUAL_BACKFILL_PAGES = 4;
const FETCH_TIMEOUT_MS = 15_000;

const VIOLENCE_TYPE_MAP = {
  1: 'UCDP_VIOLENCE_TYPE_STATE_BASED',
  2: 'UCDP_VIOLENCE_TYPE_NON_STATE',
  3: 'UCDP_VIOLENCE_TYPE_ONE_SIDED',
};

let sqliteModulePromise = null;

async function loadNodeSqlite() {
  if (!sqliteModulePromise) {
    // Dynamic runtime specifier prevents esbuild (target: node18) from failing to bundle node:sqlite
    const modName = 'node:' + 'sqlite';
    sqliteModulePromise = import(modName).catch(() => null);
  }
  return sqliteModulePromise;
}

export function resolveActivitySpikesDbPath(overridePath) {
  if (overridePath) return path.resolve(overridePath);
  if (typeof process !== 'undefined' && process.env?.OVH_DB_PATH) {
    return path.resolve(process.env.OVH_DB_PATH);
  }
  return path.join(PROJECT_ROOT, 'scripts', 'ovh-activity-spikes', 'data', 'activity_spikes.db');
}

/**
 * Ensure the shared UCDP cache/dedup tables exist in `activity_spikes.db`.
 */
export function ensureUcdpTables(db) {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS ucdp_events (
      id TEXT PRIMARY KEY,
      date_start INTEGER NOT NULL,
      date_end INTEGER NOT NULL,
      date_iso TEXT NOT NULL,
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      country TEXT NOT NULL DEFAULT '',
      side_a TEXT NOT NULL DEFAULT '',
      side_b TEXT NOT NULL DEFAULT '',
      deaths_best INTEGER NOT NULL DEFAULT 0,
      deaths_low INTEGER NOT NULL DEFAULT 0,
      deaths_high INTEGER NOT NULL DEFAULT 0,
      violence_type TEXT NOT NULL DEFAULT 'UCDP_VIOLENCE_TYPE_STATE_BASED',
      source_original TEXT NOT NULL DEFAULT '',
      dataset_version TEXT NOT NULL DEFAULT '',
      updated_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_ucdp_events_date_start
      ON ucdp_events(date_start DESC);

    CREATE INDEX IF NOT EXISTS idx_ucdp_events_country_date
      ON ucdp_events(country, date_start DESC);

    CREATE TABLE IF NOT EXISTS ucdp_sync_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      active_version TEXT,
      version_checked_at INTEGER NOT NULL DEFAULT 0,
      last_polled_at INTEGER NOT NULL DEFAULT 0,
      latest_event_ms INTEGER NOT NULL DEFAULT 0,
      annual_backfilled_version TEXT,
      backoff_until INTEGER NOT NULL DEFAULT 0,
      consecutive_errors INTEGER NOT NULL DEFAULT 0
    );

    INSERT OR IGNORE INTO ucdp_sync_state (id) VALUES (1);
  `);
}

let cachedDbHandle = null;
let cachedDbPath = null;

/**
 * Lazily open (and share) the Activity Spikes SQLite database. Returns null if
 * `node:sqlite` is unavailable in the current runtime (e.g. Vercel Edge or Node < 22.5).
 */
export async function openSharedUcdpDatabase(overridePath) {
  const sqlite = await loadNodeSqlite();
  if (!sqlite?.DatabaseSync) return null;

  const targetPath = resolveActivitySpikesDbPath(overridePath);
  if (cachedDbHandle && cachedDbPath === targetPath) {
    return cachedDbHandle;
  }

  try {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    const db = new sqlite.DatabaseSync(targetPath);
    ensureUcdpTables(db);
    cachedDbHandle = db;
    cachedDbPath = targetPath;
    return db;
  } catch {
    return null;
  }
}

export function closeSharedUcdpDatabase() {
  if (cachedDbHandle) {
    try {
      cachedDbHandle.close();
    } catch {}
    cachedDbHandle = null;
    cachedDbPath = null;
  }
}

/**
 * Build ordered UCDP GED version candidates:
 *  - Monthly Candidate releases (`YY.0.M`) walking back 6 months from `nowDate`
 *  - Followed by annual GED releases (`YY.1`, `(YY-1).1`)
 */
export function buildUcdpVersionCandidates(nowDate = new Date()) {
  const candidateVersions = [];
  const cursor = new Date(Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth(), 1));

  // Walk backward 6 months so current-year monthly Candidate datasets are discovered first
  for (let i = 0; i < 6; i++) {
    const yy = cursor.getUTCFullYear() - 2000;
    const m = cursor.getUTCMonth() + 1;
    if (yy >= 20) {
      candidateVersions.push(`${yy}.0.${m}`);
    }
    cursor.setUTCMonth(cursor.getUTCMonth() - 1);
  }

  const currentYY = nowDate.getUTCFullYear() - 2000;
  const annualVersions = Array.from(
    new Set([`${currentYY}.1`, `${currentYY - 1}.1`, '25.1', '24.1'].filter((v) => !v.startsWith('-'))),
  );

  return {
    candidateVersions,
    annualVersions,
    all: [...candidateVersions, ...annualVersions],
  };
}

export function isMonthlyCandidateVersion(version) {
  return /^\d{2}\.0\.\d{1,2}$/.test(String(version || ''));
}

function formatUtcDate(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function parseRetryAfterMs(headerVal) {
  if (!headerVal) return null;
  const secs = Number(headerVal);
  if (Number.isFinite(secs) && secs > 0) {
    return Math.min(UCDP_MAX_BACKOFF_MS, Math.round(secs * 1000));
  }
  const ts = Date.parse(headerVal);
  if (Number.isFinite(ts)) {
    const delta = ts - Date.now();
    if (delta > 0) return Math.min(UCDP_MAX_BACKOFF_MS, delta);
  }
  return null;
}

function mapRawUcdpRow(raw, version, nowMs) {
  const id = String(raw?.id ?? '').trim();
  if (!id) return null;

  const dateStartMs = Date.parse(String(raw?.date_start ?? ''));
  if (!Number.isFinite(dateStartMs) || dateStartMs <= 0) return null;
  const dateEndRaw = Date.parse(String(raw?.date_end ?? ''));
  const dateEndMs = Number.isFinite(dateEndRaw) && dateEndRaw > 0 ? dateEndRaw : dateStartMs;

  const rawType = raw?.type_of_violence;
  const violenceType =
    VIOLENCE_TYPE_MAP[rawType] ||
    (typeof rawType === 'string' && rawType.startsWith('UCDP_VIOLENCE_TYPE_')
      ? rawType
      : 'UCDP_VIOLENCE_TYPE_UNSPECIFIED');

  return {
    id,
    date_start: dateStartMs,
    date_end: dateEndMs,
    date_iso: formatUtcDate(dateStartMs),
    latitude: Number(raw?.latitude) || 0,
    longitude: Number(raw?.longitude) || 0,
    country: String(raw?.country || '').slice(0, 120),
    side_a: String(raw?.side_a || '').slice(0, 200),
    side_b: String(raw?.side_b || '').slice(0, 200),
    deaths_best: Math.max(0, Math.round(Number(raw?.best ?? raw?.deaths_best ?? 0) || 0)),
    deaths_low: Math.max(0, Math.round(Number(raw?.low ?? raw?.deaths_low ?? 0) || 0)),
    deaths_high: Math.max(0, Math.round(Number(raw?.high ?? raw?.deaths_high ?? 0) || 0)),
    violence_type: violenceType,
    source_original: String(raw?.source_original || '').slice(0, 300),
    dataset_version: String(version || ''),
    updated_at: nowMs,
  };
}

function toProtoUcdpEvent(row) {
  return {
    id: String(row.id),
    dateStart: Number(row.date_start),
    dateEnd: Number(row.date_end),
    location: {
      latitude: Number(row.latitude),
      longitude: Number(row.longitude),
    },
    country: String(row.country || ''),
    sideA: String(row.side_a || ''),
    sideB: String(row.side_b || ''),
    deathsBest: Number(row.deaths_best) || 0,
    deathsLow: Number(row.deaths_low) || 0,
    deathsHigh: Number(row.deaths_high) || 0,
    violenceType: String(row.violence_type || 'UCDP_VIOLENCE_TYPE_UNSPECIFIED'),
    sourceOriginal: String(row.source_original || ''),
  };
}

function getSyncState(db) {
  const row = db.prepare('SELECT * FROM ucdp_sync_state WHERE id = 1').get();
  return {
    active_version: row?.active_version || null,
    version_checked_at: Number(row?.version_checked_at || 0),
    last_polled_at: Number(row?.last_polled_at || 0),
    latest_event_ms: Number(row?.latest_event_ms || 0),
    annual_backfilled_version: row?.annual_backfilled_version || null,
    backoff_until: Number(row?.backoff_until || 0),
    consecutive_errors: Number(row?.consecutive_errors || 0),
  };
}

function saveSyncState(db, patch) {
  const cur = getSyncState(db);
  const next = { ...cur, ...patch };
  db.prepare(
    `UPDATE ucdp_sync_state
     SET active_version = ?,
         version_checked_at = ?,
         last_polled_at = ?,
         latest_event_ms = ?,
         annual_backfilled_version = ?,
         backoff_until = ?,
         consecutive_errors = ?
     WHERE id = 1`,
  ).run(
    next.active_version,
    next.version_checked_at,
    next.last_polled_at,
    next.latest_event_ms,
    next.annual_backfilled_version,
    next.backoff_until,
    next.consecutive_errors,
  );
  return next;
}

/**
 * Deduplicating transactional upsert into `ucdp_events`, plus retention pruning.
 */
export function upsertUcdpEvents(db, rows, retentionCutoffMs) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return { upserted: 0 };
  }

  const stmt = db.prepare(`
    INSERT INTO ucdp_events (
      id, date_start, date_end, date_iso, latitude, longitude,
      country, side_a, side_b, deaths_best, deaths_low, deaths_high,
      violence_type, source_original, dataset_version, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      date_start = excluded.date_start,
      date_end = excluded.date_end,
      date_iso = excluded.date_iso,
      latitude = excluded.latitude,
      longitude = excluded.longitude,
      country = excluded.country,
      side_a = excluded.side_a,
      side_b = excluded.side_b,
      deaths_best = excluded.deaths_best,
      deaths_low = excluded.deaths_low,
      deaths_high = excluded.deaths_high,
      violence_type = excluded.violence_type,
      source_original = excluded.source_original,
      dataset_version = excluded.dataset_version,
      updated_at = excluded.updated_at
  `);

  db.exec('BEGIN');
  try {
    for (const r of rows) {
      stmt.run(
        r.id,
        r.date_start,
        r.date_end,
        r.date_iso,
        r.latitude,
        r.longitude,
        r.country,
        r.side_a,
        r.side_b,
        r.deaths_best,
        r.deaths_low,
        r.deaths_high,
        r.violence_type,
        r.source_original,
        r.dataset_version,
        r.updated_at,
      );
    }
    if (Number.isFinite(retentionCutoffMs) && retentionCutoffMs > 0) {
      db.prepare('DELETE FROM ucdp_events WHERE date_start < ?').run(retentionCutoffMs);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return { upserted: rows.length };
}

/**
 * Query deduplicated, cached UCDP events directly from SQLite in Proto shape.
 */
export function queryCachedUcdpEvents(db, options = {}) {
  const country = typeof options.country === 'string' ? options.country.trim() : '';
  const sinceMs = Number.isFinite(options.sinceMs) ? options.sinceMs : 0;
  const limit = Number.isFinite(options.limit) && options.limit > 0 ? Math.min(20000, Math.round(options.limit)) : 12000;

  let rows;
  if (country && sinceMs > 0) {
    rows = db
      .prepare('SELECT * FROM ucdp_events WHERE country = ? AND date_start >= ? ORDER BY date_start DESC LIMIT ?')
      .all(country, sinceMs, limit);
  } else if (country) {
    rows = db
      .prepare('SELECT * FROM ucdp_events WHERE country = ? ORDER BY date_start DESC LIMIT ?')
      .all(country, limit);
  } else if (sinceMs > 0) {
    rows = db
      .prepare('SELECT * FROM ucdp_events WHERE date_start >= ? ORDER BY date_start DESC LIMIT ?')
      .all(sinceMs, limit);
  } else {
    rows = db.prepare('SELECT * FROM ucdp_events ORDER BY date_start DESC LIMIT ?').all(limit);
  }

  return rows.map(toProtoUcdpEvent);
}

async function fetchUcdpApiPage({ version, page, pageSize, startDate, endDate, token, userAgent, fetchImpl }) {
  const params = new URLSearchParams({
    pagesize: String(pageSize),
    page: String(page),
  });
  if (startDate) params.set('StartDate', startDate);
  if (endDate) params.set('EndDate', endDate);

  const url = `https://ucdpapi.pcr.uu.se/api/gedevents/${encodeURIComponent(version)}?${params.toString()}`;
  const headers = {
    Accept: 'application/json',
    'User-Agent': userAgent || 'C4Dashboard-WorldMonitor-UCDP/1.0',
  };
  if (token) {
    headers['x-ucdp-access-token'] = token;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, { method: 'GET', headers, signal: controller.signal });
    if (!res.ok) {
      const err = new Error(`UCDP GED API error (${version}, page ${page}): HTTP ${res.status}`);
      err.status = res.status;
      err.retryAfterHeader = res.headers?.get?.('retry-after') || null;
      throw err;
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function discoverActiveVersion(db, state, { nowMs, token, userAgent, fetchImpl }) {
  if (state.active_version && nowMs - state.version_checked_at < UCDP_VERSION_CACHE_MS) {
    return state.active_version;
  }

  const { all } = buildUcdpVersionCandidates(new Date(nowMs));
  for (const version of all) {
    try {
      // Tiny 1-row probe sequentially from newest monthly Candidate downward
      const probe = await fetchUcdpApiPage({
        version,
        page: 0,
        pageSize: 1,
        token,
        userAgent,
        fetchImpl,
      });
      if (Array.isArray(probe?.Result)) {
        saveSyncState(db, {
          active_version: version,
          version_checked_at: nowMs,
        });
        return version;
      }
    } catch (err) {
      // Stop probing immediately on auth failure or rate limit to avoid wasting quota
      if (err?.status === 401 || err?.status === 403 || err?.status === 429) {
        throw err;
      }
      // 404 / version-not-published: continue to next older candidate
    }
  }

  throw new Error('No valid UCDP GED or Candidate version found');
}

async function fetchBoundedDateRange({ version, startDate, endDate, maxPages, token, userAgent, fetchImpl }) {
  const page0 = await fetchUcdpApiPage({
    version,
    page: 0,
    pageSize: UCDP_PAGE_SIZE,
    startDate,
    endDate,
    token,
    userAgent,
    fetchImpl,
  });

  const rows = Array.isArray(page0?.Result) ? [...page0.Result] : [];
  const totalPages = Math.max(1, Number(page0?.TotalPages ?? page0?.total_pages ?? 1) || 1);
  if (totalPages <= 1 || maxPages <= 1) {
    return { rows, pagesFetched: 1, totalPages };
  }

  // Fetch newest pages first within the StartDate slice, strictly capped by maxPages
  const pagesToFetch = [];
  const newestPage = totalPages - 1;
  for (let offset = 0; offset < maxPages - 1 && newestPage - offset > 0; offset++) {
    pagesToFetch.push(newestPage - offset);
  }

  let pagesFetched = 1;
  for (const page of pagesToFetch) {
    const data = await fetchUcdpApiPage({
      version,
      page,
      pageSize: UCDP_PAGE_SIZE,
      startDate,
      endDate,
      token,
      userAgent,
      fetchImpl,
    });
    pagesFetched++;
    if (Array.isArray(data?.Result)) {
      rows.push(...data.Result);
    }
  }

  return { rows, pagesFetched, totalPages };
}

const inFlightByDb = new WeakMap();

/**
 * Incrementally sync UCDP monthly Candidate / annual GED events into the shared
 * Activity Spikes SQLite database with strict anti-over-fetch guards.
 */
export async function syncUcdpEventsToSqlite(db, options = {}) {
  if (inFlightByDb.has(db)) {
    return inFlightByDb.get(db);
  }

  const run = (async () => {
    ensureUcdpTables(db);

    const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
    const pollIntervalMs = Number.isFinite(options.pollIntervalMs)
      ? Math.max(60_000, options.pollIntervalMs)
      : UCDP_POLL_INTERVAL_MS;
    const lookbackDays = Number.isFinite(options.lookbackDays)
      ? Math.max(30, Math.min(365, options.lookbackDays))
      : UCDP_INITIAL_LOOKBACK_DAYS;
    const force = Boolean(options.force);
    const fetchImpl = options.fetchImpl || fetch;
    const userAgent = options.userAgent || 'C4Dashboard-WorldMonitor-UCDP/1.0';
    const token = (
      options.token ??
      (typeof process !== 'undefined' ? process.env?.UCDP_ACCESS_TOKEN || process.env?.UC_DP_KEY : '') ??
      ''
    ).trim();

    const state = getSyncState(db);
    const cachedCount = Number(db.prepare('SELECT COUNT(*) AS cnt FROM ucdp_events').get()?.cnt || 0);

    // 1. Honor persisted rate-limit / auth backoff window even if force=true
    if (nowMs < state.backoff_until) {
      return {
        status: 'backoff-active',
        fetched: 0,
        upserted: 0,
        pagesFetched: 0,
        version: state.active_version,
        cachedCount,
      };
    }

    // 2. Skip upstream call if polled within cooldown window and cache is warm
    if (!force && cachedCount > 0 && nowMs - state.last_polled_at < pollIntervalMs) {
      return {
        status: 'cache-hit',
        fetched: 0,
        upserted: 0,
        pagesFetched: 0,
        version: state.active_version,
        cachedCount,
      };
    }

    const lookbackStartMs = nowMs - lookbackDays * 24 * 60 * 60 * 1000;
    const retentionCutoffMs = nowMs - UCDP_RETENTION_DAYS * 24 * 60 * 60 * 1000;

    try {
      const version = await discoverActiveVersion(db, state, {
        nowMs,
        token,
        userAgent,
        fetchImpl,
      });

      const isIncremental = cachedCount > 0 && state.latest_event_ms > lookbackStartMs;
      const startMs = isIncremental
        ? Math.max(lookbackStartMs, state.latest_event_ms - UCDP_OVERLAP_DAYS * 24 * 60 * 60 * 1000)
        : lookbackStartMs;
      const startDate = formatUtcDate(startMs);
      const maxPages = isIncremental ? UCDP_MAX_INCREMENTAL_PAGES : UCDP_MAX_INITIAL_PAGES;

      let { rows: rawRows, pagesFetched } = await fetchBoundedDateRange({
        version,
        startDate,
        maxPages,
        token,
        userAgent,
        fetchImpl,
      });

      const mappedRows = [];
      let minFetchedMs = Infinity;
      let maxFetchedMs = state.latest_event_ms;

      for (const raw of rawRows) {
        const mapped = mapRawUcdpRow(raw, version, nowMs);
        if (!mapped) continue;
        if (mapped.date_start < retentionCutoffMs) continue;
        mappedRows.push(mapped);
        if (mapped.date_start < minFetchedMs) minFetchedMs = mapped.date_start;
        if (mapped.date_start > maxFetchedMs) maxFetchedMs = mapped.date_start;
      }

      // 3. One-time prior-year annual backfill if monthly Candidate only covers part of the 6-month window
      let annualBackfilledVersion = state.annual_backfilled_version;
      const needsAnnualBackfill =
        !isIncremental &&
        isMonthlyCandidateVersion(version) &&
        !annualBackfilledVersion &&
        (!Number.isFinite(minFetchedMs) || minFetchedMs > lookbackStartMs + 35 * 24 * 60 * 60 * 1000);

      if (needsAnnualBackfill) {
        const { annualVersions } = buildUcdpVersionCandidates(new Date(nowMs));
        const endOfPrevYear = `${new Date(nowMs).getUTCFullYear() - 1}-12-31`;
        if (startDate <= endOfPrevYear) {
          for (const annualVer of annualVersions) {
            try {
              const annualRes = await fetchBoundedDateRange({
                version: annualVer,
                startDate,
                endDate: endOfPrevYear,
                maxPages: UCDP_MAX_ANNUAL_BACKFILL_PAGES,
                token,
                userAgent,
                fetchImpl,
              });
              pagesFetched += annualRes.pagesFetched;
              for (const raw of annualRes.rows) {
                const mapped = mapRawUcdpRow(raw, annualVer, nowMs);
                if (!mapped || mapped.date_start < retentionCutoffMs) continue;
                mappedRows.push(mapped);
                if (mapped.date_start > maxFetchedMs) maxFetchedMs = mapped.date_start;
              }
              annualBackfilledVersion = annualVer;
              break;
            } catch (err) {
              if (err?.status === 401 || err?.status === 403 || err?.status === 429) break;
            }
          }
        }
      }

      const { upserted } = upsertUcdpEvents(db, mappedRows, retentionCutoffMs);
      const finalCount = Number(db.prepare('SELECT COUNT(*) AS cnt FROM ucdp_events').get()?.cnt || 0);

      saveSyncState(db, {
        active_version: version,
        last_polled_at: nowMs,
        latest_event_ms: maxFetchedMs,
        annual_backfilled_version: annualBackfilledVersion,
        backoff_until: 0,
        consecutive_errors: 0,
      });

      return {
        status: isIncremental ? 'incremental-sync' : 'initial-sync',
        fetched: rawRows.length,
        upserted,
        pagesFetched,
        version,
        startDate,
        cachedCount: finalCount,
      };
    } catch (err) {
      const nextErrors = state.consecutive_errors + 1;
      const retryAfterMs = parseRetryAfterMs(err?.retryAfterHeader);
      const expBackoff = Math.min(
        UCDP_MAX_BACKOFF_MS,
        15 * 60 * 1000 * Math.pow(2, Math.min(6, nextErrors - 1)),
      );
      const backoffMs = err?.status === 401 || err?.status === 403
        ? Math.max(60 * 60 * 1000, expBackoff) // Avoid hammering UCDP if token missing/invalid
        : retryAfterMs || expBackoff;

      saveSyncState(db, {
        last_polled_at: nowMs,
        backoff_until: nowMs + backoffMs,
        consecutive_errors: nextErrors,
      });

      return {
        status: `error-backoff${err?.status ? `-http-${err.status}` : ''}`,
        error: err instanceof Error ? err.message : String(err),
        fetched: 0,
        upserted: 0,
        pagesFetched: 0,
        version: state.active_version,
        cachedCount,
      };
    }
  })().finally(() => {
    inFlightByDb.delete(db);
  });

  inFlightByDb.set(db, run);
  return run;
}
