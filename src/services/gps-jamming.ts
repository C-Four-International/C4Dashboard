import { createCircuitBreaker } from '@/utils/circuit-breaker';

export type GpsJammingPoint = [number, number, number]; // [lon, lat, weight]

const LOCAL_STORAGE_KEY = 'wm:gps-jamming:v1';
const LOCAL_STORAGE_MAX_AGE_MS = 30 * 60 * 1000; // 30 minutes warm hydration window
const CLIENT_TIMEOUT_MS = 8000;

interface StoredGpsJammingPayload {
  ts: number;
  points: GpsJammingPoint[];
}

let inFlightFetch: Promise<GpsJammingPoint[]> | null = null;
let memorySnapshot: GpsJammingPoint[] | null = null;

const breaker = createCircuitBreaker<GpsJammingPoint[]>({
  name: 'GPS Jamming',
  cacheTtlMs: 2 * 60 * 1000, // 2 minutes
  persistCache: true,
});

function isValidPointArray(value: unknown): value is GpsJammingPoint[] {
  return Array.isArray(value) && value.every(
    (p) =>
      Array.isArray(p) &&
      p.length >= 3 &&
      Number.isFinite(p[0]) &&
      Number.isFinite(p[1]) &&
      Number.isFinite(p[2]),
  );
}

/**
 * Synchronously returns recently cached GPS jamming points (from memory or localStorage)
 * so the DeckGL heatmap can paint immediately on toggle while live data refreshes.
 */
export function getCachedGpsJammingData(): GpsJammingPoint[] {
  if (memorySnapshot && memorySnapshot.length > 0) {
    return memorySnapshot;
  }
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Partial<StoredGpsJammingPayload>;
    if (!parsed || typeof parsed.ts !== 'number' || !isValidPointArray(parsed.points)) {
      return [];
    }
    if (Date.now() - parsed.ts > LOCAL_STORAGE_MAX_AGE_MS) {
      return [];
    }
    memorySnapshot = parsed.points;
    return parsed.points;
  } catch {
    return [];
  }
}

function saveLocalSnapshot(points: GpsJammingPoint[]): void {
  if (points.length === 0) return;
  memorySnapshot = points;
  if (typeof localStorage === 'undefined') return;
  try {
    const payload: StoredGpsJammingPayload = { ts: Date.now(), points };
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export async function fetchGpsJammingData(): Promise<GpsJammingPoint[]> {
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
      const points = isValidPointArray(data) ? data : [];
      if (points.length > 0) {
        saveLocalSnapshot(points);
      }
      return points;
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
