/**
 * NEETINTEL HFGCS Emergency Action Message (EAM) Parser & Rate-Limit-Safe Fetcher
 *
 * Pulls timestamped EAM logs from https://github.com/NEETINTEL (via GitHub Raw CDN
 * to avoid the 60 req/hr unauthenticated GitHub REST API rate limit), filters out
 * SKYMASTER, FAKEMASTER/NOTHINGMASTER, and Exercise/Test-tagged broadcasts, and
 * aggregates retained broadcasts into 6-hour UTC shaded bands aligned with the
 * Signal Activity Spikes widget.
 */

export const DEFAULT_NEETINTEL_SOURCE_URL =
  'https://raw.githubusercontent.com/NEETINTEL/neetintel.github.io/main/messages_calendar_2022_2026.html';

export const DEFAULT_LOOKBACK_DAYS = 180;
export const BUCKET_DURATION_MS = 6 * 60 * 60 * 1000; // 6-hour buckets (matches ActivitySpikesPanel)
export const MIN_POLL_INTERVAL_MS = 15 * 60 * 1000; // Hard floor: never poll upstream more than once per 15m
export const DEFAULT_POLL_INTERVAL_MS = 60 * 60 * 1000; // Default: 60 minutes (max 24 conditional reqs/day)
export const MAX_BACKOFF_MS = 4 * 60 * 60 * 1000; // Cap exponential backoff at 4 hours
const FETCH_TIMEOUT_MS = 15_000;

export const EXERCISE_TAG_PATTERN =
  /\b(?:skymaster|fakemaster|nothingmaster|exercise|global\s+(?:thunder|storm|lightning)|prairie\s+vigilance|comm\s*test|test\s+messages?|drill)\b/i;

/**
 * Extract a balanced JSON object literal following a JS variable declaration such as
 * `const calendarData = {...};`.
 */
function extractAssignedJsonObject(html, varName) {
  const declRe = new RegExp(`(?:const|let|var)\\s+${varName}\\s*=\\s*\\{`);
  const match = declRe.exec(html);
  if (!match) return null;

  const startIdx = html.indexOf('{', match.index);
  if (startIdx === -1) return null;

  let depth = 0;
  let inString = false;
  let escapeNext = false;

  for (let i = startIdx; i < html.length; i++) {
    const ch = html[i];
    if (inString) {
      if (escapeNext) {
        escapeNext = false;
      } else if (ch === '\\') {
        escapeNext = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        const jsonSlice = html.slice(startIdx, i + 1);
        try {
          return JSON.parse(jsonSlice);
        } catch {
          return null;
        }
      }
    }
  }

  return null;
}

/**
 * Extract dates tagged with SKYMASTER, FAKEMASTER, or Exercise classes/titles
 * from the NEETINTEL calendar HTML DOM and embedded videoMap metadata.
 */
export function extractExcludedDatesFromCalendarHtml(html) {
  const excluded = new Map(); // date -> Set<reason>
  const addReason = (date, reason) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    if (!excluded.has(date)) excluded.set(date, new Set());
    excluded.get(date).add(reason);
  };

  if (typeof html !== 'string' || !html) return excluded;

  // 1. Inspect <div ... class="day ..." ... data-date="YYYY-MM-DD" ...> tags
  const dayTagRe = /<div\b[^>]*\bdata-date="(\d{4}-\d{2}-\d{2})"[^>]*>/gi;
  let tagMatch;
  while ((tagMatch = dayTagRe.exec(html)) !== null) {
    const fullTag = tagMatch[0];
    const date = tagMatch[1];
    const classMatch = fullTag.match(/\bclass="([^"]*)"/i);
    if (!classMatch) continue;
    const classes = classMatch[1].toLowerCase();
    if (/\bskymaster\b/.test(classes)) addReason(date, 'SKYMASTER');
    if (/\bfakemaster\b/.test(classes)) addReason(date, 'FAKEMASTER/Exercise');
    if (/\bexercise\b/.test(classes)) addReason(date, 'Exercise');
  }

  // 2. Inspect embedded videoMap titles (e.g. "HFGCS TIMECARD 260812 ※ SKYMASTER", "TEST MESSAGES")
  const videoMap = extractAssignedJsonObject(html, 'videoMap');
  if (videoMap && typeof videoMap === 'object') {
    for (const [date, entry] of Object.entries(videoMap)) {
      const text = JSON.stringify(entry);
      if (EXERCISE_TAG_PATTERN.test(text)) {
        const reason = /\bskymaster\b/i.test(text)
          ? 'SKYMASTER'
          : /\bfakemaster\b|\bnothingmaster\b/i.test(text)
            ? 'FAKEMASTER/Exercise'
            : 'Exercise/Test';
        addReason(date, reason);
      }
    }
  }

  return excluded;
}

/**
 * Check whether an individual broadcast record carries a SKYMASTER or Exercise tag.
 */
export function isBroadcastExerciseTagged(message) {
  if (!message || typeof message !== 'object') return false;
  if (message.skymaster === true || message.exercise === true || message.isExercise === true) {
    return true;
  }

  const candidateFields = [
    message.tag,
    message.tags,
    message.type,
    message.category,
    message.label,
    message.notes,
    message.specification,
    message.callsign,
    message.event,
    message.title,
  ];

  for (const field of candidateFields) {
    if (Array.isArray(field)) {
      if (field.some((item) => EXERCISE_TAG_PATTERN.test(String(item)))) return true;
    } else if (field != null && EXERCISE_TAG_PATTERN.test(String(field))) {
      return true;
    }
  }

  return false;
}

function normalizeUtcTime(rawTime) {
  if (typeof rawTime !== 'string') return '12:00:00';
  const trimmed = rawTime.trim();
  const m = trimmed.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return '12:00:00';
  const hh = m[1].padStart(2, '0');
  const mm = m[2];
  const ss = (m[3] || '00').padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

/**
 * Parse NEETINTEL's messages_calendar HTML into timestamped broadcasts, filtering out
 * SKYMASTER / FAKEMASTER / Exercise-tagged days and messages.
 */
export function parseNeetintelCalendarHtml(html, options = {}) {
  const calendarData = extractAssignedJsonObject(html, 'calendarData');
  if (!calendarData || typeof calendarData !== 'object') {
    throw new Error('Could not extract calendarData from NEETINTEL HTML');
  }

  const excludedDatesMap = extractExcludedDatesFromCalendarHtml(html);
  const broadcasts = [];
  const excludedSummary = [];
  let totalRaw = 0;
  let filteredOut = 0;

  for (const [, yearObj] of Object.entries(calendarData)) {
    if (!yearObj || typeof yearObj !== 'object') continue;
    for (const [dateStr, dayData] of Object.entries(yearObj)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr) || !dayData || typeof dayData !== 'object') continue;
      const msgs = Array.isArray(dayData.messages) ? dayData.messages : [];
      if (msgs.length === 0) continue;

      totalRaw += msgs.length;

      const dayReasons = excludedDatesMap.get(dateStr);
      if (dayReasons && dayReasons.size > 0) {
        filteredOut += msgs.length;
        excludedSummary.push({
          date: dateStr,
          reasons: Array.from(dayReasons),
          count: msgs.length,
        });
        continue;
      }

      for (const msg of msgs) {
        if (isBroadcastExerciseTagged(msg)) {
          filteredOut++;
          continue;
        }
        const time = normalizeUtcTime(msg.time);
        const iso = `${dateStr}T${time}Z`;
        const ts = Date.parse(iso);
        if (!Number.isFinite(ts)) continue;

        broadcasts.push({
          ts,
          iso,
          date: dateStr,
          time,
          prefix: typeof msg.prefix === 'string' ? msg.prefix : '',
          group: typeof msg.group === 'number' ? msg.group : null,
          length: typeof msg.length === 'number' ? msg.length : null,
          e6b: Boolean(msg.e6b),
        });
      }
    }
  }

  broadcasts.sort((a, b) => a.ts - b.ts);
  excludedSummary.sort((a, b) => a.date.localeCompare(b.date));

  const includeMessages = Boolean(options.includeMessages);
  return {
    broadcasts,
    totalRaw,
    filteredOut,
    keptTotal: broadcasts.length,
    excludedDates: excludedSummary,
    includeMessages,
  };
}

/**
 * Aggregate filtered timestamped EAM broadcasts into 6-hour UTC shaded bands
 * within the requested lookback window.
 */
export function buildEamShadedBands(parsed, options = {}) {
  const days = Math.max(7, Math.min(3650, Number(options.days || DEFAULT_LOOKBACK_DAYS)));
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const bucketMs = Number.isFinite(options.bucketMs) && options.bucketMs > 0
    ? options.bucketMs
    : BUCKET_DURATION_MS;
  const minTs = nowMs - days * 24 * 60 * 60 * 1000;

  const bucketMap = new Map();
  const windowBroadcasts = [];

  for (const b of parsed.broadcasts) {
    if (b.ts < minTs || b.ts > nowMs + 24 * 60 * 60 * 1000) continue;
    windowBroadcasts.push(b);

    const bucketStart = Math.floor(b.ts / bucketMs) * bucketMs;
    let entry = bucketMap.get(bucketStart);
    if (!entry) {
      entry = {
        startTs: bucketStart,
        endTs: bucketStart + bucketMs,
        count: 0,
        e6bCount: 0,
        prefixCounts: new Map(),
        groups: new Set(),
      };
      bucketMap.set(bucketStart, entry);
    }

    entry.count++;
    if (b.e6b) entry.e6bCount++;
    if (b.prefix) {
      entry.prefixCounts.set(b.prefix, (entry.prefixCounts.get(b.prefix) || 0) + 1);
    }
    if (b.group != null) entry.groups.add(b.group);
  }

  const rawBands = Array.from(bucketMap.values()).sort((a, b) => a.startTs - b.startTs);
  const maxCount = rawBands.reduce((m, b) => Math.max(m, b.count), 0);

  // Use a smooth log-like intensity normalization (cap saturation around 16 EAMs / 6h)
  // so typical elevated bursts (8-16 EAMs) are clearly visible without washing out outliers.
  const saturationRef = Math.max(12, Math.min(20, maxCount || 12));

  const bands = rawBands.map((b) => {
    const topPrefixes = Array.from(b.prefixCounts.entries())
      .sort((a, c) => c[1] - a[1])
      .slice(0, 4)
      .map(([prefix]) => prefix);
    const intensity = Number(Math.min(1, Math.log1p(b.count) / Math.log1p(saturationRef)).toFixed(3));
    return {
      startTs: b.startTs,
      endTs: b.endTs,
      count: b.count,
      e6bCount: b.e6bCount,
      prefixes: topPrefixes,
      groups: Array.from(b.groups).sort((a, c) => a - c),
      intensity,
    };
  });

  const excludedInWindow = parsed.excludedDates.filter((ex) => {
    const ts = Date.parse(`${ex.date}T00:00:00Z`);
    return Number.isFinite(ts) && ts >= minTs;
  });

  const filteredOutInWindow = excludedInWindow.reduce((sum, ex) => sum + ex.count, 0);

  const response = {
    source: 'https://github.com/NEETINTEL/neetintel.github.io',
    filter: 'Excluded SKYMASTER, FAKEMASTER/NOTHINGMASTER, and Exercise/Test broadcasts',
    windowDays: days,
    bucketHours: Math.round(bucketMs / (60 * 60 * 1000)),
    stats: {
      windowBroadcasts: windowBroadcasts.length,
      windowExcludedBroadcasts: filteredOutInWindow,
      windowExcludedDays: excludedInWindow.length,
      activeBands: bands.length,
      maxBandCount: maxCount,
      totalDatasetRaw: parsed.totalRaw,
      totalDatasetFilteredOut: parsed.filteredOut,
      latestBroadcastIso: windowBroadcasts.length > 0 ? windowBroadcasts[windowBroadcasts.length - 1].iso : null,
    },
    excludedDates: excludedInWindow,
    bands,
  };

  if (options.includeMessages) {
    response.broadcasts = windowBroadcasts;
  }

  return response;
}

function parseRetryAfterMs(headerVal) {
  if (!headerVal) return null;
  const seconds = Number(headerVal);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.min(MAX_BACKOFF_MS, Math.round(seconds * 1000));
  }
  const dateMs = Date.parse(headerVal);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now();
    if (delta > 0) return Math.min(MAX_BACKOFF_MS, delta);
  }
  return null;
}

/**
 * Create a rate-limit-safe fetcher with:
 *  - Minimum upstream cooldown (default 60 min, hard floor 15 min)
 *  - Single-flight deduplication (concurrent callers share one upstream request)
 *  - Conditional ETag / Last-Modified validation (304 Not Modified skips re-download)
 *  - Retry-After & exponential backoff on 429/403/5xx with stale-cache fallback
 */
export function createRateLimitedNeetintelFetcher(config = {}) {
  const sourceUrl = (config.sourceUrl || DEFAULT_NEETINTEL_SOURCE_URL).trim();
  const configuredTtl = Number(config.pollIntervalMs || DEFAULT_POLL_INTERVAL_MS);
  const pollIntervalMs = Math.max(MIN_POLL_INTERVAL_MS, Number.isFinite(configuredTtl) ? configuredTtl : DEFAULT_POLL_INTERVAL_MS);
  const fetchImpl = config.fetchImpl || fetch;
  const nowFn = config.nowFn || (() => Date.now());
  const githubToken = (config.githubToken || '').trim();

  let state = {
    parsed: null,
    etag: config.initialEtag || null,
    lastModified: config.initialLastModified || null,
    lastCheckedAt: config.initialLastCheckedAt || 0,
    lastUpdatedAt: 0,
    backoffUntil: 0,
    consecutiveErrors: 0,
    lastStatus: null,
  };

  let inFlightPromise = null;

  async function refreshFromUpstream() {
    const now = nowFn();
    const headers = {
      'User-Agent': 'C4Dashboard-WorldMonitor-EAM-Sync/1.0 (+https://c4dash.org)',
      Accept: 'text/html,application/xhtml+xml,*/*',
    };
    if (githubToken) {
      headers.Authorization = `Bearer ${githubToken}`;
    }
    if (state.etag && state.parsed) {
      headers['If-None-Match'] = state.etag;
    }
    if (state.lastModified && state.parsed) {
      headers['If-Modified-Since'] = state.lastModified;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    try {
      const res = await fetchImpl(sourceUrl, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });

      state.lastCheckedAt = now;
      state.lastStatus = res.status;

      if (res.status === 304 && state.parsed) {
        state.consecutiveErrors = 0;
        state.backoffUntil = 0;
        return {
          parsed: state.parsed,
          meta: buildMeta(false, '304-not-modified'),
        };
      }

      if (res.status === 429 || res.status === 403 || res.status >= 500) {
        state.consecutiveErrors++;
        const retryAfterMs = parseRetryAfterMs(res.headers?.get?.('retry-after'));
        const expBackoff = Math.min(
          MAX_BACKOFF_MS,
          MIN_POLL_INTERVAL_MS * Math.pow(2, Math.min(4, state.consecutiveErrors - 1)),
        );
        state.backoffUntil = now + (retryAfterMs || expBackoff);

        if (state.parsed) {
          return {
            parsed: state.parsed,
            meta: buildMeta(true, `stale-backoff-http-${res.status}`),
          };
        }
        throw new Error(`NEETINTEL upstream returned HTTP ${res.status}`);
      }

      if (!res.ok) {
        state.consecutiveErrors++;
        state.backoffUntil = now + MIN_POLL_INTERVAL_MS;
        if (state.parsed) {
          return {
            parsed: state.parsed,
            meta: buildMeta(true, `stale-http-${res.status}`),
          };
        }
        throw new Error(`NEETINTEL upstream returned HTTP ${res.status}`);
      }

      const html = await res.text();
      const parsed = parseNeetintelCalendarHtml(html);

      state.parsed = parsed;
      state.etag = res.headers?.get?.('etag') || state.etag;
      state.lastModified = res.headers?.get?.('last-modified') || state.lastModified;
      state.lastUpdatedAt = now;
      state.consecutiveErrors = 0;
      state.backoffUntil = 0;

      return {
        parsed,
        meta: buildMeta(false, 'upstream-fetched'),
      };
    } catch (err) {
      state.lastCheckedAt = now;
      state.consecutiveErrors++;
      const expBackoff = Math.min(
        MAX_BACKOFF_MS,
        MIN_POLL_INTERVAL_MS * Math.pow(2, Math.min(4, state.consecutiveErrors - 1)),
      );
      state.backoffUntil = Math.max(state.backoffUntil, now + expBackoff);

      if (state.parsed) {
        return {
          parsed: state.parsed,
          meta: buildMeta(true, 'stale-network-fallback'),
        };
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  function buildMeta(stale, cacheStatus) {
    const nextAllowedPollAt = Math.max(
      state.lastCheckedAt + pollIntervalMs,
      state.backoffUntil,
    );
    return {
      sourceUrl,
      etag: state.etag,
      lastModified: state.lastModified,
      fetchedAt: state.lastUpdatedAt ? new Date(state.lastUpdatedAt).toISOString() : null,
      checkedAt: state.lastCheckedAt ? new Date(state.lastCheckedAt).toISOString() : null,
      nextPollAfter: new Date(nextAllowedPollAt).toISOString(),
      pollIntervalSeconds: Math.round(pollIntervalMs / 1000),
      cacheStatus,
      stale,
    };
  }

  async function getParsedData(options = {}) {
    const now = nowFn();
    const force = Boolean(options.force);

    // Respect rate-limit backoff window even if force is passed
    if (state.parsed && now < state.backoffUntil) {
      return {
        parsed: state.parsed,
        meta: buildMeta(true, 'backoff-active'),
      };
    }

    // Serve warm cache if within poll interval
    if (!force && state.parsed && now - state.lastCheckedAt < pollIntervalMs) {
      return {
        parsed: state.parsed,
        meta: buildMeta(false, 'cache-hit'),
      };
    }

    // Single-flight deduplication
    if (!inFlightPromise) {
      inFlightPromise = refreshFromUpstream().finally(() => {
        inFlightPromise = null;
      });
    }

    return inFlightPromise;
  }

  async function getBands(options = {}) {
    const { parsed, meta } = await getParsedData({ force: options.force });
    const payload = buildEamShadedBands(parsed, {
      days: options.days,
      nowMs: nowFn(),
      bucketMs: options.bucketMs,
      includeMessages: options.includeMessages,
    });
    return {
      ...payload,
      rateLimit: meta,
    };
  }

  function reset() {
    state = {
      parsed: null,
      etag: null,
      lastModified: null,
      lastCheckedAt: 0,
      lastUpdatedAt: 0,
      backoffUntil: 0,
      consecutiveErrors: 0,
      lastStatus: null,
    };
    inFlightPromise = null;
  }

  return {
    getParsedData,
    getBands,
    reset,
    getState: () => ({ ...state }),
  };
}
