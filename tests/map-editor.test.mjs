import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  buildEditorSummaryLines,
  buildMapBriefPdf,
  computeCircleAreaSqKm,
  computePolygonAreaSqKm,
  computePolygonCentroid,
  computePolygonPerimeterMeters,
  destinationPoint,
  formatAoiSitrepMarkdown,
  formatArea,
  formatRadiiForInput,
  generateGeodesicCircle,
  isPointInAoi,
  isPointInCircle,
  isPointInPolygon,
  parseRadiiInput,
  sanitizeEditorStore,
  splitRingAtAntimeridian,
} from '../src/utils/map-editor.ts';
import { haversineMeters } from '../src/utils/map-scale.ts';

describe('Map Editor geodesic geometry & spatial AOI checks', () => {
  it('computes accurate geodesic destination points and circle rings', () => {
    // 100 km due North from (0, 0)
    const [lon, lat] = destinationPoint(0, 0, 0, 100_000);
    assert.ok(Math.abs(lon) < 1e-6);
    const dist = haversineMeters(0, 0, lon, lat);
    assert.ok(Math.abs(dist - 100_000) < 100, `Expected ~100km, got ${dist}`);

    // Geodesic circle at high latitude (60°N) must maintain true ground radius on all bearings
    const circle = generateGeodesicCircle(10, 60, 400_000, 36);
    assert.equal(circle.length, 37);
    for (const [pLon, pLat] of circle) {
      const r = haversineMeters(10, 60, pLon, pLat);
      assert.ok(Math.abs(r - 400_000) < 500, `Expected ~400km radius at 60N, got ${r}`);
    }
  });

  it('splits antimeridian-crossing rings into clean Mercator segments', () => {
    const ring = generateGeodesicCircle(179.5, 20, 500_000, 72);
    const segs = splitRingAtAntimeridian(ring);
    assert.ok(segs.length >= 2, 'Circle crossing ±180° should split into multiple segments');
    for (const seg of segs) {
      for (let i = 1; i < seg.length; i++) {
        assert.ok(Math.abs(seg[i][0] - seg[i - 1][0]) <= 180);
      }
    }
  });

  it('accurately checks point-in-circle and point-in-polygon including concave and antimeridian shapes', () => {
    // Circle check
    assert.equal(isPointInCircle(0.2, 0.2, 0, 0, 50_000), true);
    assert.equal(isPointInCircle(1.5, 0, 0, 0, 50_000), false);

    // Concave L-shaped polygon
    const lShape = [
      [0, 0],
      [10, 0],
      [10, 4],
      [4, 4],
      [4, 10],
      [0, 10],
    ];
    assert.equal(isPointInPolygon(2, 2, lShape), true);
    assert.equal(isPointInPolygon(2, 8, lShape), true);
    assert.equal(isPointInPolygon(8, 8, lShape), false); // inside concave cutout

    // Antimeridian-crossing box (178E to 178W, 0N to 5N)
    const pacificBox = [
      [178, 0],
      [-178, 0],
      [-178, 5],
      [178, 5],
    ];
    assert.equal(isPointInPolygon(179.5, 2.5, pacificBox), true);
    assert.equal(isPointInPolygon(-179.5, 2.5, pacificBox), true);
    assert.equal(isPointInPolygon(170, 2.5, pacificBox), false);

    // isPointInAoi dispatch
    assert.equal(
      isPointInAoi(2, 2, { id: 'a1', kind: 'polygon', vertices: lShape, label: 'L', color: 'green', createdAt: 1 }),
      true,
    );
    assert.equal(
      isPointInAoi(0.1, 0.1, { id: 'a2', kind: 'radius', center: [0, 0], radiusMeters: 50_000, label: 'C', color: 'green', createdAt: 1 }),
      true,
    );
  });

  it('computes geodesic area, perimeter, centroid, and radii input parsing', () => {
    // 100 km circle area ≈ 31,415.9 km²
    const cArea = computeCircleAreaSqKm(100_000);
    assert.ok(Math.abs(cArea - Math.PI * 10_000) < 1);
    assert.equal(formatArea(cArea, 'metric'), '31,416 km²');
    assert.match(formatArea(cArea, 'imperial'), /mi²$/);

    // 1° × 1° square at equator ≈ 12,392 km²
    const sq = [[0, 0], [1, 0], [1, 1], [0, 1]];
    const pArea = computePolygonAreaSqKm(sq);
    assert.ok(pArea > 12_000 && pArea < 12_700, `Expected ~12,392 km², got ${pArea}`);

    const perim = computePolygonPerimeterMeters(sq);
    assert.ok(perim > 440_000 && perim < 450_000);

    const centroid = computePolygonCentroid(sq);
    assert.ok(Math.abs(centroid[0] - 0.5) < 1e-6 && Math.abs(centroid[1] - 0.5) < 1e-6);

    assert.deepEqual(parseRadiiInput('400, 100, 250', 'metric'), [100_000, 250_000, 400_000]);
    assert.equal(formatRadiiForInput([100_000, 250_000], 'metric'), '100, 250');
  });
});

describe('Map Editor store sanitization, Sitrep Markdown & PDF export', () => {
  it('sanitizes valid items and discards malformed entries safely', () => {
    const clean = sanitizeEditorStore({
      pins: [
        { id: 'p1', lon: 35.5, lat: 33.9, label: 'Port Watch', description: 'Check AIS', color: 'amber', icon: 'anchor', createdAt: 1 },
        { id: 'bad', lon: 'NaN', lat: 10 },
      ],
      rangeRings: [
        { id: 'r1', lon: 37.6, lat: 55.7, label: 'S-400', radiiMeters: [400_000, 150_000], color: 'red', createdAt: 1 },
        { id: 'bad-r', lon: 0, lat: 0, radiiMeters: [] },
      ],
      notes: [
        { id: 'n1', lon: -77.0, lat: 38.9, title: 'HQ Note', body: 'Monitor feeds', color: 'cyan', createdAt: 1 },
      ],
      aois: [
        { id: 'a1', kind: 'radius', center: [56.2, 26.5], radiusMeters: 120_000, label: 'Hormuz', color: 'green', createdAt: 1 },
        { id: 'bad-poly', kind: 'polygon', vertices: [[0, 0], [1, 1]], label: 'Too Few' },
      ],
    });

    assert.equal(clean.pins.length, 1);
    assert.equal(clean.pins[0].icon, 'anchor');
    assert.equal(clean.rangeRings.length, 1);
    assert.deepEqual(clean.rangeRings[0].radiiMeters, [150_000, 400_000]);
    assert.equal(clean.notes.length, 1);
    assert.equal(clean.aois.length, 1);
  });

  it('formats Markdown Sitrep and builds valid 1-page and 2-page PDF binaries', () => {
    const aoi = { id: 'a1', kind: 'radius', center: [56.2, 26.5], radiusMeters: 120_000, label: 'Strait of Hormuz', color: 'green', createdAt: 1 };
    const result = {
      aoiId: 'a1',
      totalCount: 2,
      categories: [
        {
          key: 'maritime',
          label: 'Maritime / AIS Activity',
          color: '#06b6d4',
          count: 2,
          items: [
            { id: 'm1', name: 'Hormuz Chokepoint', detail: 'High density', lat: 26.5, lon: 56.2 },
            { id: 'm2', name: 'Bandar Abbas', detail: 'Port', lat: 27.1, lon: 56.2 },
          ],
        },
      ],
      areaSqKm: computeCircleAreaSqKm(120_000),
      perimeterMeters: 2 * Math.PI * 120_000,
      radiusMeters: 120_000,
      center: [56.2, 26.5],
      activeOnly: true,
      generatedAt: Date.UTC(2026, 11, 16, 18, 0, 0),
    };

    const md = formatAoiSitrepMarkdown(aoi, result, 'metric');
    assert.ok(md.includes('# C⁴ Monitoring Dashboard — AOI Sitrep: Strait of Hormuz'));
    assert.ok(md.includes('## Maritime / AIS Activity (2)'));
    assert.ok(md.includes('Hormuz Chokepoint'));

    const store = sanitizeEditorStore({
      pins: [{ id: 'p1', lon: 56.2, lat: 26.5, label: 'Watchpoint', description: 'Inbound traffic', color: 'amber', icon: 'pin', createdAt: 1 }],
      rangeRings: [{ id: 'r1', lon: 56.2, lat: 26.5, label: 'Coastal Radar', radiiMeters: [200_000], color: 'red', createdAt: 1 }],
      notes: [{ id: 'n1', lon: 56.2, lat: 26.5, title: 'Note', body: 'Verified live', color: 'cyan', createdAt: 1 }],
      aois: [aoi],
    });
    const summaryLines = buildEditorSummaryLines(store, 'metric', { aoi, result });
    assert.ok(summaryLines.some((l) => l.includes('Areas of Interest')));
    assert.ok(summaryLines.some((l) => l.includes('Tactical Pins')));
    assert.ok(summaryLines.some((l) => l.includes('Range Rings')));
    assert.ok(summaryLines.some((l) => l.includes('Map Notes')));

    const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
    const pdf2 = buildMapBriefPdf(fakeJpeg, 1280, 720, {
      title: 'C⁴ Monitoring Dashboard — Edited Map Brief',
      subtitle: 'Test Export',
      timestampIso: '2026-12-16T18:00:00Z',
      summaryLines,
    });
    const pdfText = new TextDecoder('latin1').decode(pdf2);
    assert.ok(pdfText.startsWith('%PDF-1.4\n'), 'PDF must start with %PDF-1.4 header');
    assert.ok(pdfText.includes('/Filter /DCTDecode'), 'PDF must embed JPEG image stream');
    assert.ok(pdfText.includes('Ts /F2') && pdfText.includes('( Monitoring Dashboard'), 'PDF title must render superscript C⁴ Monitoring Dashboard');
    assert.ok(pdfText.includes('/Count 2'), 'PDF with summary lines must have 2 pages');
    assert.ok(pdfText.includes('xref\n') && pdfText.includes('%%EOF\n'), 'PDF must contain xref table and %%EOF');

    const pdf1 = buildMapBriefPdf(fakeJpeg, 1280, 720, {
      title: 'C⁴ Monitoring Dashboard — Edited Map Brief',
      subtitle: 'Single Page',
      timestampIso: '2026-12-16T18:00:00Z',
      summaryLines: [],
    });
    const pdf1Text = new TextDecoder('latin1').decode(pdf1);
    assert.ok(pdf1Text.includes('/Count 1'), 'PDF without summary lines must have 1 page');
  });
});

describe('Unified Map Editor UI wiring in DeckGLMap & CSS', () => {
  it('places the pen icon Map Editor button directly under Home and above the Scale Bar', () => {
    const deckSrc = readFileSync(resolve(process.cwd(), 'src/components/DeckGLMap.ts'), 'utf8');
    const css = readFileSync(resolve(process.cwd(), 'src/styles/main.css'), 'utf8');

    const homeIdx = deckSrc.indexOf('zoom-reset');
    const editorIdx = deckSrc.indexOf('map-editor-toggle');
    const scaleIdx = deckSrc.indexOf('class="map-scale-control"');

    assert.ok(homeIdx > 0 && editorIdx > homeIdx && scaleIdx > editorIdx,
      'map-editor-toggle must sit directly under zoom-reset (Home) and above map-scale-control (Scale Bar)');

    // All required editor tools & print/export actions exist
    for (const action of [
      'data-editor-menu="tool-aoi-radius"',
      'data-editor-menu="tool-aoi-polygon"',
      'data-editor-menu="tool-pin"',
      'data-editor-menu="tool-range-ring"',
      'data-editor-menu="tool-note"',
      'data-editor-menu="export-png"',
      'data-editor-menu="export-pdf"',
      'data-editor-menu="print-map"',
    ]) {
      assert.ok(deckSrc.includes(action), `Map Editor menu must include ${action}`);
    }

    // Canvas capture buffer preserved & C⁴ Monitoring Dashboard export branding
    assert.ok(deckSrc.includes('preserveDrawingBuffer: true'), 'MapLibre/Deck.gl must preserveDrawingBuffer for PNG/PDF capture');
    assert.ok(deckSrc.includes('C⁴ MONITORING DASHBOARD — EDITED MAP'), 'PNG canvas footer must be labeled C⁴ Monitoring Dashboard');
    assert.ok(deckSrc.includes('c4-monitoring-dashboard-map-'), 'Exported PNG/PDF filenames must use c4-monitoring-dashboard-map- prefix');

    // CSS styling wired
    assert.ok(css.includes('.deckgl-controls .map-editor-anchor'));
    assert.ok(css.includes('.deckgl-controls .map-editor-menu'));
    assert.ok(css.includes('.deckgl-controls .map-editor-hud'));
  });
});
