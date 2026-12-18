# Google Analytics 4 (GA4) Advanced Tool-Tracking Setup Guide

This guide matches the exact GA4 event instrumentation in `src/services/ga4-events.ts` and `src/services/analytics.ts` for property **`G-WNGWLK05V3`**.

All events are strictly gated behind the user's **Analytics** cookie consent toggle and sent with `send_to: 'G-WNGWLK05V3'` so analytics events never bleed into Google Ads (`AW-18128324451`).

---

## 1. How Events Are Structured

Every user-initiated dashboard interaction fires **two** complementary GA4 events:

1. **Specific Event (`wm_*`)** — Preserves full domain-specific parameters for deep-dive funnels and breakdowns (all 27 `wm_*` events are forwarded).
2. **Unified Event (`tool_used`)** — Normalized with 5 low-cardinality parameters (`tool_category`, `tool_name`, `tool_action`, `tool_target`, `source_event`) so you can rank all dashboard tools in a single GA4 table without joining 27 event names.

Passive/lifecycle events (`wm_app_loaded`, `wm_api_keys_configured`, `wm_update_shown`) and programmatic map layer toggles (`source: 'programmatic'`) are forwarded as their specific `wm_*` event **only** and excluded from `tool_used` to keep tool-usage metrics accurate.

---

## 2. Register Custom Dimensions in GA4 Admin

In Google Analytics 4, custom event parameters only appear in standard reports and Explorations once registered as **Custom Dimensions**.

Go to **GA4 Admin → Data display → Custom definitions → Create custom dimension** and add the following **Event-scoped** dimensions:

### Core `tool_used` Dimensions (Required — Register These 5 First)

| Dimension Name | Scope | Event Parameter | Example Values |
|---|---|---|---|
| `Tool Category` | Event | `tool_category` | `map`, `panels`, `search`, `intelligence`, `media`, `ai`, `settings`, `navigation` |
| `Tool Name` | Event | `tool_name` | `map_layer`, `map_view`, `panel_view`, `search`, `country_brief`, `live_webcam`, `theme`, `language` |
| `Tool Action` | Event | `tool_action` | `enable`, `disable`, `view`, `open`, `select`, `query`, `filter`, `change`, `resize`, `click` |
| `Tool Target` | Event | `tool_target` | `wildfires`, `earthquakes`, `live-news`, `UA`, `dark`, `es`, `has_results` |
| `Source Event` | Event | `source_event` | `wm_map_layer_toggled`, `wm_panel_viewed`, `wm_country_brief_opened` |

### High-Value Specific Event Dimensions (Optional — For Deep-Dive Reports)

| Dimension Name | Scope | Event Parameter | Used By |
|---|---|---|---|
| `Map Layer ID` | Event | `layer_id` | `wm_map_layer_toggled` |
| `Panel ID` | Event | `panel_id` | `wm_panel_viewed`, `wm_panel_toggled`, `wm_panel_resized` |
| `Country Code` | Event | `country_code` | `wm_country_brief_opened`, `wm_country_selected` |
| `Search Result Type` | Event | `result_type` | `wm_search_result_selected` |
| `Interaction Source` | Event | `source` | `wm_map_layer_toggled`, `wm_country_selected` |
| `Toggle Enabled` | Event | `enabled` | `wm_map_layer_toggled`, `wm_panel_toggled`, `wm_feature_toggled` |
| `Webcam ID` | Event | `webcam_id` | `wm_webcam_selected` |
| `Webcam Region` | Event | `region` | `wm_webcam_region_filtered` |
| `Theme` | Event | `theme` | `wm_theme_changed` |
| `Language` | Event | `language` | `wm_language_changed` |

### Optional Custom Metrics

Go to **GA4 Admin → Data display → Custom definitions → Custom metrics** (Event-scoped):

| Metric Name | Event Parameter | Unit | Used By |
|---|---|---|---|
| `App Load Time (ms)` | `load_time_ms` | Milliseconds | `wm_app_loaded` |
| `Search Result Count` | `result_count` | Standard | `wm_search_used` |
| `Active Panel Count` | `panel_count` | Standard | `wm_app_loaded` |

---

## 3. Recommended GA4 Exploration Reports

Go to **Explore → Blank** to build these 4 dashboards:

### A. Top Tools Utilized (Executive Overview)
- **Technique:** Free-form table
- **Filter:** `Event name` **exactly matches** `tool_used`
- **Rows:** `Tool Category`, `Tool Name`, `Tool Action`
- **Values:** `Event count`, `Total users`, `Event count per user`
- **Sort:** `Event count` descending

### B. Most Used Map Layers
- **Technique:** Free-form table
- **Filters:**
  - `Event name` **exactly matches** `wm_map_layer_toggled`
  - `Interaction Source` **exactly matches** `user`
- **Rows:** `Map Layer ID`
- **Columns:** `Toggle Enabled`
- **Values:** `Event count`, `Total users`

### C. Panel Engagement & Customization
- **Technique:** Free-form table
- **Filter:** `Event name` **matches regex** `^wm_panel_(viewed|toggled|resized)$`
- **Rows:** `Panel ID`
- **Columns:** `Event name`
- **Values:** `Event count`, `Total users`

### D. Search-to-Intelligence Funnel
- **Technique:** Funnel exploration
- **Steps:**
  1. `wm_search_used`
  2. `wm_search_result_selected`
  3. `wm_country_brief_opened` (or `wm_country_selected`)

---

## 4. Verifying Events Live in GA4 DebugView

Debug mode is automatically enabled on `localhost` / `127.0.0.1`, or on production by appending `?ga_debug=1` to the dashboard URL:

1. Open the dashboard with `?ga_debug=1` (e.g. `https://www.c4dash.org/?ga_debug=1`).
2. Open **Cookie Settings** (footer or gear menu) and enable **Analytics**.
3. Open **GA4 Admin → Data display → DebugView**.
4. Toggle a map layer, run a search, switch a theme/language, or open a Country Brief.
5. Confirm both the specific `wm_*` event and the paired `tool_used` event appear with their expected parameters within a few seconds.
6. Disable **Analytics** in **Cookie Settings** and verify no further events appear in DebugView.

---

## 5. Complete Event Reference (All 27 Forwarded Events)

| Event Name | Fires `tool_used`? | `tool_category` | `tool_name` | `tool_action` | `tool_target` |
|---|---|---|---|---|---|
| `wm_app_loaded` | No (lifecycle) | — | — | — | — |
| `wm_api_keys_configured` | No (lifecycle) | — | — | — | — |
| `wm_update_shown` | No (passive) | — | — | — | — |
| `wm_map_layer_toggled` | User toggles only | `map` | `map_layer` | `enable` / `disable` | `layer_id` |
| `wm_map_view_changed` | Yes | `map` | `map_view` | `change` | `view` |
| `wm_panel_viewed` | Yes | `panels` | `panel_view` | `view` | `panel_id` |
| `wm_panel_toggled` | Yes | `panels` | `panel_visibility` | `enable` / `disable` | `panel_id` |
| `wm_panel_resized` | Yes | `panels` | `panel_resize` | `resize` | `panel_id` |
| `wm_search_used` | Yes | `search` | `search` | `query` | `has_results` / `no_results` |
| `wm_search_result_selected` | Yes | `search` | `search_result` | `select` | `result_type` |
| `wm_country_brief_opened` | Yes | `intelligence` | `country_brief` | `open` | `country_code` |
| `wm_country_selected` | Yes | `intelligence` | `country_select` | `select` | `country_code` |
| `wm_finding_clicked` | Yes | `intelligence` | `intelligence_finding` | `click` | `finding_type` |
| `wm_critical_banner_action` | Yes | `intelligence` | `critical_banner` | `action` | `theater_id` |
| `wm_webcam_selected` | Yes | `media` | `live_webcam` | `select` | `webcam_id` |
| `wm_webcam_region_filtered` | Yes | `media` | `live_webcam` | `filter` | `region` |
| `wm_summary_generated` | Yes | `ai` | `ai_summary` | `generate` | `provider` |
| `wm_summary_failed` | Yes | `ai` | `ai_summary` | `fail` | `last_provider` |
| `wm_theme_changed` | Yes | `settings` | `theme` | `change` | `theme` |
| `wm_language_changed` | Yes | `settings` | `language` | `change` | `language` |
| `wm_feature_toggled` | Yes | `settings` | `feature_toggle` | `enable` / `disable` | `feature_id` |
| `wm_variant_switched` | Yes | `navigation` | `variant_switch` | `switch` | `to` |
| `wm_deeplink_opened` | Yes | `navigation` | `deeplink` | `open` | `deeplink_type` |
| `wm_download_clicked` | Yes | `navigation` | `desktop_download` | `click` | `platform` |
| `wm_download_banner_dismissed` | Yes | `navigation` | `desktop_download` | `dismiss` | `banner` |
| `wm_update_clicked` | Yes | `navigation` | `app_update` | `click` | `target_version` |
| `wm_update_dismissed` | Yes | `navigation` | `app_update` | `dismiss` | `target_version` |
