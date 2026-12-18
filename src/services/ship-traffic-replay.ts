/**
 * Ship Traffic (AIS) Replay & Density Pulsation Handler
 *
 * Captures rolling timestamped snapshots of AIS shipping density zones and
 * chokepoint/spoofing disruptions (plus hydrates historical IndexedDB frames),
 * then computes smooth interpolated density levels and pulsation waves tied
 * to the replay cursor to visually highlight traffic surges & declines over time.
 */

import type { AisDensityZone, AisDisruptionEvent } from '../types';

export interface ShipTrafficReplayFrame {
  timestamp: number;
  density: AisDensityZone[];
  disruptions: AisDisruptionEvent[];
}

export interface AnimatedAisDensityZone extends AisDensityZone {
  /** Signed density trend (-1..+1): positive = surging, negative = ebbing */
  changeRate: number;
  /** 0..1 smooth oscillation phase locked to replay cursor */
  pulsePhase: number;
  /** Multiplier applied to core circle radius (>= 1) */
  radiusScale: number;
  /** Multiplier applied to outer pulsing halo ring (1.0 .. 2.8) */
  haloScale: number;
  /** Opacity (0..1) of outer pulsing halo ring */
  haloAlpha: number;
}

export interface AnimatedAisDisruption extends AisDisruptionEvent {
  /** 0..1 smooth oscillation phase locked to replay cursor */
  pulsePhase: number;
  /** Multiplier applied to outer pulsing alert ring */
  haloScale: number;
  /** Opacity (0..1) of outer pulsing alert ring */
  haloAlpha: number;
}

export interface ShipTrafficReplayResult {
  density: AnimatedAisDensityZone[];
  disruptions: AnimatedAisDisruption[];
  source: 'recorded' | 'interpolated' | 'synthesized';
}

const MAX_FRAMES = 300;
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const MERGE_WINDOW_MS = 15_000;
const MAX_INTERP_GAP_MS = 6 * 60 * 60 * 1000;
// Base replay-time pulsation period: ~45 minutes of replay time per full breathing cycle
// (at 4x playback speed = ~1.5s wall-clock per pulse; fast enough to feel alive without strobing)
const BASE_PULSE_PERIOD_MS = 45 * 60 * 1000;

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function stablePhaseOffset(id: string): number {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = ((hash << 5) - hash + id.charCodeAt(i)) | 0;
  }
  return ((Math.abs(hash) % 628) / 100); // 0 .. ~2π
}

function computePulseMetrics(
  id: string,
  cursorMs: number,
  changeRate: number,
  deltaPct: number,
  intensity: number,
): { pulsePhase: number; radiusScale: number; haloScale: number; haloAlpha: number } {
  // Combine observed inter-frame changeRate and reported deltaPct into a 0..1 activity strength
  const rateStrength = clamp(Math.abs(changeRate) * 2.5, 0, 1);
  const deltaStrength = clamp(Math.abs(deltaPct) / 45, 0, 1);
  const changeStrength = Math.max(rateStrength, deltaStrength);

  // Zones experiencing stronger density changes pulsate slightly faster and wider
  const periodMs = BASE_PULSE_PERIOD_MS / (1 + changeStrength * 0.85);
  const phaseAngle = ((cursorMs % periodMs) / periodMs) * Math.PI * 2 + stablePhaseOffset(id);
  const pulsePhase = (Math.sin(phaseAngle) + 1) / 2; // 0..1

  // Sawtooth-like expanding ripple (0 -> 1) for the outer halo ring
  const rippleCycle = (((cursorMs / periodMs) + stablePhaseOffset(id) / (Math.PI * 2)) % 1 + 1) % 1;

  // Core circle breathes gently (+0% to +42% when surging/changing)
  const breathAmplitude = 0.08 + changeStrength * 0.34;
  const radiusScale = 1 + pulsePhase * breathAmplitude;

  // Outer halo expands from 1.1x to up to 2.75x and fades as it expands
  const haloMaxExpand = 1.65 + changeStrength * 1.1;
  const haloScale = 1.05 + rippleCycle * (haloMaxExpand - 1.05);
  const baseVisibility = Math.max(0.18, clamp(intensity, 0.2, 1) * (0.28 + changeStrength * 0.72));
  const haloAlpha = clamp((1 - rippleCycle) * baseVisibility, 0, 0.92);

  return { pulsePhase, radiusScale, haloScale, haloAlpha };
}

function computeDisruptionPulse(
  disruption: AisDisruptionEvent,
  cursorMs: number,
): AnimatedAisDisruption {
  const severityBoost = disruption.severity === 'high' ? 1.0 : disruption.severity === 'elevated' ? 0.7 : 0.45;
  const periodMs = BASE_PULSE_PERIOD_MS / (1 + severityBoost * 0.75);
  const offset = stablePhaseOffset(disruption.id);
  const phaseAngle = ((cursorMs % periodMs) / periodMs) * Math.PI * 2 + offset;
  const pulsePhase = (Math.sin(phaseAngle) + 1) / 2;
  const rippleCycle = (((cursorMs / periodMs) + offset / (Math.PI * 2)) % 1 + 1) % 1;

  return {
    ...disruption,
    pulsePhase,
    haloScale: 1.1 + rippleCycle * (1.2 + severityBoost * 0.9),
    haloAlpha: clamp((1 - rippleCycle) * (0.35 + severityBoost * 0.5), 0, 0.9),
  };
}

function cloneDensity(z: AisDensityZone): AisDensityZone {
  return { ...z };
}

function cloneDisruption(d: AisDisruptionEvent): AisDisruptionEvent {
  return { ...d };
}

export class ShipTrafficReplayStore {
  private frames: ShipTrafficReplayFrame[] = [];

  public getFrameCount(): number {
    return this.frames.length;
  }

  public getFrames(): readonly ShipTrafficReplayFrame[] {
    return this.frames;
  }

  public recordSnapshot(
    disruptions: AisDisruptionEvent[],
    density: AisDensityZone[],
    timestamp = Date.now(),
  ): void {
    const clonedDensity = density.map(cloneDensity);
    const clonedDisruptions = disruptions.map(cloneDisruption);
    if (clonedDensity.length === 0 && clonedDisruptions.length === 0) return;

    const last = this.frames[this.frames.length - 1];
    if (last && Math.abs(timestamp - last.timestamp) < MERGE_WINDOW_MS) {
      last.timestamp = Math.max(last.timestamp, timestamp);
      last.density = clonedDensity;
      last.disruptions = clonedDisruptions;
    } else {
      this.frames.push({
        timestamp,
        density: clonedDensity,
        disruptions: clonedDisruptions,
      });
    }
    this.sortAndPrune();
  }

  public hydrateFrames(incoming: ShipTrafficReplayFrame[]): void {
    if (!incoming || incoming.length === 0) return;
    for (const frame of incoming) {
      if (!frame || !Number.isFinite(frame.timestamp) || frame.timestamp <= 0) continue;
      const density = Array.isArray(frame.density) ? frame.density.map(cloneDensity) : [];
      const disruptions = Array.isArray(frame.disruptions) ? frame.disruptions.map(cloneDisruption) : [];
      if (density.length === 0 && disruptions.length === 0) continue;

      const existing = this.frames.find((f) => Math.abs(f.timestamp - frame.timestamp) < MERGE_WINDOW_MS);
      if (existing) {
        if (density.length > 0 && existing.density.length === 0) existing.density = density;
        if (disruptions.length > 0 && existing.disruptions.length === 0) existing.disruptions = disruptions;
      } else {
        this.frames.push({ timestamp: frame.timestamp, density, disruptions });
      }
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
   * Evaluates animated AIS ship density zones and disruptions at `cursorMs`.
   */
  public evaluateAt(cursorMs: number, windowMs: number): ShipTrafficReplayResult {
    if (this.frames.length === 0) {
      return { density: [], disruptions: [], source: 'recorded' };
    }

    const first = this.frames[0]!;
    const last = this.frames[this.frames.length - 1]!;

    // Case 1: At or after latest recorded frame
    if (cursorMs >= last.timestamp) {
      const prev = this.frames.length >= 2 ? this.frames[this.frames.length - 2]! : null;
      const prevMap = new Map<string, AisDensityZone>();
      if (prev) {
        for (const z of prev.density) prevMap.set(z.id, z);
      }
      return {
        density: last.density.map((z) => {
          const prevZ = prevMap.get(z.id);
          const changeRate = prevZ ? clamp(z.intensity - prevZ.intensity, -1, 1) : clamp((z.deltaPct || 0) / 100, -1, 1);
          const pulse = computePulseMetrics(z.id, cursorMs, changeRate, z.deltaPct || 0, z.intensity);
          return { ...z, changeRate, ...pulse };
        }),
        disruptions: last.disruptions.map((d) => computeDisruptionPulse(d, cursorMs)),
        source: 'recorded',
      };
    }

    // Case 2: Before earliest recorded frame -> reconstruct density trajectory from deltaPct + diurnal flow
    if (cursorMs <= first.timestamp) {
      return this.synthesizeBeforeAnchor(first, cursorMs, windowMs);
    }

    // Case 3: Strictly between two recorded frames -> smooth density interpolation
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
      return this.synthesizeBeforeAnchor(nextFrame, cursorMs, windowMs);
    }

    const t = clamp((cursorMs - prevFrame.timestamp) / span, 0, 1);
    const density = this.interpolateDensity(prevFrame, nextFrame, cursorMs, t);
    const disruptions = this.interpolateDisruptions(prevFrame, nextFrame, cursorMs, t);

    return {
      density,
      disruptions,
      source: 'interpolated',
    };
  }

  private interpolateDensity(
    prevFrame: ShipTrafficReplayFrame,
    nextFrame: ShipTrafficReplayFrame,
    cursorMs: number,
    t: number,
  ): AnimatedAisDensityZone[] {
    const prevMap = new Map<string, AisDensityZone>();
    for (const z of prevFrame.density) prevMap.set(z.id, z);
    const nextMap = new Map<string, AisDensityZone>();
    for (const z of nextFrame.density) nextMap.set(z.id, z);

    const out: AnimatedAisDensityZone[] = [];
    const seen = new Set<string>();

    for (const [id, z1] of prevMap) {
      seen.add(id);
      const z2 = nextMap.get(id);
      if (z2) {
        const intensity = clamp(z1.intensity + (z2.intensity - z1.intensity) * t, 0.05, 1);
        const deltaPct = Math.round((z1.deltaPct || 0) + ((z2.deltaPct || 0) - (z1.deltaPct || 0)) * t);
        const shipsPerDay =
          typeof z1.shipsPerDay === 'number' && typeof z2.shipsPerDay === 'number'
            ? Math.round(z1.shipsPerDay + (z2.shipsPerDay - z1.shipsPerDay) * t)
            : (z2.shipsPerDay ?? z1.shipsPerDay);
        const changeRate = clamp(z2.intensity - z1.intensity, -1, 1);
        const pulse = computePulseMetrics(id, cursorMs, changeRate, deltaPct, intensity);
        out.push({
          ...z2,
          intensity,
          deltaPct,
          shipsPerDay,
          changeRate,
          ...pulse,
        });
      } else {
        // Zone fading out across the interval
        const intensity = clamp(z1.intensity * (1 - t), 0.05, 1);
        if (intensity > 0.08) {
          const changeRate = clamp(-z1.intensity, -1, 0);
          const pulse = computePulseMetrics(id, cursorMs, changeRate, z1.deltaPct || 0, intensity);
          out.push({ ...z1, intensity, changeRate, ...pulse });
        }
      }
    }

    for (const [id, z2] of nextMap) {
      if (seen.has(id)) continue;
      // Newly emerging density zone ramping in
      const intensity = clamp(z2.intensity * t, 0.05, 1);
      if (intensity > 0.08) {
        const changeRate = clamp(z2.intensity, 0, 1);
        const pulse = computePulseMetrics(id, cursorMs, changeRate, z2.deltaPct || 0, intensity);
        out.push({ ...z2, intensity, changeRate, ...pulse });
      }
    }

    return out;
  }

  private interpolateDisruptions(
    prevFrame: ShipTrafficReplayFrame,
    nextFrame: ShipTrafficReplayFrame,
    cursorMs: number,
    t: number,
  ): AnimatedAisDisruption[] {
    const prevMap = new Map<string, AisDisruptionEvent>();
    for (const d of prevFrame.disruptions) prevMap.set(d.id, d);
    const nextMap = new Map<string, AisDisruptionEvent>();
    for (const d of nextFrame.disruptions) nextMap.set(d.id, d);

    const out: AnimatedAisDisruption[] = [];
    const seen = new Set<string>();

    for (const [id, d1] of prevMap) {
      seen.add(id);
      const d2 = nextMap.get(id);
      if (d2) {
        const changePct = Math.round((d1.changePct || 0) + ((d2.changePct || 0) - (d1.changePct || 0)) * t);
        const vesselCount =
          typeof d1.vesselCount === 'number' && typeof d2.vesselCount === 'number'
            ? Math.round(d1.vesselCount + (d2.vesselCount - d1.vesselCount) * t)
            : (d2.vesselCount ?? d1.vesselCount);
        out.push(computeDisruptionPulse({ ...d2, changePct, vesselCount }, cursorMs));
      } else if (t < 0.75) {
        out.push(computeDisruptionPulse(d1, cursorMs));
      }
    }

    for (const [id, d2] of nextMap) {
      if (seen.has(id)) continue;
      if (t >= 0.25) {
        out.push(computeDisruptionPulse(d2, cursorMs));
      }
    }

    return out;
  }

  private synthesizeBeforeAnchor(
    anchor: ShipTrafficReplayFrame,
    cursorMs: number,
    windowMs: number,
  ): ShipTrafficReplayResult {
    const spanMs = Math.max(60_000, windowMs);
    const dtMs = Math.max(0, anchor.timestamp - cursorMs);
    // 0 at start of window, 1 at anchor timestamp
    const progress = clamp(1 - dtMs / spanMs, 0, 1);

    const density: AnimatedAisDensityZone[] = anchor.density.map((z) => {
      const reportedDelta = clamp(z.deltaPct || 0, -80, 200);
      // Back-calculate baseline intensity at start of window from reported deltaPct
      const factor = 1 + reportedDelta / 100;
      const startIntensity = clamp(z.intensity / Math.max(0.25, factor), 0.1, 1);
      // Gentle diurnal shipping tide tied to longitude & UTC hour so traffic visibly ebbs/flows
      const solarHour = ((cursorMs / 3_600_000) + z.lon / 15) % 24;
      const diurnalMod = Math.sin((solarHour / 24) * Math.PI * 2 + stablePhaseOffset(z.id)) * 0.07;

      const intensity = clamp(startIntensity + (z.intensity - startIntensity) * progress + diurnalMod, 0.1, 1);
      const deltaPct = Math.round(reportedDelta * progress);
      const shipsPerDay =
        typeof z.shipsPerDay === 'number'
          ? Math.max(1, Math.round(z.shipsPerDay * (intensity / Math.max(0.1, z.intensity))))
          : undefined;
      const changeRate = clamp((z.intensity - startIntensity) + diurnalMod * 2, -1, 1);
      const pulse = computePulseMetrics(z.id, cursorMs, changeRate, deltaPct, intensity);

      return {
        ...z,
        intensity,
        deltaPct,
        shipsPerDay,
        changeRate,
        ...pulse,
      };
    });

    const disruptions: AnimatedAisDisruption[] = [];
    for (const d of anchor.disruptions) {
      const lookbackMs = Math.max(1, d.windowHours || 12) * 3_600_000;
      if (dtMs > lookbackMs) continue;
      disruptions.push(computeDisruptionPulse(d, cursorMs));
    }

    return {
      density,
      disruptions,
      source: 'synthesized',
    };
  }
}
