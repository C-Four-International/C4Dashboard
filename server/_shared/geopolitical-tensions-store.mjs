/**
 * Non-Fatal Geopolitical & Military Tension Altercations Store
 *
 * Sourced from Wikipedia Portal:Current_events (MediaWiki API, curated daily
 * "Armed conflicts and attacks" & "International relations" entries), filtered
 * strictly to belligerents associated with NATO/US, Iran/Israel, Ukraine/Russia,
 * Taiwan/China, and North Korea across the 4 Activity Spikes conflict theaters,
 * excluding fatal casualty events (which are tracked separately by UCDP).
 *
 * Deduplicates and caches into the shared Activity Spikes SQLite database
 * (`activity_spikes.db`):
 *  - Past calendar months are fetched ONCE and marked `completed = 1` (never re-polled)
 *  - Current month is polled at most once every 6 hours (max 4 requests/day)
 *  - Honors Retry-After / exponential backoff on HTTP 429/5xx
 */

import fs from 'node:fs';
import path from 'node:path';
import { resolveActivitySpikesDbPath } from './ucdp-sqlite-store.mjs';

export const TENSION_POLL_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours for current month
export const TENSION_RETENTION_DAYS = 365;
export const TENSION_MAX_BACKOFF_MS = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 12_000;

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/**
 * Matches belligerents associated with NATO/US, Iran/Israel, Ukraine/Russia,
 * Taiwan/China, and North Korea.
 */
export const TRACKED_BELLIGERENT_PATTERNS = [
  /\b(?:nato|us\s+centcom|centcom|us\s+5th\s+fleet|usaf|u\.?s\.?\s+(?:air\s+force|navy|military|forces|armed\s+forces|army|marines|carrier|destroyer|warship|strike)|united\s+states(?:\s+of\s+america)?|pentagon|coalition\s+forces|operation\s+prosperity\s+guardian|raf|royal\s+navy|ukmto)\b/i,
  /\b(?:albania|belgium|bulgaria|canada|canadian|croatia|czechia|czech\s+republic|denmark|danish|estonia|estonian|finland|finnish|france|french|germany|german|greece|greek|hungary|iceland|italy|italian|latvia|latvian|lithuania|lithuanian|luxembourg|montenegro|netherlands|dutch|north\s+macedonia|norway|norwegian|poland|polish|portugal|romania|romanian|slovakia|slovenia|spain|spanish|sweden|swedish|turkey|turkiye|türkiye|turkish|united\s+kingdom|britain|british)\b/i,
  /\b(?:iran|iranian|irgc|quds\s+force|islamic\s+revolutionary\s+guard|hezbollah|houthi|ansarallah|islamic\s+resistance\s+in\s+iraq|kata['’]?ib\s+hezbollah|israel|israeli|idf)\b/i,
  /\b(?:ukraine|ukrainian|armed\s+forces\s+of\s+ukraine|russia|russian|kremlin|wagner\s+group)\b/i,
  /\b(?:taiwan|taiwanese|republic\s+of\s+china|china|chinese|people['’]?s\s+liberation\s+army|pla\b|plan\b|plaaf|china\s+coast\s+guard)\b/i,
  /\b(?:north\s+korea|north\s+korean|dprk|korean\s+people['’]?s\s+army|kpa)\b/i,
];

/**
 * Operational events that genuinely warrant spikes in AWACS/Tanker/ISR patrols,
 * GNSS jamming/blackouts, or HFGCS EAM broadcasts.
 */
export const SIGNAL_WARRANT_OPERATION_PATTERN =
  /\b(?:airstrike[s]?|air\s+raid[s]?|fighter\s+jet[s]?|f-16|f-35|f-15|su-\d+|tu-\d+|b-52|b-1b?|b-2|scramble[ds]?|airspace\s+(?:incursion|violation|breach)|crossed?\s+from\s+.*airspace|adiz|median\s+line|strategic\s+bomber[s]?|bomber\s+patrol|awacs|air\s+defense[s]?|air\s+defence[s]?|ballistic\s+missile[s]?|cruise\s+missile[s]?|hypersonic|icbm|slbm|surface-to-air\s+missile[s]?|anti-ship\s+missile[s]?|missile\s+(?:launch(?:es|ed)?|strike[s]?|attack[s]?|barrage|volley|test[s]?|fired|intercept(?:s|ed|ion)?)|intercept(?:s|ed)?\s+(?:a\s+|an\s+|several\s+|multiple\s+)?(?:houthi|iranian|russian|ukrainian|north\s+korean|ballistic|cruise|anti-ship)?\s*(?:missile[s]?|drone[s]?|uav[s]?|aircraft|jet[s]?|bomber[s]?)|drone\s+(?:strike[s]?|attack[s]?|swarm|barrage|shot\s+down|downed)|kamikaze\s+drone|mq-9|reaper\s+drone|shot\s+down|shoot[s]?\s+down|downed\s+(?:a|an|another)|naval\s+mine[s]?|warship[s]?|destroyer[s]?|frigate[s]?|aircraft\s+carrier|carrier\s+strike|nuclear\s+(?:weapon[s]?|alert|readiness|posture|drill[s]?|exercise[s]?|bomber[s]?|submarine[s]?|test[s]?|facility|site)|submarine\s+(?:launch|patrol|deploy)|early-warning\s+radar|radar\s+(?:site|station|destroyed|struck|jamming)|gps\s+jamming|gnss\s+(?:jamming|spoofing|interference|blackout)|electronic\s+warfare|crimean\s+bridge|kerch\s+bridge|oil\s+tanker\s+(?:has\s+sunk|sunk|sank|caught\s+on\s+fire|hit|struck|damaged|seized|attacked)|supertanker|tankers?\s+(?:have\s+hit|hit|struck|seized|attacked)|water\s+cannon|ramm(?:ed|ing)|warning\s+shot[s]?|naval\s+(?:clash|standoff|blockade|engagement|drill|exercise)|airbase|airfield|munition[s]?\s+depot|ammunition\s+depot|weapons\s+facilit(?:y|ies)|underground\s+facilit(?:y|ies)|strikes?\s+(?:on|against|in)\s+(?:qeshm|tehran|isfahan|natanz|iranian|hezbollah|houthi|russian|ukrainian|crimea|hormuz|bahrain|military|radar|telecom|energy|oil|gas\s+field)|launched\s+(?:a\s+)?(?:series\s+of\s+)?(?:air)?strike[s]?|conducts?\s+(?:a\s+)?(?:series\s+of\s+)?(?:air)?strike[s]?|military\s+(?:drill[s]?|exercise[s]?|offensive|buildup)|live[- ]fire\s+(?:drill|exercise))\b/i;

/**
 * Purely diplomatic, legal, rhetorical, or administrative headlines that do NOT
 * trigger AWACS/ISR orbits, GNSS jamming, or HFGCS EAM spikes.
 */
export const NON_OPERATIONAL_CHATTER_PATTERN =
  /\b(?:summons\s+(?:the\s+)?.*ambassador|un\s+investigation|united\s+nations\s+investigation|war\s+crimes|peace\s+(?:talks|negotiations)|memorandum\s+of\s+understanding|\bmou\b|reaffirms\s+that|sanction(?:s|ed)?\s+(?:eight|several|\d+|companies|officials|individuals)|designates?\s+.*as\s+(?:a\s+)?terrorist\s+organization|trilateral\s+meeting|bilateral\s+meeting|secretary-general|health\s+ministry\s+spokesperson|reports?\s+no\s+u\.?s\.?\s+military|president\s+.*says\s+that\s+the\s+ceasefire|announces\s+the\s+closure\s+of\s+.*border\s+crossings|condemns\s+the|urges\s+restraint|travel\s+warning|diplomatic\s+ties|expels?\s+.*diplomat|parliament\s+(?:votes|approves|passes)|court\s+rules|arrested\s+for|indicted|prosecutor|crashes\s+near|arms\s+(?:export\s+)?deal|sign(?:s|ed)?\s+a\s+.*(?:deal|contract|agreement)|defense\s+contract)\b/i;

const FATAL_EVENT_PATTERN =
  /\b(?:kill(?:s|ed|ing)?|dead|deaths?|fatalit(?:y|ies)|slain|assassinated|dies|died|casualties|massacre|beheaded|executed)\b/i;

const DOMESTIC_NOISE_PATTERN =
  /\b(?:awami\s+league|east\s+london|football|soccer|olympic|box\s+office|film\s+festival|concert|protest(?:ers)?\s+in\s+(?:london|paris|berlin|new\s+york|washington)|local\s+election|mayor|municipal|sudan(?:ese)?|darfur|rapid\s+support\s+forces|rsf\b|refugee\s+camp|stadium|mosque|hospital|school)\b/i;

const LANDMARK_COORDS = [
  { re: /\bstrait\s+of\s+hormuz|qeshm\b/i, theaterId: 'iran-centcom', country: 'Iran / Hormuz', lat: 26.56, lon: 56.25 },
  { re: /\bbahrain|kuwait(?:i)?|qatar|persian\s+gulf|arabian\s+sea|saudi\s+arabia|riyadh\b/i, theaterId: 'iran-centcom', country: 'Persian Gulf', lat: 26.22, lon: 50.58 },
  { re: /\bred\s+sea|bab\s+el-mandeb|houthi|yemen|hodeidah|aden\b/i, theaterId: 'iran-centcom', country: 'Yemen / Red Sea', lat: 14.79, lon: 42.95 },
  { re: /\btehran|isfahan|natanz|iran(?:ian)?|irgc|iraq(?:i)?|kurdistan|khor\s+mor\b/i, theaterId: 'iran-centcom', country: 'Iran / Iraq', lat: 33.5, lon: 49.0 },
  { re: /\bgaza|rafah|west\s+bank|israel(?:i)?|idf|jerusalem|tel\s+aviv\b/i, theaterId: 'east-med', country: 'Israel / Gaza', lat: 31.52, lon: 34.45 },
  { re: /\blebanon|beirut|hezbollah|golan|syria(?:n)?|damascus|cyprus|east(?:ern)?\s+mediterranean\b/i, theaterId: 'east-med', country: 'Levant', lat: 33.89, lon: 35.5 },
  { re: /\bcrimea(?:n)?|kerch|sevastopol|black\s+sea|odesa|odessa\b/i, theaterId: 'black-sea', country: 'Crimea / Black Sea', lat: 45.3, lon: 36.5 },
  { re: /\bukraine|ukrainian|kyiv|kharkiv|donetsk|kursk|belgorod|zaporizhzhia\b/i, theaterId: 'black-sea', country: 'Ukraine', lat: 48.5, lon: 35.5 },
  { re: /\bestonia|latvia|lithuania|baltic|kaliningrad|poland|polish|romania|finland|sweden|norway|nato\b/i, theaterId: 'black-sea', country: 'NATO Eastern Flank', lat: 56.5, lon: 24.5 },
  { re: /\brussia(?:n)?|moscow|kremlin\b/i, theaterId: 'black-sea', country: 'Russia', lat: 55.75, lon: 37.62 },
  { re: /\btaiwan|taipei|bashi\s+channel|kinmen\b/i, theaterId: 'taiwan-scs', country: 'Taiwan Strait', lat: 24.0, lon: 119.8 },
  { re: /\bsouth\s+china\s+sea|spratly|scarborough|second\s+thomas|philippine|luzon\b/i, theaterId: 'taiwan-scs', country: 'South China Sea', lat: 14.5, lon: 116.5 },
  { re: /\bnorth\s+korea|dprk|pyongyang|korean\s+peninsula|sea\s+of\s+japan|yellow\s+sea\b/i, theaterId: 'taiwan-scs', country: 'Korean Peninsula', lat: 38.5, lon: 127.0 },
  { re: /\bchina|chinese|pla\b|plaaf|beijing\b/i, theaterId: 'taiwan-scs', country: 'China / Indo-Pacific', lat: 26.0, lon: 121.0 },
];

let sqliteModulePromise = null;
let cachedDbHandle = null;
let cachedDbPath = null;

async function loadNodeSqlite() {
  if (!sqliteModulePromise) {
    const modName = 'node:' + 'sqlite';
    sqliteModulePromise = import(modName).catch(() => null);
  }
  return sqliteModulePromise;
}

export function ensureTensionTables(db) {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS geopolitical_tensions (
      id TEXT PRIMARY KEY,
      ts INTEGER NOT NULL,
      date_iso TEXT NOT NULL,
      theater_id TEXT NOT NULL,
      country TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'tension',
      severity INTEGER NOT NULL DEFAULT 5,
      lat REAL NOT NULL,
      lon REAL NOT NULL,
      source_name TEXT NOT NULL DEFAULT 'Wikipedia Current Events',
      month_key TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_tensions_ts
      ON geopolitical_tensions(ts DESC);

    CREATE INDEX IF NOT EXISTS idx_tensions_theater_ts
      ON geopolitical_tensions(theater_id, ts DESC);

    CREATE TABLE IF NOT EXISTS tension_sync_state (
      month_key TEXT PRIMARY KEY,
      completed INTEGER NOT NULL DEFAULT 0,
      last_polled_at INTEGER NOT NULL DEFAULT 0,
      backoff_until INTEGER NOT NULL DEFAULT 0,
      consecutive_errors INTEGER NOT NULL DEFAULT 0
    );
  `);
}

export async function openSharedTensionsDatabase(overridePath) {
  const sqlite = await loadNodeSqlite();
  if (!sqlite?.DatabaseSync) return null;

  const targetPath = resolveActivitySpikesDbPath(overridePath);
  if (cachedDbHandle && cachedDbPath === targetPath) {
    return cachedDbHandle;
  }

  try {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    const db = new sqlite.DatabaseSync(targetPath);
    ensureTensionTables(db);
    cachedDbHandle = db;
    cachedDbPath = targetPath;
    return db;
  } catch {
    return null;
  }
}

function decodeHtmlEntities(text) {
  return text
    .replace(/&nbsp;|&#160;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCharCode(Number(dec)))
    .replace(/\s+/g, ' ')
    .trim();
}

function hashStableId(dateIso, theaterId, text) {
  let h = 2166136261;
  const key = `${dateIso}|${theaterId}|${text.toLowerCase().slice(0, 96)}`;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `tension-${theaterId}-${dateIso}-${(h >>> 0).toString(36)}`;
}

export function matchesTrackedTensionBelligerents(text) {
  if (!text || typeof text !== 'string') return false;
  // Strip weapon-origin adjectives ("Chinese-made", "Russian-made") so third-party arms don't falsely match
  const cleaned = text.replace(/\b(?:chinese|russian|iranian|israeli|american|u\.s\.|ukrainian|turkish|french|british|german|north\s+korean)-made\b/gi, '');
  return TRACKED_BELLIGERENT_PATTERNS.some((re) => re.test(cleaned));
}

export function classifyTensionLocation(text) {
  const cleaned = text.replace(/\b(?:chinese|russian|iranian|israeli|american|u\.s\.|ukrainian|turkish|french|british|german|north\s+korean)-made\b/gi, '');
  for (const landmark of LANDMARK_COORDS) {
    if (landmark.re.test(cleaned)) {
      return landmark;
    }
  }
  return null;
}

/**
 * Parse a Wikipedia `Portal:Current_events/<Month>_<Year>` HTML payload into
 * non-fatal geopolitical/military tension altercations filtered by tracked
 * belligerents and the 4 conflict theaters.
 */
export function parseWikipediaCurrentEventsTensions(html, monthKey, nowMs = Date.now()) {
  if (typeof html !== 'string' || !html) return [];

  const blocks = html.split(/(?=<span class="bday[^"]*">\d{4}-\d{2}-\d{2}<\/span>)/i).slice(1);
  const events = [];

  for (const block of blocks) {
    const dateMatch = block.match(/class="bday[^"]*">(\d{4}-\d{2}-\d{2})</i);
    if (!dateMatch) continue;
    const dateIso = dateMatch[1];
    const ts = Date.parse(`${dateIso}T12:00:00Z`);
    if (!Number.isFinite(ts)) continue;

    const sectionRe =
      /<p>\s*<b>(Armed conflicts and attacks|International relations)<\/b>\s*<\/p>([\s\S]*?)(?=<p>\s*<b>|<div class="current-events-header"|$)/gi;
    let secMatch;
    while ((secMatch = sectionRe.exec(block)) !== null) {
      const sectionName = secMatch[1];
      const body = secMatch[2];
      const isArmedSection = sectionName.toLowerCase().startsWith('armed');

      // Extract leaf <li> items (no nested <ul>)
      const liRe = /<li>((?:(?!<ul\b)[\s\S])*?)<\/li>/gi;
      let liMatch;
      while ((liMatch = liRe.exec(body)) !== null) {
        const cleanText = decodeHtmlEntities(liMatch[1].replace(/<[^>]+>/g, ' '));
        if (cleanText.length < 32) continue;

        // 1. Exclude fatal events (handled by UCDP), diplomatic chatter, and domestic/non-military items
        if (FATAL_EVENT_PATTERN.test(cleanText)) continue;
        if (DOMESTIC_NOISE_PATTERN.test(cleanText)) continue;
        if (NON_OPERATIONAL_CHATTER_PATTERN.test(cleanText)) continue;

        // 2. Must involve tracked belligerents (NATO/US, Iran/Israel, Ukraine/Russia, Taiwan/China, North Korea)
        if (!matchesTrackedTensionBelligerents(cleanText)) continue;

        // 3. Must describe an operational action that would warrant AWACS, ISR/patrols, GNSS blackouts, or EAM spikes
        if (!SIGNAL_WARRANT_OPERATION_PATTERN.test(cleanText)) continue;

        // 4. Must map to one of the 4 tracked conflict theaters
        const loc = classifyTensionLocation(cleanText);
        if (!loc) continue;

        // Extract trailing citation source e.g. "(Reuters)" or "(AFP via Arab News)"
        let sourceName = 'Wikipedia Current Events';
        let title = cleanText;
        const citeMatch = cleanText.match(/\(([^()]{2,50})\)\s*$/);
        if (citeMatch) {
          sourceName = citeMatch[1].trim();
          title = cleanText.slice(0, citeMatch.index).trim();
        }
        title = title.replace(/\s+([,.;:])/g, '$1').trim();
        if (title.length > 220) {
          title = `${title.slice(0, 217).trimEnd()}…`;
        }

        const isStrategicPeak =
          /\b(?:ballistic|icbm|slbm|nuclear|hypersonic|carrier|early-warning\s+radar|crimean\s+bridge|kerch\s+bridge|supertanker|naval\s+mine|shot\s+down|airspace\s+incursion|adiz|median\s+line|largest\s+ever\s+drone)\b/i.test(
            title,
          );
        const severity = (isStrategicPeak ? 9 : 7) + (isArmedSection ? 1 : 0);

        events.push({
          id: hashStableId(dateIso, loc.theaterId, title),
          ts,
          date_iso: dateIso,
          theater_id: loc.theaterId,
          country: loc.country,
          title,
          category: isArmedSection ? 'non-fatal-altercation' : 'geopolitical-tension',
          severity: Math.min(10, severity),
          lat: loc.lat,
          lon: loc.lon,
          source_name: sourceName,
          month_key: monthKey,
          updated_at: nowMs,
        });
      }
    }
  }

  return events;
}

/**
 * List trailing month descriptors covering `lookbackDays` back from `nowMs`.
 */
export function buildLookbackMonths(nowMs = Date.now(), lookbackDays = 180) {
  const end = new Date(nowMs);
  const start = new Date(nowMs - lookbackDays * 24 * 60 * 60 * 1000);
  const currentKey = `${end.getUTCFullYear()}-${String(end.getUTCMonth() + 1).padStart(2, '0')}`;

  const months = [];
  const cursor = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1));
  const endLimit = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), 1));

  while (cursor <= endLimit) {
    const year = cursor.getUTCFullYear();
    const monthNum = cursor.getUTCMonth() + 1;
    const key = `${year}-${String(monthNum).padStart(2, '0')}`;
    const pageTitle = `Portal:Current_events/${MONTH_NAMES[monthNum - 1]}_${year}`;
    months.push({
      key,
      pageTitle,
      isCurrentMonth: key === currentKey,
    });
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }

  return months;
}

function upsertTensionRows(db, rows, retentionCutoffMs) {
  if (!Array.isArray(rows) || rows.length === 0) return 0;

  const stmt = db.prepare(`
    INSERT INTO geopolitical_tensions (
      id, ts, date_iso, theater_id, country, title, category,
      severity, lat, lon, source_name, month_key, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      ts = excluded.ts,
      date_iso = excluded.date_iso,
      theater_id = excluded.theater_id,
      country = excluded.country,
      title = excluded.title,
      category = excluded.category,
      severity = excluded.severity,
      lat = excluded.lat,
      lon = excluded.lon,
      source_name = excluded.source_name,
      month_key = excluded.month_key,
      updated_at = excluded.updated_at
  `);

  db.exec('BEGIN');
  try {
    for (const r of rows) {
      stmt.run(
        r.id,
        r.ts,
        r.date_iso,
        r.theater_id,
        r.country,
        r.title,
        r.category,
        r.severity,
        r.lat,
        r.lon,
        r.source_name,
        r.month_key,
        r.updated_at,
      );
    }
    if (Number.isFinite(retentionCutoffMs) && retentionCutoffMs > 0) {
      db.prepare('DELETE FROM geopolitical_tensions WHERE ts < ?').run(retentionCutoffMs);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return rows.length;
}

export function queryCachedGeopoliticalTensions(db, options = {}) {
  const sinceMs = Number.isFinite(options.sinceMs) ? options.sinceMs : 0;
  const theaterId = typeof options.theaterId === 'string' ? options.theaterId.trim() : '';
  const limit = Number.isFinite(options.limit) && options.limit > 0 ? Math.min(2000, Math.round(options.limit)) : 500;

  let rows;
  if (theaterId && sinceMs > 0) {
    rows = db
      .prepare('SELECT * FROM geopolitical_tensions WHERE theater_id = ? AND ts >= ? ORDER BY ts DESC LIMIT ?')
      .all(theaterId, sinceMs, limit);
  } else if (sinceMs > 0) {
    rows = db
      .prepare('SELECT * FROM geopolitical_tensions WHERE ts >= ? ORDER BY ts DESC LIMIT ?')
      .all(sinceMs, limit);
  } else {
    rows = db.prepare('SELECT * FROM geopolitical_tensions ORDER BY ts DESC LIMIT ?').all(limit);
  }

  return rows.map((r) => ({
    id: String(r.id),
    ts: Number(r.ts),
    dateIso: String(r.date_iso),
    theaterId: String(r.theater_id),
    country: String(r.country || ''),
    title: String(r.title || ''),
    category: String(r.category || 'geopolitical-tension'),
    severity: Number(r.severity || 5),
    lat: Number(r.lat || 0),
    lon: Number(r.lon || 0),
    sourceName: String(r.source_name || 'Wikipedia Current Events'),
  }));
}

async function fetchMonthHtml(pageTitle, fetchImpl = fetch) {
  const url = `https://en.wikipedia.org/w/api.php?action=parse&page=${encodeURIComponent(pageTitle)}&prop=text&format=json`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      headers: {
        'User-Agent': 'C4Dashboard-WorldMonitor/1.0 (+https://c4dash.org)',
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      const err = new Error(`Wikipedia API HTTP ${res.status} for ${pageTitle}`);
      err.status = res.status;
      err.retryAfterHeader = res.headers?.get?.('retry-after') || null;
      throw err;
    }
    const json = await res.json();
    return json?.parse?.text?.['*'] || '';
  } finally {
    clearTimeout(timer);
  }
}

const inFlightByDb = new WeakMap();

/**
 * Incrementally sync non-fatal geopolitical tensions into `activity_spikes.db`.
 * Past months are fetched once and sealed (`completed = 1`); current month obeys
 * a 6-hour cooldown.
 */
export async function syncGeopoliticalTensionsToSqlite(db, options = {}) {
  if (inFlightByDb.has(db)) {
    return inFlightByDb.get(db);
  }

  const run = (async () => {
    ensureTensionTables(db);
    const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
    const lookbackDays = Number.isFinite(options.lookbackDays) ? Math.max(30, Math.min(365, options.lookbackDays)) : 180;
    const pollIntervalMs = Number.isFinite(options.pollIntervalMs)
      ? Math.max(60_000, options.pollIntervalMs)
      : TENSION_POLL_INTERVAL_MS;
    const fetchImpl = options.fetchImpl || fetch;
    const force = Boolean(options.force);
    const retentionCutoffMs = nowMs - TENSION_RETENTION_DAYS * 24 * 60 * 60 * 1000;

    const months = buildLookbackMonths(nowMs, lookbackDays);
    let monthsFetched = 0;
    let totalUpserted = 0;

    for (const m of months) {
      const state = db
        .prepare('SELECT * FROM tension_sync_state WHERE month_key = ?')
        .get(m.key);

      // Completed past months are immutable — never re-poll!
      if (!m.isCurrentMonth && state?.completed === 1 && !force) {
        continue;
      }

      if (state && nowMs < Number(state.backoff_until || 0)) {
        continue;
      }

      if (m.isCurrentMonth && !force && state && nowMs - Number(state.last_polled_at || 0) < pollIntervalMs) {
        continue;
      }

      try {
        const html = await fetchMonthHtml(m.pageTitle, fetchImpl);
        monthsFetched++;
        const parsed = parseWikipediaCurrentEventsTensions(html, m.key, nowMs);
        totalUpserted += upsertTensionRows(db, parsed, retentionCutoffMs);

        db.prepare(`
          INSERT INTO tension_sync_state (month_key, completed, last_polled_at, backoff_until, consecutive_errors)
          VALUES (?, ?, ?, 0, 0)
          ON CONFLICT(month_key) DO UPDATE SET
            completed = excluded.completed,
            last_polled_at = excluded.last_polled_at,
            backoff_until = 0,
            consecutive_errors = 0
        `).run(m.key, m.isCurrentMonth ? 0 : 1, nowMs);
      } catch (err) {
        const prevErrors = Number(state?.consecutive_errors || 0);
        const nextErrors = prevErrors + 1;
        const retrySecs = Number(err?.retryAfterHeader);
        const backoffMs =
          Number.isFinite(retrySecs) && retrySecs > 0
            ? Math.min(TENSION_MAX_BACKOFF_MS, retrySecs * 1000)
            : Math.min(TENSION_MAX_BACKOFF_MS, 15 * 60 * 1000 * Math.pow(2, Math.min(5, nextErrors - 1)));

        db.prepare(`
          INSERT INTO tension_sync_state (month_key, completed, last_polled_at, backoff_until, consecutive_errors)
          VALUES (?, 0, ?, ?, ?)
          ON CONFLICT(month_key) DO UPDATE SET
            last_polled_at = excluded.last_polled_at,
            backoff_until = excluded.backoff_until,
            consecutive_errors = excluded.consecutive_errors
        `).run(m.key, nowMs, nowMs + backoffMs, nextErrors);

        // On rate limit, stop fetching remaining months in this cycle
        if (err?.status === 429) break;
      }
    }

    const cachedCount = Number(db.prepare('SELECT COUNT(*) AS cnt FROM geopolitical_tensions').get()?.cnt || 0);
    return {
      status: monthsFetched > 0 ? 'synced' : 'cache-hit',
      monthsFetched,
      upserted: totalUpserted,
      cachedCount,
    };
  })().finally(() => {
    inFlightByDb.delete(db);
  });

  inFlightByDb.set(db, run);
  return run;
}

// Lightweight memory fallback for Edge runtimes without node:sqlite
const edgeMonthCache = new Map(); // monthKey -> { completed, fetchedAt, events }

export async function fetchGeopoliticalTensionsEdgeFallback(options = {}) {
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const lookbackDays = Number.isFinite(options.lookbackDays) ? Math.max(30, Math.min(365, options.lookbackDays)) : 180;
  const fetchImpl = options.fetchImpl || fetch;
  const months = buildLookbackMonths(nowMs, lookbackDays);
  const all = [];

  for (const m of months) {
    const cached = edgeMonthCache.get(m.key);
    const fresh =
      cached &&
      ((!m.isCurrentMonth && cached.completed) || nowMs - cached.fetchedAt < TENSION_POLL_INTERVAL_MS);

    if (fresh) {
      all.push(...cached.events);
      continue;
    }

    try {
      const html = await fetchMonthHtml(m.pageTitle, fetchImpl);
      const parsed = parseWikipediaCurrentEventsTensions(html, m.key, nowMs).map((r) => ({
        id: r.id,
        ts: r.ts,
        dateIso: r.date_iso,
        theaterId: r.theater_id,
        country: r.country,
        title: r.title,
        category: r.category,
        severity: r.severity,
        lat: r.lat,
        lon: r.lon,
        sourceName: r.source_name,
      }));
      edgeMonthCache.set(m.key, { completed: !m.isCurrentMonth, fetchedAt: nowMs, events: parsed });
      all.push(...parsed);
    } catch {
      if (cached) all.push(...cached.events);
    }
  }

  const minTs = nowMs - lookbackDays * 24 * 60 * 60 * 1000;
  return all.filter((e) => e.ts >= minTs).sort((a, b) => b.ts - a.ts);
}
