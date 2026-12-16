import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import humanConflictHandler from '../api/human-conflict.js';

const originalFetch = globalThis.fetch;

describe('Human Conflict layer & API fixes', () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('registers /api/human-conflict in vite.config.ts standalone API endpoints', () => {
    const viteSrc = readFileSync(resolve(process.cwd(), 'vite.config.ts'), 'utf8');
    assert.ok(
      viteSrc.includes("'/api/human-conflict': './api/human-conflict.js'"),
      'vite.config.ts must register /api/human-conflict',
    );
  });

  it('breaks fast on HTTP 401 from UCDP without stalling across all version candidates and uses short fallback cache TTL', async () => {
    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls++;
      return new Response('API token required', { status: 401 });
    };

    const res = await humanConflictHandler(
      new Request('https://c4dash.org/api/human-conflict?limit=50&days=30'),
    );
    assert.equal(res.status, 200);
    assert.equal(fetchCalls, 1, 'Should abort discovery immediately on HTTP 401 instead of probing 10 versions');
    assert.equal(res.headers.get('X-Cache'), 'FALLBACK');
    assert.equal(res.headers.get('Cache-Control'), 'public, max-age=120, s-maxage=120');

    const body = await res.json();
    assert.equal(body.success, true);
    assert.ok(Array.isArray(body.data) && body.data.length > 0, 'Fallback should return non-empty active conflict events');
  });

  it('prevents time-slider filtering from blanking out monthly UCDP Human Conflict events on DeckGLMap and Map', () => {
    const deckSrc = readFileSync(resolve(process.cwd(), 'src/components/DeckGLMap.ts'), 'utf8');
    const mapSrc = readFileSync(resolve(process.cwd(), 'src/components/Map.ts'), 'utf8');
    const serviceSrc = readFileSync(resolve(process.cwd(), 'src/services/human-conflict.ts'), 'utf8');

    assert.ok(
      deckSrc.includes('filteredHumanConflict.length > 0') && deckSrc.includes(': this.humanConflictEvents;'),
      'DeckGLMap should fall back to full loaded humanConflictEvents when narrow timeRange yields 0 matches',
    );
    assert.ok(
      mapSrc.includes('filteredRaw.length > 0 ? filteredRaw : this.humanConflictEvents'),
      'SVG Map should fall back to full loaded humanConflictEvents when narrow timeRange yields 0 matches',
    );
    assert.ok(
      serviceSrc.includes("name: 'Human Conflict:v3'") && serviceSrc.includes("contentType.includes('json')"),
      'human-conflict service should use v3 breaker (purging stale cache) and reject HTML responses',
    );
  });
});
