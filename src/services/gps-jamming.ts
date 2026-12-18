import { createCircuitBreaker } from '@/utils/circuit-breaker';

export type GpsJammingSeverity = 'low' | 'moderate' | 'high';

export interface GpsJammingCell {
  id: string;
  q: number;
  r: number;
  lat: number;
  lon: number;
  bad: number;
  total: number;
  ratio: number; // 0..1 fraction of degraded airborne aircraft
  severity: GpsJammingSeverity;
  avgNic: number | null;
  avgNacp: number | null;
  mlatFallback: number;
  region: string;
  polygon: [number, number][]; // [lon, lat][] vertices for DeckGL PolygonLayer
}

interface ApiGpsJammingCell {
  id: string;
  q: number;
  r: number;
  lat: number;
  lon: number;
  bad: number;
  total: number;
  ratio: number;
  severity: GpsJammingSeverity;
  avgNic?: number | null;
  avgNacp?: number | null;
  mlatFallback?: number;
  region?: string;
}

interface ApiGpsJammingResponse {
  version: number;
  updatedAt: number;
  windowMinutes: number;
  hexRadiusMeters?: number;
  totalAircraftSampled?: number;
  cells: ApiGpsJammingCell[];
}

const EARTH_RADIUS_M = 6378137;
const DEFAULT_HEX_RADIUS_M = 90_000;
const SQRT3 = Math.sqrt(3);
const HEX_INSET = 0.96; // Crisp hairline spacing between adjacent hex cells

const LOCAL_STORAGE_KEY = 'wm:gps-jamming:v2';
const LOCAL_STORAGE_MAX_AGE_MS = 30 * 60 * 1000; // 30 minutes warm hydration window
const CLIENT_TIMEOUT_MS = 9000;

interface StoredGpsJammingPayload {
  ts: number;
  hexRadiusMeters: number;
  cells: ApiGpsJammingCell[];
}

let inFlightFetch: Promise<GpsJammingCell[]> | null = null;
let memorySnapshot: GpsJammingCell[] | null = null;

const breaker = createCircuitBreaker<GpsJammingCell[]>({
  name: 'GPS Jamming',
  cacheTtlMs: 90 * 1000, // 90 seconds (matches edge fresh TTL)
  persistCache: true,
});

function mercatorToLatLon(x: number, y: number): [number, number] {
  const lon = (x / EARTH_RADIUS_M) * (180 / Math.PI);
  const lat = (2 * Math.atan(Math.exp(y / EARTH_RADIUS_M)) - Math.PI / 2) * (180 / Math.PI);
  return [
    Math.max(-180, Math.min(180, lon)),
    Math.max(-85, Math.min(85, lat)),
  ];
}

/**
 * Generates the 6-vertex closed flat-top hexagon ring in [lon, lat] coordinates
 * matching the server's Web Mercator axial hex grid (q, r).
 */
export function buildHexPolygon(
  q: number,
  r: number,
  hexRadiusMeters = DEFAULT_HEX_RADIUS_M,
): [number, number][] {
  const cx = hexRadiusMeters * 1.5 * q;
  const cy = hexRadiusMeters * SQRT3 * (r + q / 2);
  const drawR = hexRadiusMeters * HEX_INSET;
  const ring: [number, number][] = [];

  for (let k = 0; k < 6; k++) {
    const angle = (Math.PI / 3) * k;
    const vx = cx + drawR * Math.cos(angle);
    const vy = cy + drawR * Math.sin(angle);
    ring.push(mercatorToLatLon(vx, vy));
  }
  ring.push(ring[0]!);
  return ring;
}

function hydrateCell(raw: ApiGpsJammingCell, hexRadiusMeters: number): GpsJammingCell | null {
  if (
    !raw ||
    typeof raw.id !== 'string' ||
    !Number.isFinite(raw.q) ||
    !Number.isFinite(raw.r) ||
    !Number.isFinite(raw.lat) ||
    !Number.isFinite(raw.lon) ||
    !Number.isFinite(raw.bad) ||
    !Number.isFinite(raw.total) ||
    raw.bad <= 0 ||
    raw.total <= 0
  ) {
    return null;
  }

  const ratio = Number.isFinite(raw.ratio) ? raw.ratio : raw.bad / raw.total;
  const severity: GpsJammingSeverity =
    raw.severity === 'high' || raw.severity === 'moderate' || raw.severity === 'low'
      ? raw.severity
      : ratio >= 0.1 ? 'high' : ratio >= 0.02 ? 'moderate' : 'low';

  return {
    id: raw.id,
    q: raw.q,
    r: raw.r,
    lat: raw.lat,
    lon: raw.lon,
    bad: raw.bad,
    total: raw.total,
    ratio,
    severity,
    avgNic: typeof raw.avgNic === 'number' && Number.isFinite(raw.avgNic) ? raw.avgNic : null,
    avgNacp: typeof raw.avgNacp === 'number' && Number.isFinite(raw.avgNacp) ? raw.avgNacp : null,
    mlatFallback: typeof raw.mlatFallback === 'number' && Number.isFinite(raw.mlatFallback) ? raw.mlatFallback : 0,
    region: typeof raw.region === 'string' && raw.region ? raw.region : 'Monitored Corridor',
    polygon: buildHexPolygon(raw.q, raw.r, hexRadiusMeters),
  };
}

function parseApiPayload(data: unknown): { cells: GpsJammingCell[]; rawCells: ApiGpsJammingCell[]; hexRadiusMeters: number } {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { cells: [], rawCells: [], hexRadiusMeters: DEFAULT_HEX_RADIUS_M };
  }
  const obj = data as Partial<ApiGpsJammingResponse>;
  const hexRadiusMeters =
    typeof obj.hexRadiusMeters === 'number' && Number.isFinite(obj.hexRadiusMeters) && obj.hexRadiusMeters > 10_000
      ? obj.hexRadiusMeters
      : DEFAULT_HEX_RADIUS_M;

  if (!Array.isArray(obj.cells)) {
    return { cells: [], rawCells: [], hexRadiusMeters };
  }

  const cells: GpsJammingCell[] = [];
  const rawCells: ApiGpsJammingCell[] = [];
  for (const item of obj.cells) {
    const hydrated = hydrateCell(item, hexRadiusMeters);
    if (hydrated) {
      cells.push(hydrated);
      rawCells.push(item);
    }
  }
  return { cells, rawCells, hexRadiusMeters };
}

/**
 * Synchronously returns recently cached GPS jamming hex cells (from memory or localStorage)
 * so the DeckGL hex grid can paint immediately on toggle while live data refreshes.
 */
export function getCachedGpsJammingData(): GpsJammingCell[] {
  if (memorySnapshot && memorySnapshot.length > 0) {
    return memorySnapshot;
  }
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Partial<StoredGpsJammingPayload>;
    if (!parsed || typeof parsed.ts !== 'number' || !Array.isArray(parsed.cells)) {
      return [];
    }
    if (Date.now() - parsed.ts > LOCAL_STORAGE_MAX_AGE_MS) {
      return [];
    }
    const radius = typeof parsed.hexRadiusMeters === 'number' ? parsed.hexRadiusMeters : DEFAULT_HEX_RADIUS_M;
    const cells = parsed.cells
      .map((c) => hydrateCell(c, radius))
      .filter((c): c is GpsJammingCell => c !== null);
    memorySnapshot = cells;
    return cells;
  } catch {
    return [];
  }
}

function saveLocalSnapshot(rawCells: ApiGpsJammingCell[], cells: GpsJammingCell[], hexRadiusMeters: number): void {
  if (cells.length === 0) return;
  memorySnapshot = cells;
  if (typeof localStorage === 'undefined') return;
  try {
    const payload: StoredGpsJammingPayload = { ts: Date.now(), hexRadiusMeters, cells: rawCells };
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export async function fetchGpsJammingData(): Promise<GpsJammingCell[]> {
  if (inFlightFetch) return inFlightFetch;

  inFlightFetch = breaker.execute(async () => {
    try {
      const fetchOptions: RequestInit = {};
      if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
        fetchOptions.signal = AbortSignal.timeout(CLIENT_TIMEOUT_MS);
      }
      const response = await fetch('/api/gps-jamming', fetchOptions);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const data = await response.json();
      const { cells, rawCells, hexRadiusMeters } = parseApiPayload(data);
      if (cells.length > 0) {
        saveLocalSnapshot(rawCells, cells, hexRadiusMeters);
      } else {
        memorySnapshot = [];
      }
      return cells;
    } catch (e) {
      console.error('[GPS Jamming] Fetch failed:', e);
      throw e;
    }
  }, getCachedGpsJammingData()).finally(() => {
    inFlightFetch = null;
  });

  return inFlightFetch;
}

export function getGpsJammingStatus(): string {
  return breaker.getStatus();
}
