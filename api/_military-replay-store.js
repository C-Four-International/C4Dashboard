import { Redis } from '@upstash/redis/cloudflare';

export const REPLAY_INDEX_KEY = 'wm:military-replay:index:v1';
export const REPLAY_FRAME_PREFIX = 'wm:military-replay:frame:';
export const REPLAY_RETENTION_DAYS = 7;
export const REPLAY_RETENTION_SECONDS = REPLAY_RETENTION_DAYS * 24 * 60 * 60; // 604800s
export const REPLAY_RETENTION_MS = REPLAY_RETENTION_SECONDS * 1000;
// Allows up to 5-minute collection cadence for a full 7 days (2016 frames) with small buffer
export const REPLAY_MAX_FRAMES = 2100;
export const REPLAY_DEFAULT_READ_LIMIT = 300;
export const REPLAY_MAX_READ_LIMIT = 500;

let redisClient = null;

export function getReplayRedis() {
  if (
    redisClient === null &&
    process.env.UPSTASH_REDIS_REST_URL &&
    process.env.UPSTASH_REDIS_REST_TOKEN
  ) {
    try {
      redisClient = new Redis({
        url: process.env.UPSTASH_REDIS_REST_URL,
        token: process.env.UPSTASH_REDIS_REST_TOKEN,
      });
    } catch {
      redisClient = false;
    }
  }
  return redisClient || null;
}

export function frameKeyForTimestamp(timestamp) {
  return `${REPLAY_FRAME_PREFIX}${timestamp}`;
}

export function parseWindowMs(windowParam) {
  switch (String(windowParam || '24h').toLowerCase()) {
    case '7d':
      return 7 * 24 * 60 * 60 * 1000;
    case '48h':
      return 48 * 60 * 60 * 1000;
    case '24h':
    default:
      return 24 * 60 * 60 * 1000;
  }
}

export function downsampleArray(items, limit) {
  if (items.length <= limit) return items;
  if (limit <= 1) return [items[items.length - 1]];
  const out = [];
  const step = (items.length - 1) / (limit - 1);
  for (let i = 0; i < limit; i++) {
    out.push(items[Math.round(i * step)]);
  }
  return out;
}

/**
 * Removes replay frames older than the 7-day retention cutoff and caps total
 * indexed frames at REPLAY_MAX_FRAMES. Frame keys also expire via Redis SETEX TTL.
 */
export async function pruneExpiredReplayFrames(redis, nowMs = Date.now()) {
  const cutoffMs = nowMs - REPLAY_RETENTION_MS;
  const expiredRemoved = Number(
    await redis.zremrangebyscore(REPLAY_INDEX_KEY, '-inf', cutoffMs),
  );

  let overflowRemoved = 0;
  const totalCount = Number(await redis.zcard(REPLAY_INDEX_KEY));
  if (totalCount > REPLAY_MAX_FRAMES) {
    const excess = totalCount - REPLAY_MAX_FRAMES;
    overflowRemoved = Number(
      await redis.zremrangebyrank(REPLAY_INDEX_KEY, 0, excess - 1),
    );
  }

  return {
    expiredRemoved,
    overflowRemoved,
    totalFrames: Math.max(0, totalCount - overflowRemoved),
  };
}
