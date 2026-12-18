/**
 * What Changed (Change-Since-Last-Visit Diff) Service
 *
 * Persists a lightweight baseline snapshot of the dashboard state in localStorage
 * and computes structured deltas on the user's next visit: CII score movers,
 * hotspot escalations, newly degraded cables / internet outages, new high-impact
 * events (earthquakes, conflicts, protests, cyber, wildfires), and new headlines.
 */

export const WHAT_CHANGED_STORAGE_KEY = 'worldmonitor:last-visit:v1';
export const COOKIE_CONSENT_STORAGE_KEY = 'wm-cookie-consent';

export function hasSessionStorageConsent(): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    const raw = localStorage.getItem(COOKIE_CONSENT_STORAGE_KEY);
    if (!raw) return false;
    if (raw === 'accepted') return true;
    if (raw.startsWith('{')) {
      const parsed = JSON.parse(raw) as { functional?: unknown };
      return parsed?.functional === true;
    }
    return false;
  } catch {
    return false;
  }
}

export function clearVisitBaseline(): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.removeItem(WHAT_CHANGED_STORAGE_KEY);
  } catch {
    // Ignore storage access errors
  }
}

export interface VisitCiiEntry {
  code: string;
  name: string;
  score: number;
  level: string;
}

export interface VisitCableEntry {
  status: string;
  score: number;
}

export interface VisitBaselineSnapshot {
  version: 1;
  savedAt: number;
  ciiScores: Record<string, VisitCiiEntry>;
  hotspotLevels: Record<string, string>;
  cableHealth: Record<string, VisitCableEntry>;
  outageIds: string[];
  earthquakeIds: string[];
  conflictIds: string[];
  protestIds: string[];
  cyberThreatIds: string[];
  headlineKeys: string[];
  fireCount: number;
  fireRegions: Record<string, number>;
  militaryFlightCount: number;
  militaryVesselCount: number;
}

export interface VisitEventItem {
  id: string;
  title: string;
  detail: string;
  category: 'earthquake' | 'conflict' | 'protest' | 'outage' | 'cyber' | 'fire' | 'headline';
  severity: 'high' | 'medium' | 'info';
  lat?: number;
  lon?: number;
  timestamp?: number;
}

export interface CurrentVisitDetails {
  outages: VisitEventItem[];
  earthquakes: VisitEventItem[];
  conflicts: VisitEventItem[];
  protests: VisitEventItem[];
  cyberThreats: VisitEventItem[];
  headlines: VisitEventItem[];
  cableNames?: Record<string, string>;
}

export interface CiiDeltaItem {
  code: string;
  name: string;
  previousScore: number;
  currentScore: number;
  delta: number;
  level: string;
}

export interface HotspotDeltaItem {
  id: string;
  previousLevel: string;
  currentLevel: string;
}

export interface CableDeltaItem {
  id: string;
  name: string;
  previousStatus: string;
  currentStatus: string;
  score: number;
}

export interface FireRegionDelta {
  region: string;
  previousCount: number;
  currentCount: number;
  delta: number;
}

export interface WhatChangedReport {
  hasBaseline: boolean;
  previousVisitAt: number | null;
  currentAt: number;
  elapsedMs: number;
  elapsedLabel: string;
  totalChanges: number;
  ciiDeltas: CiiDeltaItem[];
  hotspotDeltas: HotspotDeltaItem[];
  degradedCables: CableDeltaItem[];
  newOutages: VisitEventItem[];
  newEarthquakes: VisitEventItem[];
  newConflicts: VisitEventItem[];
  newProtests: VisitEventItem[];
  newCyberThreats: VisitEventItem[];
  newHeadlines: VisitEventItem[];
  fireDelta: number;
  previousFireCount: number;
  currentFireCount: number;
  fireRegionDeltas: FireRegionDelta[];
  militaryFlightDelta: number;
  militaryVesselDelta: number;
}

const HOTSPOT_RANK: Record<string, number> = {
  low: 0,
  normal: 0,
  elevated: 1,
  high: 2,
  critical: 3,
};

const CABLE_RANK: Record<string, number> = {
  ok: 0,
  healthy: 0,
  degraded: 1,
  fault: 2,
  offline: 3,
};

export function formatElapsedSince(elapsedMs: number): string {
  const safe = Math.max(0, elapsedMs);
  const mins = Math.floor(safe / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) return remMins > 0 ? `${hours}h ${remMins}m ago` : `${hours}h ago`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d ${remHours}h ago` : `${days}d ago`;
}

export function sanitizeVisitBaseline(raw: unknown): VisitBaselineSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.savedAt !== 'number' || !Number.isFinite(obj.savedAt) || obj.savedAt <= 0) {
    return null;
  }

  const toStringArray = (val: unknown, max = 500): string[] =>
    Array.isArray(val) ? val.filter((x): x is string => typeof x === 'string' && x.length > 0).slice(0, max) : [];

  const ciiScores: Record<string, VisitCiiEntry> = {};
  if (obj.ciiScores && typeof obj.ciiScores === 'object') {
    for (const [k, v] of Object.entries(obj.ciiScores as Record<string, unknown>)) {
      if (!v || typeof v !== 'object') continue;
      const e = v as Record<string, unknown>;
      if (typeof e.score === 'number' && Number.isFinite(e.score)) {
        ciiScores[k] = {
          code: typeof e.code === 'string' ? e.code : k,
          name: typeof e.name === 'string' ? e.name : k,
          score: e.score,
          level: typeof e.level === 'string' ? e.level : 'normal',
        };
      }
    }
  }

  const hotspotLevels: Record<string, string> = {};
  if (obj.hotspotLevels && typeof obj.hotspotLevels === 'object') {
    for (const [k, v] of Object.entries(obj.hotspotLevels as Record<string, unknown>)) {
      if (typeof v === 'string') hotspotLevels[k] = v;
    }
  }

  const cableHealth: Record<string, VisitCableEntry> = {};
  if (obj.cableHealth && typeof obj.cableHealth === 'object') {
    for (const [k, v] of Object.entries(obj.cableHealth as Record<string, unknown>)) {
      if (!v || typeof v !== 'object') continue;
      const e = v as Record<string, unknown>;
      if (typeof e.status === 'string') {
        cableHealth[k] = {
          status: e.status,
          score: typeof e.score === 'number' && Number.isFinite(e.score) ? e.score : 0,
        };
      }
    }
  }

  const fireRegions: Record<string, number> = {};
  if (obj.fireRegions && typeof obj.fireRegions === 'object') {
    for (const [k, v] of Object.entries(obj.fireRegions as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v)) fireRegions[k] = v;
    }
  }

  return {
    version: 1,
    savedAt: obj.savedAt,
    ciiScores,
    hotspotLevels,
    cableHealth,
    outageIds: toStringArray(obj.outageIds, 300),
    earthquakeIds: toStringArray(obj.earthquakeIds, 300),
    conflictIds: toStringArray(obj.conflictIds, 500),
    protestIds: toStringArray(obj.protestIds, 500),
    cyberThreatIds: toStringArray(obj.cyberThreatIds, 500),
    headlineKeys: toStringArray(obj.headlineKeys, 300),
    fireCount: typeof obj.fireCount === 'number' && Number.isFinite(obj.fireCount) ? obj.fireCount : 0,
    fireRegions,
    militaryFlightCount: typeof obj.militaryFlightCount === 'number' && Number.isFinite(obj.militaryFlightCount) ? obj.militaryFlightCount : 0,
    militaryVesselCount: typeof obj.militaryVesselCount === 'number' && Number.isFinite(obj.militaryVesselCount) ? obj.militaryVesselCount : 0,
  };
}

export function loadVisitBaseline(): VisitBaselineSnapshot | null {
  try {
    if (!hasSessionStorageConsent()) return null;
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(WHAT_CHANGED_STORAGE_KEY);
    if (!raw) return null;
    return sanitizeVisitBaseline(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function hasMeaningfulSnapshotData(snapshot: VisitBaselineSnapshot | null | undefined): boolean {
  if (!snapshot) return false;
  return (
    Object.keys(snapshot.ciiScores).length > 0 ||
    Object.keys(snapshot.hotspotLevels).length > 0 ||
    Object.keys(snapshot.cableHealth).length > 0 ||
    snapshot.outageIds.length > 0 ||
    snapshot.earthquakeIds.length > 0 ||
    snapshot.conflictIds.length > 0 ||
    snapshot.protestIds.length > 0 ||
    snapshot.cyberThreatIds.length > 0 ||
    snapshot.headlineKeys.length > 0 ||
    snapshot.fireCount > 0 ||
    snapshot.militaryFlightCount > 0 ||
    snapshot.militaryVesselCount > 0
  );
}

export function saveVisitBaseline(snapshot: VisitBaselineSnapshot): boolean {
  try {
    if (!hasSessionStorageConsent()) return false;
    if (typeof localStorage === 'undefined') return false;
    localStorage.setItem(WHAT_CHANGED_STORAGE_KEY, JSON.stringify(snapshot));
    return true;
  } catch (err) {
    console.warn('[WhatChanged] Failed to save baseline snapshot to localStorage:', err);
    return false;
  }
}

/**
 * Computes a structured change digest comparing a previous visit snapshot
 * against the current live dashboard snapshot and event details.
 */
export function computeWhatChangedDiff(
  previous: VisitBaselineSnapshot | null,
  current: VisitBaselineSnapshot,
  details: CurrentVisitDetails,
  options: { minCiiDelta?: number } = {},
): WhatChangedReport {
  const minCiiDelta = options.minCiiDelta ?? 3;
  const now = current.savedAt;

  if (!previous) {
    return {
      hasBaseline: false,
      previousVisitAt: null,
      currentAt: now,
      elapsedMs: 0,
      elapsedLabel: 'first visit',
      totalChanges: 0,
      ciiDeltas: [],
      hotspotDeltas: [],
      degradedCables: [],
      newOutages: [],
      newEarthquakes: [],
      newConflicts: [],
      newProtests: [],
      newCyberThreats: [],
      newHeadlines: [],
      fireDelta: 0,
      previousFireCount: current.fireCount,
      currentFireCount: current.fireCount,
      fireRegionDeltas: [],
      militaryFlightDelta: 0,
      militaryVesselDelta: 0,
    };
  }

  const elapsedMs = Math.max(0, now - previous.savedAt);

  // 1. CII / Country Instability Score Deltas
  const ciiDeltas: CiiDeltaItem[] = [];
  for (const [code, cur] of Object.entries(current.ciiScores)) {
    const prev = previous.ciiScores[code];
    if (!prev) continue;
    const delta = Math.round(cur.score - prev.score);
    if (Math.abs(delta) >= minCiiDelta) {
      ciiDeltas.push({
        code,
        name: cur.name,
        previousScore: Math.round(prev.score),
        currentScore: Math.round(cur.score),
        delta,
        level: cur.level,
      });
    }
  }
  ciiDeltas.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));

  // 2. Hotspot Level Escalations / Changes
  const hotspotDeltas: HotspotDeltaItem[] = [];
  for (const [id, curLevel] of Object.entries(current.hotspotLevels)) {
    const prevLevel = previous.hotspotLevels[id];
    if (prevLevel && prevLevel !== curLevel) {
      const curRank = HOTSPOT_RANK[curLevel] ?? 0;
      const prevRank = HOTSPOT_RANK[prevLevel] ?? 0;
      if (curRank !== prevRank) {
        hotspotDeltas.push({ id, previousLevel: prevLevel, currentLevel: curLevel });
      }
    }
  }
  hotspotDeltas.sort((a, b) => (HOTSPOT_RANK[b.currentLevel] ?? 0) - (HOTSPOT_RANK[a.currentLevel] ?? 0));

  // 3. Newly Degraded / Faulted Undersea Cables
  const degradedCables: CableDeltaItem[] = [];
  for (const [id, cur] of Object.entries(current.cableHealth)) {
    const prev = previous.cableHealth[id];
    const curRank = CABLE_RANK[cur.status] ?? 0;
    const prevRank = prev ? (CABLE_RANK[prev.status] ?? 0) : 0;
    if (curRank > prevRank && curRank >= 1) {
      degradedCables.push({
        id,
        name: details.cableNames?.[id] || id,
        previousStatus: prev?.status || 'ok',
        currentStatus: cur.status,
        score: cur.score,
      });
    }
  }
  degradedCables.sort((a, b) => (CABLE_RANK[b.currentStatus] ?? 0) - (CABLE_RANK[a.currentStatus] ?? 0));

  // 4. Newly Appeared Events (diff by ID against previous baseline)
  const prevOutages = new Set(previous.outageIds);
  const prevQuakes = new Set(previous.earthquakeIds);
  const prevConflicts = new Set(previous.conflictIds);
  const prevProtests = new Set(previous.protestIds);
  const prevCyber = new Set(previous.cyberThreatIds);
  const prevHeadlines = new Set(previous.headlineKeys);

  const newOutages = details.outages.filter((o) => !prevOutages.has(o.id));
  const newEarthquakes = details.earthquakes.filter((q) => !prevQuakes.has(q.id));
  const newConflicts = details.conflicts.filter((c) => !prevConflicts.has(c.id));
  const newProtests = details.protests.filter((p) => !prevProtests.has(p.id));
  const newCyberThreats = details.cyberThreats.filter((c) => !prevCyber.has(c.id));
  const newHeadlines = details.headlines.filter((h) => !prevHeadlines.has(h.id)).slice(0, 15);

  // 5. Wildfire Activity Delta
  const fireDelta = current.fireCount - previous.fireCount;
  const fireRegionDeltas: FireRegionDelta[] = [];
  const allRegions = new Set([...Object.keys(previous.fireRegions), ...Object.keys(current.fireRegions)]);
  for (const region of allRegions) {
    const prevC = previous.fireRegions[region] ?? 0;
    const curC = current.fireRegions[region] ?? 0;
    const delta = curC - prevC;
    if (Math.abs(delta) >= 5) {
      fireRegionDeltas.push({ region, previousCount: prevC, currentCount: curC, delta });
    }
  }
  fireRegionDeltas.sort((a, b) => b.delta - a.delta);

  const militaryFlightDelta = current.militaryFlightCount - previous.militaryFlightCount;
  const militaryVesselDelta = current.militaryVesselCount - previous.militaryVesselCount;

  const totalChanges =
    ciiDeltas.length +
    hotspotDeltas.length +
    degradedCables.length +
    newOutages.length +
    newEarthquakes.length +
    newConflicts.length +
    newProtests.length +
    newCyberThreats.length +
    newHeadlines.length +
    (fireDelta >= 20 ? 1 : 0);

  return {
    hasBaseline: true,
    previousVisitAt: previous.savedAt,
    currentAt: now,
    elapsedMs,
    elapsedLabel: formatElapsedSince(elapsedMs),
    totalChanges,
    ciiDeltas,
    hotspotDeltas,
    degradedCables,
    newOutages,
    newEarthquakes,
    newConflicts,
    newProtests,
    newCyberThreats,
    newHeadlines,
    fireDelta,
    previousFireCount: previous.fireCount,
    currentFireCount: current.fireCount,
    fireRegionDeltas,
    militaryFlightDelta,
    militaryVesselDelta,
  };
}

export function formatWhatChangedMarkdown(report: WhatChangedReport): string {
  const lines: string[] = [];
  const nowIso = new Date(report.currentAt).toISOString().replace(/\.\d{3}Z$/, 'Z');
  lines.push('# C⁴ Monitoring Dashboard — What Changed Digest');
  lines.push('');
  if (report.previousVisitAt) {
    const prevIso = new Date(report.previousVisitAt).toISOString().replace(/\.\d{3}Z$/, 'Z');
    lines.push(`- **Window:** ${prevIso} → ${nowIso} (${report.elapsedLabel})`);
  } else {
    lines.push(`- **Recorded Baseline:** ${nowIso}`);
  }
  lines.push(`- **Total Changes Detected:** ${report.totalChanges}`);
  lines.push('');

  if (report.ciiDeltas.length > 0) {
    lines.push(`## Threat / CII Score Movers (${report.ciiDeltas.length})`);
    for (const c of report.ciiDeltas.slice(0, 12)) {
      const sign = c.delta > 0 ? '+' : '';
      lines.push(`- **${c.name}** (${c.code}): ${c.previousScore} → ${c.currentScore} (${sign}${c.delta}, ${c.level})`);
    }
    lines.push('');
  }

  if (report.degradedCables.length > 0 || report.newOutages.length > 0) {
    lines.push('## Infrastructure & Connectivity');
    for (const c of report.degradedCables) {
      lines.push(`- **Cable ${c.name}**: ${c.previousStatus} → ${c.currentStatus}`);
    }
    for (const o of report.newOutages.slice(0, 10)) {
      lines.push(`- **Outage:** ${o.title}${o.detail ? ` — ${o.detail}` : ''}`);
    }
    lines.push('');
  }

  const pushEventSection = (heading: string, items: VisitEventItem[]) => {
    if (items.length === 0) return;
    lines.push(`## ${heading} (${items.length})`);
    for (const item of items.slice(0, 10)) {
      lines.push(`- **${item.title}**${item.detail ? ` — ${item.detail}` : ''}`);
    }
    lines.push('');
  };

  pushEventSection('New Armed Conflict Events', report.newConflicts);
  pushEventSection('New Earthquakes', report.newEarthquakes);
  pushEventSection('New Protests & Unrest', report.newProtests);
  pushEventSection('New Cyber Threats', report.newCyberThreats);

  if (report.fireDelta !== 0 || report.fireRegionDeltas.length > 0) {
    const sign = report.fireDelta > 0 ? '+' : '';
    lines.push(`## Wildfire Activity (${sign}${report.fireDelta} detections)`);
    for (const r of report.fireRegionDeltas.slice(0, 8)) {
      const rSign = r.delta > 0 ? '+' : '';
      lines.push(`- **${r.region}:** ${r.previousCount} → ${r.currentCount} (${rSign}${r.delta})`);
    }
    lines.push('');
  }

  pushEventSection('New Breaking Headlines', report.newHeadlines);

  return lines.join('\n');
}
