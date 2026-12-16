export interface ThreatScoreVisualStyle {
  level: 'low' | 'medium' | 'high' | 'critical' | 'extreme';
  label: string;
  rgb: [number, number, number];
  hex: string;
  haloAlpha: number;
  fillAlpha: number;
  strokeAlpha: number;
  coreAlpha: number;
  radiusPx: number;
}

/**
 * Computes subtle, non-intrusive visual styling for regional threat score beacons
 * across dark and light map themes.
 */
export function getThreatScoreVisualStyle(
  score: number,
  isLight: boolean = false,
): ThreatScoreVisualStyle {
  const t = Number.isFinite(score) ? Math.max(0, score) : 0;
  // Compact, refined pixel radius (4.5px Low -> 9.5px Extreme) instead of chunky 14-32px icons
  const radiusPx = Math.max(4.5, Math.min(9.5, 4.5 + Math.log1p(t) * 2.8));

  if (t < 0.5) {
    return {
      level: 'low',
      label: 'Low',
      rgb: isLight ? [16, 185, 129] : [52, 211, 153],
      hex: isLight ? '#10b981' : '#34d399',
      haloAlpha: isLight ? 22 : 24,
      fillAlpha: isLight ? 42 : 46,
      strokeAlpha: isLight ? 175 : 180,
      coreAlpha: isLight ? 210 : 215,
      radiusPx,
    };
  }
  if (t < 1.0) {
    return {
      level: 'medium',
      label: 'Medium',
      rgb: isLight ? [217, 119, 6] : [251, 191, 36],
      hex: isLight ? '#d97706' : '#fbbf24',
      haloAlpha: isLight ? 28 : 30,
      fillAlpha: isLight ? 52 : 56,
      strokeAlpha: isLight ? 190 : 195,
      coreAlpha: isLight ? 225 : 225,
      radiusPx,
    };
  }
  if (t < 1.5) {
    return {
      level: 'high',
      label: 'High',
      rgb: isLight ? [234, 88, 12] : [251, 146, 60],
      hex: isLight ? '#ea580c' : '#fb923c',
      haloAlpha: isLight ? 34 : 36,
      fillAlpha: isLight ? 62 : 66,
      strokeAlpha: isLight ? 205 : 210,
      coreAlpha: isLight ? 235 : 235,
      radiusPx,
    };
  }
  if (t < 3.0) {
    return {
      level: 'critical',
      label: 'Critical',
      rgb: isLight ? [220, 38, 38] : [239, 68, 68],
      hex: isLight ? '#dc2626' : '#ef4444',
      haloAlpha: isLight ? 40 : 44,
      fillAlpha: isLight ? 72 : 78,
      strokeAlpha: isLight ? 215 : 220,
      coreAlpha: isLight ? 240 : 240,
      radiusPx,
    };
  }
  return {
    level: 'extreme',
    label: 'Extreme',
    rgb: isLight ? [190, 18, 60] : [225, 29, 72],
    hex: isLight ? '#be123c' : '#e11d48',
    haloAlpha: isLight ? 46 : 52,
    fillAlpha: isLight ? 82 : 90,
    strokeAlpha: isLight ? 225 : 232,
    coreAlpha: isLight ? 245 : 245,
    radiusPx,
  };
}
