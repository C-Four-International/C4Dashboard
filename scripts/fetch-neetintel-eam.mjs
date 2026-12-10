#!/usr/bin/env node
/**
 * Pulls timestamped HFGCS Emergency Action Message (EAM) broadcasts from
 * https://github.com/NEETINTEL, filters out SKYMASTER / FAKEMASTER / Exercise-tagged
 * broadcasts, and writes 6-hour shaded-band JSON for the Signal Activity Spikes widget.
 *
 * Rate-limit protections:
 *  - Fetches via raw.githubusercontent.com CDN (does not consume the 60 req/hr GitHub REST API quota)
 *  - Persists ETag / Last-Modified and lastCheckedAt in the output file (or --state-file)
 *  - Skips upstream network calls if polled within --min-interval-min (default 60 min; floor 15 min)
 *  - Sends conditional If-None-Match / If-Modified-Since headers so unchanged files return HTTP 304
 *  - Honors Retry-After and exponential backoff on HTTP 429/403/5xx
 *
 * Usage:
 *   node scripts/fetch-neetintel-eam.mjs
 *   node scripts/fetch-neetintel-eam.mjs --days=180 --out=public/data/eam-activity.json
 *   node scripts/fetch-neetintel-eam.mjs --days=90 --include-messages --out=-
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_NEETINTEL_SOURCE_URL,
  DEFAULT_LOOKBACK_DAYS,
  MIN_POLL_INTERVAL_MS,
  DEFAULT_POLL_INTERVAL_MS,
  parseNeetintelCalendarHtml,
  buildEamShadedBands,
} from '../api/_neetintel-eam.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_OUT_PATH = path.resolve(__dirname, '..', 'public', 'data', 'eam-activity.json');

function parseCliArgs(argv) {
  const args = {
    days: DEFAULT_LOOKBACK_DAYS,
    out: DEFAULT_OUT_PATH,
    sourceUrl: process.env.NEETINTEL_EAM_SOURCE_URL || DEFAULT_NEETINTEL_SOURCE_URL,
    minIntervalMin: Math.round(DEFAULT_POLL_INTERVAL_MS / 60000),
    includeMessages: false,
    force: false,
    dryRun: false,
    quiet: false,
    help: false,
  };

  for (const raw of argv) {
    if (raw === '--help' || raw === '-h') args.help = true;
    else if (raw === '--include-messages') args.includeMessages = true;
    else if (raw === '--force') args.force = true;
    else if (raw === '--dry-run') args.dryRun = true;
    else if (raw === '--quiet' || raw === '-q') args.quiet = true;
    else if (raw.startsWith('--days=')) {
      const n = Number(raw.slice('--days='.length));
      if (Number.isFinite(n) && n >= 7) args.days = Math.min(3650, Math.round(n));
    } else if (raw.startsWith('--out=')) {
      args.out = raw.slice('--out='.length);
    } else if (raw.startsWith('--source=')) {
      args.sourceUrl = raw.slice('--source='.length);
    } else if (raw.startsWith('--min-interval-min=')) {
      const m = Number(raw.slice('--min-interval-min='.length));
      if (Number.isFinite(m) && m > 0) args.minIntervalMin = m;
    }
  }

  return args;
}

function readExistingOutput(outPath) {
  if (!outPath || outPath === '-' || !fs.existsSync(outPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(outPath, 'utf8'));
  } catch {
    return null;
  }
}

async function run() {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      [
        'Usage: node scripts/fetch-neetintel-eam.mjs [options]',
        '',
        'Options:',
        '  --days=<N>               Lookback window in days (default: 180)',
        '  --out=<path|->           Output JSON path, or "-" for stdout (default: public/data/eam-activity.json)',
        '  --source=<url>           Override NEETINTEL raw GitHub source URL',
        '  --min-interval-min=<M>   Minimum minutes between upstream polls (default: 60, floor: 15)',
        '  --include-messages       Include individual filtered EAM timestamps alongside 6h bands',
        '  --force                  Ignore local cooldown (still sends conditional ETag)',
        '  --dry-run                Fetch/parse and print summary without writing output file',
        '  --quiet, -q              Suppress summary log output',
      ].join('\n'),
    );
    return;
  }

  const minIntervalMs = Math.max(MIN_POLL_INTERVAL_MS, args.minIntervalMin * 60 * 1000);
  const existing = readExistingOutput(args.out);
  const now = Date.now();

  const existingCheckedMs = existing?.rateLimit?.checkedAt ? Date.parse(existing.rateLimit.checkedAt) : 0;
  const existingBackoffMs = existing?.rateLimit?.nextPollAfter ? Date.parse(existing.rateLimit.nextPollAfter) : 0;

  if (existing && Number.isFinite(existingBackoffMs) && now < existingBackoffMs && existing?.rateLimit?.stale) {
    if (!args.quiet) {
      console.log(
        `[NEETINTEL-EAM] Rate-limit backoff active until ${new Date(existingBackoffMs).toISOString()}; keeping cached file.`,
      );
    }
    return;
  }

  if (
    !args.force &&
    existing &&
    Number.isFinite(existingCheckedMs) &&
    now - existingCheckedMs < minIntervalMs &&
    existing.windowDays === args.days &&
    Boolean(existing.broadcasts) === args.includeMessages
  ) {
    const minsRemaining = Math.ceil((minIntervalMs - (now - existingCheckedMs)) / 60000);
    if (!args.quiet) {
      console.log(
        `[NEETINTEL-EAM] Skipping upstream fetch (cached ${Math.round((now - existingCheckedMs) / 60000)}m ago; next poll in ~${minsRemaining}m).`,
      );
    }
    return;
  }

  const headers = {
    'User-Agent': 'C4Dashboard-WorldMonitor-EAM-CLI/1.0 (+https://c4dash.org)',
    Accept: 'text/html,application/xhtml+xml,*/*',
  };
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN.trim()}`;
  }
  if (existing?.rateLimit?.etag && existing.windowDays === args.days) {
    headers['If-None-Match'] = existing.rateLimit.etag;
  }
  if (existing?.rateLimit?.lastModified && existing.windowDays === args.days) {
    headers['If-Modified-Since'] = existing.rateLimit.lastModified;
  }

  const res = await fetch(args.sourceUrl, { method: 'GET', headers });

  if (res.status === 304 && existing) {
    existing.rateLimit = {
      ...existing.rateLimit,
      checkedAt: new Date(now).toISOString(),
      nextPollAfter: new Date(now + minIntervalMs).toISOString(),
      cacheStatus: '304-not-modified',
      stale: false,
    };
    if (!args.dryRun && args.out !== '-') {
      fs.mkdirSync(path.dirname(args.out), { recursive: true });
      fs.writeFileSync(args.out, JSON.stringify(existing, null, 2) + '\n', 'utf8');
    }
    if (!args.quiet) {
      console.log(`[NEETINTEL-EAM] Upstream unchanged (HTTP 304 Not Modified). Bands: ${existing.bands?.length || 0}.`);
    }
    return;
  }

  if (res.status === 429 || res.status === 403 || res.status >= 500) {
    const retryAfterSec = Number(res.headers.get('retry-after'));
    const backoffMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0
      ? Math.min(4 * 60 * 60 * 1000, retryAfterSec * 1000)
      : minIntervalMs;
    if (existing && !args.dryRun && args.out !== '-') {
      existing.rateLimit = {
        ...existing.rateLimit,
        checkedAt: new Date(now).toISOString(),
        nextPollAfter: new Date(now + backoffMs).toISOString(),
        cacheStatus: `stale-backoff-http-${res.status}`,
        stale: true,
      };
      fs.writeFileSync(args.out, JSON.stringify(existing, null, 2) + '\n', 'utf8');
    }
    console.error(`[NEETINTEL-EAM] Upstream HTTP ${res.status}; backing off until ${new Date(now + backoffMs).toISOString()}`);
    process.exitCode = existing ? 0 : 1;
    return;
  }

  if (!res.ok) {
    throw new Error(`Failed to fetch NEETINTEL source (${res.status} ${res.statusText})`);
  }

  const html = await res.text();
  const parsed = parseNeetintelCalendarHtml(html, { includeMessages: args.includeMessages });
  const payload = {
    ...buildEamShadedBands(parsed, {
      days: args.days,
      nowMs: now,
      includeMessages: args.includeMessages,
    }),
    rateLimit: {
      sourceUrl: args.sourceUrl,
      etag: res.headers.get('etag') || null,
      lastModified: res.headers.get('last-modified') || null,
      fetchedAt: new Date(now).toISOString(),
      checkedAt: new Date(now).toISOString(),
      nextPollAfter: new Date(now + minIntervalMs).toISOString(),
      pollIntervalSeconds: Math.round(minIntervalMs / 1000),
      cacheStatus: 'upstream-fetched',
      stale: false,
    },
  };

  if (args.out === '-') {
    process.stdout.write(JSON.stringify(payload, null, 2) + '\n');
    return;
  }

  if (!args.dryRun) {
    fs.mkdirSync(path.dirname(args.out), { recursive: true });
    fs.writeFileSync(args.out, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  }

  if (!args.quiet) {
    const s = payload.stats;
    console.log(
      `[NEETINTEL-EAM] Window: ${payload.windowDays}d | Retained: ${s.windowBroadcasts} EAMs across ${s.activeBands} 6h bands | Filtered out (SKYMASTER/Exercise): ${s.windowExcludedBroadcasts} (${s.windowExcludedDays} days) | Latest: ${s.latestBroadcastIso || 'n/a'}${args.dryRun ? ' [dry-run]' : ` -> ${args.out}`}`,
    );
  }
}

run().catch((err) => {
  console.error('[NEETINTEL-EAM] Error:', err?.message || err);
  process.exit(1);
});
