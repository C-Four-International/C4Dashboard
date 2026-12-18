import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  buildGA4EventParams,
  GA4_MAX_PARAMS,
  GA4_MAX_STRING_LEN,
  GA4_MEASUREMENT_ID,
  mapEventToToolUsed,
} from '../src/services/ga4-events.ts';

describe('GA4 event normalization & unified tool_used mapping', () => {
  it('routes events exclusively to GA4 measurement ID, respects limits, strips secrets, and flattens arrays', () => {
    const params = buildGA4EventParams(
      'wm_api_keys_configured',
      {
        platform: 'web',
        total_keys_configured: 2,
        total_features_enabled: 3,
        enabled_features: ['ai', 'flights', 'wildfires'],
        ollama_model: 'sk-secret-value-should-redact',
        has_gemini: true,
        has_openrouter: false,
        has_fred: true,
        long_note: 'x'.repeat(150),
      },
      { useBeacon: true, debugMode: true },
    );

    assert.equal(params.send_to, GA4_MEASUREMENT_ID);
    assert.equal(params.transport_type, 'beacon');
    assert.equal(params.debug_mode, true);
    assert.equal(params.enabled_features, 'ai,flights,wildfires');
    assert.equal(params.ollama_model, '[REDACTED]');
    assert.equal('has_gemini' in params, false);
    assert.equal('has_openrouter' in params, false);
    assert.equal('has_fred' in params, false);
    assert.equal((params.long_note).length, GA4_MAX_STRING_LEN);
    assert.ok(Object.keys(params).length <= GA4_MAX_PARAMS);
  });

  it('excludes passive lifecycle and programmatic events from unified tool_used', () => {
    assert.equal(mapEventToToolUsed('wm_app_loaded', { load_time_ms: 950, panel_count: 14 }), null);
    assert.equal(mapEventToToolUsed('wm_api_keys_configured', { total_keys_configured: 1 }), null);
    assert.equal(mapEventToToolUsed('wm_update_shown', { current_version: '2.5.19', remote_version: '2.6.0' }), null);
    assert.equal(
      mapEventToToolUsed('wm_map_layer_toggled', { layer_id: 'wildfires', enabled: true, source: 'programmatic' }),
      null,
    );
  });

  it('maps all 24 user-initiated wm_* events to standardized tool_used payloads', () => {
    const cases = [
      ['wm_map_layer_toggled', { layer_id: 'wildfires', enabled: true, source: 'user' }, { tool_category: 'map', tool_name: 'map_layer', tool_action: 'enable', tool_target: 'wildfires' }],
      ['wm_map_layer_toggled', { layer_id: 'wildfires', enabled: false, source: 'user' }, { tool_category: 'map', tool_name: 'map_layer', tool_action: 'disable', tool_target: 'wildfires' }],
      ['wm_map_view_changed', { view: 'europe' }, { tool_category: 'map', tool_name: 'map_view', tool_action: 'change', tool_target: 'europe' }],
      ['wm_panel_viewed', { panel_id: 'satellite-fires' }, { tool_category: 'panels', tool_name: 'panel_view', tool_action: 'view', tool_target: 'satellite-fires' }],
      ['wm_panel_toggled', { panel_id: 'live-news', enabled: false }, { tool_category: 'panels', tool_name: 'panel_visibility', tool_action: 'disable', tool_target: 'live-news' }],
      ['wm_panel_resized', { panel_id: 'markets', new_span: 2 }, { tool_category: 'panels', tool_name: 'panel_resize', tool_action: 'resize', tool_target: 'markets' }],
      ['wm_search_used', { query_length: 5, result_count: 8 }, { tool_category: 'search', tool_name: 'search', tool_action: 'query', tool_target: 'has_results' }],
      ['wm_search_used', { query_length: 9, result_count: 0 }, { tool_category: 'search', tool_name: 'search', tool_action: 'query', tool_target: 'no_results' }],
      ['wm_search_result_selected', { result_type: 'country' }, { tool_category: 'search', tool_name: 'search_result', tool_action: 'select', tool_target: 'country' }],
      ['wm_country_brief_opened', { country_code: 'UA' }, { tool_category: 'intelligence', tool_name: 'country_brief', tool_action: 'open', tool_target: 'UA' }],
      ['wm_country_selected', { country_code: 'TW', country_name: 'Taiwan', source: 'map' }, { tool_category: 'intelligence', tool_name: 'country_select', tool_action: 'select', tool_target: 'TW' }],
      ['wm_finding_clicked', { finding_id: 'f1', finding_source: 'cii', finding_type: 'spike', priority: 'high' }, { tool_category: 'intelligence', tool_name: 'intelligence_finding', tool_action: 'click', tool_target: 'spike' }],
      ['wm_critical_banner_action', { action: 'focus', theater_id: 'red-sea' }, { tool_category: 'intelligence', tool_name: 'critical_banner', tool_action: 'focus', tool_target: 'red-sea' }],
      ['wm_webcam_selected', { webcam_id: 'kyiv-1', city: 'Kyiv', view_mode: 'single' }, { tool_category: 'media', tool_name: 'live_webcam', tool_action: 'select', tool_target: 'kyiv-1' }],
      ['wm_webcam_region_filtered', { region: 'europe' }, { tool_category: 'media', tool_name: 'live_webcam', tool_action: 'filter', tool_target: 'europe' }],
      ['wm_summary_generated', { provider: 'gemini', model: 'flash', cached: false }, { tool_category: 'ai', tool_name: 'ai_summary', tool_action: 'generate', tool_target: 'gemini' }],
      ['wm_summary_failed', { last_provider: 'openrouter' }, { tool_category: 'ai', tool_name: 'ai_summary', tool_action: 'fail', tool_target: 'openrouter' }],
      ['wm_theme_changed', { theme: 'light' }, { tool_category: 'settings', tool_name: 'theme', tool_action: 'change', tool_target: 'light' }],
      ['wm_language_changed', { language: 'fr' }, { tool_category: 'settings', tool_name: 'language', tool_action: 'change', tool_target: 'fr' }],
      ['wm_feature_toggled', { feature_id: 'aiDedupe', enabled: true }, { tool_category: 'settings', tool_name: 'feature_toggle', tool_action: 'enable', tool_target: 'aiDedupe' }],
      ['wm_variant_switched', { from: 'full', to: 'finance' }, { tool_category: 'navigation', tool_name: 'variant_switch', tool_action: 'switch', tool_target: 'finance' }],
      ['wm_deeplink_opened', { deeplink_type: 'country', target: 'IL' }, { tool_category: 'navigation', tool_name: 'deeplink', tool_action: 'open', tool_target: 'country' }],
      ['wm_download_clicked', { platform: 'windows' }, { tool_category: 'navigation', tool_name: 'desktop_download', tool_action: 'click', tool_target: 'windows' }],
      ['wm_download_banner_dismissed', {}, { tool_category: 'navigation', tool_name: 'desktop_download', tool_action: 'dismiss', tool_target: 'banner' }],
      ['wm_update_clicked', { target_version: '2.6.0' }, { tool_category: 'navigation', tool_name: 'app_update', tool_action: 'click', tool_target: '2.6.0' }],
      ['wm_update_dismissed', { target_version: '2.6.0' }, { tool_category: 'navigation', tool_name: 'app_update', tool_action: 'dismiss', tool_target: '2.6.0' }],
    ];

    for (const [eventName, props, expected] of cases) {
      const mapped = mapEventToToolUsed(eventName, props);
      assert.ok(mapped, `Expected tool_used payload for ${eventName}`);
      assert.deepEqual(mapped, { ...expected, source_event: eventName });
    }
  });

  it('wires consent-gated GA4 forwarding in analytics.ts and main.ts', () => {
    const analyticsSrc = readFileSync(resolve(process.cwd(), 'src/services/analytics.ts'), 'utf8');
    const mainSrc = readFileSync(resolve(process.cwd(), 'src/main.ts'), 'utf8');
    const handlersSrc = readFileSync(resolve(process.cwd(), 'src/app/event-handlers.ts'), 'utf8');

    assert.ok(analyticsSrc.includes("from './ga4-events'"));
    assert.ok(analyticsSrc.includes('sendGA4Event(name, safeProps, false)'));
    assert.ok(analyticsSrc.includes('sendGA4Event(name, safeProps, true)'));
    assert.ok(analyticsSrc.includes("gtag('event', 'tool_used'"));
    assert.ok(analyticsSrc.includes('if (!analyticsConsentGranted) return;'));
    assert.ok(analyticsSrc.includes('isGA4DebugMode'));
    assert.ok(mainSrc.includes("from '@/services/ga4-events'"));
    assert.ok(mainSrc.includes('isGA4DebugMode()'));
    assert.ok(mainSrc.includes('apiKeysSnapshotSent'));
    assert.ok(handlersSrc.includes("get('ga_debug')"));
  });
});
