const RSS_BASE_URL = 'https://feeds.cfourinternational.org/feeds';

const REGION_FEEDS: Record<string, string[]> = {
  // United States
  'alert-status-us-ca': ['California'],
  'alert-status-us-pnw': ['Oregon', 'Washington', 'Idaho'],
  'alert-status-us-swc': ['Montana', 'North Dakota', 'Minnesota', 'Wyoming', 'South Dakota', 'Iowa', 'Nebraska', 'Nevada', 'Utah', 'Colorado', 'Kansas', 'Missouri', 'Arizona', 'New Mexico', 'Oklahoma'],
  'alert-status-us-ecm': ['Wisconsin', 'Michigan', 'New York', 'Vermont', 'New Hampshire', 'Maine', 'Massachusetts', 'Connecticut', 'Rhode Island', 'Illinois', 'Indiana', 'Ohio', 'Pennsylvania', 'New Jersey', 'Delaware', 'Maryland', 'District of Columbia'],
  'alert-status-us-sth': ['Kentucky', 'West Virginia', 'Virginia', 'Texas', 'Arkansas', 'Tennessee', 'North Carolina', 'Louisiana', 'Mississippi', 'Alabama', 'Georgia', 'South Carolina', 'Florida'],
  // Canada
  'alert-status-ca-atl': ['Prince Edward Island', 'Nova Scotia', 'New Brunswick', 'Newfoundland and Labrador'],
  'alert-status-ca-est': ['Quebec', 'Ontario'],
  'alert-status-ca-ctr': ['Manitoba', 'Saskatchewan'],
  'alert-status-ca-wst': ['Alberta', 'British Columbia'],
  'alert-status-ca-ter': ['Nunavut', 'Northwest Territories', 'Yukon', 'Yukon Territory'],
};

const REGION_LABELS: Record<string, string> = {
  'alert-status-us-ca': 'California',
  'alert-status-us-pnw': 'Pacific Northwest (US)',
  'alert-status-us-swc': 'Southwest & Central US',
  'alert-status-us-ecm': 'East Coast Metropolitan (US)',
  'alert-status-us-sth': 'Southern States (US)',
  'alert-status-ca-atl': 'Atlantic Canada',
  'alert-status-ca-est': 'Eastern Canada',
  'alert-status-ca-ctr': 'Central Canada',
  'alert-status-ca-wst': 'Western Canada',
  'alert-status-ca-ter': 'Canadian Territories',
};

const STATE_TO_FEED: Map<string, string> = new Map();
for (const [feedId, states] of Object.entries(REGION_FEEDS)) {
  for (const state of states) {
    STATE_TO_FEED.set(state.toLowerCase(), feedId);
  }
}

export type AlertColor = 'BLUE' | 'RED' | 'YELLOW' | 'GREEN' | 'NONE';

export interface AlertStatus {
  color: AlertColor;
  regionNames: string[];
}

export interface ParsedFeedAlert {
  color: AlertColor;
  updatedAt: number | null;
  reasons: string[];
  summary: string | null;
  instructions: string | null;
  subSector: string | null;
  sourceLink: string | null;
}

export interface AlertRegionDetail extends ParsedFeedAlert {
  stateName: string;
  regionLabel: string;
  feedId: string;
  feedUrl: string;
  statusText: string;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function normalizeColorToken(raw: string): AlertColor | null {
  const compact = raw.replace(/\s+/g, '').toUpperCase();
  if (compact === 'BLUE') return 'BLUE';
  if (compact === 'RED') return 'RED';
  if (compact === 'YELLOW') return 'YELLOW';
  if (compact === 'GREEN') return 'GREEN';
  return null;
}

function normalizeSpacedColorsInProse(text: string): string {
  return text
    .replace(/\bB\s+L\s+U\s+E\b/gi, 'BLUE')
    .replace(/\bR\s+E\s+D\b/gi, 'RED')
    .replace(/\bY\s+E\s+L\s+L\s+O\s+W\b/gi, 'YELLOW')
    .replace(/\bG\s+R\s+E\s+E\s+N\b/gi, 'GREEN');
}

/**
 * Extracts an explicit alert status color from a Discord/RSS item's title & description.
 * Returns null for general news bulletins that do not declare a status level, and uses
 * strict word/token boundaries so unrelated words like "injured" or "declared" never match RED.
 */
export function parseAlertColorFromItemText(rawText: string): AlertColor | null {
  if (!rawText) return null;
  const decoded = decodeHtmlEntities(rawText);

  // 1. Explicit Discord custom alert emojis (e.g. :BlueAlert:, <:RedAlert:123>, alt=":RedAlert:")
  const emojiMatch = decoded.match(/:(Blue|Red|Yellow|Green)Alert:/i);
  if (emojiMatch?.[1]) {
    return normalizeColorToken(emojiMatch[1]);
  }

  // Strip HTML tags, Discord role/user mentions, markdown asterisks, and URLs
  const cleaned = decoded
    .replace(/<@&?\d+>/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[*_`~]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return null;

  // 2. Explicit spaced-letter status tokens used in C4 Discord alerts (e.g. "B L U E", "R E D")
  const spacedMatch = cleaned.match(
    /(?:^|[^A-Za-z])(B\s+L\s+U\s+E|R\s+E\s+D|Y\s+E\s+L\s+L\s+O\s+W|G\s+R\s+E\s+E\s+N)(?=[^A-Za-z]|$)/i,
  );
  if (spacedMatch?.[1]) {
    return normalizeColorToken(spacedMatch[1]);
  }

  // 3. Explicit condition or status-change declarations (e.g. "Condition Yellow", "downgraded to RED")
  const statusPhraseMatch = cleaned.match(
    /\b(?:CONDITION|ALERT\s+STATUS(?:\s+IS)?|STATUS(?:\s+IS)?|ELEVATED\s+TO|UPGRADED\s+TO|DOWNGRADED\s+TO|STEP(?:PED)?\s+DOWN\s+TO|LOWERED\s+TO|RAISED\s+TO|CHANGED\s+TO|SET\s+TO)\s*[:\-–—]?\s*(BLUE|RED|YELLOW|GREEN)\b/i,
  );
  if (statusPhraseMatch?.[1]) {
    return normalizeColorToken(statusPhraseMatch[1]);
  }

  // 4. Short standalone status posts containing a whole-word color token
  if (cleaned.length <= 80) {
    const wordMatch = cleaned.match(/\b(BLUE|RED|YELLOW|GREEN)\b/i);
    if (wordMatch?.[1]) {
      return normalizeColorToken(wordMatch[1]);
    }
  }

  return null;
}

interface ParsedReasonFields {
  reasons: string[];
  instructions: string | null;
  subSector: string | null;
  hasExplicitReasonBlock: boolean;
}

/**
 * Extracts structured reasons, guidance instructions, and optional sub-sector scope
 * from a Discord/RSS alert status description while stripping boilerplate headers/mentions.
 */
export function parseAlertReasonDetails(rawDescription: string): ParsedReasonFields {
  if (!rawDescription) {
    return { reasons: [], instructions: null, subSector: null, hasExplicitReasonBlock: false };
  }

  const decoded = decodeHtmlEntities(rawDescription);
  const hasExplicitReasonBlock = /\b(?:REASON|INFORMATION)\s*:/i.test(decoded);

  // Clean inline Discord markup while preserving line breaks so multi-line reasons stay distinct
  const sanitized = decoded
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<@&?\d+>/g, '')
    .replace(/<a?:[A-Za-z0-9_]+:\d+>/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/:[A-Za-z0-9_]+:/g, '')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/[*_`~]/g, '');

  const rawLines = sanitized
    .split(/\r?\n/)
    .map((line) => normalizeSpacedColorsInProse(line.replace(/\s+/g, ' ').trim()))
    .filter(Boolean);

  const reasons: string[] = [];
  let instructions: string | null = null;
  let subSector: string | null = null;

  for (let line of rawLines) {
    // Strip empty parentheses left behind after removing emoji tags (e.g. "RED () RED")
    line = line.replace(/\(\s*\)/g, '').replace(/\s+/g, ' ').trim();
    if (!line) continue;

    // Skip Discord channel boilerplate headers/footers
    if (/^CURRENT\s+.*ALERT\s+STATUS$/i.test(line)) continue;
    if (/^(?:ALERT\s+STATUS\s+(?:STEP\s+DOWN|UPDATED?)|MAJOR\s+ALERT|ALERT\s+UPDATE\s+BULLETIN)$/i.test(line)) continue;
    if (/^Take note of channel topic for key\.?$/i.test(line)) continue;
    if (/^REASON\s*:?$/i.test(line)) continue;

    // Skip pure color/condition banner lines (e.g. "RED RED", "Condition Yellow", "Atlantic Canada: Condition Yellow")
    if (/^(?:[A-Za-z\s/&'-]+:\s*)?(?:CONDITION\s+)?(?:BLUE|RED|YELLOW|GREEN)(?:\s+(?:BLUE|RED|YELLOW|GREEN))*\.?$/i.test(line)) {
      continue;
    }

    // Handle combined single-line format ("Atlantic Canada: Condition Yellow Information: ... Instructions: ...")
    const inlineInfoMatch = line.match(/\bInformation\s*:\s*([\s\S]+?)(?=\bInstructions\s*:|$)/i);
    const inlineInstrMatch = line.match(/\bInstructions\s*:\s*([\s\S]+)$/i);
    if (inlineInfoMatch || inlineInstrMatch) {
      if (inlineInfoMatch?.[1]) {
        const infoText = inlineInfoMatch[1].trim();
        if (infoText) reasons.push(infoText);
      }
      if (inlineInstrMatch?.[1]) {
        const instrText = inlineInstrMatch[1].trim();
        if (instrText) instructions = instrText;
      }
      continue;
    }

    // Handle explicit "REASON: ..." inline prefix
    const reasonPrefix = line.match(/^REASON\s*:\s*(.+)$/i);
    if (reasonPrefix?.[1]) {
      reasons.push(reasonPrefix[1].trim());
      continue;
    }

    // Detect sub-sector scope lines (e.g. "Alberta Sub Sector")
    if (/sub[\s-]?sector$/i.test(line) && line.length <= 60) {
      subSector = line;
      continue;
    }

    reasons.push(line);
  }

  return { reasons, instructions, subSector, hasExplicitReasonBlock };
}

interface RawFeedItem {
  index: number;
  timestamp: number;
  title: string;
  description: string;
  link: string | null;
}

function extractRawFeedItems(xmlText: string): RawFeedItem[] {
  const items: RawFeedItem[] = [];

  if (typeof DOMParser !== 'undefined') {
    try {
      const parser = new DOMParser();
      const xmlDoc = parser.parseFromString(xmlText, 'text/xml');
      const rssNodes = Array.from(xmlDoc.getElementsByTagName('item'));
      const entryNodes = rssNodes.length > 0 ? rssNodes : Array.from(xmlDoc.getElementsByTagName('entry'));
      entryNodes.forEach((node, index) => {
        const title = node.getElementsByTagName('title')[0]?.textContent || '';
        const desc =
          node.getElementsByTagName('description')[0]?.textContent ||
          node.getElementsByTagName('summary')[0]?.textContent ||
          node.getElementsByTagName('content')[0]?.textContent ||
          '';
        const linkEl = node.getElementsByTagName('link')[0];
        const link = (linkEl?.textContent || linkEl?.getAttribute('href') || '').trim() || null;
        const pubRaw =
          node.getElementsByTagName('pubDate')[0]?.textContent ||
          node.getElementsByTagName('updated')[0]?.textContent ||
          node.getElementsByTagName('published')[0]?.textContent ||
          '';
        const parsedTs = pubRaw ? Date.parse(pubRaw) : NaN;
        items.push({
          index,
          timestamp: Number.isFinite(parsedTs) ? parsedTs : 0,
          title,
          description: desc,
          link,
        });
      });
      if (items.length > 0) return items;
    } catch {
      // Fall through to regex parser
    }
  }

  // Regex fallback (also used in Node unit tests without DOMParser)
  const itemMatches = xmlText.matchAll(/<(?:item|entry)\b[^>]*>([\s\S]*?)<\/(?:item|entry)>/gi);
  let index = 0;
  for (const match of itemMatches) {
    const block = match[1] || '';
    const title = (block.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '';
    const desc =
      (block.match(/<description[^>]*>([\s\S]*?)<\/description>/i) || [])[1] ||
      (block.match(/<summary[^>]*>([\s\S]*?)<\/summary>/i) || [])[1] ||
      (block.match(/<content[^>]*>([\s\S]*?)<\/content>/i) || [])[1] ||
      '';
    const linkMatch =
      block.match(/<link[^>]*>([\s\S]*?)<\/link>/i)?.[1] ||
      block.match(/<link[^>]*href=["']([^"']+)["']/i)?.[1] ||
      '';
    const pubRaw =
      (block.match(/<pubDate[^>]*>([\s\S]*?)<\/pubDate>/i) || [])[1] ||
      (block.match(/<updated[^>]*>([\s\S]*?)<\/updated>/i) || [])[1] ||
      (block.match(/<published[^>]*>([\s\S]*?)<\/published>/i) || [])[1] ||
      '';
    const parsedTs = pubRaw ? Date.parse(pubRaw.trim()) : NaN;
    items.push({
      index: index++,
      timestamp: Number.isFinite(parsedTs) ? parsedTs : 0,
      title,
      description: desc,
      link: linkMatch.trim() || null,
    });
  }

  return items;
}

function isBriefStatusTransitionLine(line: string): boolean {
  return /\b(?:downgraded|upgraded|step(?:ped)?\s+down|elevated|lowered|raised)\s+to\b/i.test(line)
    && line.length <= 120;
}

/**
 * Parses an RSS/Atom alert feed XML document, sorts items chronologically newest-first
 * by pubDate/updated (since feedgen feeds are not guaranteed to be sorted), and returns
 * the most recent explicit alert status color along with its stated reasons/instructions.
 */
export function extractLatestAlertStatusFromXml(xmlText: string): ParsedFeedAlert {
  const items = extractRawFeedItems(xmlText);
  if (items.length === 0) {
    return {
      color: 'NONE',
      updatedAt: null,
      reasons: [],
      summary: null,
      instructions: null,
      subSector: null,
      sourceLink: null,
    };
  }

  // Sort newest -> oldest; preserve feed order when timestamps match or are missing
  items.sort((a, b) => (b.timestamp - a.timestamp) || (a.index - b.index));

  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    const color = parseAlertColorFromItemText(`${item.title} ${item.description}`);
    if (!color) continue;

    const parsed = parseAlertReasonDetails(item.description);
    let reasons = parsed.reasons;
    let summary: string | null = null;
    let instructions = parsed.instructions;
    let subSector = parsed.subSector;

    // If the newest status post is a short transition notice (e.g. "Alert status has been downgraded to RED.")
    // without its own detailed REASON block, supplement with the baseline reasons from an older post of the same level.
    const isShortTransition =
      !parsed.hasExplicitReasonBlock &&
      reasons.length <= 1 &&
      (reasons.length === 0 || isBriefStatusTransitionLine(reasons[0]!));

    if (isShortTransition) {
      for (let j = i + 1; j < items.length; j++) {
        const older = items[j]!;
        const olderColor = parseAlertColorFromItemText(`${older.title} ${older.description}`);
        if (olderColor !== color) continue;
        const olderParsed = parseAlertReasonDetails(older.description);
        if (olderParsed.reasons.length > 0 && (olderParsed.hasExplicitReasonBlock || olderParsed.reasons.length > 1)) {
          summary = reasons[0] || null;
          reasons = olderParsed.reasons;
          if (!instructions) instructions = olderParsed.instructions;
          if (!subSector) subSector = olderParsed.subSector;
          break;
        }
      }
    }

    return {
      color,
      updatedAt: item.timestamp > 0 ? item.timestamp : null,
      reasons,
      summary,
      instructions,
      subSector,
      sourceLink: item.link,
    };
  }

  return {
    color: 'NONE',
    updatedAt: null,
    reasons: [],
    summary: null,
    instructions: null,
    subSector: null,
    sourceLink: null,
  };
}

export class AlertStatusService {
  private static instance: AlertStatusService;
  private statusMap: Map<string, AlertColor> = new Map();
  private feedDetails: Map<string, ParsedFeedAlert> = new Map();
  private fetchPromise: Promise<boolean> | null = null;
  private lastFetchTime = 0;
  private version = 0;
  private readonly CACHE_TTL_MS = 60 * 1000; // 1 minute

  private constructor() {}

  public static getInstance(): AlertStatusService {
    if (!AlertStatusService.instance) {
      AlertStatusService.instance = new AlertStatusService();
    }
    return AlertStatusService.instance;
  }

  public getVersion(): number {
    return this.version;
  }

  /**
   * Fetches latest alert statuses from all regional feeds.
   * Returns true if any region status or detail changed (so map layers know to rebuild).
   */
  public async fetchStatuses(force = false): Promise<boolean> {
    const now = Date.now();
    if (!force && this.fetchPromise && now - this.lastFetchTime < this.CACHE_TTL_MS) {
      return this.fetchPromise;
    }

    const request = this._fetchAllFeeds().finally(() => {
      if (this.fetchPromise === request) {
        this.lastFetchTime = Date.now();
      }
    });
    this.fetchPromise = request;
    this.lastFetchTime = now;
    return request;
  }

  private async _fetchAllFeeds(): Promise<boolean> {
    const feedIds = Object.keys(REGION_FEEDS);
    // Preserve previous statuses/details for any individual feed that transiently fails
    const newStatusMap = new Map<string, AlertColor>(this.statusMap);
    const newFeedDetails = new Map<string, ParsedFeedAlert>(this.feedDetails);

    const fetchPromises = feedIds.map(async (feedId) => {
      try {
        const targetUrl = `${RSS_BASE_URL}/${feedId}`;
        const proxyUrl = `/api/rss-proxy?url=${encodeURIComponent(targetUrl)}`;
        const fetchOptions: RequestInit = {};
        if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
          fetchOptions.signal = AbortSignal.timeout(10_000);
        }
        const response = await fetch(proxyUrl, fetchOptions);
        if (!response.ok) {
          throw new Error(`HTTP error! status: ${response.status}`);
        }
        const xmlText = await response.text();
        const parsed = extractLatestAlertStatusFromXml(xmlText);
        newFeedDetails.set(feedId, parsed);

        const regions = REGION_FEEDS[feedId];
        if (regions) {
          for (const region of regions) {
            newStatusMap.set(region.toLowerCase(), parsed.color);
          }
        }
      } catch (error) {
        console.error(`Failed to fetch alert status for ${feedId}:`, error);
      }
    });

    await Promise.all(fetchPromises);

    let changed = newStatusMap.size !== this.statusMap.size;
    if (!changed) {
      for (const [k, v] of newStatusMap.entries()) {
        if (this.statusMap.get(k) !== v) {
          changed = true;
          break;
        }
      }
    }
    if (!changed) {
      for (const [feedId, detail] of newFeedDetails.entries()) {
        const prev = this.feedDetails.get(feedId);
        if (!prev || prev.updatedAt !== detail.updatedAt || prev.reasons.join('|') !== detail.reasons.join('|')) {
          changed = true;
          break;
        }
      }
    }

    this.statusMap = newStatusMap;
    this.feedDetails = newFeedDetails;
    if (changed) {
      this.version++;
    }
    return changed;
  }

  public getStatusForRegion(regionName: string): AlertColor {
    return this.statusMap.get(regionName.toLowerCase()) || 'NONE';
  }

  public getDetailForRegion(stateName: string): AlertRegionDetail | null {
    const key = stateName.toLowerCase();
    const feedId = STATE_TO_FEED.get(key);
    if (!feedId) return null;
    const parsed = this.feedDetails.get(feedId);
    const color = parsed?.color || this.statusMap.get(key) || 'NONE';
    if (color === 'NONE') return null;

    return {
      stateName,
      regionLabel: REGION_LABELS[feedId] || stateName,
      feedId,
      feedUrl: `${RSS_BASE_URL}/${feedId}`,
      color,
      statusText: this.getStatusText(color),
      updatedAt: parsed?.updatedAt ?? null,
      reasons: parsed?.reasons ?? [],
      summary: parsed?.summary ?? null,
      instructions: parsed?.instructions ?? null,
      subSector: parsed?.subSector ?? null,
      sourceLink: parsed?.sourceLink ?? null,
    };
  }

  public getFillColor(status: AlertColor): string {
    switch (status) {
      case 'BLUE': return 'rgba(59, 130, 246, 0.4)'; // #3b82f6 Imminent Disaster
      case 'RED': return 'rgba(239, 68, 68, 0.4)'; // #ef4444 Disaster Possible
      case 'YELLOW': return 'rgba(234, 179, 8, 0.4)'; // #eab308 Concern
      case 'GREEN': return 'rgba(34, 197, 94, 0.4)'; // #22c55e Least Concern
      default: return 'transparent';
    }
  }

  public getStatusText(status: AlertColor): string {
    switch (status) {
      case 'BLUE': return 'Imminent Disaster';
      case 'RED': return 'Disaster Possible';
      case 'YELLOW': return 'Concern';
      case 'GREEN': return 'Least Concern';
      default: return 'Unknown';
    }
  }
}
