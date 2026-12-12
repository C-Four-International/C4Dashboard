import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

async function loadPureUcdpHelpers() {
  const tsSource = fs.readFileSync(path.join(repoRoot, 'src', 'services', 'ucdp-timeline.ts'), 'utf8');
  // Stub the two side-effectful service imports so we can execute the pure classifiers directly in Node
  const strippedImports = tsSource
    .replace(/import\s*\{\s*fetchUcdpEvents\s*\}\s*from\s*'@\/services\/conflict';/, 'const fetchUcdpEvents = async () => ({ success: false, count: 0, data: [], cached_at: "" });')
    .replace(/import\s*\{\s*fetchHumanConflictEvents\s*\}\s*from\s*'@\/services\/human-conflict';/, 'const fetchHumanConflictEvents = async () => [];')
    .replace(/import\s+type\s+[\s\S]*?;\s*/g, '');

  const { code } = await esbuild.transform(strippedImports, { loader: 'ts', format: 'esm' });
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`;
  return import(dataUrl);
}

test('ucdp-timeline service uses pre-existing UCDP hook and defines all 4 theater classifiers', () => {
  const src = fs.readFileSync(path.join(repoRoot, 'src', 'services', 'ucdp-timeline.ts'), 'utf8');

  assert.match(src, /import\s*\{\s*fetchUcdpEvents\s*\}\s*from\s*'@\/services\/conflict'/);
  assert.match(src, /export function classifyConflictTheater/);
  assert.match(src, /export function selectMajorUcdpActions/);
  assert.match(src, /export async function fetchUcdpTimelineActions/);
  assert.match(src, /'east-med'/);
  assert.match(src, /'iran-centcom'/);
  assert.match(src, /'black-sea'/);
  assert.match(src, /'taiwan-scs'/);
});

test('classifyConflictTheater maps countries, keywords, and coordinates to the 4 conflict theaters', async () => {
  const { classifyConflictTheater } = await loadPureUcdpHelpers();

  assert.equal(classifyConflictTheater({ country: 'Lebanon', lat: 33.27, lon: 35.2 }), 'east-med');
  assert.equal(classifyConflictTheater({ country: 'Israel', lat: 31.5, lon: 34.5 }), 'east-med');
  assert.equal(classifyConflictTheater({ country: 'Iran', lat: 35.68, lon: 51.38 }), 'iran-centcom');
  assert.equal(classifyConflictTheater({ country: 'Yemen', lat: 14.79, lon: 42.95 }), 'iran-centcom');
  assert.equal(classifyConflictTheater({ country: 'Ukraine', lat: 48.28, lon: 37.18 }), 'black-sea');
  assert.equal(classifyConflictTheater({ country: 'Taiwan', lat: 23.5, lon: 120.5 }), 'taiwan-scs');
  assert.equal(classifyConflictTheater({ country: 'Myanmar (Burma)', lat: 21.88, lon: 95.97 }), 'taiwan-scs');
  assert.equal(classifyConflictTheater({ text: 'Strait of Hormuz maritime interception', lat: 26.5, lon: 56.2 }), 'iran-centcom');
  assert.equal(classifyConflictTheater({ country: 'Brazil', lat: -15.8, lon: -47.9 }), null);
});

test('matchesTrackedBelligerents keeps NATO/US, Iran/Israel, Ukraine/Russia, Taiwan/China, and North Korea while excluding unrelated conflicts', async () => {
  const { matchesTrackedBelligerents } = await loadPureUcdpHelpers();

  // Included belligerents
  assert.equal(matchesTrackedBelligerents({ sideA: 'Government of United States of America', sideB: 'IS' }), true);
  assert.equal(matchesTrackedBelligerents({ sideA: 'Government of Turkey', sideB: 'PKK' }), true);
  assert.equal(matchesTrackedBelligerents({ sideA: 'Government of France', sideB: 'JNIM' }), true);
  assert.equal(matchesTrackedBelligerents({ sideA: 'NATO', sideB: 'Opposing Forces' }), true);
  assert.equal(matchesTrackedBelligerents({ sideA: 'Government of Iran', sideB: 'PJAK' }), true);
  assert.equal(matchesTrackedBelligerents({ sideA: 'Government of Israel', sideB: 'Hamas' }), true);
  assert.equal(matchesTrackedBelligerents({ sideA: 'Hezbollah', sideB: 'IDF' }), true);
  assert.equal(matchesTrackedBelligerents({ sideA: 'Houthi Movement', sideB: 'Operation Prosperity Guardian' }), true);
  assert.equal(matchesTrackedBelligerents({ sideA: 'Government of Ukraine', sideB: 'Government of Russia (Soviet Union)' }), true);
  assert.equal(matchesTrackedBelligerents({ sideA: 'Government of China', sideB: 'Government of Taiwan' }), true);
  assert.equal(matchesTrackedBelligerents({ sideA: 'Government of North Korea', sideB: 'Government of South Korea' }), true);

  // Excluded unrelated belligerents
  assert.equal(matchesTrackedBelligerents({ sideA: 'Government of Myanmar (Burma)', sideB: 'People Defence Force (PDF)' }), false);
  assert.equal(matchesTrackedBelligerents({ sideA: 'Government of Sudan', sideB: 'RSF' }), false);
  assert.equal(matchesTrackedBelligerents({ sideA: 'Government of Syria', sideB: 'HTS' }), false);
  assert.equal(matchesTrackedBelligerents({ sideA: 'Government of Pakistan', sideB: 'TTP' }), false);
  assert.equal(matchesTrackedBelligerents({ sideA: 'Government of Philippines', sideB: 'NPA' }), false);
  assert.equal(matchesTrackedBelligerents({ actors: [] }), false);
});

test('signal-warrant filters keep operational air/missile/naval/EW/high-intensity actions and reject diplomatic/low-level noise', async () => {
  const { isSignalWarrantingTensionTitle, isSignalWarrantingUcdpAction } = await loadPureUcdpHelpers();

  // Warranted non-fatal tensions
  assert.equal(isSignalWarrantingTensionTitle('Romanian F-16 fighter jet shoots down a Russian drone in NATO airspace'), true);
  assert.equal(isSignalWarrantingTensionTitle('North Korea launches a series of ballistic missiles into the Sea of Japan'), true);
  assert.equal(isSignalWarrantingTensionTitle('Three oil tankers hit naval mines in the Strait of Hormuz'), true);

  // Non-warranted diplomatic/administrative chatter
  assert.equal(isSignalWarrantingTensionTitle('German government summons the Russian ambassador over sanctions'), false);
  assert.equal(isSignalWarrantingTensionTitle('Israel and Greece sign a $3 billion arms export deal for air defense'), false);
  assert.equal(isSignalWarrantingTensionTitle('United Nations investigation concludes war crimes occurred'), false);

  // Warranted UCDP actions (strategic op OR high-intensity state-based >= 25 fatalities)
  assert.equal(
    isSignalWarrantingUcdpAction({
      title: 'US and Israeli precision strikes on IRGC weapons facilities',
      actors: 'US CENTCOM vs IRGC',
      country: 'Iran',
      fatalities: 15,
      eventCount: 1,
      violenceType: 'state-based',
    }),
    true,
  );
  assert.equal(
    isSignalWarrantingUcdpAction({
      title: 'Government of Ukraine vs Government of Russia',
      actors: 'Government of Ukraine vs Government of Russia',
      country: 'Ukraine',
      fatalities: 34,
      eventCount: 2,
      violenceType: 'state-based',
    }),
    true,
  );

  // Low-intensity skirmishes & non-state/one-sided events rejected
  assert.equal(
    isSignalWarrantingUcdpAction({
      title: 'Armed confrontations during security raids in Jenin',
      actors: 'IDF vs Militants',
      country: 'West Bank',
      fatalities: 7,
      eventCount: 1,
      violenceType: 'state-based',
    }),
    false,
  );
  assert.equal(
    isSignalWarrantingUcdpAction({
      title: 'Local faction clash',
      actors: 'Militia A vs Militia B',
      country: 'Syria',
      fatalities: 40,
      eventCount: 3,
      violenceType: 'non-state',
    }),
    false,
  );
});

test('buildMajorUcdpActionsFromRaw merges multi-day theater bursts, filters low-severity noise, and preserves theater tags', async () => {
  const { buildMajorUcdpActionsFromRaw } = await loadPureUcdpHelpers();
  const minTs = Date.parse('2026-06-01T00:00:00Z');
  const maxTs = Date.parse('2026-12-15T00:00:00Z');

  const rawEvents = [
    // Ukraine multi-day burst (Nov 10 + Nov 11 -> should merge into peak day Nov 11 with combined fatalities)
    {
      id: 'u1',
      date_start: '2026-11-10',
      date_end: '2026-11-10',
      latitude: 48.28,
      longitude: 37.18,
      country: 'Ukraine',
      side_a: 'Government of Ukraine',
      side_b: 'Government of Russia',
      deaths_best: 18,
      deaths_low: 12,
      deaths_high: 25,
      type_of_violence: 'state-based',
      source_original: 'Reuters',
    },
    {
      id: 'u2',
      date_start: '2026-11-11',
      date_end: '2026-11-11',
      latitude: 48.58,
      longitude: 37.83,
      country: 'Ukraine',
      side_a: 'Government of Ukraine',
      side_b: 'Government of Russia',
      deaths_best: 44,
      deaths_low: 35,
      deaths_high: 60,
      type_of_violence: 'state-based',
      source_original: 'Reuters',
    },
    // Iran CENTCOM action
    {
      id: 'i1',
      date_start: '2026-10-06',
      date_end: '2026-10-06',
      latitude: 35.68,
      longitude: 51.38,
      country: 'Iran',
      side_a: 'Coalition Forces',
      side_b: 'IRGC',
      deaths_best: 32,
      deaths_low: 20,
      deaths_high: 45,
      type_of_violence: 'state-based',
      source_original: 'AP',
    },
    // East Med action
    {
      id: 'e1',
      date_start: '2026-09-04',
      date_end: '2026-09-04',
      latitude: 33.27,
      longitude: 35.2,
      country: 'Lebanon',
      side_a: 'Government of Israel',
      side_b: 'Hezbollah',
      deaths_best: 26,
      deaths_low: 18,
      deaths_high: 35,
      type_of_violence: 'state-based',
      source_original: 'AFP',
    },
    // Minor one-sided event (should be filtered out)
    {
      id: 'noise1',
      date_start: '2026-09-15',
      date_end: '2026-09-15',
      latitude: 31.5,
      longitude: 34.4,
      country: 'Israel',
      side_a: 'Militia',
      side_b: 'Civilians',
      deaths_best: 3,
      deaths_low: 2,
      deaths_high: 5,
      type_of_violence: 'one-sided',
      source_original: 'Local',
    },
    // Unrelated belligerents inside a tracked theater bbox (should be excluded)
    {
      id: 'untracked1',
      date_start: '2026-10-18',
      date_end: '2026-10-18',
      latitude: 21.88,
      longitude: 95.97,
      country: 'Myanmar (Burma)',
      side_a: 'Government of Myanmar (Burma)',
      side_b: 'People Defence Force (PDF)',
      deaths_best: 48,
      deaths_low: 35,
      deaths_high: 60,
      type_of_violence: 'state-based',
      source_original: 'Local',
    },
    // Out-of-window historical event (should be excluded)
    {
      id: 'old1',
      date_start: '2024-02-01',
      date_end: '2024-02-01',
      latitude: 48.28,
      longitude: 37.18,
      country: 'Ukraine',
      side_a: 'Government of Ukraine',
      side_b: 'Government of Russia',
      deaths_best: 80,
      deaths_low: 60,
      deaths_high: 100,
      type_of_violence: 'state-based',
      source_original: 'Reuters',
    },
  ];

  const actions = buildMajorUcdpActionsFromRaw(rawEvents, minTs, maxTs);
  assert.equal(actions.length, 3);

  // Sorted chronologically: East Med (Sep 04) -> Iran/CENTCOM (Oct 06) -> Black Sea (Nov 11 merged)
  assert.equal(actions[0].theaterId, 'east-med');
  assert.equal(actions[0].dateIso, '2026-09-04');
  assert.equal(actions[1].theaterId, 'iran-centcom');
  assert.equal(actions[1].dateIso, '2026-10-06');
  assert.equal(actions[2].theaterId, 'black-sea');
  assert.equal(actions[2].dateIso, '2026-11-11');
  assert.equal(actions[2].fatalities, 62); // 18 + 44 merged burst
  assert.equal(actions[2].eventCount, 2);
});

test('ActivitySpikesPanel integrates toggleable theater-colored UCDP action timestamps', () => {
  const panelSrc = fs.readFileSync(
    path.join(repoRoot, 'src', 'components', 'ActivitySpikesPanel.ts'),
    'utf8',
  );

  assert.match(panelSrc, /fetchUcdpTimelineActions/);
  assert.match(panelSrc, /attr\('class', 'ucdp-action-stems'\)/);
  assert.match(panelSrc, /attr\('class', 'ucdp-action-markers'\)/);
  assert.match(panelSrc, /class="spikes-ucdp-toggle-btn"/);
  assert.match(panelSrc, /UCDP Actions/);
  assert.match(panelSrc, /updateUcdpMarkers\(rescaledX\)/);
  assert.match(panelSrc, /updateUcdpMarkers\(initialX\)/);
  assert.match(panelSrc, /getTheaterColor\(d\.theaterId\)/);
  assert.match(panelSrc, /getTheaterColor\(closestAction\.theaterId\)/);
  assert.match(panelSrc, /https:\/\/ucdp\.uu\.se\//);
  assert.match(panelSrc, /UCDP_TOGGLE_STORAGE_KEY/);
  assert.match(panelSrc, /!this\.hiddenSeries\.has\(a\.theaterId\)/);
});
