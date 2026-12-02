import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import {
  checkHealthDependencies,
  resetHealthProbeCache,
  createStandaloneServer,
} from '../server/standalone.mjs';

describe('Standalone Server Health Endpoint Enrichment', () => {
  const originalFetch = globalThis.fetch;
  const originalRedisUrl = process.env.UPSTASH_REDIS_REST_URL;
  const originalRedisToken = process.env.UPSTASH_REDIS_REST_TOKEN;

  beforeEach(() => {
    resetHealthProbeCache();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalRedisUrl !== undefined) process.env.UPSTASH_REDIS_REST_URL = originalRedisUrl;
    else delete process.env.UPSTASH_REDIS_REST_URL;
    if (originalRedisToken !== undefined) process.env.UPSTASH_REDIS_REST_TOKEN = originalRedisToken;
    else delete process.env.UPSTASH_REDIS_REST_TOKEN;
  });

  it('reports status ok when relay and Upstash Redis are healthy', async () => {
    process.env.UPSTASH_REDIS_REST_URL = 'https://mock-redis.upstash.io';
    process.env.UPSTASH_REDIS_REST_TOKEN = 'test-token';

    globalThis.fetch = async (url) => {
      const target = String(url);
      if (target.includes(':3004/health')) {
        return new Response(JSON.stringify({
          status: 'ok',
          connected: true,
          vessels: 1234,
          telegram: { enabled: true, items: 42, hasError: false },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (target.includes('mock-redis.upstash.io/ping')) {
        return new Response(JSON.stringify({ result: 'PONG' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected URL: ${target}`);
    };

    const result = await checkHealthDependencies({ forceFresh: true, routesCount: 25 });
    assert.equal(result.status, 'ok');
    assert.equal(result.web.status, 'ok');
    assert.equal(result.web.apiRoutes, 25);
    assert.equal(result.dependencies.relay.status, 'ok');
    assert.equal(result.dependencies.relay.connected, true);
    assert.equal(result.dependencies.relay.vessels, 1234);
    assert.equal(result.dependencies.relay.telegramItems, 42);
    assert.equal(result.dependencies.redis.status, 'ok');
    assert.equal(result.dependencies.staticDist.status, 'ok');
  });

  it('reports degraded status when relay is unreachable', async () => {
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;

    globalThis.fetch = async () => {
      throw new Error('ECONNREFUSED');
    };

    const result = await checkHealthDependencies({ forceFresh: true, routesCount: 20 });
    assert.equal(result.status, 'degraded');
    assert.equal(result.dependencies.relay.status, 'down');
    assert.equal(result.dependencies.redis.status, 'unconfigured');
  });

  it('reports degraded status when Upstash Redis ping fails', async () => {
    process.env.UPSTASH_REDIS_REST_URL = 'https://mock-redis.upstash.io';
    process.env.UPSTASH_REDIS_REST_TOKEN = 'test-token';

    globalThis.fetch = async (url) => {
      const target = String(url);
      if (target.includes(':3004/health')) {
        return new Response(JSON.stringify({ status: 'ok', connected: true, vessels: 10 }), { status: 200 });
      }
      return new Response('Unauthorized', { status: 401 });
    };

    const result = await checkHealthDependencies({ forceFresh: true });
    assert.equal(result.status, 'degraded');
    assert.equal(result.dependencies.relay.status, 'ok');
    assert.equal(result.dependencies.redis.status, 'down');
    assert.equal(result.dependencies.redis.error, 'HTTP 401');
  });

  it('returns 200 on /api/health and 503 on /api/health/dependencies when degraded', async () => {
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;

    globalThis.fetch = async () => {
      throw new Error('Relay offline');
    };

    const { server } = await createStandaloneServer();
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();

    const httpGet = (reqPath, method = 'GET') =>
      new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, path: reqPath, method }, (res) => {
          let data = '';
          res.on('data', (chunk) => { data += chunk; });
          res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
        });
        req.on('error', reject);
        req.end();
      });

    try {
      // Liveness endpoint returns 200 with degraded status in JSON & no-cache header
      const liveRes = await httpGet('/api/health?fresh=1');
      assert.equal(liveRes.status, 200);
      assert.equal(liveRes.headers['cache-control'], 'no-cache, no-store, must-revalidate');
      assert.equal(liveRes.headers['x-health-status'], 'degraded');
      const liveJson = JSON.parse(liveRes.body);
      assert.equal(liveJson.status, 'degraded');
      assert.equal(liveJson.dependencies.relay.status, 'down');

      // Strict dependencies endpoint returns 503 for Phare.io alerting
      const depRes = await httpGet('/api/health/dependencies');
      assert.equal(depRes.status, 503);
      assert.equal(depRes.headers['x-health-status'], 'degraded');

      // HEAD probe is also supported
      const headRes = await httpGet('/api/health/dependencies', 'HEAD');
      assert.equal(headRes.status, 503);
      assert.equal(headRes.body, '');

      // ?strict=1 on /api/health also returns 503
      const strictRes = await httpGet('/api/health?strict=1');
      assert.equal(strictRes.status, 503);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
