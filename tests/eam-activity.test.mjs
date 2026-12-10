import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  parseNeetintelCalendarHtml,
  buildEamShadedBands,
  isBroadcastExerciseTagged,
  createRateLimitedNeetintelFetcher,
  DEFAULT_POLL_INTERVAL_MS,
  MIN_POLL_INTERVAL_MS,
} from '../api/_neetintel-eam.js';
import handler, { resetEamActivityFetcherForTests } from '../api/eam-activity.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function makeFixtureHtml() {
  const calendarData = {
    2026: {
      '2026-11-10': {
        messages: [
          { prefix: 'SC', group: 2, length: 30, e6b: false, time: '01:15:00' },
          { prefix: 'SC', group: 2, length: 30, e6b: true, time: '02:30:00' },
          { prefix: 'YL', group: 1, length: 30, e6b: false, time: '04:05:00' },
          // Exercise-tagged individual broadcast should be filtered out
          { prefix: 'EX', group: 1, length: 30, e6b: false, time: '05:00:00', notes: 'GLOBAL THUNDER EXERCISE' },
          { prefix: 'YL', group: 1, length: 30, e6b: false, time: '14:20:00' },
        ],
      },
      // Entire day tagged SKYMASTER via HTML class
      '2026-11-12': {
        messages: [
          { prefix: 'SK', group: 1, length: 30, e6b: true, time: '08:00:00' },
          { prefix: 'SK', group: 1, length: 30, e6b: true, time: '08:15:00' },
        ],
      },
      // Entire day tagged FAKEMASTER via HTML class
      '2026-11-14': {
        messages: [
          { prefix: 'FK', group: 2, length: 30, e6b: false, time: '12:00:00' },
        ],
      },
      // Entire day tagged TEST MESSAGES via videoMap title
      '2026-11-15': {
        messages: [
          { prefix: 'TT', group: 3, length: 30, e6b: false, time: '16:00:00' },
        ],
      },
    },
  };

  const videoMap = {
    '2026-11-12': { dtcp: { title: 'HFGCS TIMECARD 261112 ※ SKYMASTER' } },
    '2026-11-15': { dtcp: { title: 'HFGCS TIMECARD 261115 ※ TEST MESSAGES' } },
  };

  return `
    <!DOCTYPE html>
    <html>
      <body>
        <div class="day" data-date="2026-11-10"></div>
        <div class="day skymaster has-video" data-date="2026-11-12"></div>
        <div class="day fakemaster has-video" data-date="2026-11-14"></div>
        <div class="day has-video" data-date="2026-11-15"></div>
        <script>
          const calendarData = ${JSON.stringify(calendarData)};
          const videoMap = ${JSON.stringify(videoMap)};
        </script>
      </body>
    </html>
  `;
}

test('parseNeetintelCalendarHtml filters SKYMASTER, FAKEMASTER, and Exercise/Test broadcasts', () => {
  const parsed = parseNeetintelCalendarHtml(makeFixtureHtml());

  assert.equal(parsed.totalRaw, 9);
  assert.equal(parsed.filteredOut, 5); // 2 SKYMASTER + 1 FAKEMASTER + 1 TEST MESSAGES + 1 exercise msg
  assert.equal(parsed.keptTotal, 4);
  assert.equal(parsed.excludedDates.length, 3);
  assert.deepEqual(
    parsed.excludedDates.map((d) => d.date),
    ['2026-11-12', '2026-11-14', '2026-11-15'],
  );
  assert.ok(parsed.broadcasts.every((b) => b.date === '2026-11-10'));
  assert.ok(parsed.broadcasts.every((b) => b.prefix !== 'EX'));
});

test('isBroadcastExerciseTagged detects SKYMASTER and Exercise variants across fields', () => {
  assert.equal(isBroadcastExerciseTagged({ notes: 'SKYMASTER broadcast' }), true);
  assert.equal(isBroadcastExerciseTagged({ tags: ['HFGCS', 'Exercise'] }), true);
  assert.equal(isBroadcastExerciseTagged({ specification: 'Global Thunder drill' }), true);
  assert.equal(isBroadcastExerciseTagged({ skymaster: true }), true);
  assert.equal(isBroadcastExerciseTagged({ prefix: 'SC', group: 2, length: 30, e6b: false }), false);
});

test('buildEamShadedBands groups filtered timestamps into 6-hour UTC bands with intensity', () => {
  const parsed = parseNeetintelCalendarHtml(makeFixtureHtml());
  const nowMs = Date.parse('2026-12-01T00:00:00Z');
  const result = buildEamShadedBands(parsed, { days: 180, nowMs });

  // 3 broadcasts in 00:00-06:00Z and 1 broadcast in 12:00-18:00Z on 2026-11-10
  assert.equal(result.bands.length, 2);
  assert.equal(result.bands[0].count, 3);
  assert.equal(result.bands[0].e6bCount, 1);
  assert.deepEqual(result.bands[0].prefixes, ['SC', 'YL']);
  assert.equal(result.bands[0].endTs - result.bands[0].startTs, 6 * 3600 * 1000);
  assert.ok(result.bands[0].intensity > result.bands[1].intensity);
  assert.equal(result.bands[1].count, 1);
  assert.equal(result.stats.windowBroadcasts, 4);
  assert.equal(result.stats.windowExcludedBroadcasts, 4);
});

test('rate-limited fetcher enforces cooldown, deduplicates concurrent calls, honors 304 and 429 Retry-After', async () => {
  let fakeNow = Date.parse('2026-12-01T00:00:00Z');
  let upstreamCalls = 0;
  let nextMode = 'ok';
  let seenIfNoneMatch = null;
  const fixture = makeFixtureHtml();

  const mockFetch = async (_url, init = {}) => {
    upstreamCalls++;
    seenIfNoneMatch = init.headers?.['If-None-Match'] || null;

    if (nextMode === '304') {
      return new Response(null, { status: 304 });
    }
    if (nextMode === '429') {
      return new Response('Rate limited', {
        status: 429,
        headers: { 'Retry-After': '1800' },
      });
    }
    return new Response(fixture, {
      status: 200,
      headers: {
        ETag: '"neetintel-v1"',
        'Last-Modified': 'Tue, 01 Dec 2026 00:00:00 GMT',
      },
    });
  };

  const fetcher = createRateLimitedNeetintelFetcher({
    pollIntervalMs: DEFAULT_POLL_INTERVAL_MS,
    fetchImpl: mockFetch,
    nowFn: () => fakeNow,
  });

  // 1. Concurrent requests deduplicate into a single upstream call
  const [r1, r2] = await Promise.all([fetcher.getBands({ days: 180 }), fetcher.getBands({ days: 180 })]);
  assert.equal(upstreamCalls, 1);
  assert.equal(r1.bands.length, 2);
  assert.equal(r2.bands.length, 2);

  // 2. Subsequent call within 60-minute cooldown uses warm cache (0 additional upstream calls)
  fakeNow += 20 * 60 * 1000;
  const r3 = await fetcher.getBands({ days: 180 });
  assert.equal(upstreamCalls, 1);
  assert.equal(r3.rateLimit.cacheStatus, 'cache-hit');

  // 3. After 60 minutes, sends conditional If-None-Match and handles 304 cleanly
  fakeNow += 45 * 60 * 1000;
  nextMode = '304';
  const r4 = await fetcher.getBands({ days: 180 });
  assert.equal(upstreamCalls, 2);
  assert.equal(seenIfNoneMatch, '"neetintel-v1"');
  assert.equal(r4.rateLimit.cacheStatus, '304-not-modified');
  assert.equal(r4.bands.length, 2);

  // 4. After another 60 minutes, 429 triggers Retry-After backoff and returns stale cache
  fakeNow += 65 * 60 * 1000;
  nextMode = '429';
  const r5 = await fetcher.getBands({ days: 180 });
  assert.equal(upstreamCalls, 3);
  assert.equal(r5.rateLimit.stale, true);
  assert.equal(r5.rateLimit.cacheStatus, 'stale-backoff-http-429');
  assert.equal(r5.bands.length, 2);

  // 5. During Retry-After backoff window, even force=true does not hit upstream
  fakeNow += 10 * 60 * 1000;
  const r6 = await fetcher.getBands({ days: 180, force: true });
  assert.equal(upstreamCalls, 3);
  assert.equal(r6.rateLimit.cacheStatus, 'backoff-active');

  // 6. Enforces minimum poll interval floor even if configured too low
  const fastConfigFetcher = createRateLimitedNeetintelFetcher({
    pollIntervalMs: 1000,
    fetchImpl: mockFetch,
    nowFn: () => fakeNow,
  });
  nextMode = 'ok';
  const rFloor = await fastConfigFetcher.getBands({ days: 180 });
  assert.equal(rFloor.rateLimit.pollIntervalSeconds, Math.round(MIN_POLL_INTERVAL_MS / 1000));
});

test('api/eam-activity handler enforces HTTP methods and returns cached bands', async () => {
  const fixture = makeFixtureHtml();
  const mockFetcher = createRateLimitedNeetintelFetcher({
    fetchImpl: async () => new Response(fixture, { status: 200 }),
    nowFn: () => Date.parse('2026-12-01T00:00:00Z'),
  });
  resetEamActivityFetcherForTests(mockFetcher);

  try {
    const optRes = await handler(new Request('https://c4dash.org/api/eam-activity', { method: 'OPTIONS' }));
    assert.equal(optRes.status, 204);

    const postRes = await handler(new Request('https://c4dash.org/api/eam-activity', { method: 'POST' }));
    assert.equal(postRes.status, 405);

    const getRes = await handler(
      new Request('https://c4dash.org/api/eam-activity?days=180', {
        method: 'GET',
        headers: { Origin: 'https://c4dash.org' },
      }),
    );
    assert.equal(getRes.status, 200);
    assert.match(getRes.headers.get('cache-control') || '', /max-age=1800/);
    const body = await getRes.json();
    assert.equal(body.bands.length, 2);
    assert.equal(body.stats.windowBroadcasts, 4);
  } finally {
    resetEamActivityFetcherForTests(null);
  }
});

test('ActivitySpikesPanel renders toggleable EAM density heatmap behind military activity curves', () => {
  const panelSource = fs.readFileSync(
    path.join(repoRoot, 'src', 'components', 'ActivitySpikesPanel.ts'),
    'utf8',
  );
  const serviceSource = fs.readFileSync(
    path.join(repoRoot, 'src', 'services', 'eam-activity.ts'),
    'utf8',
  );

  const eamGroupIdx = panelSource.indexOf("attr('class', 'eam-shaded-bands')");
  const anomalyGroupIdx = panelSource.indexOf("attr('class', 'anomaly-bands')");
  const curvesGroupIdx = panelSource.indexOf("attr('class', 'curves-layer')");

  assert.ok(eamGroupIdx > 0, 'eam-shaded-bands SVG group should exist');
  assert.ok(eamGroupIdx < anomalyGroupIdx, 'EAM heatmap should render behind anomaly bands');
  assert.ok(eamGroupIdx < curvesGroupIdx, 'EAM heatmap should render behind military activity curves');
  assert.match(panelSource, /clusterEamBandsForHeatmap/);
  assert.match(panelSource, /eam-band-ribbon/);
  assert.match(panelSource, /d3\.interpolateRgbBasis/);
  assert.match(panelSource, /EAM Heatmap/);
  assert.match(panelSource, /class="spikes-eam-toggle-btn"/);
  assert.match(panelSource, /EAM_SYNC_MIN_INTERVAL_MS\s*=\s*60\s*\*\s*60\s*\*\s*1000/);
  assert.match(panelSource, /updateEamBands\(rescaledX\)/);
  assert.match(panelSource, /https:\/\/github\.com\/NEETINTEL/);
  assert.match(panelSource, /NEET INTEL/);

  assert.match(serviceSource, /export function selectEamClusterHours/);
  assert.match(serviceSource, /export function clusterEamBandsForHeatmap/);
});
