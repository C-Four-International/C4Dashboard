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
const METERS_PER_NAUTICAL_MILE = 1852;
const FEET_PER_METER = 3.280839895;

export const MAX_MEASURE_POINTS = 7; // 2 initial points (A-B) + up to 5 additional points (C-G)

export interface FormattedMeasurement {
  primary: string;
  secondary: string;
  nautical: string;
  bearingDeg: number;
  bearingLabel: string;
}

export interface MeasurementLeg {
  index: number;
  fromLabel: string;
  toLabel: string;
  from: [number, number];
  to: [number, number];
  meters: number;
  bearingDeg: number;
  formatted: FormattedMeasurement;
  midpoint: [number, number];
}

export interface MultiPointMeasurement {
  totalMeters: number;
  totalFormatted: FormattedMeasurement;
  legs: MeasurementLeg[];
  remainingPoints: number;
}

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

/**
 * Initial forward azimuth bearing in degrees [0, 360) from point 1 to point 2.
 */
export function computeInitialBearingDeg(
  lon1: number,
  lat1: number,
  lon2: number,
  lat2: number,
): number {
  const toRad = Math.PI / 180;
  const rLat1 = lat1 * toRad;
  const rLat2 = lat2 * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const y = Math.sin(dLon) * Math.cos(rLat2);
  const x =
    Math.cos(rLat1) * Math.sin(rLat2) -
    Math.sin(rLat1) * Math.cos(rLat2) * Math.cos(dLon);
  const deg = (Math.atan2(y, x) * 180) / Math.PI;
  return (deg + 360) % 360;
}

const COMPASS_16 = [
  'N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE',
  'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW',
];

export function bearingToCompass(bearingDeg: number): string {
  const normalized = ((bearingDeg % 360) + 360) % 360;
  const idx = Math.round(normalized / 22.5) % 16;
  return COMPASS_16[idx] ?? 'N';
}

function formatDistanceValue(value: number): string {
  if (value >= 1000) {
    return Math.round(value).toLocaleString('en-US');
  }
  if (value >= 100) {
    return value.toFixed(1);
  }
  if (value >= 10) {
    return value.toFixed(1);
  }
  return value.toFixed(2);
}

/**
 * Formats a geodesic measurement into crisp primary, secondary, nautical, and bearing strings.
 */
export function formatMeasuredDistance(
  meters: number,
  unit: MapScaleUnit = 'metric',
  bearingDeg: number = 0,
): FormattedMeasurement {
  const safeM = Number.isFinite(meters) && meters >= 0 ? meters : 0;
  const km = safeM / 1000;
  const miles = safeM / METERS_PER_MILE;
  const nm = safeM / METERS_PER_NAUTICAL_MILE;
  const feet = safeM * FEET_PER_METER;

  const metricStr = safeM >= 1000
    ? `${formatDistanceValue(km)} km`
    : `${Math.round(safeM).toLocaleString('en-US')} m`;
  const imperialStr = feet >= 5280
    ? `${formatDistanceValue(miles)} mi`
    : `${Math.round(feet).toLocaleString('en-US')} ft`;
  const nauticalStr = `${formatDistanceValue(nm)} nm`;

  const roundedBearing = Math.round(((bearingDeg % 360) + 360) % 360) % 360;
  const bearingLabel = `${String(roundedBearing).padStart(3, '0')}° ${bearingToCompass(roundedBearing)}`;

  return {
    primary: unit === 'imperial' ? imperialStr : metricStr,
    secondary: unit === 'imperial' ? metricStr : imperialStr,
    nautical: nauticalStr,
    bearingDeg: roundedBearing,
    bearingLabel,
  };
}

/**
 * Formats geographic coordinates compactly (e.g. "38.90°N, 77.04°W").
 */
export function formatMeasureCoord(lon: number, lat: number): string {
  const latDir = lat >= 0 ? 'N' : 'S';
  const lonDir = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(2)}°${latDir}, ${Math.abs(lon).toFixed(2)}°${lonDir}`;
}

/**
 * Computes great-circle arc segments between two WGS84 coordinates using spherical linear
 * interpolation (slerp). Splits into separate polylines if crossing the antimeridian (±180°)
 * so non-wrapping Web Mercator maps render cleanly without horizontal slash artifacts.
 */
export function interpolateGreatCirclePaths(
  lon1: number,
  lat1: number,
  lon2: number,
  lat2: number,
  segments: number = 64,
): [number, number][][] {
  const steps = Math.max(2, Math.min(128, Math.round(segments)));
  const toRad = Math.PI / 180;
  const toDeg = 180 / Math.PI;

  const phi1 = lat1 * toRad;
  const lam1 = lon1 * toRad;
  const phi2 = lat2 * toRad;
  const lam2 = lon2 * toRad;

  const x1 = Math.cos(phi1) * Math.cos(lam1);
  const y1 = Math.cos(phi1) * Math.sin(lam1);
  const z1 = Math.sin(phi1);

  const x2 = Math.cos(phi2) * Math.cos(lam2);
  const y2 = Math.cos(phi2) * Math.sin(lam2);
  const z2 = Math.sin(phi2);

  const dot = Math.max(-1, Math.min(1, x1 * x2 + y1 * y2 + z1 * z2));
  const omega = Math.acos(dot);

  const rawPoints: [number, number][] = [];
  if (omega < 1e-6) {
    rawPoints.push([lon1, lat1], [lon2, lat2]);
  } else {
    const sinOmega = Math.sin(omega);
    for (let i = 0; i <= steps; i++) {
      const f = i / steps;
      const a = Math.sin((1 - f) * omega) / sinOmega;
      const b = Math.sin(f * omega) / sinOmega;
      const x = a * x1 + b * x2;
      const y = a * y1 + b * y2;
      const z = a * z1 + b * z2;
      const lat = Math.atan2(z, Math.sqrt(x * x + y * y)) * toDeg;
      const lon = Math.atan2(y, x) * toDeg;
      rawPoints.push([lon, lat]);
    }
  }

  // Split at antimeridian jumps (|Δlon| > 180°)
  const paths: [number, number][][] = [];
  let current: [number, number][] = [rawPoints[0]!];
  for (let i = 1; i < rawPoints.length; i++) {
    const prev = rawPoints[i - 1]!;
    const curr = rawPoints[i]!;
    if (Math.abs(curr[0] - prev[0]) > 180) {
      if (current.length >= 2) paths.push(current);
      current = [curr];
    } else {
      current.push(curr);
    }
  }
  if (current.length >= 2) paths.push(current);
  return paths.length > 0 ? paths : [[[lon1, lat1], [lon2, lat2]]];
}

/**
 * Returns the geographic midpoint along the great-circle arc between two coordinates.
 */
export function computeGreatCircleMidpoint(
  lon1: number,
  lat1: number,
  lon2: number,
  lat2: number,
): [number, number] {
  const paths = interpolateGreatCirclePaths(lon1, lat1, lon2, lat2, 2);
  const first = paths[0];
  if (first && first.length >= 3) {
    return first[1]!;
  }
  return [(lon1 + lon2) / 2, (lat1 + lat2) / 2];
}

/**
 * Returns waypoint letter label ('A'..'G') for a 0-based index.
 */
export function getMeasurePointLabel(index: number): string {
  return String.fromCharCode(65 + Math.max(0, Math.min(25, index)));
}

/**
 * Computes per-leg geodesic distances, bearings, midpoints, and cumulative total
 * for a 2..7 point measurement path.
 */
export function computeMultiPointMeasurement(
  points: readonly [number, number][],
  unit: MapScaleUnit = 'metric',
): MultiPointMeasurement {
  const legs: MeasurementLeg[] = [];
  let totalMeters = 0;

  for (let i = 0; i + 1 < points.length; i++) {
    const from = points[i]!;
    const to = points[i + 1]!;
    const meters = haversineMeters(from[0], from[1], to[0], to[1]);
    const bearingDeg = computeInitialBearingDeg(from[0], from[1], to[0], to[1]);
    const formatted = formatMeasuredDistance(meters, unit, bearingDeg);
    const midpoint = computeGreatCircleMidpoint(from[0], from[1], to[0], to[1]);
    totalMeters += meters;
    legs.push({
      index: i,
      fromLabel: getMeasurePointLabel(i),
      toLabel: getMeasurePointLabel(i + 1),
      from,
      to,
      meters,
      bearingDeg,
      formatted,
      midpoint,
    });
  }

  const lastBearing = legs.length > 0 ? legs[legs.length - 1]!.bearingDeg : 0;
  return {
    totalMeters,
    totalFormatted: formatMeasuredDistance(totalMeters, unit, lastBearing),
    legs,
    remainingPoints: Math.max(0, MAX_MEASURE_POINTS - points.length),
  };
}
