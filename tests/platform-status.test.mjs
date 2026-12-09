import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import handler, {
  parsePhareBadgeColor,
  deriveStatusFromPhareApi,
  resolvePlatformStatus,
  resetPlatformStatusCache,
} from '../api/platform-status.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

test('parsePhareBadgeColor maps Phare SVG circle hex colors accurately', () => {
  assert.deepEqual(
    parsePhareBadgeColor('<svg><circle cx="9" cy="9" r="5" fill="#16a34a" /></svg>'),
    { status: 'operational', hex: '#16a34a' },
  );
  assert.deepEqual(
    parsePhareBadgeColor('<svg><circle cx="9" cy="9" r="5" fill="#d97706" /></svg>'),
    { status: 'degraded', hex: '#d97706' },
  );
  assert.deepEqual(
    parsePhareBadgeColor('<svg><circle cx="9" cy="9" r="5" fill="#dc2626" /></svg>'),
    { status: 'outage', hex: '#dc2626' },
  );
  assert.deepEqual(
    parsePhareBadgeColor('<svg><circle cx="9" cy="9" r="5" fill="#2563eb" /></svg>'),
    { status: 'maintenance', hex: '#2563eb' },
  );
  assert.deepEqual(parsePhareBadgeColor(''), { status: 'unknown', hex: null });
});

test('deriveStatusFromPhareApi evaluates monitors and incidents accurately', () => {
  const operational = deriveStatusFromPhareApi(
    {
      data: [
        { id: 1, name: 'Homepage', status: 'up', paused: false },
        { id: 2, name: 'Health API', status: 'online', paused: false },
        { id: 3, name: 'Disabled check', status: 'down', paused: true },
      ],
    },
    {
      data: [
        { id: 9, title: 'Old resolved issue', impact: 'major_outage', recovery_at: '2026-01-01T00:00:00Z' },
      ],
    },
  );
  assert.equal(operational.status, 'operational');
  assert.equal(operational.details.monitorsTotal, 2);
  assert.equal(operational.details.monitorsUp, 2);
  assert.equal(operational.details.monitorsPaused, 1);
  assert.equal(operational.details.activeIncidents, 0);

  const degraded = deriveStatusFromPhareApi(
    {
      data: [
        { id: 1, status: 'up' },
        { id: 2, status: 'down' },
      ],
    },
    { data: [] },
  );
  assert.equal(degraded.status, 'degraded');
  assert.equal(degraded.details.monitorsDown, 1);

  const majorOutage = deriveStatusFromPhareApi(
    { data: [{ id: 1, status: 'up' }] },
    {
      data: [
        { id: 10, title: 'Upstream VPS unreachable', impact: 'major_outage', recovery_at: null },
      ],
    },
  );
  assert.equal(majorOutage.status, 'outage');
  assert.match(majorOutage.label, /Upstream VPS unreachable/);

  const allDown = deriveStatusFromPhareApi(
    { data: [{ id: 1, status: 'down' }, { id: 2, status: 'offline' }] },
    { data: [] },
  );
  assert.equal(allDown.status, 'outage');

  const maintenance = deriveStatusFromPhareApi(
    { data: [{ id: 1, status: 'up' }] },
    { data: [{ id: 11, title: 'Database upgrade', impact: 'maintenance', recovery_at: null }] },
  );
  assert.equal(maintenance.status, 'maintenance');
});

test('resolvePlatformStatus uses PHARE_API_KEY and auto-discovers project slug if needed', async () => {
  const seenCalls = [];
  const mockFetch = async (url, init = {}) => {
    seenCalls.push({ url: String(url), headers: init.headers || {} });
    if (String(url).endsWith('/uptime/monitors')) {
      if (!init.headers['X-Phare-Project-Slug']) {
        return new Response(JSON.stringify({ message: 'Project required' }), { status: 422 });
      }
      return new Response(
        JSON.stringify({ data: [{ id: 1, status: 'up' }, { id: 2, status: 'down' }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (String(url).endsWith('/projects')) {
      return new Response(
        JSON.stringify({ data: [{ id: 42, slug: 'c4dash' }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (String(url).endsWith('/uptime/incidents')) {
      return new Response(
        JSON.stringify({ data: [] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response('Not Found', { status: 404 });
  };

  const result = await resolvePlatformStatus({
    env: { PHARE_API_KEY: 'test-phare-key' },
    fetchImpl: mockFetch,
  });

  assert.equal(result.source, 'phare-api');
  assert.equal(result.status, 'degraded');
  assert.equal(result.details.monitorsUp, 1);
  assert.equal(result.details.monitorsTotal, 2);
  assert.ok(seenCalls.some((c) => c.headers.Authorization === 'Bearer test-phare-key'));
  assert.ok(seenCalls.some((c) => c.headers['X-Phare-Project-Slug'] === 'c4dash'));
});

test('resolvePlatformStatus falls back to Phare public badge if REST API fails', async () => {
  const mockFetch = async (url) => {
    if (String(url).startsWith('https://api.phare.io')) {
      return new Response('Unauthorized', { status: 401 });
    }
    if (String(url).includes('/embed-badges/static-status')) {
      return new Response('<svg><circle cx="9" cy="9" r="5" fill="#16a34a" /></svg>', { status: 200 });
    }
    return new Response('Not Found', { status: 404 });
  };

  const result = await resolvePlatformStatus({
    env: { PHARE_API_KEY: 'bad-key' },
    fetchImpl: mockFetch,
  });

  assert.equal(result.source, 'phare-badge');
  assert.equal(result.status, 'operational');
  assert.equal(result.statusPageUrl, 'https://status.c4dash.org');
});

test('handler enforces HTTP methods and returns live Phare status payload', async () => {
  resetPlatformStatusCache();

  const optRes = await handler(new Request('https://c4dash.org/api/platform-status', { method: 'OPTIONS' }));
  assert.equal(optRes.status, 204);

  const postRes = await handler(new Request('https://c4dash.org/api/platform-status', { method: 'POST' }));
  assert.equal(postRes.status, 405);

  const getRes = await handler(
    new Request('https://c4dash.org/api/platform-status?refresh=1', {
      method: 'GET',
      headers: { Origin: 'https://c4dash.org' },
    }),
  );
  assert.equal(getRes.status, 200);
  const body = await getRes.json();
  assert.ok(['operational', 'degraded', 'outage', 'maintenance', 'unknown'].includes(body.status));
  assert.equal(body.statusPageUrl, 'https://status.c4dash.org');
  assert.ok(typeof body.label === 'string' && body.label.length > 0);
});

test('footer layout and CSS wire up Platform Status link and blinking dot', () => {
  const layoutSource = fs.readFileSync(path.join(repoRoot, 'src', 'app', 'panel-layout.ts'), 'utf8');
  const cssSource = fs.readFileSync(path.join(repoRoot, 'src', 'styles', 'main.css'), 'utf8');
  const serviceSource = fs.readFileSync(path.join(repoRoot, 'src', 'services', 'platform-status.ts'), 'utf8');

  assert.match(layoutSource, /id="platformStatusLink"/);
  assert.match(layoutSource, /id="platformStatusDot"/);
  assert.match(layoutSource, /Platform Status/);
  assert.match(layoutSource, /startPlatformStatusPolling/);
  assert.match(layoutSource, /stopPlatformStatusPolling/);

  assert.match(serviceSource, /https:\/\/status\.c4dash\.org/);
  assert.match(serviceSource, /\/api\/platform-status/);

  assert.match(cssSource, /\.dashboard-footer-status\s*\{/);
  assert.match(cssSource, /\.platform-status-dot\s*\{/);
  assert.match(cssSource, /@keyframes platform-status-blink\s*\{/);
  assert.match(cssSource, /prefers-reduced-motion:\s*reduce/);
});
