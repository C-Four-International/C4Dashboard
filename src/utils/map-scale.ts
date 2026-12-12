/**
 * Dynamic Cartographic Map Scale Utilities
 *
 * Computes accurate ground distance per pixel and clean 1–2–3–5 scale bar
 * lengths/labels for MapLibre GL (512px world tile size) in metric or imperial units.
 */

export type MapScaleUnit = 'metric' | 'imperial';

export interface DynamicMapScale {
  label: string;
  widthPx: number;
  meters: number;
  unit: MapScaleUnit;
}

const EARTH_RADIUS_M = 6378137;
const EARTH_CIRCUMFERENCE_M = 2 * Math.PI * EARTH_RADIUS_M; // 40,075,016.6856 m
const MAPLIBRE_TILE_SIZE = 512;
const METERS_PER_MILE = 1609.344;
const FEET_PER_METER = 3.280839895;

/**
 * Great-circle Haversine distance in meters between two WGS84 points.
 */
export function haversineMeters(
  lon1: number,
  lat1: number,
  lon2: number,
  lat2: number,
): number {
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const rLat1 = lat1 * toRad;
  const rLat2 = lat2 * toRad;
  const sinDLat = Math.sin(dLat / 2);
  const sinDLon = Math.sin(dLon / 2);
  const a = sinDLat * sinDLat + Math.cos(rLat1) * Math.cos(rLat2) * sinDLon * sinDLon;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  return EARTH_RADIUS_M * c;
}

/**
 * Ground meters per CSS pixel in MapLibre GL (512px zoom-0 world) at a given latitude & zoom.
 */
export function metersPerPixelAtLatZoom(latDeg: number, zoom: number): number {
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, latDeg));
  const cosLat = Math.cos((clampedLat * Math.PI) / 180);
  const worldPixels = MAPLIBRE_TILE_SIZE * Math.pow(2, Math.max(0, zoom));
  return Math.max(0.01, (EARTH_CIRCUMFERENCE_M * cosLat) / worldPixels);
}

/**
 * Snaps a positive value down to a clean cartographic increment (1, 2, 3, or 5 × 10^n).
 */
export function getRoundScaleDistance(maxDistance: number): number {
  if (!Number.isFinite(maxDistance) || maxDistance <= 0) return 1;
  const pow10 = Math.pow(10, Math.floor(Math.log10(maxDistance)));
  const scaled = maxDistance / pow10;
  const step = scaled >= 5 ? 5 : scaled >= 3 ? 3 : scaled >= 2 ? 2 : 1;
  return step * pow10;
}

function formatNumber(n: number): string {
  return n >= 1000 ? n.toLocaleString('en-US') : String(n);
}

/**
 * Computes the exact rounded scale label and bar pixel width for a given ground resolution.
 */
export function computeDynamicMapScale(
  metersPerPixel: number,
  maxWidthPx: number = 96,
  unit: MapScaleUnit = 'metric',
): DynamicMapScale {
  const safeMaxPx = Math.max(32, maxWidthPx);
  const safeMpp = Number.isFinite(metersPerPixel) && metersPerPixel > 0 ? metersPerPixel : 1000;
  const maxMeters = safeMpp * safeMaxPx;

  if (unit === 'imperial') {
    const maxFeet = maxMeters * FEET_PER_METER;
    if (maxFeet >= 5280) {
      const maxMiles = maxMeters / METERS_PER_MILE;
      const roundedMiles = getRoundScaleDistance(maxMiles);
      const ratio = roundedMiles / maxMiles;
      return {
        label: `${formatNumber(roundedMiles)} mi`,
        widthPx: Math.max(24, Math.round(safeMaxPx * ratio)),
        meters: roundedMiles * METERS_PER_MILE,
        unit,
      };
    }
    const roundedFeet = getRoundScaleDistance(Math.max(1, maxFeet));
    const ratio = roundedFeet / Math.max(1, maxFeet);
    return {
      label: `${formatNumber(roundedFeet)} ft`,
      widthPx: Math.max(24, Math.round(safeMaxPx * ratio)),
      meters: roundedFeet / FEET_PER_METER,
      unit,
    };
  }

  if (maxMeters >= 1000) {
    const maxKm = maxMeters / 1000;
    const roundedKm = getRoundScaleDistance(maxKm);
    const ratio = roundedKm / maxKm;
    return {
      label: `${formatNumber(roundedKm)} km`,
      widthPx: Math.max(24, Math.round(safeMaxPx * ratio)),
      meters: roundedKm * 1000,
      unit,
    };
  }

  const roundedMeters = getRoundScaleDistance(Math.max(1, maxMeters));
  const ratio = roundedMeters / Math.max(1, maxMeters);
  return {
    label: `${formatNumber(roundedMeters)} m`,
    widthPx: Math.max(24, Math.round(safeMaxPx * ratio)),
    meters: roundedMeters,
    unit,
  };
}
