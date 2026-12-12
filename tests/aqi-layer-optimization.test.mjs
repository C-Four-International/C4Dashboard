import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

async function loadAqiHelpers() {
  const tsSource = fs
    .readFileSync(path.join(repoRoot, 'src', 'services', 'aqi.ts'), 'utf8')
    .replace(/import\s+type\s+[\s\S]*?;\s*/g, '');
  const { code } = await esbuild.transform(tsSource, { loader: 'ts', format: 'esm' });
  return import(`data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`);
}

test('AQI typography helpers pick dark text on yellow Moderate bubbles and white text on darker categories', async () => {
  const { getAqiTextColorRgba, getAqiTextOutlineRgba, formatAqiClusterCount } = await loadAqiHelpers();

  // Moderate (51-100, bright yellow) -> dark slate text with light outline
  assert.deepEqual(getAqiTextColorRgba(75), [15, 23, 42, 255]);
  assert.deepEqual(getAqiTextOutlineRgba(75, 1), [255, 255, 255, 180]);

  // Good (<=50) & Unhealthy (>=151) -> white text with dark outline
  assert.deepEqual(getAqiTextColorRgba(35), [255, 255, 255, 255]);
  assert.deepEqual(getAqiTextColorRgba(175), [255, 255, 255, 255]);
  assert.deepEqual(getAqiTextOutlineRgba(175, 1), [15, 23, 42, 180]);

  assert.equal(formatAqiClusterCount(14), '14 stn');
  assert.equal(formatAqiClusterCount(1250), '1.3k');
});

test('DeckGLMap optimizes AQI layer with lazy cluster hydration, memoized viewport culling, pixel sizing, and debounced station merging', () => {
  const deckSrc = fs.readFileSync(path.join(repoRoot, 'src', 'components', 'DeckGLMap.ts'), 'utf8');

  assert.match(deckSrc, /private hydrateAqiCluster\(/);
  assert.match(deckSrc, /private scheduleAqiFetch\(/);
  assert.match(deckSrc, /private aqiStationCache = new Map/);
  assert.match(deckSrc, /private aqiClusterMemo:/);
  assert.match(deckSrc, /id: 'aqi-alert-halos-layer'/);
  assert.match(deckSrc, /getAqiTextColorRgba/);
  assert.match(deckSrc, /formatAqiClusterCount/);
  assert.match(deckSrc, /radiusUnits: 'pixels'/);
  assert.match(deckSrc, /fontSettings: \{ sdf: true \}/);
  assert.match(deckSrc, /else if \(layerId === 'aqi-clusters-layer'\)/);
});
