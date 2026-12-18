/**
 * Military Activity Replay Engine
 *
 * Captures rolling timestamped frames of live military flights & vessels
 * (and hydrates historical frames from saved IndexedDB snapshots), then
 * evaluates smooth interpolated positions, headings, and motion trails at
 * any replay cursor timestamp.
 */

import type { MilitaryFlight, MilitaryVessel } from '../types';

export interface MilitaryReplayFrame {
  timestamp: number;
  flights: MilitaryFlight[];
  vessels: MilitaryVessel[];
}

export interface MilitaryReplayTrail {
  id: string;
  key: string;
  kind: 'flight' | 'vessel';
  label: string;
  path: [number, number][]; // [lon, lat] from origin -> ... -> current position
  origin: [number, number]; // [lon, lat] origin point (matches path[0])
  originTime: number;
  originEstimated: boolean;
  operatorCountry: string;
  operator: string;
}

export interface MilitaryReplayOptions {
  filter?: 'all' | 'air' | 'naval';
  showProjected?: boolean;
  focusedKey?: string | null;
}

export interface MilitaryReplayResult {
  flights: MilitaryFlight[];
  vessels: MilitaryVessel[];
  trails: MilitaryReplayTrail[];
  source: 'recorded' | 'interpolated' | 'projected';
}

const MAX_FRAMES = 300;
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const MERGE_WINDOW_MS = 15_000; // Merge flights + vessels updates arriving within 15s into one frame
const MAX_INTERP_GAP_MS = 6 * 60 * 60 * 1000; // Max 6h gap for direct pair interpolation
const SOLO_ASSET_BRIDGE_MS = 30 * 60 * 1000; // Smooth entry/exit window for contacts in only one bracketing frame
const FLIGHT_MAX_LOOKBACK_MS = 6 * 60 * 60 * 1000; // 6h max kinematic lookback for airborne flights
const FLIGHT_STATIONARY_LOOKBACK_MS = 15 * 60 * 1000;
const VESSEL_MAX_LOOKBACK_MS = 24 * 60 * 60 * 1000; // 24h max kinematic lookback for underway vessels
const FLIGHT_TRAIL_TAIL_MS = 45 * 60 * 1000; // 45m comet tail for readable replay motion
const VESSEL_TRAIL_TAIL_MS = 6 * 60 * 60 * 1000; // 6h comet tail for naval contacts
const MAX_TRAIL_POINTS = 28;
const FLIGHT_MAX_PROJECT_KM = 1800;
const VESSEL_MAX_PROJECT_KM = 600;
const KNOTS_TO_KMH = 1.852;
const KM_PER_DEG_LAT = 111.32;

function flightKey(f: MilitaryFlight): string {
  return f.hexCode || f.id;
}

function vesselKey(v: MilitaryVessel): string {
  return v.mmsi || v.id;
}

function clampLat(lat: number): number {
  return Math.max(-85, Math.min(85, lat));
}

function wrapLon(lon: number): number {
  let res = lon;
  while (res > 180) res -= 360;
  while (res < -180) res += 360;
  return res;
}

function lerpAngle(a: number, b: number, t: number): number {
  const start = Number.isFinite(a) ? a : 0;
  const end = Number.isFinite(b) ? b : start;
  const diff = ((end - start + 540) % 360) - 180;
  return (start + diff * t + 360) % 360;
}

function lerpLon(lon1: number, lon2: number, t: number): number {
  let dLon = lon2 - lon1;
  if (dLon > 180) dLon -= 360;
  else if (dLon < -180) dLon += 360;
  return wrapLon(lon1 + dLon * t);
}

function computeBearing(lat1: number, lon1: number, lat2: number, lon2: number, fallback: number): number {
  const dLat = lat2 - lat1;
  let dLon = lon2 - lon1;
  if (dLon > 180) dLon -= 360;
  else if (dLon < -180) dLon += 360;
  if (Math.abs(dLat) < 1e-5 && Math.abs(dLon) < 1e-5) return fallback;
  const cosLat = Math.max(0.1, Math.cos((lat1 * Math.PI) / 180));
  const rad = Math.atan2(dLon * cosLat, dLat);
  return ((rad * 180) / Math.PI + 360) % 360;
}

/**
 * Projects a coordinate forward (`dtMs > 0`) or backward (`dtMs < 0`) along `headingDeg`
 * at `speedKnots`, capped at `maxDistKm` to prevent unrealistic globe-crossing artifacts.
 */
function projectPosition(
  lat: number,
  lon: number,
  headingDeg: number,
  speedKnots: number,
  dtMs: number,
  maxDistKm: number,
): { lat: number; lon: number } {
  if (!Number.isFinite(speedKnots) || speedKnots <= 0 || dtMs === 0) {
    return { lat, lon };
  }
  const sign = dtMs >= 0 ? 1 : -1;
  const dtHours = Math.abs(dtMs) / 3_600_000;
  const distKm = Math.min(maxDistKm, speedKnots * KNOTS_TO_KMH * dtHours);
  if (distKm < 0.05) return { lat, lon };

  const rad = ((Number.isFinite(headingDeg) ? headingDeg : 0) * Math.PI) / 180;
  const dLat = (sign * distKm * Math.cos(rad)) / KM_PER_DEG_LAT;
  const cosLat = Math.max(0.1, Math.cos((lat * Math.PI) / 180));
  const dLon = (sign * distKm * Math.sin(rad)) / (KM_PER_DEG_LAT * cosLat);

  return {
    lat: clampLat(lat + dLat),
    lon: wrapLon(lon + dLon),
  };
}

/**
 * Samples intermediate waypoints along a straight/heading projection between two timestamps
 * relative to an anchor position so long tracks render cleanly without sudden jumps.
 */
function buildProjectedPath(
  anchorLat: number,
  anchorLon: number,
  headingDeg: number,
  speedKnots: number,
  anchorMs: number,
  originMs: number,
  cursorMs: number,
  maxDistKm: number,
): [number, number][] {
  const safeOriginMs = Math.min(originMs, cursorMs);
  const spanMs = Math.max(0, cursorMs - safeOriginMs);
  const steps = Math.max(1, Math.min(12, Math.ceil(spanMs / (30 * 60 * 1000))));
  const pts: [number, number][] = [];

  for (let i = 0; i <= steps; i++) {
    const sampleMs = safeOriginMs + (spanMs * i) / steps;
    const dtFromAnchor = sampleMs - anchorMs; // <= 0
    const pt = projectPosition(anchorLat, anchorLon, headingDeg, speedKnots, dtFromAnchor, maxDistKm);
    const prev = pts[pts.length - 1];
    if (!prev || Math.abs(prev[0] - pt.lon) > 1e-4 || Math.abs(prev[1] - pt.lat) > 1e-4) {
      pts.push([pt.lon, pt.lat]);
    }
  }

  return trimAntimeridianJump(pts);
}

/**
 * Prevents DeckGL PathLayer from drawing a horizontal streak across the globe
 * when consecutive points cross the ±180° antimeridian by keeping the continuous
 * segment leading up to the latest (current) point.
 */
function trimAntimeridianJump(pts: [number, number][]): [number, number][] {
  if (pts.length <= 1) return pts;
  for (let i = pts.length - 1; i > 0; i--) {
    if (Math.abs(pts[i]![0] - pts[i - 1]![0]) > 180) {
      return pts.slice(i);
    }
  }
  return pts;
}

/**
 * Downsamples a polyline to at most `maxPoints` while preserving the exact origin and head.
 */
function downsamplePath(pts: [number, number][], maxPoints = MAX_TRAIL_POINTS): [number, number][] {
  if (pts.length <= maxPoints) return pts;
  const out: [number, number][] = [pts[0]!];
  const step = (pts.length - 1) / (maxPoints - 1);
  for (let i = 1; i < maxPoints - 1; i++) {
    out.push(pts[Math.round(i * step)]!);
  }
  out.push(pts[pts.length - 1]!);
  return out;
}

function cloneFlight(f: MilitaryFlight): MilitaryFlight {
  return {
    ...f,
    lastSeen: f.lastSeen instanceof Date ? new Date(f.lastSeen.getTime()) : new Date(f.lastSeen),
    track: f.track ? f.track.map((pt) => [pt[0], pt[1]] as [number, number]) : undefined,
  };
}

function cloneVessel(v: MilitaryVessel): MilitaryVessel {
  return {
    ...v,
    lastAisUpdate: v.lastAisUpdate instanceof Date ? new Date(v.lastAisUpdate.getTime()) : new Date(v.lastAisUpdate),
    track: v.track ? v.track.map((pt) => [pt[0], pt[1]] as [number, number]) : undefined,
  };
}

export class MilitaryReplayStore {
  private frames: MilitaryReplayFrame[] = [];
  private latestFlights: MilitaryFlight[] = [];
  private latestVessels: MilitaryVessel[] = [];

  public getFrameCount(): number {
    return this.frames.length;
  }

  public getFrames(): readonly MilitaryReplayFrame[] {
    return this.frames;
  }

  public recordFlights(flights: MilitaryFlight[], timestamp = Date.now()): void {
    const cloned = flights.map(cloneFlight);
    this.latestFlights = cloned;
    this.upsertFrame(timestamp, cloned, null);
  }

  public recordVessels(vessels: MilitaryVessel[], timestamp = Date.now()): void {
    const cloned = vessels.map(cloneVessel);
    this.latestVessels = cloned;
    this.upsertFrame(timestamp, null, cloned);
  }

  public hydrateFrames(incoming: MilitaryReplayFrame[]): void {
    if (!incoming || incoming.length === 0) return;
    for (const frame of incoming) {
      if (!frame || !Number.isFinite(frame.timestamp) || frame.timestamp <= 0) continue;
      const flights = Array.isArray(frame.flights) ? frame.flights.map(cloneFlight) : [];
      const vessels = Array.isArray(frame.vessels) ? frame.vessels.map(cloneVessel) : [];
      if (flights.length === 0 && vessels.length === 0) continue;

      const existing = this.frames.find((f) => Math.abs(f.timestamp - frame.timestamp) < MERGE_WINDOW_MS);
      if (existing) {
        if (flights.length > 0 && existing.flights.length === 0) existing.flights = flights;
        if (vessels.length > 0 && existing.vessels.length === 0) existing.vessels = vessels;
      } else {
        this.frames.push({ timestamp: frame.timestamp, flights, vessels });
      }
    }
    this.sortAndPrune();
  }

  private upsertFrame(
    timestamp: number,
    flights: MilitaryFlight[] | null,
    vessels: MilitaryVessel[] | null,
  ): void {
    const last = this.frames[this.frames.length - 1];
    if (last && Math.abs(timestamp - last.timestamp) < MERGE_WINDOW_MS) {
      last.timestamp = Math.max(last.timestamp, timestamp);
      if (flights !== null) last.flights = flights;
      if (vessels !== null) last.vessels = vessels;
    } else {
      this.frames.push({
        timestamp,
        flights: flights !== null ? flights : this.latestFlights.map(cloneFlight),
        vessels: vessels !== null ? vessels : this.latestVessels.map(cloneVessel),
      });
    }
    this.sortAndPrune();
  }

  private sortAndPrune(): void {
    this.frames.sort((a, b) => a.timestamp - b.timestamp);
    const newest = this.frames[this.frames.length - 1]?.timestamp ?? Date.now();
    const cutoff = newest - RETENTION_MS;
    if (this.frames.length > 1 && this.frames[0]!.timestamp < cutoff) {
      this.frames = this.frames.filter((f) => f.timestamp >= cutoff);
    }
    if (this.frames.length > MAX_FRAMES) {
      this.frames = this.frames.slice(this.frames.length - MAX_FRAMES);
    }
  }

  /**
   * Evaluates military flight and vessel positions, headings, and trails at `cursorMs`.
   */
  public evaluateAt(
    cursorMs: number,
    windowMs: number,
    options?: MilitaryReplayOptions,
  ): MilitaryReplayResult {
    if (this.frames.length === 0) {
      return { flights: [], vessels: [], trails: [], source: 'recorded' };
    }

    const filter = options?.filter ?? 'all';
    const includeAir = filter !== 'naval';
    const includeNaval = filter !== 'air';
    const showProjected = options?.showProjected ?? true;
    const focusedKey = options?.focusedKey ?? null;

    const first = this.frames[0]!;
    const last = this.frames[this.frames.length - 1]!;

    // Case 1: Cursor at or after latest recorded frame
    if (cursorMs >= last.timestamp) {
      const flights = includeAir ? last.flights : [];
      const vessels = includeNaval ? last.vessels : [];
      const trails = this.buildRecordedTrails(cursorMs, windowMs, flights, vessels, showProjected, focusedKey);
      return {
        flights,
        vessels,
        trails,
        source: 'recorded',
      };
    }

    // Case 2: Cursor before earliest recorded frame -> kinematic back-projection from earliest frame
    if (cursorMs <= first.timestamp) {
      return this.projectBeforeAnchor(first, cursorMs, windowMs, includeAir, includeNaval, showProjected, focusedKey);
    }

    // Case 3: Cursor strictly between two recorded frames -> binary search + smooth interpolation
    const prevIdx = this.findPrevFrameIndex(cursorMs);
    const prevFrame = this.frames[prevIdx]!;
    const nextFrame = this.frames[prevIdx + 1]!;
    const span = nextFrame.timestamp - prevFrame.timestamp;

    if (span <= 0 || span > MAX_INTERP_GAP_MS) {
      // Gap too wide to interpolate directly: project from the closer frame
      const distPrev = cursorMs - prevFrame.timestamp;
      const distNext = nextFrame.timestamp - cursorMs;
      if (distNext <= distPrev) {
        return this.projectBeforeAnchor(nextFrame, cursorMs, windowMs, includeAir, includeNaval, showProjected, focusedKey);
      }
      const flights = includeAir ? prevFrame.flights : [];
      const vessels = includeNaval ? prevFrame.vessels : [];
      const trails = this.buildRecordedTrails(prevFrame.timestamp, windowMs, flights, vessels, showProjected, focusedKey);
      return {
        flights,
        vessels,
        trails,
        source: 'recorded',
      };
    }

    const t = Math.max(0, Math.min(1, (cursorMs - prevFrame.timestamp) / span));
    const flights = includeAir ? this.interpolateFlights(prevFrame, nextFrame, cursorMs, t) : [];
    const vessels = includeNaval ? this.interpolateVessels(prevFrame, nextFrame, cursorMs, t) : [];
    const trails = this.buildRecordedTrails(cursorMs, windowMs, flights, vessels, showProjected, focusedKey);

    return {
      flights,
      vessels,
      trails,
      source: 'interpolated',
    };
  }

  private findPrevFrameIndex(cursorMs: number): number {
    let lo = 0;
    let hi = this.frames.length - 2;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const ts = this.frames[mid]!.timestamp;
      const nextTs = this.frames[mid + 1]!.timestamp;
      if (ts <= cursorMs && cursorMs <= nextTs) return mid;
      if (cursorMs < ts) hi = mid - 1;
      else lo = mid + 1;
    }
    return Math.max(0, Math.min(this.frames.length - 2, lo));
  }

  private findFirstFrameIndexAtOrAfter(startMs: number): number {
    let lo = 0;
    let hi = this.frames.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.frames[mid]!.timestamp < startMs) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  private interpolateFlights(
    prevFrame: MilitaryReplayFrame,
    nextFrame: MilitaryReplayFrame,
    cursorMs: number,
    t: number,
  ): MilitaryFlight[] {
    const prevMap = new Map<string, MilitaryFlight>();
    for (const f of prevFrame.flights) prevMap.set(flightKey(f), f);
    const nextMap = new Map<string, MilitaryFlight>();
    for (const f of nextFrame.flights) nextMap.set(flightKey(f), f);

    const out: MilitaryFlight[] = [];
    const seen = new Set<string>();

    for (const [key, f1] of prevMap) {
      seen.add(key);
      const f2 = nextMap.get(key);
      if (f2) {
        const lat = clampLat(f1.lat + (f2.lat - f1.lat) * t);
        const lon = lerpLon(f1.lon, f2.lon, t);
        const heading = computeBearing(f1.lat, f1.lon, f2.lat, f2.lon, lerpAngle(f1.heading, f2.heading, t));
        out.push({
          ...f2,
          lat,
          lon,
          heading,
          altitude: Math.round(f1.altitude + (f2.altitude - f1.altitude) * t),
          speed: Math.round(f1.speed + (f2.speed - f1.speed) * t),
          lastSeen: new Date(cursorMs),
        });
      } else {
        const elapsed = cursorMs - prevFrame.timestamp;
        if (elapsed <= SOLO_ASSET_BRIDGE_MS) {
          const proj = !f1.onGround && f1.speed > 20
            ? projectPosition(f1.lat, f1.lon, f1.heading, f1.speed, elapsed, 450)
            : { lat: f1.lat, lon: f1.lon };
          out.push({ ...f1, lat: proj.lat, lon: proj.lon, lastSeen: new Date(cursorMs) });
        }
      }
    }

    for (const [key, f2] of nextMap) {
      if (seen.has(key)) continue;
      const remaining = nextFrame.timestamp - cursorMs;
      if (remaining <= SOLO_ASSET_BRIDGE_MS) {
        const proj = !f2.onGround && f2.speed > 20
          ? projectPosition(f2.lat, f2.lon, f2.heading, f2.speed, -remaining, 450)
          : { lat: f2.lat, lon: f2.lon };
        out.push({ ...f2, lat: proj.lat, lon: proj.lon, lastSeen: new Date(cursorMs) });
      }
    }

    return out;
  }

  private interpolateVessels(
    prevFrame: MilitaryReplayFrame,
    nextFrame: MilitaryReplayFrame,
    cursorMs: number,
    t: number,
  ): MilitaryVessel[] {
    const prevMap = new Map<string, MilitaryVessel>();
    for (const v of prevFrame.vessels) prevMap.set(vesselKey(v), v);
    const nextMap = new Map<string, MilitaryVessel>();
    for (const v of nextFrame.vessels) nextMap.set(vesselKey(v), v);

    const out: MilitaryVessel[] = [];
    const seen = new Set<string>();

    for (const [key, v1] of prevMap) {
      seen.add(key);
      const v2 = nextMap.get(key);
      if (v2) {
        const lat = clampLat(v1.lat + (v2.lat - v1.lat) * t);
        const lon = lerpLon(v1.lon, v2.lon, t);
        const heading = computeBearing(v1.lat, v1.lon, v2.lat, v2.lon, lerpAngle(v1.heading, v2.heading, t));
        out.push({
          ...v2,
          lat,
          lon,
          heading,
          speed: Math.round((v1.speed + (v2.speed - v1.speed) * t) * 10) / 10,
          lastAisUpdate: new Date(cursorMs),
        });
      } else {
        const elapsed = cursorMs - prevFrame.timestamp;
        if (elapsed <= SOLO_ASSET_BRIDGE_MS * 2 || v1.usniSource) {
          const proj = v1.speed > 0.5
            ? projectPosition(v1.lat, v1.lon, v1.heading || v1.course || 0, v1.speed, elapsed, 150)
            : { lat: v1.lat, lon: v1.lon };
          out.push({ ...v1, lat: proj.lat, lon: proj.lon, lastAisUpdate: new Date(cursorMs) });
        }
      }
    }

    for (const [key, v2] of nextMap) {
      if (seen.has(key)) continue;
      const remaining = nextFrame.timestamp - cursorMs;
      if (remaining <= SOLO_ASSET_BRIDGE_MS * 2 || v2.usniSource) {
        const proj = v2.speed > 0.5
          ? projectPosition(v2.lat, v2.lon, v2.heading || v2.course || 0, v2.speed, -remaining, 150)
          : { lat: v2.lat, lon: v2.lon };
        out.push({ ...v2, lat: proj.lat, lon: proj.lon, lastAisUpdate: new Date(cursorMs) });
      }
    }

    return out;
  }

  private projectBeforeAnchor(
    anchor: MilitaryReplayFrame,
    cursorMs: number,
    windowMs: number,
    includeAir = true,
    includeNaval = true,
    showProjected = true,
    focusedKey: string | null = null,
  ): MilitaryReplayResult {
    const dtMs = Math.max(0, anchor.timestamp - cursorMs);
    const flights: MilitaryFlight[] = [];
    const vessels: MilitaryVessel[] = [];
    const trails: MilitaryReplayTrail[] = [];

    if (includeAir) {
      for (const f of anchor.flights) {
        const key = flightKey(f);
        const airborne = !f.onGround && f.speed > 20;
        const maxLookback = airborne ? FLIGHT_MAX_LOOKBACK_MS : FLIGHT_STATIONARY_LOOKBACK_MS;
        if (dtMs > maxLookback) continue;

        const proj = airborne
          ? projectPosition(f.lat, f.lon, f.heading, f.speed, -dtMs, FLIGHT_MAX_PROJECT_KM)
          : { lat: f.lat, lon: f.lon };

        flights.push({
          ...f,
          lat: proj.lat,
          lon: proj.lon,
          lastSeen: new Date(cursorMs),
        });

        const isFocused = focusedKey !== null && key === focusedKey;
        if (airborne && (showProjected || isFocused)) {
          const tailSpan = isFocused
            ? Math.min(Math.max(60_000, windowMs), FLIGHT_MAX_LOOKBACK_MS)
            : Math.min(Math.max(60_000, windowMs), FLIGHT_TRAIL_TAIL_MS);
          const flightOriginMs = cursorMs - tailSpan;
          const path = buildProjectedPath(
            f.lat,
            f.lon,
            f.heading,
            f.speed,
            anchor.timestamp,
            flightOriginMs,
            cursorMs,
            FLIGHT_MAX_PROJECT_KM,
          );
          const originPt: [number, number] = path[0] ?? [proj.lon, proj.lat];
          trails.push({
            id: `flt-proj-${key}`,
            key,
            kind: 'flight',
            label: f.callsign || f.registration || f.hexCode || 'Military Aircraft',
            path: path.length >= 2 ? downsamplePath(path) : [originPt, [proj.lon, proj.lat]],
            origin: originPt,
            originTime: Math.min(flightOriginMs, cursorMs),
            originEstimated: true,
            operatorCountry: f.operatorCountry,
            operator: f.operator,
          });
        }
      }
    }

    if (includeNaval) {
      const vesselLookback = Math.max(VESSEL_MAX_LOOKBACK_MS, Math.min(windowMs, 48 * 60 * 60 * 1000));
      for (const v of anchor.vessels) {
        const key = vesselKey(v);
        if (dtMs > vesselLookback && !v.usniSource) continue;
        const underway = v.speed > 0.5;
        const heading = v.heading || v.course || 0;
        const proj = underway
          ? projectPosition(v.lat, v.lon, heading, v.speed, -dtMs, VESSEL_MAX_PROJECT_KM)
          : { lat: v.lat, lon: v.lon };

        vessels.push({
          ...v,
          lat: proj.lat,
          lon: proj.lon,
          lastAisUpdate: new Date(cursorMs),
        });

        const isFocused = focusedKey !== null && key === focusedKey;
        if (underway && (showProjected || isFocused)) {
          const tailSpan = isFocused
            ? Math.min(Math.max(60_000, windowMs), VESSEL_MAX_LOOKBACK_MS)
            : Math.min(Math.max(60_000, windowMs), VESSEL_TRAIL_TAIL_MS);
          const vesselOriginMs = cursorMs - tailSpan;
          const path = buildProjectedPath(
            v.lat,
            v.lon,
            heading,
            v.speed,
            anchor.timestamp,
            vesselOriginMs,
            cursorMs,
            VESSEL_MAX_PROJECT_KM,
          );
          const originPt: [number, number] = path[0] ?? [proj.lon, proj.lat];
          trails.push({
            id: `vsl-proj-${key}`,
            key,
            kind: 'vessel',
            label: v.name || v.hullNumber || v.mmsi || 'Naval Vessel',
            path: path.length >= 2 ? downsamplePath(path) : [originPt, [proj.lon, proj.lat]],
            origin: originPt,
            originTime: Math.min(vesselOriginMs, cursorMs),
            originEstimated: true,
            operatorCountry: v.operatorCountry,
            operator: v.operator,
          });
        }
      }
    }

    return {
      flights,
      vessels,
      trails,
      source: 'projected',
    };
  }

  private buildRecordedTrails(
    cursorMs: number,
    windowMs: number,
    activeFlights: MilitaryFlight[],
    activeVessels: MilitaryVessel[],
    showProjected = true,
    focusedKey: string | null = null,
  ): MilitaryReplayTrail[] {
    const safeWindow = Math.max(60_000, windowMs);
    const flightTailStart = cursorMs - Math.min(safeWindow, FLIGHT_TRAIL_TAIL_MS);
    const vesselTailStart = cursorMs - Math.min(safeWindow, VESSEL_TRAIL_TAIL_MS);
    const fullWindowStart = cursorMs - safeWindow;
    const scanStart = focusedKey ? fullWindowStart : Math.min(
      activeFlights.length > 0 ? flightTailStart : cursorMs,
      activeVessels.length > 0 ? vesselTailStart : cursorMs,
    );

    const flightPaths = new Map<string, { pts: [number, number][]; originTime: number; firstTrack?: [number, number][] }>();
    const vesselPaths = new Map<string, { pts: [number, number][]; originTime: number; firstTrack?: [number, number][] }>();

    const startIdx = this.findFirstFrameIndexAtOrAfter(scanStart);
    for (let i = startIdx; i < this.frames.length; i++) {
      const frame = this.frames[i]!;
      if (frame.timestamp > cursorMs) break;

      if (activeFlights.length > 0) {
        const inFlightTail = frame.timestamp >= flightTailStart;
        for (const f of frame.flights) {
          const key = flightKey(f);
          const isFocused = focusedKey !== null && key === focusedKey;
          if (!inFlightTail && !isFocused) continue;
          let entry = flightPaths.get(key);
          if (!entry) {
            entry = {
              pts: [],
              originTime: frame.timestamp,
              firstTrack: isFocused && f.track && f.track.length > 1 ? f.track : undefined,
            };
            flightPaths.set(key, entry);
          }
          const prev = entry.pts[entry.pts.length - 1];
          if (!prev || Math.abs(prev[0] - f.lon) > 1e-4 || Math.abs(prev[1] - f.lat) > 1e-4) {
            entry.pts.push([f.lon, f.lat]);
          }
        }
      }

      if (activeVessels.length > 0) {
        const inVesselTail = frame.timestamp >= vesselTailStart;
        for (const v of frame.vessels) {
          const key = vesselKey(v);
          const isFocused = focusedKey !== null && key === focusedKey;
          if (!inVesselTail && !isFocused) continue;
          let entry = vesselPaths.get(key);
          if (!entry) {
            entry = {
              pts: [],
              originTime: frame.timestamp,
              firstTrack: isFocused && v.track && v.track.length > 1 ? v.track : undefined,
            };
            vesselPaths.set(key, entry);
          }
          const prev = entry.pts[entry.pts.length - 1];
          if (!prev || Math.abs(prev[0] - v.lon) > 1e-4 || Math.abs(prev[1] - v.lat) > 1e-4) {
            entry.pts.push([v.lon, v.lat]);
          }
        }
      }
    }

    const trails: MilitaryReplayTrail[] = [];

    for (const f of activeFlights) {
      const key = flightKey(f);
      const isFocused = focusedKey !== null && key === focusedKey;
      const entry = flightPaths.get(key);
      const rawPts: [number, number][] = [];
      let originTime = entry?.originTime ?? cursorMs;
      let originEstimated = false;

      // Include native ADS-B track waypoints for focused contact (or when recorded history is empty)
      const earliestTrack = entry?.firstTrack ?? (isFocused && f.track && f.track.length > 1 ? f.track : undefined);
      if (earliestTrack) {
        for (const pt of earliestTrack) {
          const prev = rawPts[rawPts.length - 1];
          if (!prev || Math.abs(prev[0] - pt[1]) > 1e-4 || Math.abs(prev[1] - pt[0]) > 1e-4) {
            rawPts.push([pt[1], pt[0]]);
          }
        }
      }

      if (entry) {
        for (const pt of entry.pts) {
          const prev = rawPts[rawPts.length - 1];
          if (!prev || Math.abs(prev[0] - pt[0]) > 1e-4 || Math.abs(prev[1] - pt[1]) > 1e-4) {
            rawPts.push(pt);
          }
        }
      }

      const last = rawPts[rawPts.length - 1];
      if (!last || Math.abs(last[0] - f.lon) > 1e-4 || Math.abs(last[1] - f.lat) > 1e-4) {
        rawPts.push([f.lon, f.lat]);
      }

      let path = trimAntimeridianJump(rawPts);

      // If only 1 observed point exists so far for an airborne contact, extend back along heading
      if (path.length < 2 && !f.onGround && f.speed > 20 && (showProjected || isFocused)) {
        const originSpan = isFocused
          ? Math.min(safeWindow, FLIGHT_MAX_LOOKBACK_MS)
          : Math.min(safeWindow, FLIGHT_TRAIL_TAIL_MS);
        originTime = cursorMs - originSpan;
        originEstimated = true;
        path = buildProjectedPath(
          f.lat,
          f.lon,
          f.heading,
          f.speed,
          cursorMs,
          originTime,
          cursorMs,
          FLIGHT_MAX_PROJECT_KM,
        );
      }

      if (path.length >= 2) {
        const simplified = isFocused ? path : downsamplePath(path);
        trails.push({
          id: `flt-trail-${key}`,
          key,
          kind: 'flight',
          label: f.callsign || f.registration || f.hexCode || 'Military Aircraft',
          path: simplified,
          origin: simplified[0]!,
          originTime,
          originEstimated,
          operatorCountry: f.operatorCountry,
          operator: f.operator,
        });
      }
    }

    for (const v of activeVessels) {
      const key = vesselKey(v);
      const isFocused = focusedKey !== null && key === focusedKey;
      const entry = vesselPaths.get(key);
      const rawPts: [number, number][] = [];
      let originTime = entry?.originTime ?? cursorMs;
      let originEstimated = false;

      const earliestTrack = entry?.firstTrack ?? (isFocused && v.track && v.track.length > 1 ? v.track : undefined);
      if (earliestTrack) {
        for (const pt of earliestTrack) {
          const prev = rawPts[rawPts.length - 1];
          if (!prev || Math.abs(prev[0] - pt[1]) > 1e-4 || Math.abs(prev[1] - pt[0]) > 1e-4) {
            rawPts.push([pt[1], pt[0]]);
          }
        }
      }

      if (entry) {
        for (const pt of entry.pts) {
          const prev = rawPts[rawPts.length - 1];
          if (!prev || Math.abs(prev[0] - pt[0]) > 1e-4 || Math.abs(prev[1] - pt[1]) > 1e-4) {
            rawPts.push(pt);
          }
        }
      }

      const last = rawPts[rawPts.length - 1];
      if (!last || Math.abs(last[0] - v.lon) > 1e-4 || Math.abs(last[1] - v.lat) > 1e-4) {
        rawPts.push([v.lon, v.lat]);
      }

      let path = trimAntimeridianJump(rawPts);

      if (path.length < 2 && v.speed > 0.5 && (showProjected || isFocused)) {
        const originSpan = isFocused
          ? Math.min(safeWindow, VESSEL_MAX_LOOKBACK_MS)
          : Math.min(safeWindow, VESSEL_TRAIL_TAIL_MS);
        originTime = cursorMs - originSpan;
        originEstimated = true;
        path = buildProjectedPath(
          v.lat,
          v.lon,
          v.heading || v.course || 0,
          v.speed,
          cursorMs,
          originTime,
          cursorMs,
          VESSEL_MAX_PROJECT_KM,
        );
      }

      if (path.length >= 2) {
        const simplified = isFocused ? path : downsamplePath(path);
        trails.push({
          id: `vsl-trail-${key}`,
          key,
          kind: 'vessel',
          label: v.name || v.hullNumber || v.mmsi || 'Naval Vessel',
          path: simplified,
          origin: simplified[0]!,
          originTime,
          originEstimated,
          operatorCountry: v.operatorCountry,
          operator: v.operator,
        });
      }
    }

    return trails;
  }
}
