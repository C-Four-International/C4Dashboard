import { fetchUcdpEvents } from '@/services/conflict';
import { fetchHumanConflictEvents } from '@/services/human-conflict';
import type { HumanConflictEvent, UcdpGeoEvent } from '@/types';

export type ConflictTheaterId = 'east-med' | 'iran-centcom' | 'black-sea' | 'taiwan-scs';
export type SignalWarrantCategory = 'AWACS/Patrols' | 'GNSS/EW' | 'EAM/Strategic' | 'Naval/ISR';

export interface UcdpMajorAction {
  id: string;
  ts: number; // Epoch ms (UTC noon for daily events, or exact timestamp)
  dateIso: string; // YYYY-MM-DD
  endDateIso?: string; // Set when multi-day escalation burst is merged
  dateShort: string; // e.g. "Oct 06"
  theaterId: ConflictTheaterId;
  theaterLabel: string;
  theaterShort: string;
  country: string;
  title: string;
  actors: string;
  fatalities: number;
  eventCount: number;
  violenceType: 'state-based' | 'non-state' | 'one-sided' | 'non-fatal-tension';
  actionKind: 'combat' | 'tension';
  signalHints: SignalWarrantCategory[];
  lat: number;
  lon: number;
  source: 'ucdp' | 'ucdp-fallback' | 'tension-intel';
  sourceOriginal?: string;
}

export interface RawGeopoliticalTensionEvent {
  id: string;
  ts: number;
  dateIso: string;
  theaterId: string;
  country: string;
  title: string;
  category?: string;
  severity?: number;
  lat: number;
  lon: number;
  sourceName?: string;
}

export interface UcdpTimelineResult {
  actions: UcdpMajorAction[];
  rawCount: number;
  source: 'ucdp' | 'ucdp-fallback' | 'empty';
  fetchedAt: number;
}

const THEATER_LABELS: Record<ConflictTheaterId, { label: string; short: string }> = {
  'east-med': { label: 'East Med & Levant', short: 'E.MED' },
  'iran-centcom': { label: 'Iran / CENTCOM', short: 'CENTCOM' },
  'black-sea': { label: 'Black Sea / E. Flank', short: 'BLK SEA' },
  'taiwan-scs': { label: 'Taiwan / SCS', short: 'SCS' },
};

const EAST_MED_COUNTRIES = new Set([
  'israel',
  'palestine',
  'state of palestine',
  'gaza',
  'west bank',
  'lebanon',
  'syria',
  'syrian arab republic',
  'jordan',
  'cyprus',
  'egypt',
  'turkey',
  'turkiye',
]);

const IRAN_CENTCOM_COUNTRIES = new Set([
  'iran',
  'islamic republic of iran',
  'iraq',
  'yemen',
  'yemen (north yemen)',
  'saudi arabia',
  'oman',
  'oman / iran',
  'bahrain',
  'qatar',
  'kuwait',
  'united arab emirates',
  'uae',
  'afghanistan',
  'pakistan',
]);

const BLACK_SEA_COUNTRIES = new Set([
  'ukraine',
  'russia',
  'russia (soviet union)',
  'russian federation',
  'belarus',
  'moldova',
  'romania',
  'poland',
  'bulgaria',
  'georgia',
  'armenia',
  'azerbaijan',
  'estonia',
  'latvia',
  'lithuania',
]);

const TAIWAN_SCS_COUNTRIES = new Set([
  'taiwan',
  'china',
  'philippines',
  'vietnam',
  'viet nam',
  'north korea',
  'south korea',
  'japan',
  'myanmar',
  'myanmar (burma)',
  'thailand',
  'malaysia',
  'indonesia',
  'cambodia',
  'laos',
]);

/**
 * Matches belligerents (`side_a`, `side_b`, `actors`) associated with:
 *  - NATO member nations & the United States
 *  - Iran & Israel (including direct state forces & Iran-aligned axis belligerents)
 *  - Ukraine & Russia
 *  - Taiwan & China
 *  - North Korea (DPRK)
 */
const TRACKED_BELLIGERENT_PATTERNS: readonly RegExp[] = [
  // United States & NATO (all 32 NATO members + coalition commands)
  /\b(?:nato|us\s+centcom|centcom|us\s+5th\s+fleet|usaf|us\s+navy|u\.?s\.?\s+(?:military|forces|armed\s+forces|army|marines)|united\s+states(?:\s+of\s+america)?|coalition\s+forces|operation\s+prosperity\s+guardian|raf|royal\s+navy)\b/i,
  /\b(?:albania|belgium|bulgaria|canada|croatia|czechia|czech\s+republic|denmark|estonia|finland|france|french|germany|german|greece|greek|hungary|iceland|italy|italian|latvia|lithuania|luxembourg|montenegro|netherlands|dutch|north\s+macedonia|norway|norwegian|poland|polish|portugal|romania|slovakia|slovenia|spain|spanish|sweden|swedish|turkey|turkiye|türkiye|turkish|united\s+kingdom|britain|british)\b/i,
  // Iran & Israel (state military & Iran-aligned belligerents)
  /\b(?:iran|iranian|irgc|quds\s+force|islamic\s+revolutionary\s+guard|hezbollah|houthi|ansarallah|islamic\s+resistance\s+in\s+iraq|kata['’]?ib\s+hezbollah|israel|israeli|idf)\b/i,
  // Ukraine & Russia
  /\b(?:ukraine|ukrainian|armed\s+forces\s+of\s+ukraine|russia|russian|wagner\s+group|donetsk\s+people['’]?s\s+republic|luhansk\s+people['’]?s\s+republic)\b/i,
  // Taiwan & China
  /\b(?:taiwan|taiwanese|republic\s+of\s+china|china|chinese|people['’]?s\s+liberation\s+army|pla\b|plan\b|plaaf|china\s+coast\s+guard)\b/i,
  // North Korea
  /\b(?:north\s+korea|north\s+korean|dprk|democratic\s+people['’]?s\s+republic\s+of\s+korea|korean\s+people['’]?s\s+army|kpa)\b/i,
];

/**
 * Returns true if any listed belligerent (`side_a`, `side_b`, or `actors`) is
 * associated with NATO/US, Iran/Israel, Ukraine/Russia, Taiwan/China, or North Korea.
 */
export function matchesTrackedBelligerents(input: {
  sideA?: string;
  sideB?: string;
  actors?: readonly string[];
}): boolean {
  const parts: string[] = [];
  if (input.sideA) parts.push(input.sideA);
  if (input.sideB) parts.push(input.sideB);
  if (Array.isArray(input.actors)) {
    for (const actor of input.actors) {
      if (actor) parts.push(actor);
    }
  }
  if (parts.length === 0) return false;
  const combined = parts.join(' | ');
  return TRACKED_BELLIGERENT_PATTERNS.some((pattern) => pattern.test(combined));
}

const SIGNAL_WARRANT_AIR_PATTERN =
  /\b(?:airstrike[s]?|air\s+raid[s]?|fighter\s+jet[s]?|f-16|f-35|f-15|su-\d+|tu-\d+|b-52|b-1b?|b-2|scramble[ds]?|airspace\s+(?:incursion|violation|breach)|crossed?\s+from\s+.*airspace|adiz|median\s+line|bomber[s]?|awacs|air\s+defense[s]?|air\s+defence[s]?|air\s+force|airbase|airfield|drone\s+(?:strike[s]?|attack[s]?|swarm|barrage|shot\s+down|downed)|kamikaze\s+drone|mq-9|reaper|shot\s+down|shoot[s]?\s+down|downed\s+(?:a|an|another)|precision\s+strike[s]?|long-range\s+missile|aerial\s+bombardment)\b/i;

const SIGNAL_WARRANT_STRATEGIC_EAM_PATTERN =
  /\b(?:ballistic\s+missile[s]?|cruise\s+missile[s]?|hypersonic|icbm|slbm|nuclear\s+(?:weapon[s]?|alert|readiness|posture|drill[s]?|exercise[s]?|bomber[s]?|submarine[s]?|test[s]?|facility|site)|strategic\s+bomber|us\s+centcom|centcom|irgc\s+leadership|weapons\s+facilit(?:y|ies)|underground\s+(?:munition|facilit)|early-warning\s+radar|retaliatory\s+ballistic|missile\s+(?:launch(?:es|ed)?|barrage|volley|test[s]?|fired|strike[s]?)|anti-ship\s+missile|surface-to-air\s+missile|coalition\s+strikes|b-52|b-2)\b/i;

const SIGNAL_WARRANT_GNSS_EW_PATTERN =
  /\b(?:gps\s+jamming|gnss|electronic\s+warfare|radar\s+(?:site|station|destroyed|struck|jamming)|spoofing|drone\s+(?:strike[s]?|attack[s]?|swarm|barrage|clashes)|kamikaze\s+drone|air\s+defense[s]?|air\s+defence[s]?|energy\s+infrastructure|power\s+grid|crimean\s+bridge|kerch\s+bridge|early-warning\s+radar|long-range\s+missile|intercept(?:s|ed|ing|ion)?)\b/i;

const SIGNAL_WARRANT_NAVAL_PATTERN =
  /\b(?:strait\s+of\s+hormuz|red\s+sea|taiwan\s+strait|south\s+china\s+sea|black\s+sea|baltic\s+sea|persian\s+gulf|naval\s+mine[s]?|warship[s]?|destroyer[s]?|frigate[s]?|aircraft\s+carrier|carrier\s+strike|submarine|supertanker|oil\s+tanker|tanker[s]?|maritime\s+engagement|us\s+5th\s+fleet|irgc\s+navy|anti-ship|water\s+cannon|ramm(?:ed|ing)|naval\s+(?:clash|standoff|blockade|drill|exercise)|hodeidah\s+port)\b/i;

const NON_OPERATIONAL_TENSION_CHATTER =
  /\b(?:summons\s+(?:the\s+)?.*ambassador|un\s+investigation|united\s+nations\s+investigation|war\s+crimes|peace\s+(?:talks|negotiations)|memorandum\s+of\s+understanding|\bmou\b|reaffirms\s+that|sanction(?:s|ed)?\s+(?:eight|several|\d+|companies|officials|individuals)|designates?\s+.*as\s+(?:a\s+)?terrorist\s+organization|trilateral\s+meeting|bilateral\s+meeting|secretary-general|health\s+ministry\s+spokesperson|reports?\s+no\s+u\.?s\.?\s+military|president\s+.*says\s+that\s+the\s+ceasefire|announces\s+the\s+closure\s+of\s+.*border\s+crossings|condemns\s+the|urges\s+restraint|travel\s+warning|diplomatic\s+ties|expels?\s+.*diplomat|parliament\s+(?:votes|approves|passes)|court\s+rules|arrested\s+for|indicted|prosecutor|crashes\s+near|security\s+raids?\s+in\s+jenin|arms\s+(?:export\s+)?deal|sign(?:s|ed)?\s+a\s+.*(?:deal|contract|agreement)|defense\s+contract)\b/i;

const LOW_INTENSITY_SKIRMISH_PATTERN =
  /\b(?:security\s+raids?|small[- ]arms|police\s+raid|checkpoint\s+shooting|protest|demonstration|riot)\b/i;

/**
 * Determine which Signal Activity Spikes streams (AWACS/Patrols, GNSS/EW,
 * EAM/Strategic, Naval/ISR) a given military action or tension would warrant.
 */
export function inferWarrantedSignals(input: {
  title?: string;
  actors?: string;
  country?: string;
  fatalities?: number;
  eventCount?: number;
  violenceType?: string;
}): SignalWarrantCategory[] {
  const text = `${input.title || ''} ${input.actors || ''} ${input.country || ''}`;
  const hints: SignalWarrantCategory[] = [];

  if (SIGNAL_WARRANT_AIR_PATTERN.test(text)) hints.push('AWACS/Patrols');
  if (SIGNAL_WARRANT_STRATEGIC_EAM_PATTERN.test(text)) hints.push('EAM/Strategic');
  if (SIGNAL_WARRANT_GNSS_EW_PATTERN.test(text)) hints.push('GNSS/EW');
  if (SIGNAL_WARRANT_NAVAL_PATTERN.test(text)) hints.push('Naval/ISR');

  // High-intensity state-based military operations also drive AWACS/ISR/EW surges
  // even when UCDP GED only provides actor names ("Government of Ukraine vs Government of Russia")
  const deaths = Number(input.fatalities) || 0;
  const count = Number(input.eventCount) || 0;
  if (hints.length === 0 && input.violenceType === 'state-based' && (deaths >= 25 || count >= 4)) {
    hints.push('AWACS/Patrols', 'GNSS/EW');
    if (deaths >= 50 || /\b(?:united\s+states|nato|iran|israel|china|taiwan|north\s+korea)\b/i.test(text)) {
      hints.push('EAM/Strategic');
    }
  }

  return hints;
}

/**
 * Returns true only if a non-fatal tension headline represents an operational
 * military/aerospace/maritime/strategic action that would warrant a spike in
 * AWACS, patrols, GNSS blackouts, or EAM broadcasts.
 */
export function isSignalWarrantingTensionTitle(title: string): boolean {
  if (!title || NON_OPERATIONAL_TENSION_CHATTER.test(title) || LOW_INTENSITY_SKIRMISH_PATTERN.test(title)) {
    return false;
  }
  return (
    SIGNAL_WARRANT_AIR_PATTERN.test(title) ||
    SIGNAL_WARRANT_STRATEGIC_EAM_PATTERN.test(title) ||
    SIGNAL_WARRANT_GNSS_EW_PATTERN.test(title) ||
    SIGNAL_WARRANT_NAVAL_PATTERN.test(title)
  );
}

/**
 * Returns true only if a fatal UCDP military action warrants a spike in
 * AWACS, ISR/patrols, GNSS jamming/blackouts, or EAM broadcasts.
 */
export function isSignalWarrantingUcdpAction(action: {
  title: string;
  actors: string;
  country: string;
  fatalities: number;
  eventCount: number;
  violenceType: string;
}): boolean {
  if (action.violenceType !== 'state-based') return false;
  const combined = `${action.title} ${action.actors}`;
  if (LOW_INTENSITY_SKIRMISH_PATTERN.test(combined) || NON_OPERATIONAL_TENSION_CHATTER.test(combined)) {
    return false;
  }

  // Strategic air / missile / naval / EW / nuclear operations warrant signals at lower casualty thresholds
  const hasExplicitSignalOp =
    SIGNAL_WARRANT_AIR_PATTERN.test(combined) ||
    SIGNAL_WARRANT_STRATEGIC_EAM_PATTERN.test(combined) ||
    SIGNAL_WARRANT_GNSS_EW_PATTERN.test(combined) ||
    SIGNAL_WARRANT_NAVAL_PATTERN.test(combined);
  if (hasExplicitSignalOp && (action.fatalities >= 10 || action.eventCount >= 2)) {
    return true;
  }

  // High-intensity state-on-state / interstate offensives (e.g. UCDP GED actor-only rows)
  return action.fatalities >= 25 || action.eventCount >= 4;
}

/**
 * Map a conflict event's country, text context, and coordinates to one of the
 * 4 tracked Signal Activity Spikes theaters.
 */
export function classifyConflictTheater(input: {
  country?: string;
  text?: string;
  lat?: number;
  lon?: number;
}): ConflictTheaterId | null {
  const countryNorm = (input.country || '').trim().toLowerCase();
  const textNorm = (input.text || '').toLowerCase();

  if (countryNorm) {
    if (EAST_MED_COUNTRIES.has(countryNorm)) return 'east-med';
    if (IRAN_CENTCOM_COUNTRIES.has(countryNorm)) return 'iran-centcom';
    if (BLACK_SEA_COUNTRIES.has(countryNorm)) return 'black-sea';
    if (TAIWAN_SCS_COUNTRIES.has(countryNorm)) return 'taiwan-scs';
  }

  // Secondary keyword check for cross-border/maritime descriptions
  if (/\b(?:gaza|hezbollah|idf|levant|southern lebanon|golan|west bank|beirut|damascus|idlib)\b/.test(textNorm)) {
    return 'east-med';
  }
  if (/\b(?:irgc|houthi|hormuz|persian gulf|centcom|red sea|hodeidah|sanaa|tehran|isfahan|baghdad)\b/.test(textNorm)) {
    return 'iran-centcom';
  }
  if (/\b(?:ukraine|donetsk|kharkiv|crimea|kursk|black sea|pokrovsk|chasiv yar|russian armed forces)\b/.test(textNorm)) {
    return 'black-sea';
  }
  if (/\b(?:taiwan|south china sea|bashi channel|spratly|scarborough|pla |north korea|dprk|korean peninsula|kpa)\b/.test(textNorm)) {
    return 'taiwan-scs';
  }

  // Bounding-box fallback using lat/lon
  const lat = Number(input.lat);
  const lon = Number(input.lon);
  if (Number.isFinite(lat) && Number.isFinite(lon) && (lat !== 0 || lon !== 0)) {
    if (lat >= 29 && lat <= 37.5 && lon >= 25 && lon <= 38.5) return 'east-med';
    if (lat >= 12 && lat <= 42 && lon >= 38.5 && lon <= 66) return 'iran-centcom';
    if (lat >= 40 && lat <= 65 && lon >= 10 && lon <= 45) return 'black-sea';
    if (lat >= 5 && lat <= 32 && lon >= 94 && lon <= 132) return 'taiwan-scs';
  }

  return null;
}

interface NormalizedCandidate {
  id: string;
  ts: number;
  dateIso: string;
  theaterId: ConflictTheaterId;
  country: string;
  title: string;
  actors: string;
  fatalities: number;
  significance: number;
  violenceType: 'state-based' | 'non-state' | 'one-sided' | 'non-fatal-tension';
  actionKind: 'combat' | 'tension';
  lat: number;
  lon: number;
  source: 'ucdp' | 'ucdp-fallback' | 'tension-intel';
  sourceOriginal?: string;
}

function formatShortUtcDate(ts: number): string {
  return new Date(ts).toLocaleDateString('en-US', {
    month: 'short',
    day: '2-digit',
    timeZone: 'UTC',
  });
}

function normalizeUcdpGeoEvents(
  events: readonly UcdpGeoEvent[],
  minTs: number,
  maxTs: number,
): NormalizedCandidate[] {
  const out: NormalizedCandidate[] = [];
  for (const ev of events) {
    if (!ev.date_start) continue;
    const dateIso = ev.date_start.slice(0, 10);
    // Anchor date-only UCDP entries to 12:00Z so they sit centered in the day's buckets
    const ts = ev.date_start.includes('T')
      ? Date.parse(ev.date_start)
      : Date.parse(`${dateIso}T12:00:00Z`);
    if (!Number.isFinite(ts) || ts < minTs || ts > maxTs) continue;

    // Only retain state-based military actions (non-state/one-sided don't trigger AWACS/EAM/GNSS surges)
    const deaths = Math.max(0, Number(ev.deaths_best) || 0);
    if (ev.type_of_violence !== 'state-based') continue;

    // Filter to belligerents associated with NATO/US, Iran/Israel, Ukraine/Russia, Taiwan/China, or North Korea
    if (!matchesTrackedBelligerents({ sideA: ev.side_a, sideB: ev.side_b })) continue;

    const actors = [ev.side_a, ev.side_b].filter(Boolean).join(' vs ');
    const theaterId = classifyConflictTheater({
      country: ev.country,
      text: `${actors} ${ev.source_original || ''}`,
      lat: ev.latitude,
      lon: ev.longitude,
    });
    if (!theaterId) continue;

    out.push({
      id: ev.id || `ucdp-${theaterId}-${dateIso}`,
      ts,
      dateIso,
      theaterId,
      country: ev.country || THEATER_LABELS[theaterId].label,
      title: actors || `Armed engagement in ${ev.country}`,
      actors: actors || ev.country,
      fatalities: deaths,
      significance: Math.min(10, Math.max(1, Math.ceil(deaths / 5))),
      violenceType: ev.type_of_violence,
      actionKind: 'combat',
      lat: ev.latitude,
      lon: ev.longitude,
      source: 'ucdp',
      sourceOriginal: ev.source_original || undefined,
    });
  }
  return out;
}

function normalizeHumanConflictFallback(
  events: readonly HumanConflictEvent[],
  minTs: number,
  maxTs: number,
): NormalizedCandidate[] {
  const out: NormalizedCandidate[] = [];
  for (const ev of events) {
    if (ev.category === 'protests' || ev.category === 'riots') continue;
    const ts = Date.parse(ev.date);
    if (!Number.isFinite(ts) || ts < minTs || ts > maxTs) continue;

    const dateIso = new Date(ts).toISOString().slice(0, 10);
    // Filter to belligerents associated with NATO/US, Iran/Israel, Ukraine/Russia, Taiwan/China, or North Korea
    if (!matchesTrackedBelligerents({ actors: ev.actors })) continue;

    const actors = Array.isArray(ev.actors) && ev.actors.length > 0
      ? ev.actors.join(' vs ')
      : ev.location || ev.country;
    const theaterId = classifyConflictTheater({
      country: ev.country,
      text: `${ev.title} ${ev.location} ${actors}`,
      lat: ev.lat,
      lon: ev.lon,
    });
    if (!theaterId) continue;

    out.push({
      id: ev.id,
      ts,
      dateIso,
      theaterId,
      country: ev.country || THEATER_LABELS[theaterId].label,
      title: ev.title,
      actors,
      fatalities: Math.max(0, Number(ev.fatalities) || 0),
      significance: Math.max(1, Number(ev.significance) || 1),
      violenceType: ev.subcategory === 'non-state' ? 'non-state' : 'state-based',
      actionKind: 'combat',
      lat: ev.lat,
      lon: ev.lon,
      source: ev.source === 'ucdp' ? 'ucdp' : 'ucdp-fallback',
      sourceOriginal: ev.notes,
    });
  }
  return out;
}

/**
 * Aggregate normalized conflict events into decluttered, major military action timestamps
 * color-coded by theater for overlay on the Signal Activity Spikes timeline.
 */
export function selectMajorUcdpActions(
  candidates: readonly NormalizedCandidate[],
  options?: {
    maxPerTheater?: number;
    maxTotal?: number;
    mergeGapDays?: number;
  },
): UcdpMajorAction[] {
  if (!candidates.length) return [];

  const maxPerTheater = options?.maxPerTheater ?? 7;
  const maxTotal = options?.maxTotal ?? 24;
  const mergeGapMs = (options?.mergeGapDays ?? 3) * 24 * 60 * 60 * 1000;

  // 1. Group by (theaterId, dateIso) so multiple reports from the same day/theater merge cleanly
  const dailyGroups = new Map<
    string,
    {
      theaterId: ConflictTheaterId;
      dateIso: string;
      totalFatalities: number;
      eventCount: number;
      lead: NormalizedCandidate;
      hasStateBased: boolean;
    }
  >();

  for (const c of candidates) {
    const key = `${c.theaterId}:${c.dateIso}`;
    const existing = dailyGroups.get(key);
    if (!existing) {
      dailyGroups.set(key, {
        theaterId: c.theaterId,
        dateIso: c.dateIso,
        totalFatalities: c.fatalities,
        eventCount: 1,
        lead: c,
        hasStateBased: c.violenceType === 'state-based',
      });
    } else {
      existing.totalFatalities += c.fatalities;
      existing.eventCount += 1;
      if (c.violenceType === 'state-based') existing.hasStateBased = true;
      if (
        c.fatalities > existing.lead.fatalities ||
        (c.fatalities === existing.lead.fatalities && c.significance > existing.lead.significance)
      ) {
        existing.lead = c;
      }
    }
  }

  // 2. Per theater: merge consecutive escalation bursts within mergeGapMs and select top major actions
  const byTheater = new Map<ConflictTheaterId, Array<UcdpMajorAction & { score: number }>>();

  const dailyList = Array.from(dailyGroups.values()).sort((a, b) => a.lead.ts - b.lead.ts);

  for (const day of dailyList) {
    const meta = THEATER_LABELS[day.theaterId];
    const score =
      day.totalFatalities * 1.5 +
      day.eventCount * 4 +
      day.lead.significance * 3 +
      (day.hasStateBased ? 12 : 0);

    const action: UcdpMajorAction & { score: number } = {
      id: `${day.lead.actionKind === 'tension' ? 'tension' : 'ucdp'}-act-${day.theaterId}-${day.dateIso}`,
      ts: day.lead.ts,
      dateIso: day.dateIso,
      dateShort: formatShortUtcDate(day.lead.ts),
      theaterId: day.theaterId,
      theaterLabel: meta.label,
      theaterShort: meta.short,
      country: day.lead.country,
      title: day.lead.title,
      actors: day.lead.actors,
      fatalities: day.totalFatalities,
      eventCount: day.eventCount,
      violenceType: day.lead.actionKind === 'tension'
        ? 'non-fatal-tension'
        : day.hasStateBased
          ? 'state-based'
          : day.lead.violenceType,
      actionKind: day.lead.actionKind,
      signalHints: inferWarrantedSignals({
        title: day.lead.title,
        actors: day.lead.actors,
        country: day.lead.country,
        fatalities: day.totalFatalities,
        eventCount: day.eventCount,
        violenceType: day.lead.actionKind === 'tension' ? 'non-fatal-tension' : 'state-based',
      }),
      lat: day.lead.lat,
      lon: day.lead.lon,
      source: day.lead.source,
      sourceOriginal: day.lead.sourceOriginal,
      score,
    };

    const list = byTheater.get(day.theaterId) ?? [];
    const prev = list[list.length - 1];

    // Collapse adjacent multi-day bursts in the same theater into the peak timestamp
    if (prev && action.ts - prev.ts <= mergeGapMs) {
      const mergedFatalities = prev.fatalities + action.fatalities;
      const mergedEvents = prev.eventCount + action.eventCount;
      const endDateIso = action.dateIso > (prev.endDateIso || prev.dateIso) ? action.dateIso : prev.endDateIso;
      if (action.score > prev.score) {
        list[list.length - 1] = {
          ...action,
          fatalities: mergedFatalities,
          eventCount: mergedEvents,
          endDateIso: endDateIso !== action.dateIso ? endDateIso : undefined,
          score: Math.max(prev.score, action.score) + mergedFatalities * 0.2,
        };
      } else {
        prev.fatalities = mergedFatalities;
        prev.eventCount = mergedEvents;
        if (endDateIso && endDateIso !== prev.dateIso) {
          prev.endDateIso = endDateIso;
        }
        prev.score += action.fatalities * 0.2;
      }
    } else {
      list.push(action);
    }

    byTheater.set(day.theaterId, list);
  }

  // 3. Pick only actions that warrant AWACS/patrols, GNSS blackouts, or EAM spikes, capped per theater
  const selected: Array<UcdpMajorAction & { score: number }> = [];
  for (const [, theaterActions] of byTheater) {
    const warranted = theaterActions
      .map((a) => ({
        ...a,
        signalHints: inferWarrantedSignals(a),
      }))
      .filter((a) =>
        a.actionKind === 'tension'
          ? isSignalWarrantingTensionTitle(a.title) && a.signalHints.length > 0
          : isSignalWarrantingUcdpAction(a) && a.signalHints.length > 0,
      );

    const topForTheater = warranted
      .slice()
      .sort((a, b) => b.score - a.score)
      .slice(0, maxPerTheater);
    selected.push(...topForTheater);
  }

  return selected
    .sort((a, b) => b.score - a.score)
    .slice(0, maxTotal)
    .sort((a, b) => a.ts - b.ts)
    .map(({ score: _score, ...action }) => action);
}

const TIMELINE_CACHE_TTL_MS = 10 * 60 * 1000; // Matches ucdpBreaker 10m TTL
let cachedResult: { windowKey: string; result: UcdpTimelineResult } | null = null;
let inFlightPromise: Promise<UcdpTimelineResult> | null = null;

/**
 * Fetch major military action timestamps for the Signal Activity Spikes timeline
 * from the pre-existing UCDP API hook (`fetchUcdpEvents`), with graceful fallback
 * to `fetchHumanConflictEvents` (UCDP-backed proxy) if UCDP GED has no events in
 * the active 6-month chart window.
 */
export async function fetchUcdpTimelineActions(options?: {
  minTs?: number;
  maxTs?: number;
}): Promise<UcdpTimelineResult> {
  const now = Date.now();
  const maxTs = options?.maxTs ?? now + 24 * 60 * 60 * 1000;
  const minTs = options?.minTs ?? now - 180 * 24 * 60 * 60 * 1000;
  const windowKey = `${Math.floor(minTs / 3600000)}:${Math.floor(maxTs / 3600000)}`;

  if (
    cachedResult &&
    cachedResult.windowKey === windowKey &&
    now - cachedResult.result.fetchedAt < TIMELINE_CACHE_TTL_MS
  ) {
    return cachedResult.result;
  }

  if (inFlightPromise) {
    return inFlightPromise;
  }

  inFlightPromise = (async (): Promise<UcdpTimelineResult> => {
    // 1. Primary: Pre-existing UCDP API hook (ucdpBreaker cached)
    try {
      const ucdpResp = await fetchUcdpEvents();
      if (ucdpResp.data && ucdpResp.data.length > 0) {
        const candidates = normalizeUcdpGeoEvents(ucdpResp.data, minTs, maxTs);
        if (candidates.length > 0) {
          const actions = selectMajorUcdpActions(candidates);
          const result: UcdpTimelineResult = {
            actions,
            rawCount: candidates.length,
            source: 'ucdp',
            fetchedAt: Date.now(),
          };
          cachedResult = { windowKey, result };
          return result;
        }
      }
    } catch {
      // Fall through to UCDP-backed human conflict hook
    }

    // 2. Fallback: Pre-existing UCDP-backed human-conflict hook (when GED lags current 6mo window)
    try {
      const conflictEvents = await fetchHumanConflictEvents({ days: 180, limit: 300 });
      if (conflictEvents.length > 0) {
        const candidates = normalizeHumanConflictFallback(conflictEvents, minTs, maxTs);
        if (candidates.length > 0) {
          const actions = selectMajorUcdpActions(candidates);
          const hasPureUcdp = actions.some((a) => a.source === 'ucdp');
          const result: UcdpTimelineResult = {
            actions,
            rawCount: candidates.length,
            source: hasPureUcdp ? 'ucdp' : 'ucdp-fallback',
            fetchedAt: Date.now(),
          };
          cachedResult = { windowKey, result };
          return result;
        }
      }
    } catch {
      // Graceful empty degradation
    }

    return {
      actions: [],
      rawCount: 0,
      source: 'empty',
      fetchedAt: Date.now(),
    };
  })().finally(() => {
    inFlightPromise = null;
  });

  return inFlightPromise;
}

/**
 * Pure helper exposed for unit testing directly against raw UcdpGeoEvent arrays.
 */
export function buildMajorUcdpActionsFromRaw(
  events: readonly UcdpGeoEvent[],
  minTs: number,
  maxTs: number,
): UcdpMajorAction[] {
  const candidates = normalizeUcdpGeoEvents(events, minTs, maxTs);
  return selectMajorUcdpActions(candidates);
}

const VALID_THEATER_IDS: ReadonlySet<string> = new Set([
  'east-med',
  'iran-centcom',
  'black-sea',
  'taiwan-scs',
]);

/**
 * Normalize raw non-fatal geopolitical tension events using the exact same tracked-belligerent
 * and 4-theater filtering guidelines as UCDP combat actions.
 */
export function buildMajorTensionActionsFromRaw(
  events: readonly RawGeopoliticalTensionEvent[],
  minTs: number,
  maxTs: number,
): UcdpMajorAction[] {
  const candidates: NormalizedCandidate[] = [];

  for (const ev of events) {
    if (!ev || !ev.title) continue;
    const ts = Number(ev.ts) || Date.parse(`${ev.dateIso}T12:00:00Z`);
    if (!Number.isFinite(ts) || ts < minTs || ts > maxTs) continue;

    // Enforce exact same tracked belligerent & signal-warrant filters
    if (!matchesTrackedBelligerents({ sideA: ev.title, sideB: ev.country })) continue;
    if (!isSignalWarrantingTensionTitle(ev.title)) continue;

    const theaterId = VALID_THEATER_IDS.has(ev.theaterId)
      ? (ev.theaterId as ConflictTheaterId)
      : classifyConflictTheater({
          country: ev.country,
          text: ev.title,
          lat: ev.lat,
          lon: ev.lon,
        });
    if (!theaterId) continue;

    const dateIso = ev.dateIso || new Date(ts).toISOString().slice(0, 10);
    candidates.push({
      id: ev.id || `tension-${theaterId}-${dateIso}`,
      ts,
      dateIso,
      theaterId,
      country: ev.country || THEATER_LABELS[theaterId].label,
      title: ev.title,
      actors: ev.sourceName || 'Geopolitical Tension',
      fatalities: 0,
      significance: Math.max(1, Math.min(10, Number(ev.severity) || 6)),
      violenceType: 'non-fatal-tension',
      actionKind: 'tension',
      lat: Number(ev.lat) || 0,
      lon: Number(ev.lon) || 0,
      source: 'tension-intel',
      sourceOriginal: ev.sourceName,
    });
  }

  return selectMajorUcdpActions(candidates, {
    maxPerTheater: 6,
    maxTotal: 22,
    mergeGapDays: 4,
  });
}

const TENSIONS_STORAGE_KEY = 'wm:geopolitical-tensions:v3';
const TENSIONS_CLIENT_TTL_MS = 60 * 60 * 1000; // 60 min client cache (matches server 6h sync)
let cachedTensions: { cachedAt: number; events: RawGeopoliticalTensionEvent[] } | null = null;
let inFlightTensions: Promise<RawGeopoliticalTensionEvent[]> | null = null;

function readStoredTensions(): { cachedAt: number; events: RawGeopoliticalTensionEvent[] } | null {
  try {
    const raw = localStorage.getItem(TENSIONS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { cachedAt?: number; events?: RawGeopoliticalTensionEvent[] };
    if (typeof parsed.cachedAt === 'number' && Array.isArray(parsed.events) && parsed.events.length > 0) {
      return { cachedAt: parsed.cachedAt, events: parsed.events };
    }
  } catch {}
  return null;
}

async function fetchRawTensionEvents(days = 180): Promise<RawGeopoliticalTensionEvent[]> {
  const now = Date.now();
  if (cachedTensions && cachedTensions.events.length > 0 && now - cachedTensions.cachedAt < TENSIONS_CLIENT_TTL_MS) {
    return cachedTensions.events;
  }

  const stored = readStoredTensions();
  if (stored && stored.events.length > 0 && now - stored.cachedAt < TENSIONS_CLIENT_TTL_MS) {
    cachedTensions = stored;
    return stored.events;
  }

  if (inFlightTensions) return inFlightTensions;

  inFlightTensions = (async () => {
    const urls: string[] = [`/api/geopolitical-tensions?days=${encodeURIComponent(String(days))}`];
    const ovhGraphUrl = (import.meta.env.VITE_OVH_SPIKES_GRAPH_URL as string | undefined)?.trim();
    if (ovhGraphUrl) {
      urls.push(`${ovhGraphUrl.replace(/\/$/, '')}/geopolitical-tensions.json`);
    }
    urls.push('/data/geopolitical-tensions.json');

    for (const url of urls) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 20_000);
      try {
        const res = await fetch(url, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        });
        if (!res.ok) continue;
        const json = (await res.json()) as { events?: RawGeopoliticalTensionEvent[] };
        if (Array.isArray(json?.events) && json.events.length > 0) {
          const entry = { cachedAt: Date.now(), events: json.events };
          cachedTensions = entry;
          try {
            localStorage.setItem(TENSIONS_STORAGE_KEY, JSON.stringify(entry));
          } catch {}
          return json.events;
        }
      } catch {
        // Try next candidate
      } finally {
        clearTimeout(timer);
      }
    }

    return cachedTensions?.events ?? stored?.events ?? [];
  })().finally(() => {
    inFlightTensions = null;
  });

  return inFlightTensions;
}

export async function fetchGeopoliticalTensionActions(options?: {
  minTs?: number;
  maxTs?: number;
}): Promise<UcdpMajorAction[]> {
  const now = Date.now();
  const maxTs = options?.maxTs ?? now + 24 * 60 * 60 * 1000;
  const minTs = options?.minTs ?? now - 180 * 24 * 60 * 60 * 1000;
  const raw = await fetchRawTensionEvents(180);
  return buildMajorTensionActionsFromRaw(raw, minTs, maxTs);
}
