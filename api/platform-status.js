import { getCorsHeaders, isDisallowedOrigin } from './_cors.js';

export const config = { runtime: 'edge' };

const DEFAULT_STATUS_PAGE_URL = 'https://status.c4dash.org';
const PHARE_API_BASE = 'https://api.phare.io';
const CACHE_TTL_MS = 60_000;
const FETCH_TIMEOUT_MS = 6_000;

const STATUS_META = {
  operational: {
    label: 'All systems operational',
    color: '#22c55e',
  },
  degraded: {
    label: 'Partial outage or degraded performance',
    color: '#f59e0b',
  },
  outage: {
    label: 'Service outage detected',
    color: '#ef4444',
  },
  maintenance: {
    label: 'Scheduled maintenance',
    color: '#3b82f6',
  },
  unknown: {
    label: 'Status unavailable',
    color: '#94a3b8',
  },
};

const BADGE_COLOR_MAP = {
  // Operational greens
  '#16a34a': 'operational',
  '#22c55e': 'operational',
  '#15803d': 'operational',
  '#10b981': 'operational',
  '#059669': 'operational',
  '#4ade80': 'operational',
  // Degraded / partial outage ambers & oranges
  '#d97706': 'degraded',
  '#f59e0b': 'degraded',
  '#ca8a04': 'degraded',
  '#eab308': 'degraded',
  '#ea580c': 'degraded',
  '#f97316': 'degraded',
  // Major outage reds
  '#dc2626': 'outage',
  '#ef4444': 'outage',
  '#b91c1c': 'outage',
  '#e11d48': 'outage',
  '#f43f5e': 'outage',
  // Scheduled maintenance blues
  '#2563eb': 'maintenance',
  '#3b82f6': 'maintenance',
  '#0284c7': 'maintenance',
  '#0ea5e9': 'maintenance',
  '#4f46e5': 'maintenance',
};

let cachedPayload = null;
let cachedAt = 0;

export function resetPlatformStatusCache() {
  cachedPayload = null;
  cachedAt = 0;
}

/**
 * Parse the Phare static status badge SVG HTML and map its indicator circle hex color
 * to a normalized operational status.
 */
export function parsePhareBadgeColor(html) {
  if (typeof html !== 'string' || !html) {
    return { status: 'unknown', hex: null };
  }

  const circleMatch = html.match(/<circle\b[^>]*\bfill=["'](#[0-9a-fA-F]{3,8})["'][^>]*>/i);
  const fillMatch = circleMatch || html.match(/\bfill=["'](#[0-9a-fA-F]{3,8})["']/i);
  if (!fillMatch) {
    return { status: 'unknown', hex: null };
  }

  const hex = fillMatch[1].toLowerCase();
  const mapped = BADGE_COLOR_MAP[hex];
  if (mapped) {
    return { status: mapped, hex };
  }

  // Fallback RGB heuristic for any other hex shade Phare may emit
  if (/^#[0-9a-f]{6}$/.test(hex)) {
    const r = parseInt(hex.slice(1, 3), 16);
    const g = parseInt(hex.slice(3, 5), 16);
    const b = parseInt(hex.slice(5, 7), 16);
    if (g > r + 30 && g > b + 20) return { status: 'operational', hex };
    if (r > 180 && g > 110 && b < 90) return { status: 'degraded', hex };
    if (r > g + 45 && r > b + 45) return { status: 'outage', hex };
    if (b > r + 35 && b > g + 15) return { status: 'maintenance', hex };
  }

  return { status: 'unknown', hex };
}

function normalizeCollection(payload) {
  if (Array.isArray(payload)) return payload;
  if (payload && Array.isArray(payload.data)) return payload.data;
  if (payload && Array.isArray(payload.monitors)) return payload.monitors;
  if (payload && Array.isArray(payload.incidents)) return payload.incidents;
  return [];
}

function isIncidentOpen(incident) {
  if (!incident || typeof incident !== 'object') return false;
  if (incident.recovery_at || incident.resolved_at) return false;
  const status = String(incident.status || '').toLowerCase();
  const state = String(incident.state || '').toLowerCase();
  if (['resolved', 'recovered', 'closed', 'completed'].includes(status)) return false;
  if (['resolved', 'recovered', 'closed', 'completed'].includes(state)) return false;
  return true;
}

function classifyMonitorStatus(monitor) {
  if (!monitor || typeof monitor !== 'object') return 'unknown';
  if (monitor.paused === true || monitor.active === false) return 'paused';
  const raw = String(monitor.status || monitor.state || '').toLowerCase().trim();
  if (['paused', 'disabled', 'inactive'].includes(raw)) return 'paused';
  if (['up', 'online', 'operational', 'healthy', 'ok', 'active'].includes(raw)) return 'up';
  if (['degraded', 'partial', 'warning', 'slow', 'degraded_performance', 'partial_outage'].includes(raw)) {
    return 'degraded';
  }
  if (['maintenance', 'under_maintenance'].includes(raw)) return 'maintenance';
  if (['down', 'offline', 'outage', 'major_outage', 'incident', 'failing', 'error', 'unhealthy'].includes(raw)) {
    return 'down';
  }
  return 'unknown';
}

/**
 * Derive a normalized platform status summary from Phare.io REST API
 * `/uptime/monitors` and `/uptime/incidents` payloads.
 */
export function deriveStatusFromPhareApi(monitorsPayload, incidentsPayload) {
  const monitors = normalizeCollection(monitorsPayload);
  const incidents = normalizeCollection(incidentsPayload);

  let monitorsTotal = 0;
  let monitorsUp = 0;
  let monitorsDegraded = 0;
  let monitorsDown = 0;
  let monitorsMaintenance = 0;
  let monitorsPaused = 0;

  for (const monitor of monitors) {
    const cls = classifyMonitorStatus(monitor);
    if (cls === 'paused') {
      monitorsPaused++;
      continue;
    }
    monitorsTotal++;
    if (cls === 'up') monitorsUp++;
    else if (cls === 'degraded') monitorsDegraded++;
    else if (cls === 'down') monitorsDown++;
    else if (cls === 'maintenance') monitorsMaintenance++;
  }

  const openIncidents = incidents.filter(isIncidentOpen);
  let hasMajorIncident = false;
  let hasDegradedIncident = false;
  let hasMaintenanceIncident = false;

  for (const incident of openIncidents) {
    const impact = String(incident.impact || incident.severity || '').toLowerCase();
    if (impact === 'major_outage' || impact === 'critical' || impact === 'outage') {
      hasMajorIncident = true;
    } else if (impact === 'maintenance') {
      hasMaintenanceIncident = true;
    } else {
      hasDegradedIncident = true;
    }
  }

  const latestIncidentTitle = openIncidents[0]?.title || openIncidents[0]?.name || null;

  let status = 'operational';
  let label = STATUS_META.operational.label;

  if (hasMajorIncident || (monitorsTotal > 0 && monitorsDown === monitorsTotal)) {
    status = 'outage';
    label = latestIncidentTitle
      ? `Service outage: ${latestIncidentTitle}`
      : monitorsDown > 0
        ? `Service outage (${monitorsDown}/${monitorsTotal} monitors down)`
        : STATUS_META.outage.label;
  } else if (monitorsDown > 0 || monitorsDegraded > 0 || hasDegradedIncident) {
    status = 'degraded';
    const impacted = monitorsDown + monitorsDegraded;
    if (impacted > 0 && monitorsTotal > 0) {
      label = `Partial outage (${monitorsUp}/${monitorsTotal} monitors up)`;
    } else if (latestIncidentTitle) {
      label = `Degraded performance: ${latestIncidentTitle}`;
    } else {
      label = STATUS_META.degraded.label;
    }
  } else if (monitorsMaintenance > 0 || hasMaintenanceIncident) {
    status = 'maintenance';
    label = latestIncidentTitle
      ? `Scheduled maintenance: ${latestIncidentTitle}`
      : STATUS_META.maintenance.label;
  } else if (monitorsTotal > 0) {
    status = 'operational';
    label = `All systems operational (${monitorsUp}/${monitorsTotal} monitors up)`;
  }

  return {
    status,
    label,
    color: STATUS_META[status].color,
    details: {
      monitorsTotal,
      monitorsUp,
      monitorsDegraded,
      monitorsDown,
      monitorsPaused,
      activeIncidents: openIncidents.length,
      latestIncident: latestIncidentTitle,
    },
  };
}

function parseLatestRssTitle(xml) {
  if (typeof xml !== 'string' || !xml) return null;
  const itemMatch = xml.match(/<item\b[^>]*>[\s\S]*?<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/i);
  if (!itemMatch) return null;
  const title = itemMatch[1].replace(/<[^>]+>/g, '').trim();
  return title || null;
}

async function fetchJsonWithTimeout(url, headers, fetchImpl = fetch) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    if (!res.ok) {
      return { ok: false, status: res.status, data: null };
    }
    const data = await res.json();
    return { ok: true, status: res.status, data };
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchTextWithTimeout(url, headers, fetchImpl = fetch) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    if (!res.ok) {
      return { ok: false, status: res.status, text: '' };
    }
    const text = await res.text();
    return { ok: true, status: res.status, text };
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchFromPhareRestApi({ apiKey, projectSlug, projectId }, fetchImpl = fetch) {
  const baseHeaders = {
    Authorization: `Bearer ${apiKey}`,
    Accept: 'application/json',
  };
  if (projectSlug) baseHeaders['X-Phare-Project-Slug'] = projectSlug;
  else if (projectId) baseHeaders['X-Phare-Project-Id'] = projectId;

  let monitorsRes = await fetchJsonWithTimeout(`${PHARE_API_BASE}/uptime/monitors`, baseHeaders, fetchImpl);

  // If using an organization-scoped API key without a project header configured,
  // auto-discover the primary project once via /projects and retry.
  if (!monitorsRes.ok && [400, 403, 422].includes(monitorsRes.status) && !projectSlug && !projectId) {
    const projectsRes = await fetchJsonWithTimeout(`${PHARE_API_BASE}/projects`, baseHeaders, fetchImpl);
    if (projectsRes.ok) {
      const projects = normalizeCollection(projectsRes.data);
      const firstProject = projects[0];
      if (firstProject?.slug) {
        baseHeaders['X-Phare-Project-Slug'] = String(firstProject.slug);
        monitorsRes = await fetchJsonWithTimeout(`${PHARE_API_BASE}/uptime/monitors`, baseHeaders, fetchImpl);
      } else if (firstProject?.id != null) {
        baseHeaders['X-Phare-Project-Id'] = String(firstProject.id);
        monitorsRes = await fetchJsonWithTimeout(`${PHARE_API_BASE}/uptime/monitors`, baseHeaders, fetchImpl);
      }
    }
  }

  if (!monitorsRes.ok) {
    return null;
  }

  let incidentsData = [];
  try {
    const incidentsRes = await fetchJsonWithTimeout(`${PHARE_API_BASE}/uptime/incidents`, baseHeaders, fetchImpl);
    if (incidentsRes.ok) {
      incidentsData = incidentsRes.data;
    }
  } catch {
    // Incidents endpoint is supplementary; monitor states are sufficient.
  }

  const derived = deriveStatusFromPhareApi(monitorsRes.data, incidentsData);
  return {
    ...derived,
    source: 'phare-api',
  };
}

async function fetchFromPharePublicBadge(statusPageUrl, fetchImpl = fetch) {
  const baseUrl = statusPageUrl.replace(/\/+$/, '');
  const badgeRes = await fetchTextWithTimeout(
    `${baseUrl}/embed-badges/static-status`,
    { Accept: 'text/html,image/svg+xml,*/*' },
    fetchImpl,
  );
  if (!badgeRes.ok) {
    return null;
  }

  const parsed = parsePhareBadgeColor(badgeRes.text);
  const status = parsed.status;
  const meta = STATUS_META[status] || STATUS_META.unknown;

  let latestIncident = null;
  if (status !== 'operational' && status !== 'unknown') {
    try {
      const rssRes = await fetchTextWithTimeout(
        `${baseUrl}/history.rss`,
        { Accept: 'application/rss+xml,application/xml,text/xml,*/*' },
        fetchImpl,
      );
      if (rssRes.ok) {
        latestIncident = parseLatestRssTitle(rssRes.text);
      }
    } catch {
      // Optional enrichment only.
    }
  }

  return {
    status,
    label: latestIncident ? `${meta.label}: ${latestIncident}` : meta.label,
    color: meta.color,
    source: 'phare-badge',
    details: {
      badgeHex: parsed.hex,
      latestIncident,
    },
  };
}

export async function resolvePlatformStatus(options = {}) {
  const env = options.env || (typeof process !== 'undefined' ? process.env : {});
  const fetchImpl = options.fetchImpl || fetch;
  const statusPageUrl = (env.PHARE_STATUS_PAGE_URL || DEFAULT_STATUS_PAGE_URL).trim().replace(/\/+$/, '');
  const apiKey = (env.PHARE_API_KEY || '').trim();
  const projectSlug = (env.PHARE_PROJECT_SLUG || '').trim();
  const projectId = (env.PHARE_PROJECT_ID || '').trim();

  if (apiKey) {
    try {
      const apiResult = await fetchFromPhareRestApi({ apiKey, projectSlug, projectId }, fetchImpl);
      if (apiResult) {
        return {
          ...apiResult,
          statusPageUrl,
          checkedAt: new Date().toISOString(),
        };
      }
    } catch {
      // Fall back to public Phare status badge below.
    }
  }

  try {
    const badgeResult = await fetchFromPharePublicBadge(statusPageUrl, fetchImpl);
    if (badgeResult) {
      return {
        ...badgeResult,
        statusPageUrl,
        checkedAt: new Date().toISOString(),
      };
    }
  } catch {
    // Fall through to unknown status.
  }

  return {
    status: 'unknown',
    label: STATUS_META.unknown.label,
    color: STATUS_META.unknown.color,
    statusPageUrl,
    source: 'unavailable',
    checkedAt: new Date().toISOString(),
    details: {},
  };
}

export default async function handler(req) {
  const corsHeaders = getCorsHeaders(req, 'GET, OPTIONS');

  if (isDisallowedOrigin(req)) {
    return new Response(JSON.stringify({ error: 'Origin not allowed' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json', ...corsHeaders },
    });
  }

  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  if (req.method !== 'GET') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json', ...corsHeaders },
    });
  }

  const now = Date.now();
  const url = new URL(req.url, 'http://localhost');
  const forceRefresh = url.searchParams.get('refresh') === '1';

  if (!forceRefresh && cachedPayload && now - cachedAt < CACHE_TTL_MS) {
    return new Response(JSON.stringify(cachedPayload), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'public, max-age=60, s-maxage=60',
        ...corsHeaders,
      },
    });
  }

  const payload = await resolvePlatformStatus();
  if (payload.status !== 'unknown') {
    cachedPayload = payload;
    cachedAt = now;
  }

  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': payload.status === 'unknown' ? 'no-cache' : 'public, max-age=60, s-maxage=60',
      ...corsHeaders,
    },
  });
}
