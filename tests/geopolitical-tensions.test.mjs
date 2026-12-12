import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildLookbackMonths,
  parseWikipediaCurrentEventsTensions,
  queryCachedGeopoliticalTensions,
  syncGeopoliticalTensionsToSqlite,
  TENSION_POLL_INTERVAL_MS,
} from '../server/_shared/geopolitical-tensions-store.mjs';
import { initDatabase, renderStaticGraphsFromDb } from '../scripts/ovh-activity-spikes/ovh-collector.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

function makeFixtureMonthHtml() {
  return `
    <span class="bday dtstart published updated itvstart">2026-11-15</span>
    <div class="current-events-content description">
      <p><b>Armed conflicts and attacks</b></p>
      <ul>
        <li>Middle Eastern crisis
          <ul>
            <li>Iran's Islamic Revolutionary Guard Corps says a supertanker struck a naval mine in the Strait of Hormuz, halting shipping. (Reuters)</li>
            <li>An airstrike in Gaza killed 12 militants during overnight operations. (AP)</li>
            <li>Myanmar military junta clashes with PDF rebels in Sagaing region over an outpost. (AFP)</li>
          </ul>
        </li>
        <li>Russo-Ukrainian war
          <ul>
            <li>The Crimean Bridge is struck by a Ukrainian drone, damaging the span and closing traffic. (Reuters)</li>
          </ul>
        </li>
      </ul>
      <p><b>International relations</b></p>
      <ul>
        <li>North Korea fires two short-range ballistic missiles into the Sea of Japan ahead of joint U.S. naval drills. (AP)</li>
        <li>Estonia announces the closure of its border crossings with Russia following a diplomatic dispute. (Reuters)</li>
        <li>Israel and Greece sign a $3 billion arms export deal for future air defense deliveries. (AFP)</li>
        <li>Taiwan scrambles fighter jets after 24 Chinese PLA aircraft cross the Taiwan Strait median line in an airspace incursion. (AFP)</li>
        <li>East London activists clash outside a community hall in the United Kingdom during a local dispute. (BBC)</li>
      </ul>
    </div>
  `;
}

test('parseWikipediaCurrentEventsTensions extracts only signal-warranting non-fatal altercations and excludes diplomatic chatter & fatal items', () => {
  const events = parseWikipediaCurrentEventsTensions(makeFixtureMonthHtml(), '2026-11', Date.parse('2026-12-11T00:00:00Z'));

  // Should keep ONLY operational events warranting AWACS/Patrols/GNSS/EAM spikes:
  // Hormuz naval mine (iran-centcom), Crimean Bridge drone (black-sea),
  // DPRK ballistic missile launch (taiwan-scs), PLA Taiwan ADIZ incursion (taiwan-scs)
  // Should exclude: Gaza fatal strike ("killed"), Myanmar (untracked belligerents),
  // Estonia diplomatic border closure, arms export deal, East London domestic dispute
  assert.equal(events.length, 4);
  assert.ok(events.every((e) => !/killed|myanmar|east london|arms export deal|border crossings/i.test(e.title)));

  const theaters = new Set(events.map((e) => e.theater_id));
  assert.ok(theaters.has('iran-centcom'));
  assert.ok(theaters.has('black-sea'));
  assert.ok(theaters.has('taiwan-scs'));

  const hormuz = events.find((e) => /hormuz/i.test(e.title));
  assert.equal(hormuz.source_name, 'Reuters');
  assert.equal(hormuz.category, 'non-fatal-altercation');
});

test('syncGeopoliticalTensionsToSqlite seals completed past months, enforces 6h current-month cooldown, and exports JSON', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-tensions-test-'));
  const dbPath = path.join(tmpDir, 'activity_spikes.db');
  const outDir = path.join(tmpDir, 'output');
  const db = initDatabase(dbPath);

  try {
    let nowMs = Date.parse('2026-12-11T12:00:00Z');
    const fetchedPages = [];
    const fixtureHtml = makeFixtureMonthHtml();

    const mockFetch = async (url) => {
      const parsed = new URL(String(url));
      const page = parsed.searchParams.get('page');
      fetchedPages.push(page);
      return new Response(JSON.stringify({ parse: { text: { '*': fixtureHtml } } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const months = buildLookbackMonths(nowMs, 60); // Oct, Nov, Dec 2026
    assert.equal(months.length, 3);

    // 1. Initial sync fetches all 3 months and seals Oct & Nov as completed
    const res1 = await syncGeopoliticalTensionsToSqlite(db, {
      nowMs,
      lookbackDays: 60,
      fetchImpl: mockFetch,
    });
    assert.equal(res1.status, 'synced');
    assert.equal(res1.monthsFetched, 3);
    assert.equal(fetchedPages.length, 3);

    const cached = queryCachedGeopoliticalTensions(db);
    assert.equal(cached.length, 4); // Deduplicated across identical fixture IDs

    // 2. Immediate re-sync within 6h cooldown makes ZERO upstream requests
    nowMs += 2 * 60 * 60 * 1000;
    const res2 = await syncGeopoliticalTensionsToSqlite(db, {
      nowMs,
      lookbackDays: 60,
      fetchImpl: mockFetch,
    });
    assert.equal(res2.status, 'cache-hit');
    assert.equal(res2.monthsFetched, 0);
    assert.equal(fetchedPages.length, 3);

    // 3. After 6 hours, ONLY the current month (December_2026) is re-polled; past months stay sealed!
    nowMs += TENSION_POLL_INTERVAL_MS;
    const res3 = await syncGeopoliticalTensionsToSqlite(db, {
      nowMs,
      lookbackDays: 60,
      fetchImpl: mockFetch,
    });
    assert.equal(res3.monthsFetched, 1);
    assert.equal(fetchedPages.length, 4);
    assert.equal(fetchedPages[3], 'Portal:Current_events/December_2026');

    // 4. Verify ovh-collector exports geopolitical-tensions.json from shared SQLite DB
    renderStaticGraphsFromDb(db, outDir);
    const exported = JSON.parse(fs.readFileSync(path.join(outDir, 'geopolitical-tensions.json'), 'utf8'));
    assert.equal(exported.count, 4);
  } finally {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ActivitySpikesPanel wires toggleable non-fatal tension markers obeying theater visibility', () => {
  const panelSrc = fs.readFileSync(
    path.join(repoRoot, 'src', 'components', 'ActivitySpikesPanel.ts'),
    'utf8',
  );

  assert.match(panelSrc, /fetchGeopoliticalTensionActions/);
  assert.match(panelSrc, /class="spikes-tensions-toggle-btn"/);
  assert.match(panelSrc, /TENSIONS_TOGGLE_STORAGE_KEY/);
  assert.match(panelSrc, /getVisibleTensionActions/);
  assert.match(panelSrc, /NON-FATAL/);
  assert.match(panelSrc, /Portal:Current_events/);
});
