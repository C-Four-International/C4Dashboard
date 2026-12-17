import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');

const deckTs = readFileSync(resolve(root, 'src/components/DeckGLMap.ts'), 'utf-8');
const mapTs = readFileSync(resolve(root, 'src/components/Map.ts'), 'utf-8');
const geoTs = readFileSync(resolve(root, 'src/config/geo.ts'), 'utf-8');
const oilRoutes = JSON.parse(readFileSync(resolve(root, 'src/data/pipeline-routes-oil.json'), 'utf-8'));
const gasRoutes = JSON.parse(readFileSync(resolve(root, 'src/data/pipeline-routes-gas.json'), 'utf-8'));
const pipelineStatus = JSON.parse(readFileSync(resolve(root, 'src/data/pipeline-status.json'), 'utf-8'));

describe('Undersea Cables Display Logic (worldmonitor.app parity)', () => {
  it('exports getCableSegments and includes multi-segment marine routes in UNDERSEA_CABLES', () => {
    assert.ok(geoTs.includes('export function getCableSegments('), 'geo.ts must export getCableSegments');
    assert.ok(geoTs.includes("id: 'grace_hopper'") && geoTs.includes('segments:'), 'UNDERSEA_CABLES must include multi-branch segments');
  });

  it('expands multi-segment cables in DeckGLMap and SVG Map renderers', () => {
    assert.ok(
      deckTs.includes('const cableSegments = UNDERSEA_CABLES.flatMap((cable) =>') &&
      deckTs.includes('getCableSegments(cable).map((points) => ({ ...cable, points }))'),
      'DeckGLMap createCablesLayer must flatten multi-segment cables via getCableSegments'
    );
    assert.ok(
      mapTs.includes('const pathData = getCableSegments(cable)'),
      'SVG Map renderCables must render each branch via getCableSegments'
    );
  });
});

describe('Pipelines Display Logic (worldmonitor.app parity)', () => {
  it('ships GEM multi-polyline route files for oil and gas pipelines', () => {
    assert.ok(Object.keys(oilRoutes.routes).length >= 200, 'Expected >=200 oil pipeline GEM routes');
    assert.ok(Object.keys(gasRoutes.routes).length >= 200, 'Expected >=200 gas pipeline GEM routes');
    assert.ok(Array.isArray(oilRoutes.routes['druzhba-north']?.lines), 'Druzhba North must have GEM polyline geometry');
    assert.ok(Array.isArray(gasRoutes.routes['nord-stream-1']?.lines), 'Nord Stream 1 must have GEM polyline geometry');
  });

  it('ships derived operational status badges for offline, reduced, and disputed pipelines', () => {
    assert.equal(pipelineStatus['druzhba-north']?.badge, 'offline');
    assert.equal(pipelineStatus['nord-stream-1']?.badge, 'offline');
    const badges = new Set(Object.values(pipelineStatus).map((e) => e.badge));
    assert.ok(badges.has('offline'), 'Status map must include offline pipelines');
    assert.ok(badges.has('reduced'), 'Status map must include reduced pipelines');
    assert.ok(badges.has('disputed'), 'Status map must include disputed pipelines');
  });

  it('wires GEM route resolution, duplicate exclusion, status badges, approximate dimming, and shared casings in DeckGLMap', () => {
    assert.ok(deckTs.includes('excludeWholePipelineDuplicates(PIPELINES)'), 'DeckGLMap must suppress whole-pipeline duplicates');
    assert.ok(deckTs.includes('resolvePipelineRoutes(enriched, augmentedRouteSet)'), 'DeckGLMap must resolve GEM multi-polyline routes');
    assert.ok(deckTs.includes('sharedPathCoverCounts('), 'DeckGLMap must compute shared corridor cover counts for casings');
    assert.ok(deckTs.includes('resolvePipelineSegmentColor('), 'DeckGLMap must apply approximate-route alpha dimming');
    assert.ok(deckTs.includes("widthUnits: 'pixels'"), 'DeckGLMap pipelines layer must use pixel widths');
    assert.ok(deckTs.includes('PIPELINE_BADGE_DRAW_ORDER'), 'DeckGLMap must draw worse pipeline statuses on top');
  });

  it('wires GEM route resolution and approximate dimming in SVG Map', () => {
    assert.ok(mapTs.includes('ensurePipelineRoutes(this.onPipelineRoutesLoaded)'), 'SVG Map must lazy-load GEM pipeline routes');
    assert.ok(mapTs.includes('resolveStaticPipelineRoutes('), 'SVG Map must resolve GEM routes');
    assert.ok(mapTs.includes('pipeline.approximate ? 0.45 : 0.85'), 'SVG Map must dim approximate pipeline routes');
  });
});
