import type { NewsItem, RegionalThreat, RegionalThreatEventSummary } from '@/types';
import { classifyByKeyword } from './threat-classifier';
import { SITE_VARIANT } from '@/config';

// Maps source names to C_i credibility multipliers (0.1 to 1.0)
export function getCredibility(source: string): number {
  if (!source) return 0.5;
  const lower = source.toLowerCase();

  // Primary / Major News Outlets (1.0)
  if (
    lower.includes('reuters') ||
    lower.includes('associated press') ||
    lower.includes('ap') ||
    lower.includes('bbc') ||
    lower.includes('bloomberg') ||
    lower.includes('nytimes') ||
    lower.includes('wall street journal') ||
    lower.includes('wsj') ||
    lower.includes('financial times')
  ) {
    return 1.0;
  }

  // Major Networks / Secondary Sources (0.8)
  if (
    lower.includes('cnn') ||
    lower.includes('msnbc') ||
    lower.includes('al jazeera') ||
    lower.includes('guardian') ||
    lower.includes('nbc') ||
    lower.includes('cbs') ||
    lower.includes('abc')
  ) {
    return 0.8;
  }

  // Known reliable aggregators / local major sources (0.6)
  if (
    lower.includes('npr') ||
    lower.includes('pbs') ||
    lower.includes('washington post') ||
    lower.includes('telegraph')
  ) {
    return 0.6;
  }

  // Default for unknown sources
  return 0.5;
}

// Maps ThreatLevel string to Severity S_i (1 to 10)
export function getSeverityScore(level: string): number {
  switch (level) {
    case 'critical':
      return 10;
    case 'high':
      return 8;
    case 'medium':
      return 5;
    case 'low':
      return 2;
    case 'info':
    default:
      return 1;
  }
}

export { getThreatScoreVisualStyle, type ThreatScoreVisualStyle } from '@/utils/threat-score-style';

// Calculates aggregate threat scores based on the formula:
// T = log10(V + 1) * ( Sum( S_i * C_i * e^(-lambda * t_i) ) / V )
export function calculateRegionalThreats(
  newsLocations: Array<{ lat: number; lon: number; title: string; threatLevel: string; timestamp?: Date; items?: NewsItem[] }>,
  currentTimeMs: number = Date.now()
): RegionalThreat[] {
  const lambda = 0.05; // Time decay constant (halves every ~14 hours)
  const MS_PER_HOUR = 60 * 60 * 1000;

  const results: RegionalThreat[] = [];

  for (const location of newsLocations) {
    const items = location.items || [];
    const V = items.length;
    
    // If no individual items are available, fallback to a single placeholder calculation
    // based on the cluster's high-level attributes
    if (V === 0) {
      const timestampMs = location.timestamp ? new Date(location.timestamp).getTime() : currentTimeMs;
      let ageMs = currentTimeMs - (isNaN(timestampMs) ? currentTimeMs : timestampMs);
      if (ageMs < 0) ageMs = 0;
      const t_i = ageMs / MS_PER_HOUR;

      const level = location.threatLevel || 'info';
      const S_i = getSeverityScore(level);
      const C_i = 0.6; // slightly elevated default credibility for a clustered event

      // V = 1 -> log10(2) * (S_i * C_i * exp(-lambda * t_i) / 1)
      const contribution = S_i * C_i * Math.exp(-lambda * t_i);
      const T = Math.log10(2) * contribution;

      if (T > 0.01 && !isNaN(T)) {
        const pubDate = !isNaN(timestampMs) ? new Date(timestampMs) : undefined;
        results.push({
          lat: location.lat,
          lon: location.lon,
          locationName: location.title,
          threatScore: T,
          eventCount: 1,
          peakThreatLevel: level,
          avgCredibility: C_i,
          ...(pubDate ? { latestTimestamp: pubDate } : {}),
          topEvents: [
            {
              title: location.title || 'Regional intelligence signal',
              source: 'Aggregated Intelligence',
              threatLevel: level,
              severityScore: S_i,
              credibility: C_i,
              ageHours: t_i,
              contribution,
              ...(pubDate ? { pubDate } : {}),
            },
          ],
        });
      }
      continue;
    }

    let sum = 0;
    let credibilitySum = 0;
    let peakSeverity = 0;
    let peakThreatLevel = location.threatLevel || 'info';
    let latestMs = 0;
    const eventSummaries: RegionalThreatEventSummary[] = [];

    for (const item of items) {
      // Age in hours
      const pubDateMs = item.pubDate ? new Date(item.pubDate).getTime() : currentTimeMs;
      let ageMs = currentTimeMs - (isNaN(pubDateMs) ? currentTimeMs : pubDateMs);
      if (ageMs < 0) ageMs = 0; // Prevent negative time
      const t_i = ageMs / MS_PER_HOUR;
      if (!isNaN(pubDateMs) && pubDateMs > latestMs) {
        latestMs = pubDateMs;
      }

      const title = item.title || location.title || '';
      const threat = item.threat || classifyByKeyword(title, SITE_VARIANT);
      const level = threat?.level || 'info';
      const S_i = getSeverityScore(level);
      const C_i = getCredibility(item.source || '');

      if (S_i > peakSeverity) {
        peakSeverity = S_i;
        peakThreatLevel = level;
      }
      credibilitySum += C_i;

      const term = S_i * C_i * Math.exp(-lambda * t_i);
      if (!isNaN(term)) {
        sum += term;
        eventSummaries.push({
          title,
          source: item.source || 'News Feed',
          ...(item.link ? { link: item.link } : {}),
          threatLevel: level,
          severityScore: S_i,
          credibility: C_i,
          ageHours: t_i,
          contribution: term,
          ...(!isNaN(pubDateMs) ? { pubDate: new Date(pubDateMs) } : {}),
        });
      }
    }

    const T = Math.log10(V + 1) * (sum / V);

    if (T > 0.01 && !isNaN(T)) {
      eventSummaries.sort((a, b) => b.contribution - a.contribution);
      results.push({
        lat: location.lat,
        lon: location.lon,
        locationName: location.title,
        threatScore: T,
        eventCount: V,
        peakThreatLevel,
        avgCredibility: credibilitySum / V,
        ...(latestMs > 0 ? { latestTimestamp: new Date(latestMs) } : {}),
        topEvents: eventSummaries.slice(0, 5),
      });
    }
  }

  return results;
}
