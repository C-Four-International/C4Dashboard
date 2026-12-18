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
  kind: 'flight' | 'vessel';
  path: [number, number][]; // [lon, lat] for DeckGL PathLayer
  operatorCountry: string;
  operator: string;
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
  public evaluateAt(cursorMs: number, windowMs: number): MilitaryReplayResult {
    if (this.frames.length === 0) {
      return { flights: [], vessels: [], trails: [], source: 'recorded' };
    }

    const first = this.frames[0]!;
    const last = this.frames[this.frames.length - 1]!;

    // Case 1: Cursor at or after latest recorded frame
    if (cursorMs >= last.timestamp) {
      const trails = this.buildRecordedTrails(cursorMs, windowMs, last.flights, last.vessels);
      return {
        flights: last.flights,
        vessels: last.vessels,
        trails,
        source: 'recorded',
      };
    }

    // Case 2: Cursor before earliest recorded frame -> kinematic back-projection from earliest frame
    if (cursorMs <= first.timestamp) {
      return this.projectBeforeAnchor(first, cursorMs, windowMs);
    }

    // Case 3: Cursor strictly between two recorded frames -> smooth interpolation
    let prevIdx = 0;
    for (let i = 0; i < this.frames.length - 1; i++) {
      if (this.frames[i]!.timestamp <= cursorMs && cursorMs <= this.frames[i + 1]!.timestamp) {
        prevIdx = i;
        break;
      }
    }

    const prevFrame = this.frames[prevIdx]!;
    const nextFrame = this.frames[prevIdx + 1]!;
    const span = nextFrame.timestamp - prevFrame.timestamp;

    if (span <= 0 || span > MAX_INTERP_GAP_MS) {
      // Gap too wide to interpolate directly: project from the closer frame
      const distPrev = cursorMs - prevFrame.timestamp;
      const distNext = nextFrame.timestamp - cursorMs;
      if (distNext <= distPrev) {
        return this.projectBeforeAnchor(nextFrame, cursorMs, windowMs);
      }
      const trails = this.buildRecordedTrails(prevFrame.timestamp, windowMs, prevFrame.flights, prevFrame.vessels);
      return {
        flights: prevFrame.flights,
        vessels: prevFrame.vessels,
        trails,
        source: 'recorded',
      };
    }

    const t = Math.max(0, Math.min(1, (cursorMs - prevFrame.timestamp) / span));
    const flights = this.interpolateFlights(prevFrame, nextFrame, cursorMs, t);
    const vessels = this.interpolateVessels(prevFrame, nextFrame, cursorMs, t);
    const trails = this.buildRecordedTrails(cursorMs, windowMs, flights, vessels);

    return {
      flights,
      vessels,
      trails,
      source: 'interpolated',
    };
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
  ): MilitaryReplayResult {
    const dtMs = Math.max(0, anchor.timestamp - cursorMs);
    const flights: MilitaryFlight[] = [];
    const vessels: MilitaryVessel[] = [];
    const trails: MilitaryReplayTrail[] = [];

    for (const f of anchor.flights) {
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

      if (airborne) {
        const wakeStart = projectPosition(proj.lat, proj.lon, f.heading, f.speed, -20 * 60 * 1000, 300);
        trails.push({
          id: `flt-proj-${flightKey(f)}`,
          kind: 'flight',
          path: [[wakeStart.lon, wakeStart.lat], [proj.lon, proj.lat]],
          operatorCountry: f.operatorCountry,
          operator: f.operator,
        });
      }
    }

    const vesselLookback = Math.max(VESSEL_MAX_LOOKBACK_MS, Math.min(windowMs, 48 * 60 * 60 * 1000));
    for (const v of anchor.vessels) {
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

      if (underway) {
        const wakeStart = projectPosition(proj.lat, proj.lon, heading, v.speed, -90 * 60 * 1000, 100);
        trails.push({
          id: `vsl-proj-${vesselKey(v)}`,
          kind: 'vessel',
          path: [[wakeStart.lon, wakeStart.lat], [proj.lon, proj.lat]],
          operatorCountry: v.operatorCountry,
          operator: v.operator,
        });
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
  ): MilitaryReplayTrail[] {
    const startMs = cursorMs - Math.min(windowMs, 6 * 60 * 60 * 1000);
    const flightPaths = new Map<string, [number, number][]>();
    const vesselPaths = new Map<string, [number, number][]>();

    for (const frame of this.frames) {
      if (frame.timestamp < startMs) continue;
      if (frame.timestamp > cursorMs) break;

      for (const f of frame.flights) {
        const key = flightKey(f);
        let pts = flightPaths.get(key);
        if (!pts) {
          pts = [];
          flightPaths.set(key, pts);
        }
        const prev = pts[pts.length - 1];
        if (!prev || Math.abs(prev[0] - f.lon) > 1e-4 || Math.abs(prev[1] - f.lat) > 1e-4) {
          pts.push([f.lon, f.lat]);
        }
      }

      for (const v of frame.vessels) {
        const key = vesselKey(v);
        let pts = vesselPaths.get(key);
        if (!pts) {
          pts = [];
          vesselPaths.set(key, pts);
        }
        const prev = pts[pts.length - 1];
        if (!prev || Math.abs(prev[0] - v.lon) > 1e-4 || Math.abs(prev[1] - v.lat) > 1e-4) {
          pts.push([v.lon, v.lat]);
        }
      }
    }

    const trails: MilitaryReplayTrail[] = [];

    for (const f of activeFlights) {
      const key = flightKey(f);
      const pts = flightPaths.get(key) ? [...flightPaths.get(key)!] : [];
      // Incorporate native service track points (stored as [lat, lon]) if we only have <= 1 recorded frame
      if (pts.length <= 1 && f.track && f.track.length > 1) {
        pts.length = 0;
        for (const pt of f.track) pts.push([pt[1], pt[0]]);
      }
      const last = pts[pts.length - 1];
      if (!last || Math.abs(last[0] - f.lon) > 1e-4 || Math.abs(last[1] - f.lat) > 1e-4) {
        pts.push([f.lon, f.lat]);
      }
      if (pts.length >= 2) {
        trails.push({
          id: `flt-trail-${key}`,
          kind: 'flight',
          path: pts,
          operatorCountry: f.operatorCountry,
          operator: f.operator,
        });
      }
    }

    for (const v of activeVessels) {
      const key = vesselKey(v);
      const pts = vesselPaths.get(key) ? [...vesselPaths.get(key)!] : [];
      if (pts.length <= 1 && v.track && v.track.length > 1) {
        pts.length = 0;
        for (const pt of v.track) pts.push([pt[1], pt[0]]);
      }
      const last = pts[pts.length - 1];
      if (!last || Math.abs(last[0] - v.lon) > 1e-4 || Math.abs(last[1] - v.lat) > 1e-4) {
        pts.push([v.lon, v.lat]);
      }
      if (pts.length >= 2) {
        trails.push({
          id: `vsl-trail-${key}`,
          kind: 'vessel',
          path: pts,
          operatorCountry: v.operatorCountry,
          operator: v.operator,
        });
      }
    }

    return trails;
  }
}
