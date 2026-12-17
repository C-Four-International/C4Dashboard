/**
 * Map Editor Utilities
 *
 * Pure geodesic geometry, spatial AOI intersection, localStorage persistence,
 * Markdown Sitrep formatting, and zero-dependency PDF/PNG map brief export.
 */

import {
  haversineMeters,
  formatMeasuredDistance,
  formatMeasureCoord,
  type MapScaleUnit,
} from './map-scale.ts';

export type MapEditorTool =
  | 'none'
  | 'aoi-radius'
  | 'aoi-polygon'
  | 'pin'
  | 'range-ring'
  | 'note';

export type MapEditorColorKey = 'green' | 'amber' | 'red' | 'cyan' | 'purple' | 'blue';

export type MapPinIconKey = 'pin' | 'flag' | 'target' | 'warning' | 'star' | 'anchor';

export interface EditorColorOption {
  key: MapEditorColorKey;
  label: string;
  hex: string;
  rgb: [number, number, number];
}

export const EDITOR_COLORS: readonly EditorColorOption[] = [
  { key: 'green', label: 'Green', hex: '#22c55e', rgb: [34, 197, 94] },
  { key: 'amber', label: 'Amber', hex: '#f59e0b', rgb: [245, 158, 11] },
  { key: 'red', label: 'Red', hex: '#ef4444', rgb: [239, 68, 68] },
  { key: 'cyan', label: 'Cyan', hex: '#06b6d4', rgb: [6, 182, 212] },
  { key: 'blue', label: 'Blue', hex: '#3b82f6', rgb: [59, 130, 246] },
  { key: 'purple', label: 'Purple', hex: '#a855f7', rgb: [168, 85, 247] },
] as const;

export interface RangeRingPreset {
  id: string;
  label: string;
  radiiMeters: number[]; // Empty means interactive click-drag radius
}

export const RANGE_RING_PRESETS: readonly RangeRingPreset[] = [
  { id: 'custom-drag', label: 'Drag on Map', radiiMeters: [] },
  { id: '100km', label: '100 km', radiiMeters: [100_000] },
  { id: 'patriot', label: 'Patriot PAC-3 (160 km)', radiiMeters: [160_000] },
  { id: 'atacms', label: 'ATACMS (300 km)', radiiMeters: [300_000] },
  { id: 's400', label: 'S-400 (400 km)', radiiMeters: [400_000] },
  { id: 'multi-tactical', label: '100 / 250 / 500 km', radiiMeters: [100_000, 250_000, 500_000] },
  { id: 'f35', label: 'F-35 Radius (1,090 km)', radiiMeters: [1_090_000] },
  { id: 'tomahawk', label: 'Tomahawk (1,600 km)', radiiMeters: [1_600_000] },
] as const;

export interface MapEditorPin {
  id: string;
  lon: number;
  lat: number;
  label: string;
  description: string;
  color: MapEditorColorKey;
  icon: MapPinIconKey;
  createdAt: number;
}

export interface MapEditorRangeRing {
  id: string;
  lon: number;
  lat: number;
  label: string;
  radiiMeters: number[];
  color: MapEditorColorKey;
  createdAt: number;
}

export interface MapEditorNote {
  id: string;
  lon: number;
  lat: number;
  title: string;
  body: string;
  color: MapEditorColorKey;
  createdAt: number;
}

export interface MapEditorAoiRadius {
  id: string;
  kind: 'radius';
  center: [number, number]; // [lon, lat]
  radiusMeters: number;
  label: string;
  color: MapEditorColorKey;
  createdAt: number;
}

export interface MapEditorAoiPolygon {
  id: string;
  kind: 'polygon';
  vertices: [number, number][]; // [lon, lat][]
  label: string;
  color: MapEditorColorKey;
  createdAt: number;
}

export type MapEditorAoi = MapEditorAoiRadius | MapEditorAoiPolygon;

export interface MapEditorStore {
  version: 1;
  pins: MapEditorPin[];
  rangeRings: MapEditorRangeRing[];
  notes: MapEditorNote[];
  aois: MapEditorAoi[];
}

export interface AoiInspectionItem {
  id: string;
  name: string;
  detail: string;
  lat: number;
  lon: number;
  severity?: 'high' | 'medium' | 'low' | 'info';
}

export interface AoiInspectionCategory {
  key: string;
  label: string;
  color: string;
  count: number;
  items: AoiInspectionItem[];
}

export interface AoiInspectionResult {
  aoiId: string;
  totalCount: number;
  categories: AoiInspectionCategory[];
  areaSqKm: number;
  perimeterMeters: number;
  radiusMeters?: number;
  center: [number, number];
  activeOnly: boolean;
  generatedAt: number;
}

export const MAP_EDITOR_STORAGE_KEY = 'worldmonitor:map-editor:v1';

const EARTH_RADIUS_M = 6378137;
const SQ_KM_TO_SQ_MI = 0.386102159;

export function getEditorColor(key: MapEditorColorKey): EditorColorOption {
  return EDITOR_COLORS.find((c) => c.key === key) ?? EDITOR_COLORS[0]!;
}

export function getEditorColorRgba(key: MapEditorColorKey, alpha = 235): [number, number, number, number] {
  const [r, g, b] = getEditorColor(key).rgb;
  return [r, g, b, alpha];
}

export function createEditorId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function createEmptyEditorStore(): MapEditorStore {
  return {
    version: 1,
    pins: [],
    rangeRings: [],
    notes: [],
    aois: [],
  };
}

export function getEditorTotalCount(store: MapEditorStore): number {
  return store.pins.length + store.rangeRings.length + store.notes.length + store.aois.length;
}

function isValidCoordPair(pair: unknown): pair is [number, number] {
  return (
    Array.isArray(pair) &&
    pair.length >= 2 &&
    typeof pair[0] === 'number' &&
    typeof pair[1] === 'number' &&
    Number.isFinite(pair[0]) &&
    Number.isFinite(pair[1]) &&
    pair[0] >= -180 &&
    pair[0] <= 180 &&
    pair[1] >= -90 &&
    pair[1] <= 90
  );
}

function sanitizeColor(raw: unknown, fallback: MapEditorColorKey = 'green'): MapEditorColorKey {
  if (typeof raw === 'string' && EDITOR_COLORS.some((c) => c.key === raw)) {
    return raw as MapEditorColorKey;
  }
  return fallback;
}

const VALID_PIN_ICONS = new Set<MapPinIconKey>(['pin', 'flag', 'target', 'warning', 'star', 'anchor']);

function sanitizePinIcon(raw: unknown): MapPinIconKey {
  if (typeof raw === 'string' && VALID_PIN_ICONS.has(raw as MapPinIconKey)) {
    return raw as MapPinIconKey;
  }
  return 'pin';
}

/**
 * Validates and sanitizes an unknown JSON payload into a clean MapEditorStore.
 */
export function sanitizeEditorStore(raw: unknown): MapEditorStore {
  const empty = createEmptyEditorStore();
  if (!raw || typeof raw !== 'object') return empty;
  const obj = raw as Record<string, unknown>;

  const pins: MapEditorPin[] = [];
  if (Array.isArray(obj.pins)) {
    for (const p of obj.pins.slice(0, 200)) {
      if (!p || typeof p !== 'object') continue;
      const item = p as Record<string, unknown>;
      if (typeof item.lon !== 'number' || typeof item.lat !== 'number' || !Number.isFinite(item.lon) || !Number.isFinite(item.lat)) continue;
      pins.push({
        id: typeof item.id === 'string' && item.id ? item.id : createEditorId('pin'),
        lon: Math.max(-180, Math.min(180, item.lon)),
        lat: Math.max(-85, Math.min(85, item.lat)),
        label: typeof item.label === 'string' ? item.label.slice(0, 80) : 'Pin',
        description: typeof item.description === 'string' ? item.description.slice(0, 500) : '',
        color: sanitizeColor(item.color, 'amber'),
        icon: sanitizePinIcon(item.icon),
        createdAt: typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) ? item.createdAt : Date.now(),
      });
    }
  }

  const rangeRings: MapEditorRangeRing[] = [];
  if (Array.isArray(obj.rangeRings)) {
    for (const r of obj.rangeRings.slice(0, 100)) {
      if (!r || typeof r !== 'object') continue;
      const item = r as Record<string, unknown>;
      if (typeof item.lon !== 'number' || typeof item.lat !== 'number' || !Number.isFinite(item.lon) || !Number.isFinite(item.lat)) continue;
      const radii = Array.isArray(item.radiiMeters)
        ? item.radiiMeters
            .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 500 && v <= 20_000_000)
            .slice(0, 6)
            .sort((a, b) => a - b)
        : [];
      if (radii.length === 0) continue;
      rangeRings.push({
        id: typeof item.id === 'string' && item.id ? item.id : createEditorId('ring'),
        lon: Math.max(-180, Math.min(180, item.lon)),
        lat: Math.max(-85, Math.min(85, item.lat)),
        label: typeof item.label === 'string' ? item.label.slice(0, 80) : 'Range Ring',
        radiiMeters: radii,
        color: sanitizeColor(item.color, 'red'),
        createdAt: typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) ? item.createdAt : Date.now(),
      });
    }
  }

  const notes: MapEditorNote[] = [];
  if (Array.isArray(obj.notes)) {
    for (const n of obj.notes.slice(0, 200)) {
      if (!n || typeof n !== 'object') continue;
      const item = n as Record<string, unknown>;
      if (typeof item.lon !== 'number' || typeof item.lat !== 'number' || !Number.isFinite(item.lon) || !Number.isFinite(item.lat)) continue;
      notes.push({
        id: typeof item.id === 'string' && item.id ? item.id : createEditorId('note'),
        lon: Math.max(-180, Math.min(180, item.lon)),
        lat: Math.max(-85, Math.min(85, item.lat)),
        title: typeof item.title === 'string' ? item.title.slice(0, 80) : 'Note',
        body: typeof item.body === 'string' ? item.body.slice(0, 600) : '',
        color: sanitizeColor(item.color, 'cyan'),
        createdAt: typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) ? item.createdAt : Date.now(),
      });
    }
  }

  const aois: MapEditorAoi[] = [];
  if (Array.isArray(obj.aois)) {
    for (const a of obj.aois.slice(0, 50)) {
      if (!a || typeof a !== 'object') continue;
      const item = a as Record<string, unknown>;
      if (item.kind === 'radius') {
        if (!isValidCoordPair(item.center)) continue;
        const radiusMeters = typeof item.radiusMeters === 'number' && Number.isFinite(item.radiusMeters)
          ? Math.max(1000, Math.min(10_000_000, item.radiusMeters))
          : 0;
        if (radiusMeters <= 0) continue;
        aois.push({
          id: typeof item.id === 'string' && item.id ? item.id : createEditorId('aoi'),
          kind: 'radius',
          center: [item.center[0], item.center[1]],
          radiusMeters,
          label: typeof item.label === 'string' ? item.label.slice(0, 80) : 'AOI Radius',
          color: sanitizeColor(item.color, 'green'),
          createdAt: typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) ? item.createdAt : Date.now(),
        });
      } else if (item.kind === 'polygon') {
        if (!Array.isArray(item.vertices)) continue;
        const vertices = item.vertices.filter(isValidCoordPair).slice(0, 64).map(([lon, lat]) => [lon, lat] as [number, number]);
        if (vertices.length < 3) continue;
        aois.push({
          id: typeof item.id === 'string' && item.id ? item.id : createEditorId('aoi'),
          kind: 'polygon',
          vertices,
          label: typeof item.label === 'string' ? item.label.slice(0, 80) : 'AOI Polygon',
          color: sanitizeColor(item.color, 'green'),
          createdAt: typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) ? item.createdAt : Date.now(),
        });
      }
    }
  }

  return { version: 1, pins, rangeRings, notes, aois };
}

export function loadEditorStore(): MapEditorStore {
  try {
    if (typeof localStorage === 'undefined') return createEmptyEditorStore();
    const raw = localStorage.getItem(MAP_EDITOR_STORAGE_KEY);
    if (!raw) return createEmptyEditorStore();
    return sanitizeEditorStore(JSON.parse(raw));
  } catch {
    return createEmptyEditorStore();
  }
}

export function saveEditorStore(store: MapEditorStore): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(MAP_EDITOR_STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Ignore storage quota / private mode failures
  }
}

/**
 * Forward spherical geodesic destination point given origin [lon, lat],
 * initial bearing in degrees, and distance in meters.
 */
export function destinationPoint(
  lonDeg: number,
  latDeg: number,
  bearingDeg: number,
  distanceMeters: number,
): [number, number] {
  const toRad = Math.PI / 180;
  const toDeg = 180 / Math.PI;
  const angularDist = Math.max(0, distanceMeters) / EARTH_RADIUS_M;
  const phi1 = latDeg * toRad;
  const lam1 = lonDeg * toRad;
  const theta = bearingDeg * toRad;

  const sinPhi1 = Math.sin(phi1);
  const cosPhi1 = Math.cos(phi1);
  const sinD = Math.sin(angularDist);
  const cosD = Math.cos(angularDist);

  const sinPhi2 = Math.max(-1, Math.min(1, sinPhi1 * cosD + cosPhi1 * sinD * Math.cos(theta)));
  const phi2 = Math.asin(sinPhi2);
  const y = Math.sin(theta) * sinD * cosPhi1;
  const x = cosD - sinPhi1 * sinPhi2;
  let lam2 = lam1 + Math.atan2(y, x);

  // Normalize longitude to [-180, 180]
  lam2 = ((lam2 + 3 * Math.PI) % (2 * Math.PI)) - Math.PI;

  const lat2 = Math.max(-85, Math.min(85, phi2 * toDeg));
  const lon2 = lam2 * toDeg;
  return [lon2, lat2];
}

/**
 * Generates a closed geodesic circle ring ([lon, lat][]) for PolygonLayer / PathLayer.
 */
export function generateGeodesicCircle(
  centerLon: number,
  centerLat: number,
  radiusMeters: number,
  segments = 72,
): [number, number][] {
  const steps = Math.max(12, Math.min(180, Math.round(segments)));
  const clampedRadius = Math.max(100, Math.min(19_000_000, radiusMeters));
  const ring: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const bearing = (i / steps) * 360;
    ring.push(destinationPoint(centerLon, centerLat, bearing, clampedRadius));
  }
  return ring;
}

/**
 * Splits a closed or open coordinate ring at antimeridian jumps (|Δlon| > 180°)
 * so PathLayer never renders horizontal slash artifacts across flat Mercator maps.
 */
export function splitRingAtAntimeridian(ring: readonly [number, number][]): [number, number][][] {
  if (ring.length < 2) return [];
  const segments: [number, number][][] = [];
  let current: [number, number][] = [ring[0]!];
  for (let i = 1; i < ring.length; i++) {
    const prev = ring[i - 1]!;
    const curr = ring[i]!;
    if (Math.abs(curr[0] - prev[0]) > 180) {
      if (current.length >= 2) segments.push(current);
      current = [curr];
    } else {
      current.push(curr);
    }
  }
  if (current.length >= 2) segments.push(current);
  return segments;
}

/**
 * Unwraps a geodesic circle's longitudes continuously relative to centerLon
 * so Deck.gl PolygonLayer fills cleanly without wrapping artifacts.
 */
export function generateContinuousGeodesicCircle(
  centerLon: number,
  centerLat: number,
  radiusMeters: number,
  segments = 72,
): [number, number][] {
  const ring = generateGeodesicCircle(centerLon, centerLat, radiusMeters, segments);
  return ring.map(([lon, lat]) => {
    let adjusted = lon;
    while (adjusted - centerLon > 180) adjusted -= 360;
    while (adjusted - centerLon < -180) adjusted += 360;
    return [adjusted, lat] as [number, number];
  });
}

export function isPointInCircle(
  lon: number,
  lat: number,
  centerLon: number,
  centerLat: number,
  radiusMeters: number,
): boolean {
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return false;
  return haversineMeters(lon, lat, centerLon, centerLat) <= radiusMeters;
}

/**
 * Ray-casting point-in-polygon check with antimeridian-safe longitude centering.
 */
export function isPointInPolygon(
  lon: number,
  lat: number,
  vertices: readonly [number, number][],
): boolean {
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || vertices.length < 3) return false;

  const refLon = vertices[0]![0];
  const normalizeLon = (x: number): number => {
    let v = x;
    while (v - refLon > 180) v -= 360;
    while (v - refLon < -180) v += 360;
    return v;
  };

  const px = normalizeLon(lon);
  const py = lat;

  let inside = false;
  for (let i = 0, j = vertices.length - 1; i < vertices.length; j = i++) {
    const xi = normalizeLon(vertices[i]![0]);
    const yi = vertices[i]![1];
    const xj = normalizeLon(vertices[j]![0]);
    const yj = vertices[j]![1];

    const intersects = ((yi > py) !== (yj > py)) &&
      (px < ((xj - xi) * (py - yi)) / (yj - yi || 1e-12) + xi);
    if (intersects) inside = !inside;
  }
  return inside;
}

export function isPointInAoi(lon: number, lat: number, aoi: MapEditorAoi): boolean {
  if (aoi.kind === 'radius') {
    return isPointInCircle(lon, lat, aoi.center[0], aoi.center[1], aoi.radiusMeters);
  }
  return isPointInPolygon(lon, lat, aoi.vertices);
}

export function computeCircleAreaSqKm(radiusMeters: number): number {
  const rKm = Math.max(0, radiusMeters) / 1000;
  return Math.PI * rKm * rKm;
}

/**
 * Approximate geodesic polygon area in square kilometers using the spherical
 * trapezoid formula (accurate to <0.5% for regional and continental polygons).
 */
export function computePolygonAreaSqKm(vertices: readonly [number, number][]): number {
  if (vertices.length < 3) return 0;
  const toRad = Math.PI / 180;
  const refLon = vertices[0]![0];
  const norm = (x: number): number => {
    let v = x;
    while (v - refLon > 180) v -= 360;
    while (v - refLon < -180) v += 360;
    return v;
  };

  let sum = 0;
  const n = vertices.length;
  for (let i = 0; i < n; i++) {
    const p1 = vertices[i]!;
    const p2 = vertices[(i + 1) % n]!;
    const lon1 = norm(p1[0]) * toRad;
    const lon2 = norm(p2[0]) * toRad;
    const lat1 = p1[1] * toRad;
    const lat2 = p2[1] * toRad;
    sum += (lon2 - lon1) * (2 + Math.sin(lat1) + Math.sin(lat2));
  }

  const areaSqMeters = Math.abs((sum * EARTH_RADIUS_M * EARTH_RADIUS_M) / 2);
  return areaSqMeters / 1_000_000;
}

export function computePolygonPerimeterMeters(vertices: readonly [number, number][]): number {
  if (vertices.length < 2) return 0;
  let total = 0;
  for (let i = 0; i < vertices.length; i++) {
    const a = vertices[i]!;
    const b = vertices[(i + 1) % vertices.length]!;
    total += haversineMeters(a[0], a[1], b[0], b[1]);
  }
  return total;
}

export function computePolygonCentroid(vertices: readonly [number, number][]): [number, number] {
  if (vertices.length === 0) return [0, 0];
  const refLon = vertices[0]![0];
  let sumLon = 0;
  let sumLat = 0;
  for (const [lon, lat] of vertices) {
    let adjusted = lon;
    while (adjusted - refLon > 180) adjusted -= 360;
    while (adjusted - refLon < -180) adjusted += 360;
    sumLon += adjusted;
    sumLat += lat;
  }
  let avgLon = sumLon / vertices.length;
  avgLon = ((((avgLon + 180) % 360) + 360) % 360) - 180;
  return [avgLon, sumLat / vertices.length];
}

export function formatArea(sqKm: number, unit: MapScaleUnit = 'metric'): string {
  const safe = Number.isFinite(sqKm) && sqKm >= 0 ? sqKm : 0;
  if (unit === 'imperial') {
    const sqMi = safe * SQ_KM_TO_SQ_MI;
    if (sqMi >= 1000) return `${Math.round(sqMi).toLocaleString('en-US')} mi²`;
    if (sqMi >= 10) return `${sqMi.toFixed(1)} mi²`;
    return `${sqMi.toFixed(2)} mi²`;
  }
  if (safe >= 1000) return `${Math.round(safe).toLocaleString('en-US')} km²`;
  if (safe >= 10) return `${safe.toFixed(1)} km²`;
  return `${safe.toFixed(2)} km²`;
}

/**
 * Parses a comma/space-separated list of radii typed in the user's current unit (km or mi)
 * into sorted meter values.
 */
export function parseRadiiInput(input: string, unit: MapScaleUnit = 'metric'): number[] {
  const factor = unit === 'imperial' ? 1609.344 : 1000;
  const parts = input.split(/[\s,;]+/).filter(Boolean);
  const radii: number[] = [];
  for (const part of parts) {
    const val = Number.parseFloat(part);
    if (Number.isFinite(val) && val > 0) {
      const meters = Math.round(val * factor);
      if (meters >= 500 && meters <= 20_000_000) {
        radii.push(meters);
      }
    }
  }
  return [...new Set(radii)].sort((a, b) => a - b).slice(0, 6);
}

export function formatRadiiForInput(radiiMeters: readonly number[], unit: MapScaleUnit = 'metric'): string {
  const divisor = unit === 'imperial' ? 1609.344 : 1000;
  return radiiMeters
    .map((m) => {
      const val = m / divisor;
      return val >= 10 ? String(Math.round(val)) : val.toFixed(1);
    })
    .join(', ');
}

/**
 * Formats an AOI Inspection Sitrep as clean Markdown for copy/download.
 */
export function formatAoiSitrepMarkdown(
  aoi: MapEditorAoi,
  result: AoiInspectionResult,
  unit: MapScaleUnit = 'metric',
): string {
  const iso = new Date(result.generatedAt).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const lines: string[] = [];
  lines.push(`# C⁴ Monitoring Dashboard — AOI Sitrep: ${aoi.label}`);
  lines.push('');
  lines.push(`- **Generated:** ${iso}`);
  lines.push(`- **Geometry:** ${aoi.kind === 'radius' ? 'Radius Circle' : `Polygon (${aoi.vertices.length} vertices)`}`);
  lines.push(`- **Center:** ${formatMeasureCoord(result.center[0], result.center[1])}`);
  if (aoi.kind === 'radius') {
    const dist = formatMeasuredDistance(aoi.radiusMeters, unit);
    lines.push(`- **Radius:** ${dist.primary} (${dist.secondary} / ${dist.nautical})`);
  }
  lines.push(`- **Area:** ${formatArea(result.areaSqKm, unit)}`);
  lines.push(`- **Perimeter:** ${formatMeasuredDistance(result.perimeterMeters, unit).primary}`);
  lines.push(`- **Scope:** ${result.activeOnly ? 'Active map layers only' : 'All loaded data layers'}`);
  lines.push(`- **Total Entities Inside AOI:** ${result.totalCount}`);
  lines.push('');

  if (result.categories.length === 0) {
    lines.push('_No entities detected inside this Area of Interest._');
  } else {
    for (const cat of result.categories) {
      lines.push(`## ${cat.label} (${cat.count})`);
      for (const item of cat.items.slice(0, 25)) {
        const coord = formatMeasureCoord(item.lon, item.lat);
        const detailPart = item.detail ? ` — ${item.detail}` : '';
        lines.push(`- **${item.name}**${detailPart} \`${coord}\``);
      }
      if (cat.count > 25) {
        lines.push(`- _...and ${cat.count - 25} more_`);
      }
      lines.push('');
    }
  }

  return lines.join('\n');
}

/**
 * Custom SVG icon data URLs for Map Editor tactical pins (white silhouette tinted by IconLayer getColor).
 */
export const EDITOR_PIN_ICONS: Record<MapPinIconKey, string> = {
  pin: 'data:image/svg+xml;base64,' + btoa('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><path d="M16 2C10.5 2 6 6.5 6 12c0 7.5 10 18 10 18s10-10.5 10-18c0-5.5-4.5-10-10-10zm0 13.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7z" fill="white"/></svg>'),
  flag: 'data:image/svg+xml;base64,' + btoa('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><path d="M7 3h3v26H7V3zm4 2h15l-3.5 6.5L26 18H11V5z" fill="white"/></svg>'),
  target: 'data:image/svg+xml;base64,' + btoa('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><circle cx="16" cy="16" r="12" fill="none" stroke="white" stroke-width="3"/><circle cx="16" cy="16" r="4.5" fill="white"/><line x1="16" y1="1" x2="16" y2="7" stroke="white" stroke-width="2.5"/><line x1="16" y1="25" x2="16" y2="31" stroke="white" stroke-width="2.5"/><line x1="1" y1="16" x2="7" y2="16" stroke="white" stroke-width="2.5"/><line x1="25" y1="16" x2="31" y2="16" stroke="white" stroke-width="2.5"/></svg>'),
  warning: 'data:image/svg+xml;base64,' + btoa('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><path d="M16 3L2 28h28L16 3zm-1.5 9h3v8h-3v-8zm0 10.5h3v3h-3v-3z" fill="white"/></svg>'),
  star: 'data:image/svg+xml;base64,' + btoa('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><polygon points="16,2 20,12 30,12 22,19 25,30 16,23 7,30 10,19 2,12 12,12" fill="white"/></svg>'),
  anchor: 'data:image/svg+xml;base64,' + btoa('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><circle cx="16" cy="7" r="3" fill="none" stroke="white" stroke-width="2.5"/><line x1="16" y1="10" x2="16" y2="27" stroke="white" stroke-width="3"/><line x1="10" y1="14" x2="22" y2="14" stroke="white" stroke-width="2.5"/><path d="M6 19c0 5.5 4.5 9 10 9s10-3.5 10-9" fill="none" stroke="white" stroke-width="3" stroke-linecap="round"/></svg>'),
};

export interface MapBriefPdfMetadata {
  title: string;
  subtitle: string;
  timestampIso: string;
  summaryLines: string[];
}

function escapePdfText(text: string): string {
  // PDF Type1 Helvetica uses WinAnsi / ASCII; map superscripts/symbols and escape delimiters
  const ascii = text
    .replace(/[°]/g, ' deg ')
    .replace(/[·•]/g, ' - ')
    .replace(/[²]/g, '2')
    .replace(/[⁴]/g, '4')
    .replace(/[—–]/g, '-')
    .replace(/[^\x20-\x7E]/g, ' ');
  return ascii.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

/**
 * Emits PDF Tj operators with true typographic superscript (Ts text-rise) for '⁴'.
 */
function buildPdfSuperscriptTj(text: string, fontRef: '/F1' | '/F2', fontSize: number): string {
  if (!text.includes('⁴')) {
    return `${fontRef} ${fontSize} Tf (${escapePdfText(text)}) Tj`;
  }
  const supSize = +(fontSize * 0.65).toFixed(2);
  const rise = +(fontSize * 0.36).toFixed(2);
  const segments = text.split('⁴');
  const ops: string[] = [];
  segments.forEach((seg, idx) => {
    if (seg.length > 0) {
      ops.push(`${fontRef} ${fontSize} Tf (${escapePdfText(seg)}) Tj`);
    }
    if (idx < segments.length - 1) {
      ops.push(`${rise} Ts ${fontRef} ${supSize} Tf (4) Tj 0 Ts`);
    }
  });
  return ops.join(' ');
}

function concatUint8Arrays(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/**
 * Builds a standards-compliant PDF 1.4 document (Landscape A4: 842 x 595 pt)
 * containing the high-resolution edited map image (JPEG DCTDecode) plus a clean
 * header, metadata footer, and optional second-page annotations summary when
 * summary lines are provided. Zero external dependencies.
 */
export function buildMapBriefPdf(
  jpegBytes: Uint8Array,
  imgWidth: number,
  imgHeight: number,
  metadata: MapBriefPdfMetadata,
): Uint8Array {
  const enc = new TextEncoder();
  const PAGE_W = 841.89; // A4 Landscape width in pt
  const PAGE_H = 595.28; // A4 Landscape height in pt
  const MARGIN = 28;
  const HEADER_H = 38;
  const FOOTER_H = 22;

  const availW = PAGE_W - MARGIN * 2;
  const availH = PAGE_H - MARGIN * 2 - HEADER_H - FOOTER_H;
  const safeImgW = Math.max(1, imgWidth);
  const safeImgH = Math.max(1, imgHeight);
  const scale = Math.min(availW / safeImgW, availH / safeImgH);
  const drawW = safeImgW * scale;
  const drawH = safeImgH * scale;
  const drawX = MARGIN + (availW - drawW) / 2;
  const drawY = MARGIN + FOOTER_H + (availH - drawH) / 2;

  const page1Stream = [
    // Dark tactical header bar
    '0.07 0.09 0.13 rg',
    `${MARGIN} ${(PAGE_H - MARGIN - HEADER_H + 6).toFixed(2)} ${availW.toFixed(2)} ${(HEADER_H - 6).toFixed(2)} re f`,
    // Header title & subtitle
    'BT',
    '0.95 0.97 0.99 rg',
    `${(MARGIN + 10).toFixed(2)} ${(PAGE_H - MARGIN - 14).toFixed(2)} Td`,
    buildPdfSuperscriptTj(metadata.title, '/F2', 12),
    'ET',
    'BT',
    '0.68 0.75 0.84 rg',
    `${(MARGIN + 10).toFixed(2)} ${(PAGE_H - MARGIN - 27).toFixed(2)} Td`,
    buildPdfSuperscriptTj(metadata.subtitle, '/F1', 8.5),
    'ET',
    'BT',
    '/F1 8 Tf',
    '0.55 0.85 0.65 rg',
    `${(PAGE_W - MARGIN - 140).toFixed(2)} ${(PAGE_H - MARGIN - 14).toFixed(2)} Td`,
    `(${escapePdfText(metadata.timestampIso)}) Tj`,
    'ET',
    // Map border & embedded JPEG image
    '0.20 0.25 0.32 RG',
    '0.75 w',
    `${drawX.toFixed(2)} ${drawY.toFixed(2)} ${drawW.toFixed(2)} ${drawH.toFixed(2)} re S`,
    'q',
    `${drawW.toFixed(2)} 0 0 ${drawH.toFixed(2)} ${drawX.toFixed(2)} ${drawY.toFixed(2)} cm`,
    '/Im0 Do',
    'Q',
    // Footer attribution
    'BT',
    '0.42 0.46 0.52 rg',
    `${MARGIN} ${(MARGIN + 6).toFixed(2)} Td`,
    buildPdfSuperscriptTj('C⁴ Monitoring Dashboard - Map Editor Export  |  Basemap: CARTO / OpenStreetMap', '/F1', 7.5),
    'ET',
  ].join('\n');

  const hasSummaryPage = metadata.summaryLines.length > 0;
  let page2Stream = '';
  if (hasSummaryPage) {
    const lines = metadata.summaryLines.slice(0, 36);
    const cmds: string[] = [
      '0.07 0.09 0.13 rg',
      `${MARGIN} ${(PAGE_H - MARGIN - 30).toFixed(2)} ${availW.toFixed(2)} 30 re f`,
      'BT',
      '/F2 11 Tf',
      '0.95 0.97 0.99 rg',
      `${(MARGIN + 10).toFixed(2)} ${(PAGE_H - MARGIN - 19).toFixed(2)} Td`,
      '(MAP EDITS & ANNOTATIONS SUMMARY) Tj',
      'ET',
    ];
    let y = PAGE_H - MARGIN - 50;
    for (const line of lines) {
      const isHeading = line.startsWith('## ');
      const cleanLine = (isHeading ? line.slice(3) : line).slice(0, 130);
      cmds.push('BT');
      cmds.push(isHeading ? '/F2 10 Tf' : '/F1 8.5 Tf');
      cmds.push(isHeading ? '0.07 0.12 0.20 rg' : '0.18 0.22 0.28 rg');
      cmds.push(`${(MARGIN + (isHeading ? 0 : 8)).toFixed(2)} ${y.toFixed(2)} Td`);
      cmds.push(`(${escapePdfText(cleanLine)}) Tj`);
      cmds.push('ET');
      y -= isHeading ? 16 : 13;
      if (y < MARGIN + 20) break;
    }
    page2Stream = cmds.join('\n');
  }

  // Build PDF objects with exact byte offsets
  const parts: Uint8Array[] = [];
  const offsets: number[] = [0]; // 1-indexed object offsets; index 0 is free obj
  let bytePos = 0;

  const pushStr = (s: string) => {
    const b = enc.encode(s);
    parts.push(b);
    bytePos += b.length;
  };
  const pushBytes = (b: Uint8Array) => {
    parts.push(b);
    bytePos += b.length;
  };
  const startObj = (id: number) => {
    offsets[id] = bytePos;
    pushStr(`${id} 0 obj\n`);
  };
  const endObj = () => pushStr('\nendobj\n');

  // Header (with binary comment bytes per PDF spec)
  pushStr('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');

  // Object IDs:
  // 1: Catalog
  // 2: Pages
  // 3: Font Helvetica (/F1)
  // 4: Font Helvetica-Bold (/F2)
  // 5: Image XObject (/Im0)
  // 6: Page 1
  // 7: Page 1 Content stream
  // Optional 8: Page 2, 9: Page 2 Content stream
  const kids = hasSummaryPage ? '6 0 R 8 0 R' : '6 0 R';
  const count = hasSummaryPage ? 2 : 1;

  startObj(1);
  pushStr('<< /Type /Catalog /Pages 2 0 R >>');
  endObj();

  startObj(2);
  pushStr(`<< /Type /Pages /Kids [${kids}] /Count ${count} >>`);
  endObj();

  startObj(3);
  pushStr('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  endObj();

  startObj(4);
  pushStr('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');
  endObj();

  startObj(5);
  pushStr(
    `<< /Type /XObject /Subtype /Image /Width ${Math.round(safeImgW)} /Height ${Math.round(safeImgH)} ` +
    `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`,
  );
  pushBytes(jpegBytes);
  pushStr('\nendstream');
  endObj();

  const p1Bytes = enc.encode(page1Stream);
  startObj(6);
  pushStr(
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W.toFixed(2)} ${PAGE_H.toFixed(2)}] ` +
    `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> /XObject << /Im0 5 0 R >> >> /Contents 7 0 R >>`,
  );
  endObj();

  startObj(7);
  pushStr(`<< /Length ${p1Bytes.length} >>\nstream\n`);
  pushBytes(p1Bytes);
  pushStr('\nendstream');
  endObj();

  if (hasSummaryPage) {
    const p2Bytes = enc.encode(page2Stream);
    startObj(8);
    pushStr(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W.toFixed(2)} ${PAGE_H.toFixed(2)}] ` +
      `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents 9 0 R >>`,
    );
    endObj();

    startObj(9);
    pushStr(`<< /Length ${p2Bytes.length} >>\nstream\n`);
    pushBytes(p2Bytes);
    pushStr('\nendstream');
    endObj();
  }

  const totalObjs = hasSummaryPage ? 9 : 7;
  const xrefOffset = bytePos;
  pushStr(`xref\n0 ${totalObjs + 1}\n`);
  pushStr('0000000000 65535 f \n');
  for (let i = 1; i <= totalObjs; i++) {
    pushStr(`${String(offsets[i] ?? 0).padStart(10, '0')} 00000 n \n`);
  }
  pushStr(`trailer\n<< /Size ${totalObjs + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);

  return concatUint8Arrays(parts);
}

/**
 * Formats a concise list of plain-text summary lines for the PDF / Print annotations page.
 */
export function buildEditorSummaryLines(
  store: MapEditorStore,
  unit: MapScaleUnit,
  activeAoi?: { aoi: MapEditorAoi; result: AoiInspectionResult } | null,
): string[] {
  const lines: string[] = [];

  if (store.aois.length > 0) {
    lines.push(`## Areas of Interest (${store.aois.length})`);
    for (const aoi of store.aois) {
      if (aoi.kind === 'radius') {
        const rStr = formatMeasuredDistance(aoi.radiusMeters, unit).primary;
        const areaStr = formatArea(computeCircleAreaSqKm(aoi.radiusMeters), unit);
        lines.push(`- ${aoi.label}: Radius ${rStr} (${areaStr}) at ${formatMeasureCoord(aoi.center[0], aoi.center[1])}`);
      } else {
        const c = computePolygonCentroid(aoi.vertices);
        const areaStr = formatArea(computePolygonAreaSqKm(aoi.vertices), unit);
        lines.push(`- ${aoi.label}: Polygon (${aoi.vertices.length} pts, ${areaStr}) near ${formatMeasureCoord(c[0], c[1])}`);
      }
    }
  }

  if (activeAoi && activeAoi.result.categories.length > 0) {
    lines.push(`## AOI Inspection — ${activeAoi.aoi.label} (${activeAoi.result.totalCount} entities)`);
    for (const cat of activeAoi.result.categories) {
      const sample = cat.items.slice(0, 4).map((i) => i.name).join(', ');
      lines.push(`- ${cat.label} (${cat.count}): ${sample}${cat.count > 4 ? ` +${cat.count - 4} more` : ''}`);
    }
  }

  if (store.pins.length > 0) {
    lines.push(`## Tactical Pins (${store.pins.length})`);
    for (const pin of store.pins) {
      const desc = pin.description ? ` — ${pin.description}` : '';
      lines.push(`- [${pin.icon.toUpperCase()}] ${pin.label}${desc} (${formatMeasureCoord(pin.lon, pin.lat)})`);
    }
  }

  if (store.rangeRings.length > 0) {
    lines.push(`## Range Rings (${store.rangeRings.length})`);
    for (const ring of store.rangeRings) {
      const radii = ring.radiiMeters.map((m) => formatMeasuredDistance(m, unit).primary).join(' / ');
      lines.push(`- ${ring.label}: ${radii} centered at ${formatMeasureCoord(ring.lon, ring.lat)}`);
    }
  }

  if (store.notes.length > 0) {
    lines.push(`## Map Notes (${store.notes.length})`);
    for (const note of store.notes) {
      const body = note.body ? `: ${note.body}` : '';
      lines.push(`- ${note.title}${body} (${formatMeasureCoord(note.lon, note.lat)})`);
    }
  }

  return lines;
}
