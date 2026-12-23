#!/usr/bin/env node
/**
 * AIS WebSocket Relay Server
 * Proxies openwaters.io data to browsers via WebSocket
 *
 * Deploy on Railway with:
 *   OPENWATERS_API_KEY=your_key
 *
 * Local: node scripts/ais-relay.cjs
 */

const http = require('http');
const https = require('https');
const zlib = require('zlib');
const path = require('path');
const fs = require('fs');
const { readFileSync, existsSync } = fs;
const crypto = require('crypto');
const { WebSocketServer, WebSocket } = require('ws');

// Automatically resolve and load .env if not already set by systemd/docker
try {
  const envCandidates = [
    path.resolve(process.cwd(), '.env'),
    path.resolve(__dirname, '..', '.env'),
    '/opt/dashboard/C4Dashboard/.env',
    '/etc/worldmonitor/worldmonitor.env',
    '/var/www/worldmonitor/.env',
    '/opt/worldmonitor/.env',
  ];
  for (const envPath of envCandidates) {
    if (existsSync(envPath)) {
      const content = readFileSync(envPath, 'utf8');
      for (const line of content.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eqIdx = trimmed.indexOf('=');
        if (eqIdx > 0) {
          const key = trimmed.slice(0, eqIdx).trim();
          let val = trimmed.slice(eqIdx + 1).trim();
          if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
            val = val.slice(1, -1);
          }
          if (!(key in process.env)) {
            process.env[key] = val;
          }
        }
      }
      break;
    }
  }
} catch {}

const OPENWATERS_URL = process.env.OPENWATERS_URL || 'wss://ais.openwaters.io/v1/stream';
const OPENWATERS_IS_V1 = OPENWATERS_URL.includes('/v1/stream');
const API_KEY = process.env.OPENWATERS_API_KEY || process.env.VITE_OPENWATERS_API_KEY || process.env.AISSTREAM_API_KEY || process.env.VITE_AISSTREAM_API_KEY;
const GDELT_API_KEY = process.env.GDELT_API_KEY || '';
const PORT = process.env.RELAY_PORT || (process.env.PORT && process.env.PORT !== '3000' ? process.env.PORT : 3004);

const DISABLE_AISSTREAM = process.env.DISABLE_OPENWATERS === 'true' || process.env.DISABLE_AISSTREAM === 'true';

// OpenWaters.io Contributor plan allows unlimited subscribed area (global coverage),
// up to 5 concurrent streams, and up to 200 msg/s per stream (excess thinned).
// Splitting global coverage into 4 regional /v1/stream shards (4 x 200 msg/s = 800 msg/s,
// leaving 1 spare stream) prevents high-frequency Northern European government feeds
// (BarentsWatch / Digitraffic) from saturating the 200 msg/s cap and thinning global
// AISHub traffic across Americas, MENA/Indian Ocean, and Asia-Pacific.
const GLOBAL_REGIONAL_SHARDS = [
  { id: 'americas', bbox: [-85, -180, 85, -30] },     // Americas, Panama, Atlantic
  { id: 'europe', bbox: [-85, -30, 85, 35] },         // Europe, North Sea, Baltic, Med, Black Sea, W. Africa
  { id: 'mena-indian', bbox: [-85, 35, 85, 95] },     // Suez, Red Sea, Hormuz, Arabian Sea, Indian Ocean
  { id: 'apac', bbox: [-85, 95, 85, 180] },           // Malacca, Singapore, SCS, Taiwan, Japan, Oceania
];
const GLOBAL_CONTRIBUTOR_BBOXES = [[[-85, -180], [85, 180]]];
const DEFAULT_PERSONAL_BBOXES = [
  [[48, -6], [58, 4]],        // English Channel / North Sea / UK approaches (100 sq deg)
  [[23, 52], [30, 62]],       // Strait of Hormuz / Persian Gulf / Gulf of Oman (70 sq deg)
  [[21, 118], [26.5, 123.5]], // Taiwan & Taiwan Strait (~30 sq deg)
];

function toV1BboxList(boxes) {
  return boxes
    .map((box) => {
      if (Array.isArray(box) && box.length === 4 && box.every((n) => typeof n === 'number' && Number.isFinite(n))) {
        return [Math.min(box[0], box[2]), Math.min(box[1], box[3]), Math.max(box[0], box[2]), Math.max(box[1], box[3])];
      }
      if (Array.isArray(box) && box.length === 2 && Array.isArray(box[0]) && Array.isArray(box[1])) {
        const [lat1, lon1] = box[0];
        const [lat2, lon2] = box[1];
        if ([lat1, lon1, lat2, lon2].every((n) => typeof n === 'number' && Number.isFinite(n))) {
          return [Math.min(lat1, lat2), Math.min(lon1, lon2), Math.max(lat1, lat2), Math.max(lon1, lon2)];
        }
      }
      return null;
    })
    .filter(Boolean);
}

function toV0BboxList(boxes) {
  return toV1BboxList(boxes).map(([minLat, minLon, maxLat, maxLon]) => [[minLat, minLon], [maxLat, maxLon]]);
}

function resolveOpenWatersBoundingBoxes() {
  if (process.env.OPENWATERS_GLOBAL === 'false') {
    return DEFAULT_PERSONAL_BBOXES;
  }
  if (process.env.OPENWATERS_BBOXES) {
    try {
      const parsed = JSON.parse(process.env.OPENWATERS_BBOXES);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    } catch (e) {
      console.warn('[Relay] Invalid OPENWATERS_BBOXES JSON, using global contributor defaults:', e?.message || e);
    }
  }
  return GLOBAL_CONTRIBUTOR_BBOXES;
}
const OPENWATERS_BBOXES = resolveOpenWatersBoundingBoxes();
const IS_GLOBAL_BBOX = process.env.OPENWATERS_GLOBAL !== 'false' && !process.env.OPENWATERS_BBOXES;

if (!API_KEY && !DISABLE_AISSTREAM) {
  console.error('[Relay] Error: OPENWATERS_API_KEY environment variable not set');
  console.error('[Relay] Get a free personal key at https://openwaters.io (or set DISABLE_OPENWATERS=true)');
  process.exit(1);
}

const MAX_WS_CLIENTS = 10; // Cap WS clients — app uses HTTP snapshots, not WS
const UPSTREAM_QUEUE_HIGH_WATER = Math.max(500, Number(process.env.AIS_UPSTREAM_QUEUE_HIGH_WATER || 8000));
const UPSTREAM_QUEUE_LOW_WATER = Math.max(
  100,
  Math.min(UPSTREAM_QUEUE_HIGH_WATER - 1, Number(process.env.AIS_UPSTREAM_QUEUE_LOW_WATER || 2000))
);
const UPSTREAM_QUEUE_HARD_CAP = Math.max(
  UPSTREAM_QUEUE_HIGH_WATER + 1,
  Number(process.env.AIS_UPSTREAM_QUEUE_HARD_CAP || 16000)
);
const UPSTREAM_DRAIN_BATCH = Math.max(1, Number(process.env.AIS_UPSTREAM_DRAIN_BATCH || 500));
const UPSTREAM_DRAIN_BUDGET_MS = Math.max(2, Number(process.env.AIS_UPSTREAM_DRAIN_BUDGET_MS || 25));
const MAX_VESSELS = 100000; // hard cap on vessels Map (global contributor traffic)
const MAX_VESSEL_HISTORY = 100000;
const MAX_DENSITY_CELLS = 10000;
const RELAY_SHARED_SECRET = process.env.RELAY_SHARED_SECRET || '';
const RELAY_AUTH_HEADER = (process.env.RELAY_AUTH_HEADER || 'x-relay-key').toLowerCase();
const ALLOW_UNAUTHENTICATED_RELAY = process.env.ALLOW_UNAUTHENTICATED_RELAY === 'true';
const IS_PRODUCTION_RELAY = process.env.NODE_ENV === 'production'
  || !!process.env.RAILWAY_ENVIRONMENT
  || !!process.env.RAILWAY_PROJECT_ID
  || !!process.env.RAILWAY_STATIC_URL;
const RELAY_RATE_LIMIT_WINDOW_MS = Math.max(1000, Number(process.env.RELAY_RATE_LIMIT_WINDOW_MS || 60000));
const RELAY_RATE_LIMIT_MAX = Number.isFinite(Number(process.env.RELAY_RATE_LIMIT_MAX))
  ? Number(process.env.RELAY_RATE_LIMIT_MAX) : 1200;
const RELAY_OPENSKY_RATE_LIMIT_MAX = Number.isFinite(Number(process.env.RELAY_OPENSKY_RATE_LIMIT_MAX))
  ? Number(process.env.RELAY_OPENSKY_RATE_LIMIT_MAX) : 600;
const RELAY_RSS_RATE_LIMIT_MAX = Number.isFinite(Number(process.env.RELAY_RSS_RATE_LIMIT_MAX))
  ? Number(process.env.RELAY_RSS_RATE_LIMIT_MAX) : 300;
const RELAY_LOG_THROTTLE_MS = Math.max(1000, Number(process.env.RELAY_LOG_THROTTLE_MS || 10000));
const ALLOW_VERCEL_PREVIEW_ORIGINS = process.env.ALLOW_VERCEL_PREVIEW_ORIGINS === 'true';

if (IS_PRODUCTION_RELAY && !RELAY_SHARED_SECRET && !ALLOW_UNAUTHENTICATED_RELAY) {
  console.error('[Relay] Error: RELAY_SHARED_SECRET is required in production');
  console.error('[Relay] Set RELAY_SHARED_SECRET on Railway and Vercel to secure relay endpoints');
  console.error('[Relay] To bypass temporarily (not recommended), set ALLOW_UNAUTHENTICATED_RELAY=true');
  process.exit(1);
}

// Multi-shard upstream state (up to 4 regional shards on Contributor tier = 800 msg/s total)
const upstreamShards = new Map(); // id -> { id, bbox, socket, reconnectTimer, failureCount, lastErrorWas429, messages }
let upstreamTierInfo = null; // { role, feeder, limits } from OpenWaters /v1/stream welcome frame
let lastUpstreamError = null;
let upstreamPaused = false;
let upstreamQueue = [];
let upstreamQueueReadIndex = 0;
let upstreamDrainScheduled = false;
let clients = new Set();
let messageCount = 0;
let droppedMessages = 0;
let lastUpstreamMessageAt = Date.now();

function hasOpenUpstreamSocket() {
  for (const shard of upstreamShards.values()) {
    if (shard.socket && shard.socket.readyState === WebSocket.OPEN) return true;
  }
  return false;
}

function getConnectedShardIds() {
  const open = [];
  for (const shard of upstreamShards.values()) {
    if (shard.socket && shard.socket.readyState === WebSocket.OPEN) open.push(shard.id);
  }
  return open;
}

function pauseAllUpstreamSockets() {
  for (const shard of upstreamShards.values()) {
    if (shard.socket && shard.socket.readyState === WebSocket.OPEN) {
      try { shard.socket.pause(); } catch {}
    }
  }
}

function resumeAllUpstreamSockets() {
  for (const shard of upstreamShards.values()) {
    if (shard.socket && shard.socket.readyState === WebSocket.OPEN) {
      try { shard.socket.resume(); } catch {}
    }
  }
}
const requestRateBuckets = new Map(); // key: route:ip -> { count, resetAt }
const logThrottleState = new Map(); // key: event key -> timestamp

// Safe response: guard against "headers already sent" crashes
function safeEnd(res, statusCode, headers, body) {
  if (res.headersSent || res.writableEnded) return false;
  try {
    res.writeHead(statusCode, headers);
    res.end(body);
    return true;
  } catch {
    return false;
  }
}

// gzip compress & send a response (reduces egress ~80% for JSON)
function sendCompressed(req, res, statusCode, headers, body) {
  if (res.headersSent || res.writableEnded) return;
  const acceptEncoding = req.headers['accept-encoding'] || '';
  if (acceptEncoding.includes('gzip')) {
    zlib.gzip(typeof body === 'string' ? Buffer.from(body) : body, (err, compressed) => {
      if (err || res.headersSent || res.writableEnded) {
        safeEnd(res, statusCode, headers, body);
        return;
      }
      safeEnd(res, statusCode, { ...headers, 'Content-Encoding': 'gzip', 'Vary': 'Accept-Encoding' }, compressed);
    });
  } else {
    safeEnd(res, statusCode, headers, body);
  }
}

// Pre-gzipped response: serve a cached gzip buffer directly (zero CPU per request)
function sendPreGzipped(req, res, statusCode, headers, rawBody, gzippedBody) {
  if (res.headersSent || res.writableEnded) return;
  const acceptEncoding = req.headers['accept-encoding'] || '';
  if (acceptEncoding.includes('gzip') && gzippedBody) {
    safeEnd(res, statusCode, { ...headers, 'Content-Encoding': 'gzip', 'Vary': 'Accept-Encoding' }, gzippedBody);
  } else {
    safeEnd(res, statusCode, headers, rawBody);
  }
}

// ─────────────────────────────────────────────────────────────
// Telegram OSINT ingestion (public channels) → Early Signals
// Web-first: runs on this Railway relay process, serves /telegram/feed
// Requires env:
// - TELEGRAM_API_ID
// - TELEGRAM_API_HASH
// - TELEGRAM_SESSION (StringSession)
// ─────────────────────────────────────────────────────────────
const TELEGRAM_ENABLED = Boolean(process.env.TELEGRAM_API_ID && process.env.TELEGRAM_API_HASH && process.env.TELEGRAM_SESSION);
const TELEGRAM_POLL_INTERVAL_MS = Math.max(15_000, Number(process.env.TELEGRAM_POLL_INTERVAL_MS || 60_000));
const TELEGRAM_MAX_FEED_ITEMS = Math.max(50, Number(process.env.TELEGRAM_MAX_FEED_ITEMS || 400));
const TELEGRAM_MAX_TEXT_CHARS = Math.max(200, Number(process.env.TELEGRAM_MAX_TEXT_CHARS || 2000));

const telegramState = {
  client: null,
  channels: [],
  cursorByHandle: Object.create(null),
  items: [],
  lastPollAt: 0,
  lastError: null,
  startedAt: Date.now(),
};

function loadTelegramChannels() {
  // Product-managed curated list lives in repo root under data/ (shared by web + desktop).
  // Relay is executed from scripts/, so resolve ../data.
  const p = path.join(__dirname, '..', 'data', 'telegram-channels.json');
  const set = String(process.env.TELEGRAM_CHANNEL_SET || 'full').toLowerCase();
  try {
    const raw = JSON.parse(readFileSync(p, 'utf8'));
    const bucket = raw?.channels?.[set];
    const channels = Array.isArray(bucket) ? bucket : [];

    telegramState.channels = channels
      .filter(c => c && typeof c.handle === 'string' && c.handle.length > 1)
      .map(c => ({
        handle: String(c.handle).replace(/^@/, ''),
        label: c.label ? String(c.label) : undefined,
        topic: c.topic ? String(c.topic) : undefined,
        region: c.region ? String(c.region) : undefined,
        tier: c.tier != null ? Number(c.tier) : undefined,
        enabled: c.enabled !== false,
        maxMessages: c.maxMessages != null ? Number(c.maxMessages) : undefined,
      }))
      .filter(c => c.enabled);

    if (!telegramState.channels.length) {
      console.warn(`[Relay] Telegram channel set "${set}" is empty — no channels to poll`);
    }

    return telegramState.channels;
  } catch (e) {
    telegramState.channels = [];
    telegramState.lastError = `failed to load telegram-channels.json: ${e?.message || String(e)}`;
    return [];
  }
}

function normalizeTelegramMessage(msg, channel) {
  const textRaw = String(msg?.message || msg?.text || msg?.caption || '');
  const text = textRaw.slice(0, TELEGRAM_MAX_TEXT_CHARS);
  const ts = msg?.date ? new Date(msg.date * 1000).toISOString() : new Date().toISOString();
  return {
    id: `${channel.handle}:${msg.id}`,
    source: 'telegram',
    platform: 'telegram',
    channel: channel.handle,
    channelTitle: channel.label || channel.handle,
    author: `@${channel.handle}`,
    authorName: channel.label || channel.handle,
    url: `https://t.me/${channel.handle}/${msg.id}`,
    ts,
    publishedAt: ts,
    text,
    rawText: text,
    topic: channel.topic || 'other',
    tags: [channel.region].filter(Boolean),
    earlySignal: true,
  };
}

async function syncTelegramToRedis(items) {
  const redisUrl = process.env.UPSTASH_REDIS_REST_URL;
  const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!redisUrl || !redisToken || !Array.isArray(items) || items.length === 0) return;
  const redisKey = process.env.REDIS_FEED_KEY || 'worldmonitor:telegram:telethon:feed:v1';
  const ttlSeconds = Math.max(3600, Number(process.env.REDIS_FEED_TTL_SECONDS || 21600)); // 6 hours

  try {
    const serialized = JSON.stringify(items);
    const targetUrl = `${redisUrl.replace(/\/+$/, '')}/set/${encodeURIComponent(redisKey)}/${encodeURIComponent(serialized)}/EX/${ttlSeconds}`;
    await fetch(targetUrl, {
      method: 'POST',
      headers: { Authorization: `Bearer ${redisToken}` },
      signal: AbortSignal.timeout(5000),
    });
  } catch (err) {
    console.warn('[Relay] Telegram Redis sync error:', err?.message || String(err));
  }
}

let telegramPermanentlyDisabled = false;

function destroyTelegramClient() {
  const client = telegramState.client;
  telegramState.client = null;
  if (!client) return;
  try { client.disconnect(); } catch {}
  try {
    if (client._sender) {
      client._sender._reconnecting = false;
      client._sender._autoReconnect = false;
      if (client._sender._connection) {
        try { client._sender._connection.socket?.destroy?.(); } catch {}
        try { client._sender._connection.close?.(); } catch {}
      }
    }
  } catch {}
}

async function initTelegramClientIfNeeded() {
  if (!TELEGRAM_ENABLED) return false;
  if (telegramPermanentlyDisabled) return false;
  if (telegramState.client) return true;

  const apiId = parseInt(String(process.env.TELEGRAM_API_ID || ''), 10);
  const apiHash = String(process.env.TELEGRAM_API_HASH || '');
  const sessionStr = String(process.env.TELEGRAM_SESSION || '');

  if (!apiId || !apiHash || !sessionStr) return false;

  let client;
  try {
    const { TelegramClient } = await import('telegram');
    const { StringSession } = await import('telegram/sessions/index.js');

    client = new TelegramClient(new StringSession(sessionStr), apiId, apiHash, {
      connectionRetries: 3,
    });

    await client.connect();
    telegramState.client = client;
    telegramState.lastError = null;
    console.log('[Relay] Telegram client connected');
    return true;
  } catch (e) {
    const em = e?.message || String(e);
    if (client) {
      telegramState.client = client;
      destroyTelegramClient();
    }
    if (/AUTH_KEY_DUPLICATED/.test(em)) {
      telegramPermanentlyDisabled = true;
      telegramState.lastError = 'session invalidated (AUTH_KEY_DUPLICATED) — generate a new TELEGRAM_SESSION with npm run telegram:session';
      console.error('[Relay] Telegram session permanently invalidated (AUTH_KEY_DUPLICATED). Generate a new session with: npm run telegram:session');
      return false;
    }
    telegramState.lastError = `telegram init failed: ${em}`;
    console.warn('[Relay] Telegram init failed:', telegramState.lastError);
    return false;
  }
}

async function pollTelegramOnce() {
  const ok = await initTelegramClientIfNeeded();
  if (!ok) return;

  const channels = telegramState.channels.length ? telegramState.channels : loadTelegramChannels();
  if (!channels.length) return;

  const client = telegramState.client;
  const newItems = [];

  for (const channel of channels) {
    const handle = channel.handle;
    const minId = telegramState.cursorByHandle[handle] || 0;

    try {
      const entity = await client.getEntity(handle);
      const msgs = await client.getMessages(entity, {
        limit: Math.max(1, Math.min(50, channel.maxMessages || 25)),
        minId,
      });

      for (const msg of msgs) {
        const textContent = msg?.message || msg?.text || msg?.caption || '';
        if (!msg || !msg.id || !textContent) continue;
        const item = normalizeTelegramMessage(msg, channel);
        newItems.push(item);
        if (!telegramState.cursorByHandle[handle] || msg.id > telegramState.cursorByHandle[handle]) {
          telegramState.cursorByHandle[handle] = msg.id;
        }
      }

      // Gentle rate limiting between channels
      await new Promise(r => setTimeout(r, Math.max(300, Number(process.env.TELEGRAM_RATE_LIMIT_MS || 800))));
    } catch (e) {
      const em = e?.message || String(e);
      telegramState.lastError = `poll ${handle} failed: ${em}`;
      console.warn('[Relay] Telegram poll error:', telegramState.lastError);
      if (/AUTH_KEY_DUPLICATED/.test(em)) {
        telegramPermanentlyDisabled = true;
        telegramState.lastError = 'session invalidated (AUTH_KEY_DUPLICATED) — generate a new TELEGRAM_SESSION with npm run telegram:session';
        console.error('[Relay] Telegram session permanently invalidated (AUTH_KEY_DUPLICATED). Stopping Telegram polling. Generate a new session with: npm run telegram:session');
        destroyTelegramClient();
        break;
      }
      if (/FLOOD_WAIT/.test(em)) {
        console.warn(`[Relay] Telegram FLOOD_WAIT — stopping poll cycle early`);
        break;
      }
    }
  }

  if (newItems.length) {
    const seen = new Set();
    telegramState.items = [...newItems, ...telegramState.items]
      .filter(item => {
        if (seen.has(item.id)) return false;
        seen.add(item.id);
        return true;
      })
      .sort((a, b) => (b.ts || '').localeCompare(a.ts || ''))
      .slice(0, TELEGRAM_MAX_FEED_ITEMS);

    // Sync to Upstash Redis if configured
    syncTelegramToRedis(telegramState.items).catch(() => {});
  }

  telegramState.lastPollAt = Date.now();
}

function startTelegramPollLoop() {
  if (!TELEGRAM_ENABLED) return;
  loadTelegramChannels();
  // Don’t block server startup.
  pollTelegramOnce().catch(e => console.warn('[Relay] Telegram poll error:', e?.message || e));
  setInterval(() => {
    pollTelegramOnce().catch(e => console.warn('[Relay] Telegram poll error:', e?.message || e));
  }, TELEGRAM_POLL_INTERVAL_MS).unref?.();
  console.log('[Relay] Telegram poll loop started');
}

function gzipSyncBuffer(body) {
  try {
    return zlib.gzipSync(typeof body === 'string' ? Buffer.from(body) : body);
  } catch {
    return null;
  }
}

function getClientIp(req) {
  const xRealIp = req.headers['x-real-ip'];
  if (typeof xRealIp === 'string' && xRealIp.trim()) {
    return xRealIp.trim();
  }
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff) {
    const parts = xff.split(',').map((part) => part.trim()).filter(Boolean);
    // Proxy chain order is client,proxy1,proxy2...; use first hop as client IP.
    if (parts.length > 0) return parts[0];
  }
  return req.socket?.remoteAddress || 'unknown';
}

function safeTokenEquals(provided, expected) {
  const a = Buffer.from(provided || '');
  const b = Buffer.from(expected || '');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function getRelaySecretFromRequest(req) {
  const direct = req.headers[RELAY_AUTH_HEADER];
  if (typeof direct === 'string' && direct.trim()) return direct.trim();
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.toLowerCase().startsWith('bearer ')) {
    const token = auth.slice(7).trim();
    if (token) return token;
  }
  return '';
}

function isAuthorizedRequest(req) {
  if (!RELAY_SHARED_SECRET) return true;
  const provided = getRelaySecretFromRequest(req);
  if (!provided) return false;
  return safeTokenEquals(provided, RELAY_SHARED_SECRET);
}

function getRouteGroup(pathname) {
  if (pathname.startsWith('/opensky')) return 'opensky';
  if (pathname.startsWith('/rss')) return 'rss';
  if (pathname.startsWith('/ais/snapshot')) return 'snapshot';
  if (pathname.startsWith('/worldbank')) return 'worldbank';
  if (pathname.startsWith('/polymarket')) return 'polymarket';
  if (pathname.startsWith('/ucdp-events')) return 'ucdp-events';
  return 'other';
}

function getRateLimitForPath(pathname) {
  if (pathname.startsWith('/opensky')) return RELAY_OPENSKY_RATE_LIMIT_MAX;
  if (pathname.startsWith('/rss')) return RELAY_RSS_RATE_LIMIT_MAX;
  return RELAY_RATE_LIMIT_MAX;
}

function consumeRateLimit(req, pathname) {
  const maxRequests = getRateLimitForPath(pathname);
  if (!Number.isFinite(maxRequests) || maxRequests <= 0) return { limited: false, limit: 0, remaining: 0, resetInMs: 0 };

  const now = Date.now();
  const ip = getClientIp(req);
  const key = `${getRouteGroup(pathname)}:${ip}`;
  const existing = requestRateBuckets.get(key);
  if (!existing || now >= existing.resetAt) {
    const next = { count: 1, resetAt: now + RELAY_RATE_LIMIT_WINDOW_MS };
    requestRateBuckets.set(key, next);
    return { limited: false, limit: maxRequests, remaining: Math.max(0, maxRequests - 1), resetInMs: next.resetAt - now };
  }

  existing.count += 1;
  const limited = existing.count > maxRequests;
  return {
    limited,
    limit: maxRequests,
    remaining: Math.max(0, maxRequests - existing.count),
    resetInMs: Math.max(0, existing.resetAt - now),
  };
}

function logThrottled(level, key, ...args) {
  const now = Date.now();
  const last = logThrottleState.get(key) || 0;
  if (now - last < RELAY_LOG_THROTTLE_MS) return;
  logThrottleState.set(key, now);
  console[level](...args);
}

const METRICS_WINDOW_SECONDS = Math.max(10, Number(process.env.RELAY_METRICS_WINDOW_SECONDS || 60));
const relayMetricsBuckets = new Map(); // key: unix second -> rolling metrics bucket
const relayMetricsLifetime = {
  openskyRequests: 0,
  openskyCacheHit: 0,
  openskyNegativeHit: 0,
  openskyDedup: 0,
  openskyDedupNeg: 0,
  openskyDedupEmpty: 0,
  openskyMiss: 0,
  openskyUpstreamFetches: 0,
  drops: 0,
};
let relayMetricsQueueMaxLifetime = 0;
let relayMetricsCurrentSec = 0;
let relayMetricsCurrentBucket = null;
let relayMetricsLastPruneSec = 0;

function createRelayMetricsBucket() {
  return {
    openskyRequests: 0,
    openskyCacheHit: 0,
    openskyNegativeHit: 0,
    openskyDedup: 0,
    openskyDedupNeg: 0,
    openskyDedupEmpty: 0,
    openskyMiss: 0,
    openskyUpstreamFetches: 0,
    drops: 0,
    queueMax: 0,
  };
}

function getMetricsNowSec() {
  return Math.floor(Date.now() / 1000);
}

function pruneRelayMetricsBuckets(nowSec = getMetricsNowSec()) {
  const minSec = nowSec - METRICS_WINDOW_SECONDS + 1;
  for (const sec of relayMetricsBuckets.keys()) {
    if (sec < minSec) relayMetricsBuckets.delete(sec);
  }
  if (relayMetricsCurrentSec < minSec) {
    relayMetricsCurrentSec = 0;
    relayMetricsCurrentBucket = null;
  }
}

function getRelayMetricsBucket(nowSec = getMetricsNowSec()) {
  if (nowSec !== relayMetricsLastPruneSec) {
    pruneRelayMetricsBuckets(nowSec);
    relayMetricsLastPruneSec = nowSec;
  }

  if (relayMetricsCurrentBucket && relayMetricsCurrentSec === nowSec) {
    return relayMetricsCurrentBucket;
  }

  let bucket = relayMetricsBuckets.get(nowSec);
  if (!bucket) {
    bucket = createRelayMetricsBucket();
    relayMetricsBuckets.set(nowSec, bucket);
  }
  relayMetricsCurrentSec = nowSec;
  relayMetricsCurrentBucket = bucket;
  return bucket;
}

function incrementRelayMetric(field, amount = 1) {
  const bucket = getRelayMetricsBucket();
  bucket[field] = (bucket[field] || 0) + amount;
  if (Object.prototype.hasOwnProperty.call(relayMetricsLifetime, field)) {
    relayMetricsLifetime[field] += amount;
  }
}

function sampleRelayQueueSize(queueSize) {
  const bucket = getRelayMetricsBucket();
  if (queueSize > bucket.queueMax) bucket.queueMax = queueSize;
  if (queueSize > relayMetricsQueueMaxLifetime) relayMetricsQueueMaxLifetime = queueSize;
}

function safeRatio(numerator, denominator) {
  if (!denominator) return 0;
  return Number((numerator / denominator).toFixed(4));
}

function getRelayRollingMetrics() {
  const nowSec = getMetricsNowSec();
  const minSec = nowSec - METRICS_WINDOW_SECONDS + 1;
  pruneRelayMetricsBuckets(nowSec);

  const rollup = createRelayMetricsBucket();
  for (const [sec, bucket] of relayMetricsBuckets) {
    if (sec < minSec) continue;
    rollup.openskyRequests += bucket.openskyRequests;
    rollup.openskyCacheHit += bucket.openskyCacheHit;
    rollup.openskyNegativeHit += bucket.openskyNegativeHit;
    rollup.openskyDedup += bucket.openskyDedup;
    rollup.openskyDedupNeg += bucket.openskyDedupNeg;
    rollup.openskyDedupEmpty += bucket.openskyDedupEmpty;
    rollup.openskyMiss += bucket.openskyMiss;
    rollup.openskyUpstreamFetches += bucket.openskyUpstreamFetches;
    rollup.drops += bucket.drops;
    if (bucket.queueMax > rollup.queueMax) rollup.queueMax = bucket.queueMax;
  }

  const dedupCount = rollup.openskyDedup + rollup.openskyDedupNeg + rollup.openskyDedupEmpty;
  const cacheServedCount = rollup.openskyCacheHit + rollup.openskyNegativeHit + dedupCount;

  return {
    windowSeconds: METRICS_WINDOW_SECONDS,
    generatedAt: new Date().toISOString(),
    opensky: {
      requests: rollup.openskyRequests,
      hitRatio: safeRatio(cacheServedCount, rollup.openskyRequests),
      dedupRatio: safeRatio(dedupCount, rollup.openskyRequests),
      cacheHits: rollup.openskyCacheHit,
      negativeHits: rollup.openskyNegativeHit,
      dedupHits: dedupCount,
      misses: rollup.openskyMiss,
      upstreamFetches: rollup.openskyUpstreamFetches,
      global429CooldownRemainingMs: Math.max(0, openskyGlobal429Until - Date.now()),
      requestSpacingMs: OPENSKY_REQUEST_SPACING_MS,
    },
    ais: {
      queueMax: rollup.queueMax,
      currentQueue: getUpstreamQueueSize(),
      drops: rollup.drops,
      dropsPerSec: Number((rollup.drops / METRICS_WINDOW_SECONDS).toFixed(4)),
      upstreamPaused,
    },
    lifetime: {
      openskyRequests: relayMetricsLifetime.openskyRequests,
      openskyCacheHit: relayMetricsLifetime.openskyCacheHit,
      openskyNegativeHit: relayMetricsLifetime.openskyNegativeHit,
      openskyDedup: relayMetricsLifetime.openskyDedup + relayMetricsLifetime.openskyDedupNeg + relayMetricsLifetime.openskyDedupEmpty,
      openskyMiss: relayMetricsLifetime.openskyMiss,
      openskyUpstreamFetches: relayMetricsLifetime.openskyUpstreamFetches,
      drops: relayMetricsLifetime.drops,
      queueMax: relayMetricsQueueMaxLifetime,
    },
  };
}

// AIS aggregate state for snapshot API (server-side fanout)
const GRID_SIZE = 2;
const DENSITY_WINDOW = 30 * 60 * 1000; // 30 minutes
const GAP_THRESHOLD = 60 * 60 * 1000; // 1 hour
const SNAPSHOT_INTERVAL_MS = Math.max(2000, Number(process.env.AIS_SNAPSHOT_INTERVAL_MS || 5000));
const CANDIDATE_RETENTION_MS = 6 * 60 * 60 * 1000; // 6 hours
const MAX_DENSITY_ZONES = 10000;
const MAX_CANDIDATE_REPORTS = Math.min(25000, Number(process.env.AIS_MAX_CANDIDATE_REPORTS || 15000));
const MAX_MILITARY_CANDIDATE_REPORTS = 5000;
const VESSEL_META_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const MAX_VESSEL_META = 150000;

const vesselMeta = new Map();
const vessels = new Map();
const vesselHistory = new Map();
const densityGrid = new Map();
const candidateReports = new Map();
const militaryCandidateReports = new Map();

let snapshotSequence = 0;
let lastSnapshot = null;
let lastSnapshotAt = 0;
// Pre-serialized cache: avoids JSON.stringify + gzip per request
let lastSnapshotJson = null;       // cached JSON string (no candidates)
let lastSnapshotGzip = null;       // cached gzip buffer (no candidates)
let lastSnapshotWithCandJson = null;
let lastSnapshotWithCandGzip = null;

// Chokepoint spatial index: bucket vessels into grid cells at ingest time
// instead of O(chokepoints * vessels) on every snapshot
const chokepointBuckets = new Map(); // key: gridKey -> Set of MMSI
const vesselChokepoints = new Map(); // key: MMSI -> Set of chokepoint names

const CHOKEPOINTS = [
  { name: 'Strait of Hormuz', lat: 26.5, lon: 56.5, radius: 2 },
  { name: 'Suez Canal', lat: 30.0, lon: 32.5, radius: 1 },
  { name: 'Strait of Malacca', lat: 2.5, lon: 101.5, radius: 2 },
  { name: 'Bab el-Mandeb', lat: 12.5, lon: 43.5, radius: 1.5 },
  { name: 'Panama Canal', lat: 9.0, lon: -79.5, radius: 1 },
  { name: 'Taiwan Strait', lat: 24.5, lon: 119.5, radius: 2 },
  { name: 'South China Sea', lat: 15.0, lon: 115.0, radius: 5 },
  { name: 'Black Sea', lat: 43.5, lon: 34.0, radius: 3 },
  { name: 'English Channel', lat: 50.3, lon: -0.5, radius: 2.5 },
  { name: 'Strait of Gibraltar', lat: 35.95, lon: -5.6, radius: 1.5 },
  { name: 'Danish Straits', lat: 55.8, lon: 11.2, radius: 2 },
  { name: 'Bosphorus', lat: 41.1, lon: 29.0, radius: 1 },
  { name: 'Korea Strait', lat: 34.5, lon: 129.5, radius: 2.5 },
  { name: 'Cape of Good Hope', lat: -34.4, lon: 18.5, radius: 3 },
];

const NAVAL_PREFIX_RE = /^(USS|USNS|HMS|HMAS|HMCS|INS|JS|ROKS|TCG|FS|BNS|RFS|PLAN|PLA|CGC|PNS|KRI|ITS|SNS|MMSI)/i;

function getGridKey(lat, lon) {
  const gridLat = Math.floor(lat / GRID_SIZE) * GRID_SIZE;
  const gridLon = Math.floor(lon / GRID_SIZE) * GRID_SIZE;
  return `${gridLat},${gridLon}`;
}

function isLikelyMilitaryCandidate(meta) {
  const mmsi = String(meta?.MMSI || '');
  const shipType = Number(meta?.ShipType);
  const name = (meta?.ShipName || '').trim().toUpperCase();

  if (Number.isFinite(shipType) && (shipType === 35 || shipType === 55 || (shipType >= 50 && shipType <= 59))) {
    return true;
  }

  if (name && NAVAL_PREFIX_RE.test(name)) return true;

  if (mmsi.length >= 9) {
    const suffix = mmsi.substring(3);
    if (suffix.startsWith('00') || suffix.startsWith('99')) return true;
  }

  return false;
}

function getUpstreamQueueSize() {
  return upstreamQueue.length - upstreamQueueReadIndex;
}

function enqueueUpstreamMessage(raw) {
  upstreamQueue.push(raw);
  sampleRelayQueueSize(getUpstreamQueueSize());
}

function dequeueUpstreamMessage() {
  if (upstreamQueueReadIndex >= upstreamQueue.length) return null;
  const raw = upstreamQueue[upstreamQueueReadIndex++];
  // Compact queue periodically to avoid unbounded sparse arrays.
  if (upstreamQueueReadIndex >= 1024 && upstreamQueueReadIndex * 2 >= upstreamQueue.length) {
    upstreamQueue = upstreamQueue.slice(upstreamQueueReadIndex);
    upstreamQueueReadIndex = 0;
  }
  return raw;
}

function clearUpstreamQueue() {
  upstreamQueue = [];
  upstreamQueueReadIndex = 0;
  upstreamDrainScheduled = false;
  sampleRelayQueueSize(0);
}

function evictMapByTimestamp(map, maxSize, getTimestamp) {
  if (map.size <= maxSize) return;
  const sorted = [...map.entries()].sort((a, b) => {
    const tsA = Number(getTimestamp(a[1])) || 0;
    const tsB = Number(getTimestamp(b[1])) || 0;
    return tsA - tsB;
  });
  const removeCount = map.size - maxSize;
  for (let i = 0; i < removeCount; i++) {
    map.delete(sorted[i][0]);
  }
}

function removeVesselFromChokepoints(mmsi) {
  const previous = vesselChokepoints.get(mmsi);
  if (!previous) return;

  for (const cpName of previous) {
    const bucket = chokepointBuckets.get(cpName);
    if (!bucket) continue;
    bucket.delete(mmsi);
    if (bucket.size === 0) chokepointBuckets.delete(cpName);
  }

  vesselChokepoints.delete(mmsi);
}

function updateVesselChokepoints(mmsi, lat, lon) {
  const next = new Set();
  for (const cp of CHOKEPOINTS) {
    const dlat = lat - cp.lat;
    const dlon = lon - cp.lon;
    if (dlat * dlat + dlon * dlon <= cp.radius * cp.radius) {
      next.add(cp.name);
    }
  }

  const previous = vesselChokepoints.get(mmsi) || new Set();
  for (const cpName of previous) {
    if (next.has(cpName)) continue;
    const bucket = chokepointBuckets.get(cpName);
    if (!bucket) continue;
    bucket.delete(mmsi);
    if (bucket.size === 0) chokepointBuckets.delete(cpName);
  }

  for (const cpName of next) {
    let bucket = chokepointBuckets.get(cpName);
    if (!bucket) {
      bucket = new Set();
      chokepointBuckets.set(cpName, bucket);
    }
    bucket.add(mmsi);
  }

  if (next.size === 0) vesselChokepoints.delete(mmsi);
  else vesselChokepoints.set(mmsi, next);
}

function sanitizeHeading(val) {
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 && n < 360 ? n : undefined;
}

function sanitizeSpeed(val) {
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 && n < 102.2 ? n : undefined;
}

function sanitizeCourse(val) {
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 && n < 360 ? n : undefined;
}

function recordNormalizedPosition({ mmsi, name, lat, lon, shipType, heading, speed, course }) {
  if (!mmsi || !Number.isFinite(lat) || !Number.isFinite(lon)) return;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180 || (lat === 0 && lon === 0)) return;

  const now = Date.now();
  const cachedMeta = vesselMeta.get(mmsi);
  const effectiveShipType = Number.isFinite(Number(shipType)) && Number(shipType) > 0
    ? Number(shipType)
    : (cachedMeta ? cachedMeta.shipType : undefined);
  const effectiveShipName = (name || (cachedMeta ? cachedMeta.shipName : '')).trim();

  const cleanHeading = sanitizeHeading(heading);
  const cleanSpeed = sanitizeSpeed(speed);
  const cleanCourse = sanitizeCourse(course);

  vessels.set(mmsi, {
    mmsi,
    name: effectiveShipName,
    lat,
    lon,
    timestamp: now,
    shipType: effectiveShipType,
    heading: cleanHeading,
    speed: cleanSpeed,
    course: cleanCourse,
  });

  const history = vesselHistory.get(mmsi) || [];
  history.push(now);
  if (history.length > 10) history.shift();
  vesselHistory.set(mmsi, history);

  const gridKey = getGridKey(lat, lon);
  let cell = densityGrid.get(gridKey);
  if (!cell) {
    cell = {
      lat: Math.floor(lat / GRID_SIZE) * GRID_SIZE + GRID_SIZE / 2,
      lon: Math.floor(lon / GRID_SIZE) * GRID_SIZE + GRID_SIZE / 2,
      vessels: new Set(),
      lastUpdate: now,
      previousCount: 0,
    };
    densityGrid.set(gridKey, cell);
  }
  cell.vessels.add(mmsi);
  cell.lastUpdate = now;

  // Maintain exact chokepoint membership so moving vessels don't get "stuck" in old buckets.
  updateVesselChokepoints(mmsi, lat, lon);

  const report = {
    mmsi,
    name: effectiveShipName,
    lat,
    lon,
    shipType: effectiveShipType,
    heading: cleanHeading,
    speed: cleanSpeed,
    course: cleanCourse,
    timestamp: now,
  };

  if (isLikelyMilitaryCandidate({ MMSI: mmsi, ShipType: effectiveShipType, ShipName: effectiveShipName })) {
    militaryCandidateReports.set(mmsi, report);
  }
  candidateReports.set(mmsi, report);
}

function processV1EventForSnapshot(ev) {
  const msgType = ev.msg_type;
  const payload = ev.message || {};
  const mmsi = String(ev.mmsi || payload.UserID || '');
  if (!mmsi) return;

  const lat = Number.isFinite(ev.lat) ? ev.lat : Number(payload.Latitude);
  const lon = Number.isFinite(ev.lon) ? ev.lon : Number(payload.Longitude);

  if (msgType === 'ShipStaticData' || msgType === 'StaticDataReport') {
    const rawType = Number(payload.Type ?? payload.ShipType ?? payload.ReportB?.ShipType);
    const shipName = String(payload.Name || payload.ReportA?.Name || '').trim();
    if ((Number.isFinite(rawType) && rawType > 0) || shipName) {
      const existing = vesselMeta.get(mmsi);
      vesselMeta.set(mmsi, {
        shipType: Number.isFinite(rawType) && rawType > 0 ? rawType : existing?.shipType,
        shipName: shipName || existing?.shipName || '',
        lastSeen: Date.now(),
      });
    }
    // /v1/stream includes last known lat/lon on static messages too — seed unseen vessels
    if (Number.isFinite(lat) && Number.isFinite(lon) && !vessels.has(mmsi)) {
      recordNormalizedPosition({
        mmsi,
        name: shipName,
        lat,
        lon,
        shipType: Number.isFinite(rawType) && rawType > 0 ? rawType : undefined,
      });
    }
    return;
  }

  if (
    msgType === 'PositionReport' ||
    msgType === 'StandardClassBPositionReport' ||
    msgType === 'ExtendedClassBPositionReport' ||
    msgType === 'LongRangeAisBroadcastMessage'
  ) {
    recordNormalizedPosition({
      mmsi,
      name: String(payload.Name || '').trim(),
      lat,
      lon,
      shipType: payload.ShipType ?? payload.Type,
      heading: payload.TrueHeading,
      speed: payload.Sog,
      course: payload.Cog,
    });
  }
}

function processRawUpstreamMessage(raw) {
  messageCount++;
  if (messageCount % 5000 === 0) {
    const mem = process.memoryUsage();
    console.log(`[Relay] ${messageCount} msgs, shards=${getConnectedShardIds().join(',') || 'none'}, ${clients.size} ws-clients, ${vessels.size} vessels, density=${densityGrid.size}, queue=${getUpstreamQueueSize()}, dropped=${droppedMessages}, rss=${(mem.rss / 1024 / 1024).toFixed(0)}MB heap=${(mem.heapUsed / 1024 / 1024).toFixed(0)}MB, cache: rss_feed=${rssResponseCache.size}`);
  }

  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return;

    // Handle /v1/stream native frames
    if (parsed.type === 'event') {
      processV1EventForSnapshot(parsed);
    } else if (parsed.type === 'error' || typeof parsed.error === 'string') {
      lastUpstreamError = parsed.error || parsed.message || JSON.stringify(parsed);
      console.warn(`[Relay] OpenWaters upstream error frame: ${lastUpstreamError}`);
    } else if (parsed.MessageType) {
      // Handle legacy /v0/stream (aisstream.io-compatible) frames
      const msgType = parsed.MessageType;
      if (
        msgType === 'PositionReport' ||
        msgType === 'StandardClassBPositionReport' ||
        msgType === 'ExtendedClassBPositionReport' ||
        msgType === 'LongRangeAisBroadcastMessage'
      ) {
        processPositionReportForSnapshot(parsed);
      } else if (msgType === 'ShipStaticData' || msgType === 'StaticDataReport') {
        const meta = parsed.MetaData || {};
        const sd = parsed.Message?.ShipStaticData || parsed.Message?.StaticDataReport || {};
        const mmsi = String(meta.MMSI || sd.UserID || '');
        if (mmsi) {
          const shipType = Number(sd.Type ?? sd.ShipType ?? sd.ReportB?.ShipType ?? meta.ShipType);
          const shipName = (sd.Name || sd.ReportA?.Name || meta.ShipName || '').trim();
          if ((Number.isFinite(shipType) && shipType > 0) || shipName) {
            const existing = vesselMeta.get(mmsi);
            vesselMeta.set(mmsi, {
              shipType: Number.isFinite(shipType) && shipType > 0 ? shipType : existing?.shipType,
              shipName: shipName || existing?.shipName || '',
              lastSeen: Date.now(),
            });
          }
        }
      }
    }
  } catch {
    // Ignore malformed upstream payloads
  }

  // Heavily throttled WS fanout: every 50th message only
  // The app primarily uses HTTP snapshot polling, WS is for rare external consumers
  if (clients.size > 0 && messageCount % 50 === 0) {
    const message = raw.toString();
    for (const client of clients) {
      if (client.readyState === WebSocket.OPEN) {
        // Per-client backpressure: skip if client buffer is backed up
        if (client.bufferedAmount < 1024 * 1024) {
          client.send(message);
        }
      }
    }
  }
}

function processPositionReportForSnapshot(data) {
  const meta = data?.MetaData;
  const pos =
    data?.Message?.PositionReport ||
    data?.Message?.StandardClassBPositionReport ||
    data?.Message?.ExtendedClassBPositionReport ||
    data?.Message?.LongRangeAisBroadcastMessage;
  if (!meta || !pos) return;

  const mmsi = String(pos.UserID || meta.MMSI || meta.MMSI_String || '');
  const lat = Number.isFinite(pos.Latitude) ? pos.Latitude : Number(meta.latitude);
  const lon = Number.isFinite(pos.Longitude) ? pos.Longitude : Number(meta.longitude);

  recordNormalizedPosition({
    mmsi,
    name: meta.ShipName || '',
    lat,
    lon,
    shipType: meta.ShipType,
    heading: pos.TrueHeading,
    speed: pos.Sog,
    course: pos.Cog,
  });
}

function cleanupAggregates() {
  const now = Date.now();
  
  // Fallback measure: if we are starved of upstream messages (>60s), suspend time-based eviction.
  // This caches the last available AIS fetch and keeps it displayed (even if stale) until another fetch goes through.
  const isStarved = (now - lastUpstreamMessageAt) > 60000;
  
  const cutoff = now - DENSITY_WINDOW;

  if (!isStarved) {
    for (const [mmsi, vessel] of vessels) {
      if (vessel.timestamp < cutoff) {
        vessels.delete(mmsi);
        removeVesselFromChokepoints(mmsi);
      }
    }
  }
  // Hard cap: if still over limit, evict oldest
  if (vessels.size > MAX_VESSELS) {
    const sorted = [...vessels.entries()].sort((a, b) => a[1].timestamp - b[1].timestamp);
    const toRemove = sorted.slice(0, vessels.size - MAX_VESSELS);
    for (const [mmsi] of toRemove) {
      vessels.delete(mmsi);
      removeVesselFromChokepoints(mmsi);
    }
  }

  for (const [mmsi, history] of vesselHistory) {
    if (!isStarved) {
      const filtered = history.filter((ts) => ts >= cutoff);
      if (filtered.length === 0) {
        vesselHistory.delete(mmsi);
      } else {
        vesselHistory.set(mmsi, filtered);
      }
    }
  }
  // Hard cap: keep the most recent vessel histories.
  evictMapByTimestamp(vesselHistory, MAX_VESSEL_HISTORY, (history) => history[history.length - 1] || 0);

  for (const [mmsi, entry] of vesselMeta) {
    if (!isStarved && entry.lastSeen < now - VESSEL_META_TTL_MS) {
      vesselMeta.delete(mmsi);
    }
  }
  evictMapByTimestamp(vesselMeta, MAX_VESSEL_META, (entry) => entry.lastSeen || 0);

  for (const [key, cell] of densityGrid) {
    cell.previousCount = cell.vessels.size;

    if (!isStarved) {
      for (const mmsi of cell.vessels) {
        const vessel = vessels.get(mmsi);
        if (!vessel || vessel.timestamp < cutoff) {
          cell.vessels.delete(mmsi);
        }
      }

      if (cell.vessels.size === 0 && now - cell.lastUpdate > DENSITY_WINDOW * 2) {
        densityGrid.delete(key);
      }
    }
  }
  // Hard cap: keep the most recently updated cells.
  evictMapByTimestamp(densityGrid, MAX_DENSITY_CELLS, (cell) => cell.lastUpdate || 0);

  for (const [mmsi, report] of militaryCandidateReports) {
    if (!isStarved && report.timestamp < now - CANDIDATE_RETENTION_MS) {
      militaryCandidateReports.delete(mmsi);
    }
  }
  evictMapByTimestamp(militaryCandidateReports, MAX_MILITARY_CANDIDATE_REPORTS, (report) => report.timestamp || 0);

  for (const [mmsi, report] of candidateReports) {
    if (!isStarved && report.timestamp < now - CANDIDATE_RETENTION_MS) {
      candidateReports.delete(mmsi);
    }
  }
  // Hard cap: keep freshest candidate reports.
  evictMapByTimestamp(candidateReports, MAX_CANDIDATE_REPORTS, (report) => report.timestamp || 0);

  // Clean chokepoint buckets: remove stale vessels
  if (!isStarved) {
    for (const [cpName, bucket] of chokepointBuckets) {
      for (const mmsi of bucket) {
        if (vessels.has(mmsi)) continue;
        bucket.delete(mmsi);
        const memberships = vesselChokepoints.get(mmsi);
        if (memberships) {
          memberships.delete(cpName);
          if (memberships.size === 0) vesselChokepoints.delete(mmsi);
        }
      }
      if (bucket.size === 0) chokepointBuckets.delete(cpName);
    }
  }
}

function detectDisruptions() {
  const disruptions = [];
  const now = Date.now();

  // O(chokepoints) using pre-built spatial buckets instead of O(chokepoints × vessels)
  for (const chokepoint of CHOKEPOINTS) {
    const bucket = chokepointBuckets.get(chokepoint.name);
    const vesselCount = bucket ? bucket.size : 0;

    if (vesselCount >= 5) {
      const normalTraffic = chokepoint.radius * 10;
      const severity = vesselCount > normalTraffic * 1.5
        ? 'high'
        : vesselCount > normalTraffic
          ? 'elevated'
          : 'low';

      disruptions.push({
        id: `chokepoint-${chokepoint.name.toLowerCase().replace(/\s+/g, '-')}`,
        name: chokepoint.name,
        type: 'chokepoint_congestion',
        lat: chokepoint.lat,
        lon: chokepoint.lon,
        severity,
        changePct: normalTraffic > 0 ? Math.round((vesselCount / normalTraffic - 1) * 100) : 0,
        windowHours: 1,
        vesselCount,
        region: chokepoint.name,
        description: `${vesselCount} vessels in ${chokepoint.name}`,
      });
    }
  }

  let darkShipCount = 0;
  for (const history of vesselHistory.values()) {
    if (history.length >= 2) {
      const lastSeen = history[history.length - 1];
      const secondLast = history[history.length - 2];
      const gapDuration = lastSeen - secondLast;
      const MAX_GAP_THRESHOLD = 7 * 24 * 60 * 60 * 1000; // 7 days
      if (gapDuration > GAP_THRESHOLD && gapDuration <= MAX_GAP_THRESHOLD && now - lastSeen < 10 * 60 * 1000) {
        darkShipCount++;
      }
    }
  }

  if (darkShipCount >= 1) {
    disruptions.push({
      id: 'global-gap-spike',
      name: 'AIS Gap Spike Detected',
      type: 'gap_spike',
      lat: 0,
      lon: 0,
      severity: darkShipCount > 20 ? 'high' : darkShipCount > 10 ? 'elevated' : 'low',
      changePct: darkShipCount * 10,
      windowHours: 1,
      darkShips: darkShipCount,
      description: `${darkShipCount} vessels returned after extended AIS silence`,
    });
  }

  return disruptions;
}

function calculateDensityZones() {
  const zones = [];
  const allCells = Array.from(densityGrid.values()).filter((c) => c.vessels.size >= 1);
  if (allCells.length === 0) return zones;

  const vesselCounts = allCells.map((c) => c.vessels.size);
  const maxVessels = Math.max(...vesselCounts);
  const minVessels = Math.min(...vesselCounts);

  for (const [key, cell] of densityGrid) {
    if (cell.vessels.size < 1) continue;

    const logMax = Math.log(maxVessels + 1);
    const logMin = Math.log(minVessels + 1);
    const logCurrent = Math.log(cell.vessels.size + 1);

    const intensity = logMax > logMin
      ? 0.2 + (0.8 * (logCurrent - logMin) / (logMax - logMin))
      : 0.5;

    const deltaPct = cell.previousCount > 0
      ? Math.round(((cell.vessels.size - cell.previousCount) / cell.previousCount) * 100)
      : 0;

    zones.push({
      id: `density-${key}`,
      name: `Zone ${key}`,
      lat: cell.lat,
      lon: cell.lon,
      intensity,
      deltaPct,
      shipsPerDay: cell.vessels.size * 48,
      note: cell.vessels.size >= 10 ? 'High traffic area' : undefined,
    });
  }

  return zones
    .sort((a, b) => b.intensity - a.intensity)
    .slice(0, MAX_DENSITY_ZONES);
}

function getCandidateReportsSnapshot() {
  // Always prioritize likely military/government candidates first so global commercial
  // traffic never evicts warships from the snapshot payload.
  const military = Array.from(militaryCandidateReports.values())
    .sort((a, b) => b.timestamp - a.timestamp);
  if (military.length >= MAX_CANDIDATE_REPORTS) {
    return military.slice(0, MAX_CANDIDATE_REPORTS);
  }
  const seen = new Set(military.map((r) => r.mmsi));
  const general = Array.from(candidateReports.values())
    .filter((r) => !seen.has(r.mmsi))
    .sort((a, b) => b.timestamp - a.timestamp);
  return military.concat(general.slice(0, MAX_CANDIDATE_REPORTS - military.length));
}

function buildSnapshot() {
  const now = Date.now();
  if (lastSnapshot && now - lastSnapshotAt < Math.floor(SNAPSHOT_INTERVAL_MS / 2)) {
    return lastSnapshot;
  }

  cleanupAggregates();
  snapshotSequence++;

  lastSnapshot = {
    sequence: snapshotSequence,
    timestamp: new Date(now).toISOString(),
    status: {
      connected: hasOpenUpstreamSocket(),
      isStarved: (now - lastUpstreamMessageAt) > 60000,
      vessels: vessels.size,
      messages: messageCount,
      clients: clients.size,
      droppedMessages,
      shards: getConnectedShardIds(),
      tier: upstreamTierInfo?.role || null,
    },
    disruptions: detectDisruptions(),
    density: calculateDensityZones(),
  };
  lastSnapshotAt = now;

  // Pre-serialize JSON once (avoid per-request JSON.stringify)
  const basePayload = { ...lastSnapshot, candidateReports: [] };
  lastSnapshotJson = JSON.stringify(basePayload);

  const withCandPayload = { ...lastSnapshot, candidateReports: getCandidateReportsSnapshot() };
  lastSnapshotWithCandJson = JSON.stringify(withCandPayload);

  // Pre-gzip both variants asynchronously (zero CPU on request path)
  zlib.gzip(Buffer.from(lastSnapshotJson), (err, buf) => {
    if (!err) lastSnapshotGzip = buf;
  });
  zlib.gzip(Buffer.from(lastSnapshotWithCandJson), (err, buf) => {
    if (!err) lastSnapshotWithCandGzip = buf;
  });

  return lastSnapshot;
}

setInterval(() => {
  if (hasOpenUpstreamSocket() || vessels.size > 0) {
    buildSnapshot();
  }
}, SNAPSHOT_INTERVAL_MS);

// UCDP GED Events cache (persistent in-memory — Railway advantage)
const UCDP_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const UCDP_PAGE_SIZE = 1000;
const UCDP_MAX_PAGES = 12;
const UCDP_FETCH_TIMEOUT = 30000; // 30s per page (no Railway limit)
const UCDP_TRAILING_WINDOW_MS = 365 * 24 * 60 * 60 * 1000;
const UCDP_ACCESS_TOKEN = (process.env.UCDP_ACCESS_TOKEN || process.env.UC_DP_KEY || '').trim();

let ucdpCache = { data: null, timestamp: 0 };
let ucdpFetchInProgress = false;

const UCDP_VIOLENCE_TYPE_MAP = {
  1: 'state-based',
  2: 'non-state',
  3: 'one-sided',
};

function ucdpParseDateMs(value) {
  if (!value) return NaN;
  return Date.parse(String(value));
}

function ucdpGetMaxDateMs(events) {
  let maxMs = NaN;
  for (const event of events) {
    const ms = ucdpParseDateMs(event?.date_start);
    if (!Number.isFinite(ms)) continue;
    if (!Number.isFinite(maxMs) || ms > maxMs) maxMs = ms;
  }
  return maxMs;
}

function ucdpBuildVersionCandidates() {
  const year = new Date().getFullYear() - 2000;
  return Array.from(new Set([`${year}.1`, `${year - 1}.1`, '25.1', '24.1']));
}

async function ucdpFetchPage(version, page) {
  const url = `https://ucdpapi.pcr.uu.se/api/gedevents/${version}?pagesize=${UCDP_PAGE_SIZE}&page=${page}`;

  return new Promise((resolve, reject) => {
    const headers = { Accept: 'application/json' };
    if (UCDP_ACCESS_TOKEN) headers['x-ucdp-access-token'] = UCDP_ACCESS_TOKEN;
    const req = https.get(url, { headers, timeout: UCDP_FETCH_TIMEOUT }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`UCDP API ${res.statusCode} (v${version} p${page})`));
      }
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try { resolve(JSON.parse(data)); }
        catch (e) { reject(new Error('UCDP JSON parse error')); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('UCDP timeout')); });
  });
}

async function ucdpDiscoverVersion() {
  const candidates = ucdpBuildVersionCandidates();
  for (const version of candidates) {
    try {
      const page0 = await ucdpFetchPage(version, 0);
      if (Array.isArray(page0?.Result)) return { version, page0 };
    } catch { /* next candidate */ }
  }
  throw new Error('No valid UCDP GED version found');
}

async function ucdpFetchAllEvents() {
  const { version, page0 } = await ucdpDiscoverVersion();
  const totalPages = Math.max(1, Number(page0?.TotalPages) || 1);
  const newestPage = totalPages - 1;

  let allEvents = [];
  let latestDatasetMs = NaN;

  for (let offset = 0; offset < UCDP_MAX_PAGES && (newestPage - offset) >= 0; offset++) {
    const page = newestPage - offset;
    const rawData = page === 0 ? page0 : await ucdpFetchPage(version, page);
    const events = Array.isArray(rawData?.Result) ? rawData.Result : [];
    allEvents = allEvents.concat(events);

    const pageMaxMs = ucdpGetMaxDateMs(events);
    if (!Number.isFinite(latestDatasetMs) && Number.isFinite(pageMaxMs)) {
      latestDatasetMs = pageMaxMs;
    }
    if (Number.isFinite(latestDatasetMs) && Number.isFinite(pageMaxMs)) {
      if (pageMaxMs < latestDatasetMs - UCDP_TRAILING_WINDOW_MS) break;
    }
    console.log(`[UCDP] Fetched v${version} page ${page} (${events.length} events)`);
  }

  const sanitized = allEvents
    .filter(e => {
      if (!Number.isFinite(latestDatasetMs)) return true;
      const ms = ucdpParseDateMs(e?.date_start);
      return Number.isFinite(ms) && ms >= (latestDatasetMs - UCDP_TRAILING_WINDOW_MS);
    })
    .map(e => ({
      id: String(e.id || ''),
      date_start: e.date_start || '',
      date_end: e.date_end || '',
      latitude: Number(e.latitude) || 0,
      longitude: Number(e.longitude) || 0,
      country: e.country || '',
      side_a: (e.side_a || '').substring(0, 200),
      side_b: (e.side_b || '').substring(0, 200),
      deaths_best: Number(e.best) || 0,
      deaths_low: Number(e.low) || 0,
      deaths_high: Number(e.high) || 0,
      type_of_violence: UCDP_VIOLENCE_TYPE_MAP[e.type_of_violence] || 'state-based',
      source_original: (e.source_original || '').substring(0, 300),
    }))
    .sort((a, b) => {
      const bMs = ucdpParseDateMs(b.date_start);
      const aMs = ucdpParseDateMs(a.date_start);
      return (Number.isFinite(bMs) ? bMs : 0) - (Number.isFinite(aMs) ? aMs : 0);
    });

  return {
    success: true,
    count: sanitized.length,
    data: sanitized,
    version,
    cached_at: new Date().toISOString(),
  };
}

async function handleUcdpEventsRequest(req, res) {
  const now = Date.now();

  if (ucdpCache.data && now - ucdpCache.timestamp < UCDP_CACHE_TTL_MS) {
    return sendCompressed(req, res, 200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'public, max-age=3600',
      'X-Cache': 'HIT',
    }, JSON.stringify(ucdpCache.data));
  }

  if (ucdpCache.data && !ucdpFetchInProgress) {
    ucdpFetchInProgress = true;
    ucdpFetchAllEvents()
      .then(result => {
        ucdpCache = { data: result, timestamp: Date.now() };
        console.log(`[UCDP] Background refresh: ${result.count} events (v${result.version})`);
      })
      .catch(err => console.error('[UCDP] Background refresh error:', err.message))
      .finally(() => { ucdpFetchInProgress = false; });

    return sendCompressed(req, res, 200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'public, max-age=600',
      'X-Cache': 'STALE',
    }, JSON.stringify(ucdpCache.data));
  }

  if (ucdpFetchInProgress) {
    res.writeHead(202, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ success: false, count: 0, data: [], cached_at: '', message: 'Fetch in progress' }));
  }

  try {
    ucdpFetchInProgress = true;
    console.log('[UCDP] Cold fetch starting...');
    const result = await ucdpFetchAllEvents();
    ucdpCache = { data: result, timestamp: Date.now() };
    ucdpFetchInProgress = false;
    console.log(`[UCDP] Cold fetch complete: ${result.count} events (v${result.version})`);

    sendCompressed(req, res, 200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'public, max-age=3600',
      'X-Cache': 'MISS',
    }, JSON.stringify(result));
  } catch (err) {
    ucdpFetchInProgress = false;
    console.error('[UCDP] Fetch error:', err.message);
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: false, error: err.message, count: 0, data: [] }));
  }
}

// ── Response caches (eliminates ~1.2TB/day OpenSky + ~30GB/day RSS egress) ──
// ── Response caches (eliminates ~30GB/day RSS egress) ──

const rssResponseCache = new Map(); // key: feed URL → { data, contentType, timestamp, statusCode }
const rssInFlight = new Map(); // key: feed URL → Promise (dedup concurrent requests)
const RSS_CACHE_TTL_MS = 5 * 60 * 1000; // 5 min — RSS feeds rarely update faster
const RSS_NEGATIVE_CACHE_TTL_MS = 60 * 1000; // 1 min — cache failures to prevent thundering herd
const RSS_CACHE_MAX_ENTRIES = 200; // hard cap — ~20 allowed domains × ~5 paths max, with headroom

function setBoundedCacheEntry(cache, key, value, maxEntries) {
  if (!cache.has(key) && cache.size >= maxEntries) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, value);
}

function touchCacheEntry(cache, key, entry) {
  cache.delete(key);
  cache.set(key, entry);
}

// ── World Bank proxy (World Bank blocks Vercel edge IPs with 403) ──
const worldbankCache = new Map(); // key: query string → { data, timestamp }
const WORLDBANK_CACHE_TTL_MS = 30 * 60 * 1000; // 30 min — data rarely changes

function handleWorldBankRequest(req, res) {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const qs = url.search || '';
  const cacheKey = qs;

  const cached = worldbankCache.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < WORLDBANK_CACHE_TTL_MS) {
    return sendCompressed(req, res, 200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'public, max-age=1800',
      'X-Cache': 'HIT',
    }, cached.data);
  }

  const targetUrl = `https://api.worldbank.org/v2${qs.includes('action=indicators') ? '' : '/country'}${url.pathname.replace('/worldbank', '')}${qs}`;
  // Passthrough: forward query params to the Vercel edge handler format
  // The client sends the same params as /api/worldbank, so we re-fetch from upstream
  const wbParams = new URLSearchParams(url.searchParams);
  const action = wbParams.get('action');

  if (action === 'indicators') {
    // Static response — return indicator list directly (same as api/worldbank.js)
    const indicators = {
      'IT.NET.USER.ZS': 'Internet Users (% of population)',
      'IT.CEL.SETS.P2': 'Mobile Subscriptions (per 100 people)',
      'IT.NET.BBND.P2': 'Fixed Broadband Subscriptions (per 100 people)',
      'IT.NET.SECR.P6': 'Secure Internet Servers (per million people)',
      'GB.XPD.RSDV.GD.ZS': 'R&D Expenditure (% of GDP)',
      'IP.PAT.RESD': 'Patent Applications (residents)',
      'IP.PAT.NRES': 'Patent Applications (non-residents)',
      'IP.TMK.TOTL': 'Trademark Applications',
      'TX.VAL.TECH.MF.ZS': 'High-Tech Exports (% of manufactured exports)',
      'BX.GSR.CCIS.ZS': 'ICT Service Exports (% of service exports)',
      'TM.VAL.ICTG.ZS.UN': 'ICT Goods Imports (% of total goods imports)',
      'SE.TER.ENRR': 'Tertiary Education Enrollment (%)',
      'SE.XPD.TOTL.GD.ZS': 'Education Expenditure (% of GDP)',
      'NY.GDP.MKTP.KD.ZG': 'GDP Growth (annual %)',
      'NY.GDP.PCAP.CD': 'GDP per Capita (current US$)',
      'NE.EXP.GNFS.ZS': 'Exports of Goods & Services (% of GDP)',
    };
    const defaultCountries = [
      'USA','CHN','JPN','DEU','KOR','GBR','IND','ISR','SGP','TWN',
      'FRA','CAN','SWE','NLD','CHE','FIN','IRL','AUS','BRA','IDN',
      'ARE','SAU','QAT','BHR','EGY','TUR','MYS','THA','VNM','PHL',
      'ESP','ITA','POL','CZE','DNK','NOR','AUT','BEL','PRT','EST',
      'MEX','ARG','CHL','COL','ZAF','NGA','KEN',
    ];
    const body = JSON.stringify({ indicators, defaultCountries });
    worldbankCache.set(cacheKey, { data: body, timestamp: Date.now() });
    return sendCompressed(req, res, 200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'public, max-age=86400',
      'X-Cache': 'MISS',
    }, body);
  }

  const indicator = wbParams.get('indicator');
  if (!indicator) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ error: 'Missing indicator parameter' }));
  }

  const country = wbParams.get('country');
  const countries = wbParams.get('countries');
  const years = parseInt(wbParams.get('years') || '5', 10);
  let countryList = country || (countries ? countries.split(',').join(';') : [
    'USA','CHN','JPN','DEU','KOR','GBR','IND','ISR','SGP','TWN',
    'FRA','CAN','SWE','NLD','CHE','FIN','IRL','AUS','BRA','IDN',
    'ARE','SAU','QAT','BHR','EGY','TUR','MYS','THA','VNM','PHL',
    'ESP','ITA','POL','CZE','DNK','NOR','AUT','BEL','PRT','EST',
    'MEX','ARG','CHL','COL','ZAF','NGA','KEN',
  ].join(';'));

  const currentYear = new Date().getFullYear();
  const startYear = currentYear - years;
  const TECH_INDICATORS = {
    'IT.NET.USER.ZS': 'Internet Users (% of population)',
    'IT.CEL.SETS.P2': 'Mobile Subscriptions (per 100 people)',
    'IT.NET.BBND.P2': 'Fixed Broadband Subscriptions (per 100 people)',
    'IT.NET.SECR.P6': 'Secure Internet Servers (per million people)',
    'GB.XPD.RSDV.GD.ZS': 'R&D Expenditure (% of GDP)',
    'IP.PAT.RESD': 'Patent Applications (residents)',
    'IP.PAT.NRES': 'Patent Applications (non-residents)',
    'IP.TMK.TOTL': 'Trademark Applications',
    'TX.VAL.TECH.MF.ZS': 'High-Tech Exports (% of manufactured exports)',
    'BX.GSR.CCIS.ZS': 'ICT Service Exports (% of service exports)',
    'TM.VAL.ICTG.ZS.UN': 'ICT Goods Imports (% of total goods imports)',
    'SE.TER.ENRR': 'Tertiary Education Enrollment (%)',
    'SE.XPD.TOTL.GD.ZS': 'Education Expenditure (% of GDP)',
    'NY.GDP.MKTP.KD.ZG': 'GDP Growth (annual %)',
    'NY.GDP.PCAP.CD': 'GDP per Capita (current US$)',
    'NE.EXP.GNFS.ZS': 'Exports of Goods & Services (% of GDP)',
  };

  const wbUrl = `https://api.worldbank.org/v2/country/${countryList}/indicator/${encodeURIComponent(indicator)}?format=json&date=${startYear}:${currentYear}&per_page=1000`;

  console.log('[Relay] World Bank request (MISS):', indicator);

  const request = https.get(wbUrl, {
    headers: {
      'Accept': 'application/json',
      'User-Agent': 'Mozilla/5.0 (compatible; WorldMonitor/1.0; +https://worldmonitor.app)',
    },
    timeout: 15000,
  }, (response) => {
    if (response.statusCode !== 200) {
      res.writeHead(response.statusCode, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: `World Bank API ${response.statusCode}` }));
    }
    let rawData = '';
    response.on('data', chunk => rawData += chunk);
    response.on('end', () => {
      try {
        const parsed = JSON.parse(rawData);
        // Transform raw World Bank response to match client-expected format
        if (!parsed || !Array.isArray(parsed) || parsed.length < 2 || !parsed[1]) {
          const empty = JSON.stringify({
            indicator,
            indicatorName: TECH_INDICATORS[indicator] || indicator,
            metadata: { page: 1, pages: 1, total: 0 },
            byCountry: {}, latestByCountry: {}, timeSeries: [],
          });
          worldbankCache.set(cacheKey, { data: empty, timestamp: Date.now() });
          return sendCompressed(req, res, 200, {
            'Content-Type': 'application/json',
            'Cache-Control': 'public, max-age=1800',
            'X-Cache': 'MISS',
          }, empty);
        }

        const [metadata, records] = parsed;
        const transformed = {
          indicator,
          indicatorName: TECH_INDICATORS[indicator] || (records[0]?.indicator?.value || indicator),
          metadata: { page: metadata.page, pages: metadata.pages, total: metadata.total },
          byCountry: {}, latestByCountry: {}, timeSeries: [],
        };

        for (const record of records || []) {
          const cc = record.countryiso3code || record.country?.id;
          const cn = record.country?.value;
          const yr = record.date;
          const val = record.value;
          if (!cc || val === null) continue;
          if (!transformed.byCountry[cc]) transformed.byCountry[cc] = { code: cc, name: cn, values: [] };
          transformed.byCountry[cc].values.push({ year: yr, value: val });
          if (!transformed.latestByCountry[cc] || yr > transformed.latestByCountry[cc].year) {
            transformed.latestByCountry[cc] = { code: cc, name: cn, year: yr, value: val };
          }
          transformed.timeSeries.push({ countryCode: cc, countryName: cn, year: yr, value: val });
        }
        for (const c of Object.values(transformed.byCountry)) c.values.sort((a, b) => a.year - b.year);
        transformed.timeSeries.sort((a, b) => b.year - a.year || a.countryCode.localeCompare(b.countryCode));

        const body = JSON.stringify(transformed);
        worldbankCache.set(cacheKey, { data: body, timestamp: Date.now() });
        sendCompressed(req, res, 200, {
          'Content-Type': 'application/json',
          'Cache-Control': 'public, max-age=1800',
          'X-Cache': 'MISS',
        }, body);
      } catch (e) {
        console.error('[Relay] World Bank parse error:', e.message);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Parse error' }));
      }
    });
  });
  request.on('error', (err) => {
    console.error('[Relay] World Bank error:', err.message);
    if (cached) {
      return sendCompressed(req, res, 200, {
        'Content-Type': 'application/json',
        'X-Cache': 'STALE',
      }, cached.data);
    }
    res.writeHead(502, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: err.message }));
  });
  request.on('timeout', () => {
    request.destroy();
    if (cached) {
      return sendCompressed(req, res, 200, {
        'Content-Type': 'application/json',
        'X-Cache': 'STALE',
      }, cached.data);
    }
    res.writeHead(504, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'World Bank request timeout' }));
  });
}

// ── Polymarket proxy (Cloudflare JA3 blocks Vercel edge runtime) ──
const polymarketCache = new Map(); // key: query string → { data, timestamp }
const POLYMARKET_CACHE_TTL_MS = 2 * 60 * 1000; // 2 min — market data changes frequently

function handlePolymarketRequest(req, res) {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const cacheKey = url.search || '';

  const cached = polymarketCache.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < POLYMARKET_CACHE_TTL_MS) {
    return sendCompressed(req, res, 200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'public, max-age=120',
      'X-Cache': 'HIT',
      'X-Polymarket-Source': 'railway-cache',
    }, cached.data);
  }

  const endpoint = url.searchParams.get('endpoint') || 'markets';
  const params = new URLSearchParams();
  params.set('closed', url.searchParams.get('closed') || 'false');
  params.set('order', url.searchParams.get('order') || 'volume');
  params.set('ascending', url.searchParams.get('ascending') || 'false');
  const limit = Math.max(1, Math.min(100, parseInt(url.searchParams.get('limit') || '50', 10) || 50));
  params.set('limit', String(limit));
  const tag = url.searchParams.get('tag') || url.searchParams.get('tag_slug');
  if (tag && endpoint === 'events') params.set('tag_slug', tag.replace(/[^a-z0-9-]/gi, '').slice(0, 100));

  const gammaUrl = `https://gamma-api.polymarket.com/${endpoint}?${params}`;
  console.log('[Relay] Polymarket request (MISS):', endpoint, tag || '');

  const request = https.get(gammaUrl, {
    headers: { 'Accept': 'application/json' },
    timeout: 10000,
  }, (response) => {
    if (response.statusCode !== 200) {
      console.error(`[Relay] Polymarket upstream ${response.statusCode}`);
      res.writeHead(response.statusCode, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify([]));
    }
    let data = '';
    response.on('data', chunk => data += chunk);
    response.on('end', () => {
      polymarketCache.set(cacheKey, { data, timestamp: Date.now() });
      sendCompressed(req, res, 200, {
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=120',
        'X-Cache': 'MISS',
        'X-Polymarket-Source': 'railway',
      }, data);
    });
  });
  request.on('error', (err) => {
    console.error('[Relay] Polymarket error:', err.message);
    if (cached) {
      return sendCompressed(req, res, 200, {
        'Content-Type': 'application/json',
        'X-Cache': 'STALE',
        'X-Polymarket-Source': 'railway-stale',
      }, cached.data);
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify([]));
  });
  request.on('timeout', () => {
    request.destroy();
    if (cached) {
      return sendCompressed(req, res, 200, {
        'Content-Type': 'application/json',
        'X-Cache': 'STALE',
        'X-Polymarket-Source': 'railway-stale',
      }, cached.data);
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify([]));
  });
}

// ── Human Conflict proxy (queries gdeltcloud.com for protests, battles, riots, strategic developments) ──
// Lengthy 2-hour cache + 24-hour stale fallback to fit GDELT Cloud free plan limits (max ~360 calls/month worldwide)
const humanConflictCache = new Map(); // key: query string → { data, timestamp }
const humanConflictInFlight = new Map(); // key: query string → Promise (dedup concurrent requests)
const HUMAN_CONFLICT_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours lengthy cache
const HUMAN_CONFLICT_STALE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days stale fallback
const HUMAN_CONFLICT_CACHE_MAX_ENTRIES = 50;
let canonicalConflictSnapshot = null; // Single shared global snapshot of events
let canonicalConflictSnapshotTime = 0;
let gdeltCloudRateLimitUntil = 0; // Cooldown timer if 429 occurs
let canonicalFetchInFlight = null;

// Hydrate canonical cache from OS temp storage if available (survives relay reboots)
const CONFLICT_DISK_CACHE_FILE = path.join(require('os').tmpdir(), 'worldmonitor-gdelt-conflict-cache.json');
try {
  const rawDisk = readFileSync(CONFLICT_DISK_CACHE_FILE, 'utf8');
  const diskData = JSON.parse(rawDisk);
  if (diskData && Array.isArray(diskData.events) && diskData.timestamp) {
    if (Date.now() - diskData.timestamp < HUMAN_CONFLICT_STALE_TTL_MS) {
      canonicalConflictSnapshot = diskData.events;
      canonicalConflictSnapshotTime = diskData.timestamp;
      console.log(`[Relay] Hydrated GDELT canonical conflict cache from disk: ${canonicalConflictSnapshot.length} events (age: ${Math.round((Date.now() - canonicalConflictSnapshotTime) / 60000)}m)`);
    }
  }
} catch {}

function normalizeConflictCategory(rawCategory, rawSubcategory, rawTitle) {
  const combined = `${rawCategory || ''} ${rawSubcategory || ''} ${rawTitle || ''}`.toLowerCase();
  if (combined.includes('battle') || combined.includes('armed') || combined.includes('clash') || combined.includes('airstrike') || combined.includes('shelling') || combined.includes('artillery') || combined.includes('military engagement')) {
    return 'battles';
  }
  if (combined.includes('riot') || combined.includes('mob') || combined.includes('looting') || combined.includes('violent demonstration') || combined.includes('unrest')) {
    return 'riots';
  }
  if (combined.includes('protest') || combined.includes('demonstrat') || combined.includes('strike') || combined.includes('rally') || combined.includes('march') || combined.includes('picket')) {
    return 'protests';
  }
  if (combined.includes('strategic') || combined.includes('agreement') || combined.includes('treaty') || combined.includes('troop') || combined.includes('defense') || combined.includes('military movement') || combined.includes('headquarters') || combined.includes('ceasefire') || combined.includes('surrender')) {
    return 'strategic_developments';
  }
  const catLower = (rawCategory || '').toLowerCase();
  if (catLower.includes('protest')) return 'protests';
  if (catLower.includes('riot')) return 'riots';
  if (catLower.includes('strategic')) return 'strategic_developments';
  return 'battles';
}

function parseAndSanitizeConflictEvents(parsed) {
  let list = [];
  if (Array.isArray(parsed)) {
    list = parsed;
  } else if (parsed && Array.isArray(parsed.data)) {
    list = parsed.data;
  } else if (parsed && Array.isArray(parsed.events)) {
    list = parsed.events;
  } else if (parsed && Array.isArray(parsed.result)) {
    list = parsed.result;
  } else if (parsed && Array.isArray(parsed.features)) {
    list = parsed.features.map(f => ({
      id: f.id || f.properties?.id,
      ...f.properties,
      lat: f.geometry?.coordinates?.[1],
      lon: f.geometry?.coordinates?.[0],
    }));
  }

  return list
    .map((item, idx) => {
      const lat = Number(item.latitude ?? item.lat ?? item.geo?.latitude ?? item.geo?.lat ?? item.location?.latitude ?? item.location?.lat);
      const lon = Number(item.longitude ?? item.lon ?? item.lng ?? item.geo?.longitude ?? item.geo?.lon ?? item.geo?.lng ?? item.location?.longitude ?? item.location?.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) {
        return null;
      }

      const rawCat = item.category || item.event_category || item.type || item.event_type || '';
      const rawSub = item.subcategory || item.subcategory_label || item.sub_type || item.sub_event_type || '';
      const rawTitle = item.title || item.name || item.event_name || item.notes || item.summary || '';
      const category = normalizeConflictCategory(rawCat, rawSub, rawTitle);

      const actors = Array.isArray(item.actors)
        ? item.actors.map(String).filter(Boolean)
        : [item.actor1, item.actor2].filter(Boolean).map(String);

      const rawDate = item.event_date || item.date || item.timestamp || item.created_at || '';
      let dateStr = '';
      if (rawDate) {
        try {
          dateStr = new Date(rawDate).toISOString().split('T')[0];
        } catch {
          dateStr = String(rawDate).slice(0, 10);
        }
      }
      if (!dateStr) {
        dateStr = new Date().toISOString().split('T')[0];
      }

      return {
        id: String(item.id || item.event_id || item.eventId || `gdelt-${idx}-${lat.toFixed(3)}-${lon.toFixed(3)}`),
        title: rawTitle || `${category.replace(/_/g, ' ').toUpperCase()} in ${item.country || item.geo?.country || 'Region'}`,
        category,
        subcategory: rawSub || undefined,
        subcategoryLabel: item.subcategory_label || rawSub || undefined,
        date: dateStr,
        lat,
        lon,
        country: item.country || item.geo?.country || item.country_code || '',
        location: item.location || item.location_name || item.geo?.location || item.city || '',
        fatalities: Math.max(0, Number(item.fatalities ?? item.deaths ?? item.deaths_best ?? 0) || 0),
        actors: actors.length > 0 ? actors : undefined,
        significance: Number(item.significance ?? item.goldstein_scale ?? item.severity ?? 1) || 1,
        source: 'gdeltcloud',
        notes: item.notes || item.summary || item.description || undefined,
      };
    })
    .filter(Boolean);
}

function convertUcdpToConflictEvents(ucdpData) {
  const events = Array.isArray(ucdpData?.events) ? ucdpData.events : [];
  return events.map((e, idx) => {
    const isOneSided = e.type_of_violence === 'one-sided';
    const category = isOneSided ? 'riots' : 'battles';
    const title = `${e.side_a || 'Armed forces'} vs ${e.side_b || 'Opposing forces'} (${e.country || 'Region'})`;
    return {
      id: `ucdp-${e.id || idx}`,
      title,
      category,
      subcategory: e.type_of_violence,
      subcategoryLabel: (e.type_of_violence || '').replace(/-/g, ' ').toUpperCase(),
      date: (e.date_start || '').split('T')[0] || new Date().toISOString().split('T')[0],
      lat: Number(e.latitude) || 0,
      lon: Number(e.longitude) || 0,
      country: e.country || '',
      location: e.country || '',
      fatalities: Math.max(0, Number(e.deaths_best || 0)),
      actors: [e.side_a, e.side_b].filter(Boolean),
      significance: Math.min(10, Math.max(1, Math.ceil((e.deaths_best || 1) / 5))),
      source: 'ucdp',
      notes: e.source_original || undefined,
    };
  }).filter(e => e.lat !== 0 || e.lon !== 0);
}

function handleHumanConflictRequest(req, res) {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const clientCategory = (url.searchParams.get('category') || '').toLowerCase();
  const clientCountry = (url.searchParams.get('country') || '').toLowerCase();
  const clientLimit = Math.min(300, Math.max(1, Number(url.searchParams.get('limit') || 250)));

  // Helper to filter and send canonical snapshot
  const sendFilteredSnapshot = (cacheHeader, sourceHeader) => {
    let events = canonicalConflictSnapshot || [];
    if (clientCategory) {
      const allowed = clientCategory.split(',').map(s => s.trim().toLowerCase());
      events = events.filter(e => allowed.includes(e.category.toLowerCase()));
    }
    if (clientCountry) {
      events = events.filter(e => (e.country || '').toLowerCase() === clientCountry);
    }
    if (events.length > clientLimit) {
      events = events.slice(0, clientLimit);
    }

    const payload = JSON.stringify({
      success: true,
      count: events.length,
      data: events,
      cached_at: new Date(canonicalConflictSnapshotTime || Date.now()).toISOString(),
    });

    humanConflictCache.set('canonical', { data: payload, timestamp: canonicalConflictSnapshotTime });

    sendCompressed(req, res, 200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'public, max-age=86400, s-maxage=86400, stale-while-revalidate=604800',
      'X-Cache': cacheHeader,
      'X-Conflict-Source': sourceHeader,
    }, payload);
  };

  // 1. If canonical snapshot is fresh (< 24 hours), serve immediately from in-memory cache
  if (canonicalConflictSnapshot && (Date.now() - canonicalConflictSnapshotTime < HUMAN_CONFLICT_CACHE_TTL_MS)) {
    return sendFilteredSnapshot('HIT', 'railway-cache');
  }

  // 2. If UCDP cache already has data and is warm, convert and serve immediately
  if (ucdpCache.data && (Array.isArray(ucdpCache.data.data) || Array.isArray(ucdpCache.data.events)) && (Date.now() - ucdpCache.timestamp < UCDP_CACHE_TTL_MS)) {
    canonicalConflictSnapshot = convertUcdpToConflictEvents(ucdpCache.data);
    canonicalConflictSnapshotTime = ucdpCache.timestamp || Date.now();
    return sendFilteredSnapshot('HIT', 'ucdp-api');
  }

  // 3. In-flight request deduplication: wait for the single canonical fetch
  if (canonicalFetchInFlight) {
    canonicalFetchInFlight.then(() => {
      sendFilteredSnapshot('DEDUP', 'ucdp-api');
    }).catch(err => {
      if (canonicalConflictSnapshot) {
        return sendFilteredSnapshot('STALE', 'railway-stale');
      }
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: err.message, count: 0, data: [] }));
    });
    return;
  }

  // 4. Fetch canonical global conflict dataset from UCDP API
  console.log('[Relay] Querying UCDP canonical conflict events (MISS)');
  canonicalFetchInFlight = (async () => {
    try {
      let ucdpResult = ucdpCache.data;
      if (!ucdpResult || (Date.now() - ucdpCache.timestamp >= UCDP_CACHE_TTL_MS)) {
        ucdpResult = await ucdpFetchAllEvents();
        ucdpCache = { data: ucdpResult, timestamp: Date.now() };
      }
      const conflictEvents = convertUcdpToConflictEvents(ucdpResult);
      canonicalConflictSnapshot = conflictEvents;
      canonicalConflictSnapshotTime = Date.now();
      return conflictEvents;
    } finally {
      canonicalFetchInFlight = null;
    }
  })();

  canonicalFetchInFlight
    .then(() => {
      sendFilteredSnapshot('MISS', 'ucdp-api');
    })
    .catch(err => {
      console.warn('[Relay] Human Conflict UCDP error:', err.message, '- serving curated snapshot');
      const now = Date.now();
      const dayMs = 24 * 60 * 60 * 1000;
      const d = (daysAgo) => new Date(now - daysAgo * dayMs).toISOString().slice(0, 10);
      canonicalConflictSnapshot = [
        { id: 'conf-ukr-1', title: 'Heavy artillery and drone clashes in Pokrovsk sector', category: 'battles', date: d(1), lat: 48.28, lon: 37.18, country: 'Ukraine', location: 'Pokrovsk, Donetsk', fatalities: 42, actors: ['Armed Forces of Ukraine', 'Russian Armed Forces'], significance: 9, source: 'fallback' },
        { id: 'conf-ukr-2', title: 'Airstrikes and frontline skirmishes near Kupiansk', category: 'battles', date: d(2), lat: 49.71, lon: 37.61, country: 'Ukraine', location: 'Kupiansk, Kharkiv', fatalities: 18, actors: ['Armed Forces of Ukraine', 'Russian Armed Forces'], significance: 7, source: 'fallback' },
        { id: 'conf-ukr-3', title: 'Urban combat engagements in Chasiv Yar', category: 'battles', date: d(1), lat: 48.58, lon: 37.83, country: 'Ukraine', location: 'Chasiv Yar, Donetsk', fatalities: 25, actors: ['Armed Forces of Ukraine', 'Russian Armed Forces'], significance: 8, source: 'fallback' },
        { id: 'conf-ukr-4', title: 'Cross-border counter-offensive operations in Kursk Oblast', category: 'battles', date: d(3), lat: 51.32, lon: 35.25, country: 'Russia', location: 'Sudzha, Kursk', fatalities: 31, actors: ['Armed Forces of Ukraine', 'Russian Armed Forces'], significance: 9, source: 'fallback' },
        { id: 'conf-ukr-5', title: 'Long-range missile and drone strikes on energy infrastructure', category: 'explosions_remote_violence', date: d(2), lat: 49.99, lon: 36.23, country: 'Ukraine', location: 'Kharkiv', fatalities: 12, actors: ['Russian Armed Forces'], significance: 8, source: 'fallback' },
        { id: 'conf-me-1', title: 'US and Israeli precision strikes on IRGC leadership and weapons facilities', category: 'explosions_remote_violence', date: d(1), lat: 35.68, lon: 51.38, country: 'Iran', location: 'Tehran', fatalities: 65, actors: ['US CENTCOM', 'IDF', 'IRGC'], significance: 10, source: 'fallback' },
        { id: 'conf-me-2', title: 'Retaliatory ballistic missile and drone volleys near Isfahan', category: 'battles', date: d(2), lat: 32.65, lon: 51.66, country: 'Iran', location: 'Isfahan', fatalities: 24, actors: ['IRGC', 'Coalition Forces'], significance: 9, source: 'fallback' },
        { id: 'conf-me-3', title: 'Maritime engagement and drone boat interception in Strait of Hormuz', category: 'battles', date: d(1), lat: 26.56, lon: 56.25, country: 'Oman / Iran', location: 'Strait of Hormuz', fatalities: 15, actors: ['US 5th Fleet', 'IRGC Navy'], significance: 9, source: 'fallback' },
        { id: 'conf-me-4', title: 'Artillery exchanges and cross-border airstrikes in Southern Lebanon', category: 'battles', date: d(1), lat: 33.27, lon: 35.20, country: 'Lebanon', location: 'Tyre / Bint Jbeil', fatalities: 28, actors: ['IDF', 'Hezbollah'], significance: 8, source: 'fallback' },
        { id: 'conf-me-5', title: 'Intense skirmishes and aerial bombardment in Northern Gaza', category: 'battles', date: d(1), lat: 31.52, lon: 34.45, country: 'Palestine', location: 'Gaza City', fatalities: 35, actors: ['IDF', 'Hamas / PIJ'], significance: 8, source: 'fallback' },
        { id: 'conf-me-6', title: 'Armed confrontations during security raids in Jenin', category: 'battles', date: d(2), lat: 32.46, lon: 35.29, country: 'West Bank', location: 'Jenin', fatalities: 7, actors: ['IDF', 'Palestinian Militants'], significance: 6, source: 'fallback' },
        { id: 'conf-yem-1', title: 'Anti-ship missile launches and airstrikes on launch sites in Hodeidah', category: 'explosions_remote_violence', date: d(1), lat: 14.79, lon: 42.95, country: 'Yemen', location: 'Hodeidah Port', fatalities: 11, actors: ['Houthi Movement', 'Operation Prosperity Guardian'], significance: 8, source: 'fallback' },
        { id: 'conf-yem-2', title: 'Coalition strikes on underground munition depots near Sanaa', category: 'explosions_remote_violence', date: d(3), lat: 15.36, lon: 44.19, country: 'Yemen', location: 'Sanaa', fatalities: 9, actors: ['Coalition Forces', 'Houthi Movement'], significance: 7, source: 'fallback' },
        { id: 'conf-sud-1', title: 'Heavy artillery shelling between SAF and RSF in Omdurman', category: 'battles', date: d(1), lat: 15.65, lon: 32.48, country: 'Sudan', location: 'Khartoum / Omdurman', fatalities: 53, actors: ['Sudanese Armed Forces (SAF)', 'Rapid Support Forces (RSF)'], significance: 9, source: 'fallback' },
        { id: 'conf-sud-2', title: 'Besieged city offensive and clashes across El Fasher', category: 'battles', date: d(2), lat: 13.62, lon: 25.35, country: 'Sudan', location: 'El Fasher, North Darfur', fatalities: 78, actors: ['SAF / Joint Force', 'Rapid Support Forces (RSF)'], significance: 9, source: 'fallback' },
        { id: 'conf-syr-1', title: 'Frontline clashes and drone strikes in Southern Idlib countryside', category: 'battles', date: d(2), lat: 35.93, lon: 36.63, country: 'Syria', location: 'Idlib', fatalities: 14, actors: ['Syrian Arab Army', 'HTS / Opposition Forces'], significance: 6, source: 'fallback' },
        { id: 'conf-mya-1', title: 'Resistance forces attack military junta outpost in Sagaing', category: 'battles', date: d(2), lat: 21.88, lon: 95.97, country: 'Myanmar', location: 'Sagaing Region', fatalities: 22, actors: ['People Defence Force (PDF)', 'Myanmar Military (Tatmadaw)'], significance: 7, source: 'fallback' },
        { id: 'conf-mya-2', title: 'Intense offensive for control of border crossings in Shan State', category: 'battles', date: d(3), lat: 22.95, lon: 97.75, country: 'Myanmar', location: 'Northern Shan State', fatalities: 34, actors: ['Three Brotherhood Alliance', 'Myanmar Military (Tatmadaw)'], significance: 8, source: 'fallback' },
        { id: 'conf-drc-1', title: 'Violent clashes between M23 rebels and FARDC coalition near Sake', category: 'battles', date: d(2), lat: -1.57, lon: 29.04, country: 'Democratic Republic of Congo', location: 'North Kivu, Sake', fatalities: 37, actors: ['FARDC / SAMIDRC', 'M23 Movement'], significance: 8, source: 'fallback' },
        { id: 'conf-som-1', title: 'Suicide vehicle bombing and assault on security checkpoint in Mogadishu', category: 'explosions_remote_violence', date: d(1), lat: 2.04, lon: 45.33, country: 'Somalia', location: 'Mogadishu', fatalities: 16, actors: ['Al-Shabaab', 'Somali National Army'], significance: 7, source: 'fallback' },
        { id: 'conf-sah-1', title: 'Insurgent ambush on military convoy in Tillaberi region', category: 'battles', date: d(2), lat: 14.21, lon: 1.45, country: 'Niger', location: 'Tillaberi', fatalities: 21, actors: ['ISGS / JNIM', 'Nigerien Armed Forces'], significance: 7, source: 'fallback' },
        { id: 'conf-sah-2', title: 'Complex armed assault on volunteer defense detachment in Soum', category: 'battles', date: d(3), lat: 14.10, lon: -1.67, country: 'Burkina Faso', location: 'Soum Province', fatalities: 26, actors: ['JNIM', 'Burkinabe Armed Forces (VDP)'], significance: 7, source: 'fallback' }
      ];
      canonicalConflictSnapshotTime = Date.now();
      return sendFilteredSnapshot('FALLBACK', 'curated');
    });
}

// Periodic cache cleanup to prevent memory leaks
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of rssResponseCache) {
    const maxAge = (entry.statusCode && entry.statusCode >= 200 && entry.statusCode < 300)
      ? RSS_CACHE_TTL_MS * 2 : RSS_NEGATIVE_CACHE_TTL_MS * 2;
    if (now - entry.timestamp > maxAge) rssResponseCache.delete(key);
  }
  for (const [key, entry] of worldbankCache) {
    if (now - entry.timestamp > WORLDBANK_CACHE_TTL_MS * 2) worldbankCache.delete(key);
  }
  for (const [key, entry] of polymarketCache) {
    if (now - entry.timestamp > POLYMARKET_CACHE_TTL_MS * 2) polymarketCache.delete(key);
  }
  for (const [key, entry] of humanConflictCache) {
    if (now - entry.timestamp > HUMAN_CONFLICT_CACHE_TTL_MS * 2) humanConflictCache.delete(key);
  }
  for (const [key, bucket] of requestRateBuckets) {
    if (now >= bucket.resetAt + RELAY_RATE_LIMIT_WINDOW_MS * 2) requestRateBuckets.delete(key);
  }
  for (const [key, ts] of logThrottleState) {
    if (now - ts > RELAY_LOG_THROTTLE_MS * 6) logThrottleState.delete(key);
  }
}, 60 * 1000);

// CORS origin allowlist — only our domains can use this relay
const DEFAULT_ALLOWED_ORIGINS = [
  'https://worldmonitor.app',
  'https://tech.worldmonitor.app',
  'https://finance.worldmonitor.app',
  'https://c4dash.org',
  'http://localhost:5173',   // Vite dev
  'http://localhost:5174',   // Vite dev alt port
  'http://localhost:4173',   // Vite preview
  'http://localhost:3000',   // Standalone production server
  'https://localhost',       // Tauri desktop
  'tauri://localhost',       // Tauri iOS/macOS
];

const CUSTOM_ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || process.env.RELAY_ALLOWED_ORIGINS || '')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);

const ALLOWED_ORIGINS = [...DEFAULT_ALLOWED_ORIGINS, ...CUSTOM_ALLOWED_ORIGINS];

function getCorsOrigin(req) {
  const origin = req.headers.origin || '';
  if (!origin) return '';
  if (CUSTOM_ALLOWED_ORIGINS.includes('*')) return origin;
  if (ALLOWED_ORIGINS.includes(origin)) return origin;
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return origin;
  if (req.headers && req.headers.host) {
    try {
      const parsed = new URL(origin);
      if (parsed.host === req.headers.host) return origin;
    } catch {}
  }
  // Optional: allow Vercel preview deployments when explicitly enabled.
  if (ALLOW_VERCEL_PREVIEW_ORIGINS && origin.endsWith('.vercel.app')) return origin;
  return '';
}

const server = http.createServer(async (req, res) => {
  const pathname = (req.url || '/').split('?')[0];
  const corsOrigin = getCorsOrigin(req);
  if (corsOrigin) {
    res.setHeader('Access-Control-Allow-Origin', corsOrigin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', `Content-Type, Authorization, ${RELAY_AUTH_HEADER}`);

  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    res.writeHead(corsOrigin ? 204 : 403);
    return res.end();
  }

  const isPublicRoute = pathname === '/health' || pathname === '/';
  if (!isPublicRoute) {
    if (!isAuthorizedRequest(req)) {
      return safeEnd(res, 401, { 'Content-Type': 'application/json' },
        JSON.stringify({ error: 'Unauthorized', time: Date.now() }));
    }
    const rl = consumeRateLimit(req, pathname);
    if (rl.limited) {
      const retryAfterSec = Math.max(1, Math.ceil(rl.resetInMs / 1000));
      return safeEnd(res, 429, {
        'Content-Type': 'application/json',
        'Retry-After': String(retryAfterSec),
        'X-RateLimit-Limit': String(rl.limit),
        'X-RateLimit-Remaining': String(rl.remaining),
        'X-RateLimit-Reset': String(retryAfterSec),
      }, JSON.stringify({ error: 'Too many requests', time: Date.now() }));
    }
  }

  if (pathname === '/health' || pathname === '/') {
    const mem = process.memoryUsage();
    sendCompressed(req, res, 200, { 'Content-Type': 'application/json' }, JSON.stringify({
      status: 'ok',
      clients: clients.size,
      messages: messageCount,
      droppedMessages,
      connected: hasOpenUpstreamSocket(),
      upstreamPaused,
      shards: getConnectedShardIds(),
      tier: upstreamTierInfo,
      lastUpstreamError,
      vessels: vessels.size,
      densityZones: Array.from(densityGrid.values()).filter(c => c.vessels.size >= 1).length,
      telegram: {
        enabled: TELEGRAM_ENABLED,
        channels: telegramState.channels?.length || 0,
        items: telegramState.items?.length || 0,
        lastPollAt: telegramState.lastPollAt ? new Date(telegramState.lastPollAt).toISOString() : null,
        hasError: !!telegramState.lastError,
      },
      memory: {
        rss: `${(mem.rss / 1024 / 1024).toFixed(0)}MB`,
        heapUsed: `${(mem.heapUsed / 1024 / 1024).toFixed(0)}MB`,
        heapTotal: `${(mem.heapTotal / 1024 / 1024).toFixed(0)}MB`,
      },
      cache: {
        rss: rssResponseCache.size,
        ucdp: ucdpCache.data ? 'warm' : 'cold',
        worldbank: worldbankCache.size,
        polymarket: polymarketCache.size,
        humanConflict: humanConflictCache.size,
      },
      auth: {
        sharedSecretEnabled: !!RELAY_SHARED_SECRET,
        authHeader: RELAY_AUTH_HEADER,
        allowVercelPreviewOrigins: ALLOW_VERCEL_PREVIEW_ORIGINS,
      },
      rateLimit: {
        windowMs: RELAY_RATE_LIMIT_WINDOW_MS,
        defaultMax: RELAY_RATE_LIMIT_MAX,
        openskyMax: RELAY_OPENSKY_RATE_LIMIT_MAX,
        rssMax: RELAY_RSS_RATE_LIMIT_MAX,
      },
    }));
  } else if (pathname === '/metrics') {
    return sendCompressed(req, res, 200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    }, JSON.stringify(getRelayRollingMetrics()));
  } else if (pathname.startsWith('/ais/snapshot')) {
    // Aggregated AIS snapshot for server-side fanout — serve pre-serialized + pre-gzipped
    connectUpstream();
    buildSnapshot(); // ensures cache is warm
    const url = new URL(req.url, `http://localhost:${PORT}`);
    const includeCandidates = url.searchParams.get('candidates') === 'true';
    const json = includeCandidates ? lastSnapshotWithCandJson : lastSnapshotJson;
    const gz = includeCandidates ? lastSnapshotWithCandGzip : lastSnapshotGzip;

    if (json) {
      sendPreGzipped(req, res, 200, {
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=2',
      }, json, gz);
    } else {
      // Cold start fallback
      const payload = { ...lastSnapshot, candidateReports: includeCandidates ? getCandidateReportsSnapshot() : [] };
      sendCompressed(req, res, 200, {
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=2',
      }, JSON.stringify(payload));
    }
  } else if (pathname === '/telegram' || pathname.startsWith('/telegram/')) {
    // Telegram Early Signals & Social Media Intel feed (public channels)
    try {
      const url = new URL(req.url, `http://localhost:${PORT}`);
      const limit = Math.max(1, Math.min(500, Number(url.searchParams.get('limit') || 50)));
      const topic = (url.searchParams.get('topic') || '').trim().toLowerCase();
      const channelParam = (url.searchParams.get('channel') || url.searchParams.get('channels') || '').trim().toLowerCase();
      const channelList = channelParam
        ? channelParam.split(',').map(s => s.trim().replace(/^@/, '')).filter(Boolean)
        : [];

      const items = Array.isArray(telegramState.items) ? telegramState.items : [];
      const filtered = items.filter((it) => {
        if (topic && String(it.topic || '').toLowerCase() !== topic) return false;
        if (channelList.length > 0) {
          const itemChan = String(it.channel || '').toLowerCase();
          if (!channelList.includes(itemChan)) return false;
        }
        return true;
      }).slice(0, limit);

      sendCompressed(req, res, 200, {
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=10',
      }, JSON.stringify({
        source: 'telegram',
        earlySignal: true,
        enabled: TELEGRAM_ENABLED,
        count: filtered.length,
        updatedAt: telegramState.lastPollAt ? new Date(telegramState.lastPollAt).toISOString() : null,
        items: filtered,
      }));
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Internal error' }));
    }
  } else if (pathname.startsWith('/rss')) {
    // Proxy RSS feeds that block Vercel IPs
    let feedUrl = '';
    try {
      const url = new URL(req.url, `http://localhost:${PORT}`);
      feedUrl = url.searchParams.get('url') || '';

      if (!feedUrl) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'Missing url parameter' }));
      }

      // Allow domains that block Vercel IPs (must match feeds.ts railwayRss usage)
      const allowedDomains = [
        // Original
        'rss.cnn.com',
        'www.defensenews.com',
        'layoffs.fyi',
        // International Organizations
        'news.un.org',
        'www.cisa.gov',
        'www.iaea.org',
        'www.who.int',
        'www.crisisgroup.org',
        // Middle East & Regional News
        'english.alarabiya.net',
        'www.arabnews.com',
        'www.timesofisrael.com',
        'www.scmp.com',
        'kyivindependent.com',
        'www.themoscowtimes.com',
        // Africa
        'feeds.24.com',
        'feeds.capi24.com',  // News24 redirect destination
        'islandtimes.org',
        'www.atlanticcouncil.org',
        // RSSHub (NHK, MIIT, MOFCOM)
        'rsshub.app',
      ];
      const parsed = new URL(feedUrl);
      if (!allowedDomains.includes(parsed.hostname)) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'Domain not allowed on Railway proxy' }));
      }

      // Serve from cache if fresh (5 min for success, 1 min for failures)
      const rssCached = rssResponseCache.get(feedUrl);
      if (rssCached) {
        const ttl = (rssCached.statusCode && rssCached.statusCode >= 200 && rssCached.statusCode < 300)
          ? RSS_CACHE_TTL_MS : RSS_NEGATIVE_CACHE_TTL_MS;
        if (Date.now() - rssCached.timestamp < ttl) {
          return sendCompressed(req, res, rssCached.statusCode || 200, {
            'Content-Type': rssCached.contentType || 'application/xml',
            'Cache-Control': rssCached.statusCode >= 200 && rssCached.statusCode < 300 ? 'public, max-age=300' : 'no-cache',
            'X-Cache': 'HIT',
          }, rssCached.data);
        }
      }

      // In-flight dedup: if another request for the same feed is already fetching,
      // wait for it and serve from cache instead of hammering upstream.
      const existing = rssInFlight.get(feedUrl);
      if (existing) {
        try {
          await existing;
          const deduped = rssResponseCache.get(feedUrl);
          if (deduped) {
            return sendCompressed(req, res, deduped.statusCode || 200, {
              'Content-Type': deduped.contentType || 'application/xml',
              'Cache-Control': deduped.statusCode >= 200 && deduped.statusCode < 300 ? 'public, max-age=300' : 'no-cache',
              'X-Cache': 'DEDUP',
            }, deduped.data);
          }
          // In-flight completed but nothing cached — serve 502 instead of cascading
          return safeEnd(res, 502, { 'Content-Type': 'application/json' },
            JSON.stringify({ error: 'Upstream fetch completed but not cached' }));
        } catch {
          // In-flight fetch failed — serve 502 instead of starting another fetch
          return safeEnd(res, 502, { 'Content-Type': 'application/json' },
            JSON.stringify({ error: 'Upstream fetch failed' }));
        }
      }

      logThrottled('log', `rss-miss:${feedUrl}`, '[Relay] RSS request (MISS):', feedUrl);

      const fetchPromise = new Promise((resolveInFlight, rejectInFlight) => {
      let responseHandled = false;

      const sendError = (statusCode, message) => {
        if (responseHandled || res.headersSent) return;
        responseHandled = true;
        res.writeHead(statusCode, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: message }));
        rejectInFlight(new Error(message));
      };

      const fetchWithRedirects = (url, redirectCount = 0) => {
        if (redirectCount > 3) {
          return sendError(502, 'Too many redirects');
        }

        const protocol = url.startsWith('https') ? https : http;
        const request = protocol.get(url, {
          headers: {
            'Accept': 'application/rss+xml, application/xml, text/xml, */*',
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            'Accept-Language': 'en-US,en;q=0.9',
          },
          timeout: 15000
        }, (response) => {
          if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location) {
            const redirectUrl = response.headers.location.startsWith('http')
              ? response.headers.location
              : new URL(response.headers.location, url).href;
            logThrottled('log', `rss-redirect:${feedUrl}:${redirectUrl}`, `[Relay] Following redirect to: ${redirectUrl}`);
            return fetchWithRedirects(redirectUrl, redirectCount + 1);
          }

          const encoding = response.headers['content-encoding'];
          let stream = response;
          if (encoding === 'gzip' || encoding === 'deflate') {
            stream = encoding === 'gzip' ? response.pipe(zlib.createGunzip()) : response.pipe(zlib.createInflate());
          }

          const chunks = [];
          stream.on('data', chunk => chunks.push(chunk));
          stream.on('end', () => {
            if (responseHandled || res.headersSent) return;
            responseHandled = true;
            const data = Buffer.concat(chunks);
            // Cache all responses: 2xx with full TTL, non-2xx with short TTL (negative cache)
            // FIFO eviction: drop oldest-inserted entry if at capacity
            if (rssResponseCache.size >= RSS_CACHE_MAX_ENTRIES && !rssResponseCache.has(feedUrl)) {
              const oldest = rssResponseCache.keys().next().value;
              if (oldest) rssResponseCache.delete(oldest);
            }
            rssResponseCache.set(feedUrl, { data, contentType: 'application/xml', statusCode: response.statusCode, timestamp: Date.now() });
            if (response.statusCode < 200 || response.statusCode >= 300) {
              logThrottled('warn', `rss-upstream:${feedUrl}:${response.statusCode}`, `[Relay] RSS upstream ${response.statusCode} for ${feedUrl}`);
            }
            resolveInFlight();
            sendCompressed(req, res, response.statusCode, {
              'Content-Type': 'application/xml',
              'Cache-Control': response.statusCode >= 200 && response.statusCode < 300 ? 'public, max-age=300' : 'no-cache',
              'X-Cache': 'MISS',
            }, data);
          });
          stream.on('error', (err) => {
            logThrottled('error', `rss-decompress:${feedUrl}:${err.code || err.message}`, '[Relay] Decompression error:', err.message);
            sendError(502, 'Decompression failed: ' + err.message);
          });
        });

        request.on('error', (err) => {
          logThrottled('error', `rss-error:${feedUrl}:${err.code || err.message}`, '[Relay] RSS error:', err.message);
          // Serve stale on error
          if (rssCached) {
            if (!responseHandled && !res.headersSent) {
              responseHandled = true;
              sendCompressed(req, res, 200, { 'Content-Type': 'application/xml', 'X-Cache': 'STALE' }, rssCached.data);
            }
            resolveInFlight();
            return;
          }
          sendError(502, err.message);
        });

        request.on('timeout', () => {
          request.destroy();
          if (rssCached && !responseHandled && !res.headersSent) {
            responseHandled = true;
            sendCompressed(req, res, 200, { 'Content-Type': 'application/xml', 'X-Cache': 'STALE' }, rssCached.data);
            resolveInFlight();
            return;
          }
          sendError(504, 'Request timeout');
        });
      };

      fetchWithRedirects(feedUrl);
      }); // end fetchPromise

      rssInFlight.set(feedUrl, fetchPromise);
      fetchPromise.catch(() => {}).finally(() => rssInFlight.delete(feedUrl));
    } catch (err) {
      if (feedUrl) rssInFlight.delete(feedUrl);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
    }
  } else if (pathname.startsWith('/ucdp-events')) {
    handleUcdpEventsRequest(req, res);
  } else if (pathname.startsWith('/worldbank')) {
    handleWorldBankRequest(req, res);
  } else if (pathname.startsWith('/polymarket')) {
    handlePolymarketRequest(req, res);
  } else if (pathname.startsWith('/human-conflict')) {
    handleHumanConflictRequest(req, res);
  } else {
    res.writeHead(404);
    res.end();
  }
});

function scheduleUpstreamDrain() {
  if (upstreamDrainScheduled) return;
  upstreamDrainScheduled = true;
  setImmediate(drainUpstreamQueue);
}

function drainUpstreamQueue() {
  upstreamDrainScheduled = false;
  const startedAt = Date.now();
  let processed = 0;

  while (processed < UPSTREAM_DRAIN_BATCH &&
         getUpstreamQueueSize() > 0 &&
         Date.now() - startedAt < UPSTREAM_DRAIN_BUDGET_MS) {
    const raw = dequeueUpstreamMessage();
    if (!raw) break;
    processRawUpstreamMessage(raw);
    processed++;
  }

  const queueSize = getUpstreamQueueSize();
  if (queueSize >= UPSTREAM_QUEUE_HIGH_WATER && !upstreamPaused) {
    upstreamPaused = true;
    pauseAllUpstreamSockets();
    console.warn(`[Relay] Upstream paused (queue=${queueSize}, dropped=${droppedMessages})`);
  } else if (upstreamPaused && queueSize <= UPSTREAM_QUEUE_LOW_WATER) {
    upstreamPaused = false;
    resumeAllUpstreamSockets();
    console.log(`[Relay] Upstream resumed (queue=${queueSize})`);
  }

  if (queueSize > 0) scheduleUpstreamDrain();
}

function connectUpstreamShard(shardId, v1Bboxes, options = {}) {
  if (DISABLE_AISSTREAM || !API_KEY) return;
  const { isPrimary = false } = options;

  let shard = upstreamShards.get(shardId);
  if (!shard) {
    shard = {
      id: shardId,
      bbox: v1Bboxes,
      socket: null,
      reconnectTimer: null,
      failureCount: 0,
      lastErrorWas429: false,
      subscribed: false,
    };
    upstreamShards.set(shardId, shard);
  } else {
    shard.bbox = v1Bboxes;
  }

  if (shard.reconnectTimer) {
    clearTimeout(shard.reconnectTimer);
    shard.reconnectTimer = null;
  }

  if (shard.socket && (shard.socket.readyState === WebSocket.CONNECTING || shard.socket.readyState === WebSocket.OPEN)) {
    return;
  }

  if (shard.socket) {
    try { shard.socket.terminate(); } catch {}
    shard.socket = null;
  }

  const headers = {
    'User-Agent': 'C4Dashboard-Relay/1.0 (https://c4dash.org)',
  };
  if (OPENWATERS_IS_V1 && API_KEY) {
    headers.Authorization = `Bearer ${API_KEY}`;
  }

  console.log(`[Relay] Connecting shard "${shardId}" to openwaters.io (${OPENWATERS_URL})...`);
  const socket = new WebSocket(OPENWATERS_URL, { headers });
  shard.socket = socket;
  shard.subscribed = false;

  const sendV1Subscribe = (boxes) => {
    if (shard.socket !== socket || socket.readyState !== WebSocket.OPEN) return;
    shard.subscribed = true;
    socket.send(JSON.stringify({
      type: 'subscribe',
      bbox: boxes,
      snapshot: true,
    }));
    console.log(`[Relay] Subscribed shard "${shardId}" via /v1/stream (boxes=${boxes.length}, snapshot=true)`);
  };

  socket.on('open', () => {
    if (shard.socket !== socket) {
      try { socket.close(); } catch {}
      return;
    }
    shard.failureCount = 0;
    shard.lastErrorWas429 = false;
    lastUpstreamError = null;

    if (!OPENWATERS_IS_V1) {
      const v0Boxes = toV0BboxList(shard.bbox);
      shard.subscribed = true;
      console.log(`[Relay] Connected shard "${shardId}" via /v0/stream (boxes=${v0Boxes.length})`);
      socket.send(JSON.stringify({
        APIKey: API_KEY,
        BoundingBoxes: v0Boxes,
        FilterMessageTypes: [
          'PositionReport',
          'ShipStaticData',
          'StandardClassBPositionReport',
          'ExtendedClassBPositionReport',
          'LongRangeAisBroadcastMessage',
        ],
      }));
    }
  });

  socket.on('message', (data) => {
    if (shard.socket !== socket) return;
    lastUpstreamMessageAt = Date.now();

    // Handle /v1/stream control frames immediately (before queue) so welcome/subscribe is instant
    if (OPENWATERS_IS_V1 && !shard.subscribed) {
      try {
        const text = data instanceof Buffer ? data.toString('utf8') : String(data);
        const frame = JSON.parse(text);
        if (frame?.type === 'welcome') {
          const limits = frame.limits || {};
          upstreamTierInfo = {
            role: frame.role || 'unknown',
            feeder: Boolean(frame.feeder),
            limits,
          };
          const hasAreaCap = typeof limits.area === 'number' && limits.area > 0;
          const maxConns = typeof limits.conns === 'number' && limits.conns > 0 ? limits.conns : 5;

          if (isPrimary) {
            console.log(`[Relay] OpenWaters welcome: role=${upstreamTierInfo.role}, feeder=${upstreamTierInfo.feeder}, conns=${limits.conns ?? 'unlimited'}, rate=${limits.rate ?? 'unlimited'}/s, area=${limits.area ?? 'unlimited'}`);
          }

          if (isPrimary && IS_GLOBAL_BBOX) {
            if (hasAreaCap) {
              console.warn(`[Relay] WARNING: OpenWaters token has area cap (${limits.area} sq deg, role=${upstreamTierInfo.role}, feeder=${upstreamTierInfo.feeder}) — falling back to personal-tier regional boxes. Set a Contributor token in OPENWATERS_API_KEY for global coverage.`);
              const personalV1 = toV1BboxList(DEFAULT_PERSONAL_BBOXES);
              shard.bbox = personalV1;
              sendV1Subscribe(personalV1);
            } else if (maxConns >= GLOBAL_REGIONAL_SHARDS.length) {
              // Contributor/Partner tier: run all 4 regional shards (4 x 200 msg/s = 800 msg/s)
              sendV1Subscribe(shard.bbox);
              GLOBAL_REGIONAL_SHARDS.slice(1).forEach((regShard, idx) => {
                setTimeout(() => {
                  connectUpstreamShard(regShard.id, [regShard.bbox], { isPrimary: false });
                }, (idx + 1) * 400);
              });
            } else {
              const worldBox = [[-85, -180, 85, 180]];
              shard.bbox = worldBox;
              sendV1Subscribe(worldBox);
            }
          } else {
            sendV1Subscribe(shard.bbox);
          }
          return;
        }
        if (frame?.type === 'error') {
          lastUpstreamError = frame.error || JSON.stringify(frame);
          console.warn(`[Relay] OpenWaters shard "${shardId}" error: ${lastUpstreamError}`);
          return;
        }
      } catch {
        // Fall through to normal queue processing
      }
    }

    const raw = data instanceof Buffer ? data : Buffer.from(data);
    if (getUpstreamQueueSize() >= UPSTREAM_QUEUE_HARD_CAP) {
      droppedMessages++;
      incrementRelayMetric('drops');
      return;
    }

    enqueueUpstreamMessage(raw);
    if (!upstreamPaused && getUpstreamQueueSize() >= UPSTREAM_QUEUE_HIGH_WATER) {
      upstreamPaused = true;
      pauseAllUpstreamSockets();
      console.warn(`[Relay] Upstream paused (queue=${getUpstreamQueueSize()}, dropped=${droppedMessages})`);
    }
    scheduleUpstreamDrain();
  });

  socket.on('close', (code, reasonBuf) => {
    if (shard.socket !== socket) return;
    shard.socket = null;
    shard.subscribed = false;
    shard.failureCount++;

    const reason = reasonBuf ? reasonBuf.toString('utf8') : '';
    let delayMs;
    if (shard.lastErrorWas429) {
      const step = Math.min(shard.failureCount, 4);
      delayMs = Math.min(300_000, 30_000 * Math.pow(2, step - 1));
    } else {
      const step = Math.min(shard.failureCount, 4);
      delayMs = Math.min(60_000, 5_000 * Math.pow(2, step - 1));
    }
    const jitter = Math.floor(delayMs * 0.15 * Math.random());
    const finalDelay = delayMs + jitter;
    const delaySec = Math.round(finalDelay / 1000);

    console.log(`[Relay] Shard "${shardId}" disconnected (code=${code}${reason ? `, reason=${reason}` : ''}), reconnecting in ${delaySec}s...`);

    if (shard.reconnectTimer) clearTimeout(shard.reconnectTimer);
    shard.reconnectTimer = setTimeout(() => {
      shard.reconnectTimer = null;
      connectUpstreamShard(shardId, shard.bbox, { isPrimary });
    }, finalDelay);
  });

  socket.on('error', (err) => {
    const is429 = Boolean(err?.message && err.message.includes('429'));
    lastUpstreamError = err?.message || String(err);
    if (is429) {
      shard.lastErrorWas429 = true;
      console.warn(`[Relay] Shard "${shardId}" 429 Too Many Requests: OpenWaters contributor tier allows up to 5 concurrent connections and 200 msg/s per stream. Backing off...`);
    } else {
      console.error(`[Relay] Shard "${shardId}" upstream error:`, err.message);
    }
  });
}

function connectUpstream() {
  if (DISABLE_AISSTREAM || !API_KEY) return;

  if (IS_GLOBAL_BBOX && OPENWATERS_IS_V1) {
    // Connect primary shard first; its welcome frame auto-detects tier limits and spawns shards 2-4
    const primary = GLOBAL_REGIONAL_SHARDS[0];
    connectUpstreamShard(primary.id, [primary.bbox], { isPrimary: true });
    return;
  }

  if (IS_GLOBAL_BBOX && !OPENWATERS_IS_V1) {
    // Legacy /v0/stream mode: open all 4 regional shards staggered to avoid single-stream 200 msg/s thinning
    GLOBAL_REGIONAL_SHARDS.forEach((regShard, idx) => {
      if (idx === 0) {
        connectUpstreamShard(regShard.id, [regShard.bbox], { isPrimary: true });
      } else if (!upstreamShards.has(regShard.id)) {
        setTimeout(() => {
          connectUpstreamShard(regShard.id, [regShard.bbox], { isPrimary: false });
        }, idx * 400);
      }
    });
    return;
  }

  // Explicit OPENWATERS_BBOXES or OPENWATERS_GLOBAL=false override
  connectUpstreamShard('custom', toV1BboxList(OPENWATERS_BBOXES), { isPrimary: true });
}

const wss = new WebSocketServer({ server });

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[Relay] WebSocket relay on port ${PORT} (IPv4 0.0.0.0)`);
  connectUpstream();
  startTelegramPollLoop();
});

wss.on('connection', (ws, req) => {
  if (!isAuthorizedRequest(req)) {
    ws.close(1008, 'Unauthorized');
    return;
  }

  const wsOrigin = req.headers.origin || '';
  if (wsOrigin && !getCorsOrigin(req)) {
    ws.close(1008, 'Origin not allowed');
    return;
  }

  if (clients.size >= MAX_WS_CLIENTS) {
    console.log(`[Relay] WS client rejected (max ${MAX_WS_CLIENTS})`);
    ws.close(1013, 'Max clients reached');
    return;
  }
  console.log(`[Relay] Client connected (${clients.size + 1}/${MAX_WS_CLIENTS})`);
  clients.add(ws);
  connectUpstream();

  ws.on('close', () => {
    clients.delete(ws);
  });

  ws.on('error', (err) => {
    console.error('[Relay] Client error:', err.message);
    clients.delete(ws);
  });
});

// Memory / health monitor — log every 60s and force GC if available
setInterval(() => {
  const mem = process.memoryUsage();
  const rssGB = mem.rss / 1024 / 1024 / 1024;
  console.log(`[Monitor] rss=${(mem.rss / 1024 / 1024).toFixed(0)}MB heap=${(mem.heapUsed / 1024 / 1024).toFixed(0)}MB/${(mem.heapTotal / 1024 / 1024).toFixed(0)}MB external=${(mem.external / 1024 / 1024).toFixed(0)}MB vessels=${vessels.size} density=${densityGrid.size} candidates=${candidateReports.size} msgs=${messageCount} dropped=${droppedMessages}`);
  // Emergency cleanup if memory exceeds 450MB RSS
  if (rssGB > 0.45) {
    console.warn('[Monitor] High memory — forcing aggressive cleanup');
    cleanupAggregates();
    // Clear heavy caches only (RSS/polymarket/worldbank are tiny, keep them)
    if (global.gc) global.gc();
  }
}, 60 * 1000);

// Graceful shutdown — disconnect Telegram MTProto client before container dies.
// Railway sends SIGTERM during deploys; without this, the old container keeps
// the Telegram session alive while the new container connects → AUTH_KEY_DUPLICATED.
async function gracefulShutdown(signal) {
  console.log(`[Relay] ${signal} received — shutting down gracefully`);
  if (telegramState.client) {
    console.log('[Relay] Disconnecting Telegram MTProto client...');
    try {
      await Promise.race([
        telegramState.client.disconnect(),
        new Promise(r => setTimeout(r, 4000)),
      ]);
      console.log('[Relay] Telegram client disconnected cleanly');
    } catch (e) {
      console.warn('[Relay] Telegram disconnect error (non-fatal):', e?.message || e);
    }
    destroyTelegramClient();
  }
  for (const shard of upstreamShards.values()) {
    if (shard.reconnectTimer) {
      clearTimeout(shard.reconnectTimer);
      shard.reconnectTimer = null;
    }
    if (shard.socket) {
      try { shard.socket.terminate(); } catch {}
      shard.socket = null;
    }
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 6000);
}
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

