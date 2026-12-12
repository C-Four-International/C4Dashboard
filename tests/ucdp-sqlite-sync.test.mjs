import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  buildUcdpVersionCandidates,
  ensureUcdpTables,
  queryCachedUcdpEvents,
  syncUcdpEventsToSqlite,
  UCDP_POLL_INTERVAL_MS,
} from '../server/_shared/ucdp-sqlite-store.mjs';
import { initDatabase, renderStaticGraphsFromDb } from '../scripts/ovh-activity-spikes/ovh-collector.mjs';

function makeTempDir(prefix = 'wm-ucdp-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('buildUcdpVersionCandidates orders monthly Candidate versions before annual releases and wraps years', () => {
  const jan = buildUcdpVersionCandidates(new Date('2026-02-15T00:00:00Z'));
  assert.deepEqual(jan.candidateVersions, ['26.0.2', '26.0.1', '25.0.12', '25.0.11', '25.0.10', '25.0.9']);
  assert.equal(jan.annualVersions[0], '26.1');
  assert.equal(jan.annualVersions[1], '25.1');
  assert.equal(jan.all[0], '26.0.2');

  const dec = buildUcdpVersionCandidates(new Date('2026-12-11T00:00:00Z'));
  assert.deepEqual(dec.candidateVersions, ['26.0.12', '26.0.11', '26.0.10', '26.0.9', '26.0.8', '26.0.7']);
});

test('syncUcdpEventsToSqlite discovers monthly Candidate, deduplicates into activity_spikes.db, enforces 6h cooldown, and uses incremental StartDate', async () => {
  const tmpDir = makeTempDir();
  const dbPath = path.join(tmpDir, 'activity_spikes.db');
  const outDir = path.join(tmpDir, 'output');
  const db = initDatabase(dbPath);

  try {
    ensureUcdpTables(db);
    let nowMs = Date.parse('2026-12-11T12:00:00Z');
    const calls = [];
    let mode = 'initial';

    const mockFetch = async (url, init = {}) => {
      const parsed = new URL(String(url));
      calls.push({
        pathname: parsed.pathname,
        pagesize: parsed.searchParams.get('pagesize'),
        page: parsed.searchParams.get('page'),
        startDate: parsed.searchParams.get('StartDate'),
        token: init.headers?.['x-ucdp-access-token'] || null,
      });

      if (mode === '429') {
        return new Response('Too many requests', {
          status: 429,
          headers: { 'Retry-After': '3600' },
        });
      }

      // 26.0.12 not published yet -> 404; 26.0.11 is the latest monthly Candidate
      if (parsed.pathname.endsWith('/26.0.12')) {
        return new Response('Not found', { status: 404 });
      }

      if (parsed.pathname.endsWith('/26.0.11')) {
        if (parsed.searchParams.get('pagesize') === '1') {
          return new Response(JSON.stringify({ TotalPages: 1, Result: [{ id: 'probe' }] }), { status: 200 });
        }

        if (mode === 'initial') {
          return new Response(
            JSON.stringify({
              TotalPages: 1,
              Result: [
                {
                  id: 'evt-1',
                  date_start: '2026-09-04',
                  date_end: '2026-09-04',
                  latitude: 33.27,
                  longitude: 35.2,
                  country: 'Lebanon',
                  side_a: 'Government of Israel',
                  side_b: 'Hezbollah',
                  best: 22,
                  low: 15,
                  high: 30,
                  type_of_violence: 1,
                  source_original: 'Reuters',
                },
                {
                  id: 'evt-2',
                  date_start: '2026-11-20',
                  date_end: '2026-11-20',
                  latitude: 48.28,
                  longitude: 37.18,
                  country: 'Ukraine',
                  side_a: 'Government of Ukraine',
                  side_b: 'Government of Russia',
                  best: 38,
                  low: 28,
                  high: 50,
                  type_of_violence: 1,
                  source_original: 'AP',
                },
                // Duplicate ID in same batch -> should deduplicate cleanly
                {
                  id: 'evt-2',
                  date_start: '2026-11-20',
                  date_end: '2026-11-20',
                  latitude: 48.28,
                  longitude: 37.18,
                  country: 'Ukraine',
                  side_a: 'Government of Ukraine',
                  side_b: 'Government of Russia',
                  best: 41,
                  low: 30,
                  high: 52,
                  type_of_violence: 1,
                  source_original: 'AP revised',
                },
              ],
            }),
            { status: 200 },
          );
        }

        if (mode === 'incremental') {
          return new Response(
            JSON.stringify({
              TotalPages: 1,
              Result: [
                // Revised existing event + 1 new event
                {
                  id: 'evt-2',
                  date_start: '2026-11-20',
                  date_end: '2026-11-20',
                  latitude: 48.28,
                  longitude: 37.18,
                  country: 'Ukraine',
                  side_a: 'Government of Ukraine',
                  side_b: 'Government of Russia',
                  best: 45,
                  low: 32,
                  high: 55,
                  type_of_violence: 1,
                  source_original: 'AP final',
                },
                {
                  id: 'evt-3',
                  date_start: '2026-11-28',
                  date_end: '2026-11-28',
                  latitude: 35.68,
                  longitude: 51.38,
                  country: 'Iran',
                  side_a: 'Coalition Forces',
                  side_b: 'IRGC',
                  best: 19,
                  low: 12,
                  high: 25,
                  type_of_violence: 1,
                  source_original: 'AFP',
                },
              ],
            }),
            { status: 200 },
          );
        }
      }

      return new Response('Not found', { status: 404 });
    };

    // 1. Initial sync discovers 26.0.11 sequentially (26.0.12 -> 404, 26.0.11 -> 200) and fetches bounded StartDate
    const res1 = await syncUcdpEventsToSqlite(db, {
      nowMs,
      token: 'demo-token',
      fetchImpl: mockFetch,
    });
    assert.equal(res1.status, 'initial-sync');
    assert.equal(res1.version, '26.0.11');
    assert.equal(res1.cachedCount, 2); // evt-1 + deduplicated evt-2
    assert.equal(res1.startDate, '2026-06-14'); // 180 days before 2026-12-11
    assert.equal(calls.length, 3); // 26.0.12 probe + 26.0.11 probe + 26.0.11 page 0
    assert.equal(calls[2].token, 'demo-token');

    // Verify dedup updated evt-2 to latest revision (41)
    const afterInitial = queryCachedUcdpEvents(db);
    assert.equal(afterInitial.length, 2);
    assert.equal(afterInitial[0].id, 'evt-2');
    assert.equal(afterInitial[0].deathsBest, 41);

    // 2. Immediate re-sync within 6-hour cooldown makes ZERO upstream calls
    nowMs += 2 * 60 * 60 * 1000; // +2 hours
    const res2 = await syncUcdpEventsToSqlite(db, {
      nowMs,
      token: 'demo-token',
      fetchImpl: mockFetch,
    });
    assert.equal(res2.status, 'cache-hit');
    assert.equal(calls.length, 3);

    // 3. After 6 hours, incremental sync reuses cached version 26.0.11 (no probe!) and uses StartDate = 2026-11-20 - 7d = 2026-11-13
    nowMs += UCDP_POLL_INTERVAL_MS;
    mode = 'incremental';
    const res3 = await syncUcdpEventsToSqlite(db, {
      nowMs,
      token: 'demo-token',
      fetchImpl: mockFetch,
    });
    assert.equal(res3.status, 'incremental-sync');
    assert.equal(res3.startDate, '2026-11-13');
    assert.equal(res3.cachedCount, 3); // evt-1, updated evt-2, new evt-3
    assert.equal(calls.length, 4); // Only 1 single incremental fetch!

    const afterInc = queryCachedUcdpEvents(db);
    assert.equal(afterInc.length, 3);
    assert.equal(afterInc[0].id, 'evt-3');
    assert.equal(afterInc[1].deathsBest, 45); // Revised in place, not duplicated

    // 4. Verify ovh-collector exports ucdp-events.json from the exact same SQLite DB
    renderStaticGraphsFromDb(db, outDir);
    const exportedJson = JSON.parse(fs.readFileSync(path.join(outDir, 'ucdp-events.json'), 'utf8'));
    assert.equal(exportedJson.count, 3);
    assert.equal(exportedJson.events[0].id, 'evt-3');

    // 5. After another 6 hours, HTTP 429 persists backoff_until in SQLite and blocks repeat calls
    nowMs += UCDP_POLL_INTERVAL_MS + 1000;
    mode = '429';
    const res4 = await syncUcdpEventsToSqlite(db, {
      nowMs,
      token: 'demo-token',
      fetchImpl: mockFetch,
    });
    assert.equal(res4.status, 'error-backoff-http-429');
    assert.equal(res4.cachedCount, 3); // Cached SQLite rows remain intact
    const callsAfter429 = calls.length;

    nowMs += 10 * 60 * 1000; // Still inside 1h Retry-After backoff
    const res5 = await syncUcdpEventsToSqlite(db, {
      nowMs,
      token: 'demo-token',
      force: true,
      fetchImpl: mockFetch,
    });
    assert.equal(res5.status, 'backoff-active');
    assert.equal(calls.length, callsAfter429);
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
