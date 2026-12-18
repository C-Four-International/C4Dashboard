/**
 * GA4 Event Normalization & Unified `tool_used` Mapping
 *
 * Keeps GA4 payloads strictly within GA4 property limits (<= 25 custom params,
 * primitive values only, <= 100-char string values, secrets stripped) and maps
 * user-initiated `wm_*` events to a unified `tool_used` event for top-level
 * tool-utilization reporting in Google Analytics 4.
 */

export const GA4_MEASUREMENT_ID = 'G-WNGWLK05V3';
export const GA4_MAX_PARAMS = 25;
export const GA4_MAX_STRING_LEN = 100;

export type ToolCategory =
  | 'map'
  | 'panels'
  | 'search'
  | 'intelligence'
  | 'media'
  | 'ai'
  | 'settings'
  | 'navigation';

export interface ToolUsedPayload {
  tool_category: ToolCategory;
  tool_name: string;
  tool_action: string;
  tool_target: string;
  source_event: string;
}

export type GA4ParamValue = string | number | boolean;
export type GA4EventParams = Record<string, GA4ParamValue>;

const API_KEY_PREFIXES = /^(sk-|gsk_|or-|Bearer )/;

function sanitizeGA4String(value: string): string {
  const cleaned = API_KEY_PREFIXES.test(value) ? '[REDACTED]' : value;
  return cleaned.length > GA4_MAX_STRING_LEN
    ? cleaned.slice(0, GA4_MAX_STRING_LEN)
    : cleaned;
}

function asString(value: unknown, fallback = 'unknown'): string {
  if (typeof value === 'string' && value.trim().length > 0) {
    return sanitizeGA4String(value.trim());
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  return fallback;
}

/**
 * Normalizes an allowlisted event property bag into GA4-safe primitive params.
 * - Drops per-secret `has_*` flags on `wm_api_keys_configured` to stay well
 *   under GA4's 25-parameter limit and avoid exposing granular key inventories.
 * - Flattens primitive arrays (e.g. `enabled_features`) into comma-joined strings.
 * - Truncates strings to 100 characters and redacts API key prefixes.
 */
export function buildGA4EventParams(
  eventName: string,
  props: Record<string, unknown>,
  options: { sendTo?: string; useBeacon?: boolean; debugMode?: boolean } = {},
): GA4EventParams {
  const params: GA4EventParams = {};
  let paramCount = 0;

  for (const [key, raw] of Object.entries(props)) {
    if (paramCount >= GA4_MAX_PARAMS - 3) break; // Reserve slots for send_to / transport_type / debug_mode
    if (eventName === 'wm_api_keys_configured' && key.startsWith('has_')) continue;
    if (raw === null || raw === undefined) continue;

    if (typeof raw === 'string') {
      params[key] = sanitizeGA4String(raw);
      paramCount++;
    } else if (typeof raw === 'number' && Number.isFinite(raw)) {
      params[key] = raw;
      paramCount++;
    } else if (typeof raw === 'boolean') {
      params[key] = raw;
      paramCount++;
    } else if (Array.isArray(raw)) {
      const joined = raw
        .filter((item) => typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean')
        .map((item) => String(item))
        .join(',');
      if (joined.length > 0) {
        params[key] = sanitizeGA4String(joined);
        paramCount++;
      }
    }
  }

  params.send_to = options.sendTo ?? GA4_MEASUREMENT_ID;
  if (options.useBeacon) {
    params.transport_type = 'beacon';
  }
  if (options.debugMode) {
    params.debug_mode = true;
  }
  return params;
}

/**
 * Maps a user-initiated `wm_*` event into a standardized `tool_used` payload.
 * Returns `null` for passive lifecycle/system events or programmatic triggers
 * so GA4 "Top Tools Used" reports only reflect intentional user interactions.
 */
export function mapEventToToolUsed(
  eventName: string,
  props: Record<string, unknown>,
): ToolUsedPayload | null {
  switch (eventName) {
    // Passive lifecycle events — forwarded as specific events only
    case 'wm_app_loaded':
    case 'wm_api_keys_configured':
    case 'wm_update_shown':
      return null;

    // Map tools
    case 'wm_map_layer_toggled':
      if (props.source !== 'user') return null;
      return {
        tool_category: 'map',
        tool_name: 'map_layer',
        tool_action: props.enabled ? 'enable' : 'disable',
        tool_target: asString(props.layer_id),
        source_event: eventName,
      };
    case 'wm_map_view_changed':
      return {
        tool_category: 'map',
        tool_name: 'map_view',
        tool_action: 'change',
        tool_target: asString(props.view),
        source_event: eventName,
      };

    // Panel tools
    case 'wm_panel_viewed':
      return {
        tool_category: 'panels',
        tool_name: 'panel_view',
        tool_action: 'view',
        tool_target: asString(props.panel_id),
        source_event: eventName,
      };
    case 'wm_panel_toggled':
      return {
        tool_category: 'panels',
        tool_name: 'panel_visibility',
        tool_action: props.enabled ? 'enable' : 'disable',
        tool_target: asString(props.panel_id),
        source_event: eventName,
      };
    case 'wm_panel_resized':
      return {
        tool_category: 'panels',
        tool_name: 'panel_resize',
        tool_action: 'resize',
        tool_target: asString(props.panel_id),
        source_event: eventName,
      };

    // Search tools
    case 'wm_search_used': {
      const count = typeof props.result_count === 'number' ? props.result_count : 0;
      return {
        tool_category: 'search',
        tool_name: 'search',
        tool_action: 'query',
        tool_target: count > 0 ? 'has_results' : 'no_results',
        source_event: eventName,
      };
    }
    case 'wm_search_result_selected':
      return {
        tool_category: 'search',
        tool_name: 'search_result',
        tool_action: 'select',
        tool_target: asString(props.result_type),
        source_event: eventName,
      };

    // Intelligence tools
    case 'wm_country_brief_opened':
      return {
        tool_category: 'intelligence',
        tool_name: 'country_brief',
        tool_action: 'open',
        tool_target: asString(props.country_code),
        source_event: eventName,
      };
    case 'wm_country_selected':
      return {
        tool_category: 'intelligence',
        tool_name: 'country_select',
        tool_action: 'select',
        tool_target: asString(props.country_code),
        source_event: eventName,
      };
    case 'wm_finding_clicked':
      return {
        tool_category: 'intelligence',
        tool_name: 'intelligence_finding',
        tool_action: 'click',
        tool_target: asString(props.finding_type),
        source_event: eventName,
      };
    case 'wm_critical_banner_action':
      return {
        tool_category: 'intelligence',
        tool_name: 'critical_banner',
        tool_action: asString(props.action, 'click'),
        tool_target: asString(props.theater_id),
        source_event: eventName,
      };

    // Media / Live Webcam tools
    case 'wm_webcam_selected':
      return {
        tool_category: 'media',
        tool_name: 'live_webcam',
        tool_action: 'select',
        tool_target: asString(props.webcam_id),
        source_event: eventName,
      };
    case 'wm_webcam_region_filtered':
      return {
        tool_category: 'media',
        tool_name: 'live_webcam',
        tool_action: 'filter',
        tool_target: asString(props.region),
        source_event: eventName,
      };

    // AI synthesis tools
    case 'wm_summary_generated':
      return {
        tool_category: 'ai',
        tool_name: 'ai_summary',
        tool_action: 'generate',
        tool_target: asString(props.provider),
        source_event: eventName,
      };
    case 'wm_summary_failed':
      return {
        tool_category: 'ai',
        tool_name: 'ai_summary',
        tool_action: 'fail',
        tool_target: asString(props.last_provider),
        source_event: eventName,
      };

    // Settings tools
    case 'wm_theme_changed':
      return {
        tool_category: 'settings',
        tool_name: 'theme',
        tool_action: 'change',
        tool_target: asString(props.theme),
        source_event: eventName,
      };
    case 'wm_language_changed':
      return {
        tool_category: 'settings',
        tool_name: 'language',
        tool_action: 'change',
        tool_target: asString(props.language),
        source_event: eventName,
      };
    case 'wm_feature_toggled':
      return {
        tool_category: 'settings',
        tool_name: 'feature_toggle',
        tool_action: props.enabled ? 'enable' : 'disable',
        tool_target: asString(props.feature_id),
        source_event: eventName,
      };

    // Navigation & distribution
    case 'wm_variant_switched':
      return {
        tool_category: 'navigation',
        tool_name: 'variant_switch',
        tool_action: 'switch',
        tool_target: asString(props.to),
        source_event: eventName,
      };
    case 'wm_deeplink_opened':
      return {
        tool_category: 'navigation',
        tool_name: 'deeplink',
        tool_action: 'open',
        tool_target: asString(props.deeplink_type),
        source_event: eventName,
      };
    case 'wm_download_clicked':
      return {
        tool_category: 'navigation',
        tool_name: 'desktop_download',
        tool_action: 'click',
        tool_target: asString(props.platform),
        source_event: eventName,
      };
    case 'wm_download_banner_dismissed':
      return {
        tool_category: 'navigation',
        tool_name: 'desktop_download',
        tool_action: 'dismiss',
        tool_target: 'banner',
        source_event: eventName,
      };
    case 'wm_update_clicked':
      return {
        tool_category: 'navigation',
        tool_name: 'app_update',
        tool_action: 'click',
        tool_target: asString(props.target_version),
        source_event: eventName,
      };
    case 'wm_update_dismissed':
      return {
        tool_category: 'navigation',
        tool_name: 'app_update',
        tool_action: 'dismiss',
        tool_target: asString(props.target_version),
        source_event: eventName,
      };

    default:
      return null;
  }
}
