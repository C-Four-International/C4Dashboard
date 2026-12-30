import * as d3 from 'd3';
import { Panel } from './Panel';
import { escapeHtml } from '@/utils/sanitize';
import { t } from '@/services/i18n';
import { getCurrentTheme } from '@/utils';
import {
  clusterEamBandsForHeatmap,
  fetchEamActivityBands,
  type EamActivityStats,
  type EamHeatmapCluster,
  type EamShadedBand,
} from '@/services/eam-activity';
import {
  fetchGeopoliticalTensionActions,
  fetchUcdpTimelineActions,
  type UcdpMajorAction,
} from '@/services/ucdp-timeline';

export type SpikeTheaterId = 'all' | 'east-med' | 'iran-centcom' | 'black-sea' | 'taiwan-scs';

export interface SpikeEventAnnotation {
  id: string;
  dayIndex: number; // 0..719 (6-hour buckets across 180 days / 6 months)
  ts: number;
  dateLabel: string;
  theaterId: Exclude<SpikeTheaterId, 'all'>;
  theaterLabel: string;
  zScore: number;
  headline: string;
  layersTriggered: string[];
  lat: number;
  lon: number;
  severity: 'critical' | 'elevated';
}

export interface SpikeDataPoint {
  index: number;
  ts: number; // Epoch milliseconds
  dateLabel: string;
  composite: Record<Exclude<SpikeTheaterId, 'all'>, number>;
  theaters: Record<
    Exclude<SpikeTheaterId, 'all'>,
    {
      tanker_awacs: number;
      isr_recon: number;
      gnss_jamming: number;
      thermal: number;
      composite_z: number;
    }
  >;
}

interface TheaterSampleConfig {
  id: Exclude<SpikeTheaterId, 'all'>;
  label: string;
  shortLabel: string;
  bboxLabel: string;
  lat: number;
  lon: number;
  colorLight: string;
  colorDark: string;
  baselineAircraft: number;
  baselineTankers: number;
  baselineJammingHexes: number;
  baselineThermal: number;
}

interface SeriesItem {
  id: string;
  label: string;
  color: string;
  getValue: (d: SpikeDataPoint) => number;
}

const REFRESH_INTERVAL_MS = 15 * 60 * 1000; // 15-minute bucket
const EAM_SYNC_MIN_INTERVAL_MS = 60 * 60 * 1000; // 60-minute EAM poll guard
const UCDP_SYNC_MIN_INTERVAL_MS = 15 * 60 * 1000; // 15-minute UCDP poll guard (backed by 10m client / 6h server cache)
const TENSIONS_SYNC_MIN_INTERVAL_MS = 60 * 60 * 1000; // 60-minute non-fatal tensions poll guard (backed by 6h SQLite sync)
const EAM_TOGGLE_STORAGE_KEY = 'wm:activity-spikes:show-eam';
const UCDP_TOGGLE_STORAGE_KEY = 'wm:activity-spikes:show-ucdp';
const TENSIONS_TOGGLE_STORAGE_KEY = 'wm:activity-spikes:show-tensions';
const TOTAL_BUCKETS = 720; // 180 days (6 months) @ 6-hour buckets

const THEATERS: Record<Exclude<SpikeTheaterId, 'all'>, TheaterSampleConfig> = {
  'east-med': {
    id: 'east-med',
    label: 'East Med & Levant',
    shortLabel: 'E.MED / LEVANT',
    bboxLabel: '29°N–37°N, 25°E–37°E',
    lat: 34.0,
    lon: 33.5,
    colorLight: '#0284c7', // Sky 600
    colorDark: '#38bdf8',
    baselineAircraft: 11,
    baselineTankers: 3,
    baselineJammingHexes: 18,
    baselineThermal: 9,
  },
  'iran-centcom': {
    id: 'iran-centcom',
    label: 'Iran / Persian Gulf (CENTCOM)',
    shortLabel: 'IRAN / CENTCOM',
    bboxLabel: '20°N–42°N, 30°E–65°E',
    lat: 27.5,
    lon: 51.0,
    colorLight: '#d97706', // Amber 600
    colorDark: '#f59e0b',
    baselineAircraft: 14,
    baselineTankers: 4,
    baselineJammingHexes: 14,
    baselineThermal: 12,
  },
  'black-sea': {
    id: 'black-sea',
    label: 'Black Sea & NATO E. Flank',
    shortLabel: 'BLACK SEA / BALTIC',
    bboxLabel: '40°N–65°N, 10°E–42°E',
    lat: 44.5,
    lon: 33.5,
    colorLight: '#7c3aed', // Purple 600
    colorDark: '#a855f7',
    baselineAircraft: 16,
    baselineTankers: 4,
    baselineJammingHexes: 22,
    baselineThermal: 15,
  },
  'taiwan-scs': {
    id: 'taiwan-scs',
    label: 'Taiwan Strait & South China Sea',
    shortLabel: 'TAIWAN / SCS',
    bboxLabel: '5°N–30°N, 105°E–130°E',
    lat: 23.5,
    lon: 119.5,
    colorLight: '#16a34a', // Emerald 600
    colorDark: '#22c55e',
    baselineAircraft: 12,
    baselineTankers: 3,
    baselineJammingHexes: 6,
    baselineThermal: 5,
  },
};

const BASE_EVENTS: Omit<SpikeEventAnnotation, 'ts' | 'dateLabel'>[] = [
  {
    id: 'evt-hist-01',
    dayIndex: 156,
    theaterId: 'black-sea',
    theaterLabel: 'Black Sea / Crimea',
    zScore: 3.4,
    headline: 'FORTE12 + NATO E-3 orbit surge (+3.1σ) followed by Crimea GNSS spoofing & 18 high-FRP thermal hits',
    layersTriggered: ['Tanker/AWACS', 'ISR/Recon', 'GNSS Jamming', 'FIRMS Thermal'],
    lat: 44.6,
    lon: 33.5,
    severity: 'critical',
  },
  {
    id: 'evt-hist-02',
    dayIndex: 238,
    theaterId: 'taiwan-scs',
    theaterLabel: 'Taiwan Strait / Pratas',
    zScore: 3.1,
    headline: 'Multi-axis PLA combat air patrol + RC-135 SIGINT monitoring surge over Bashi Channel',
    layersTriggered: ['Tanker/AWACS', 'ISR/Recon', 'Naval AIS'],
    lat: 21.8,
    lon: 118.5,
    severity: 'critical',
  },
  {
    id: 'evt-hist-03',
    dayIndex: 324,
    theaterId: 'east-med',
    theaterLabel: 'East Med / Levant',
    zScore: 4.1,
    headline: 'RAF Akrotiri KC-2/KC-135 tanker bridge (7 tankers airborne) + severe Levant GPS jamming (+3.9σ)',
    layersTriggered: ['Tanker/AWACS', 'GNSS Jamming', 'FIRMS Thermal'],
    lat: 34.2,
    lon: 34.0,
    severity: 'critical',
  },
  {
    id: 'evt-hist-04',
    dayIndex: 478,
    theaterId: 'taiwan-scs',
    theaterLabel: 'Taiwan Strait / Bashi',
    zScore: 2.9,
    headline: 'Kadena KC-135 + P-8 Poseidon patrol surge in Bashi Channel & ADIZ periphery',
    layersTriggered: ['Tanker/AWACS', 'ISR/Recon'],
    lat: 22.3,
    lon: 120.2,
    severity: 'elevated',
  },
  {
    id: 'evt-hist-05',
    dayIndex: 596,
    theaterId: 'iran-centcom',
    theaterLabel: 'CENTCOM / Hormuz',
    zScore: 4.4,
    headline: '48h C-17 airlift surge into CENTCOM + 9 KC-135/KC-46 tankers airborne + Iranian border GNSS jamming spike',
    layersTriggered: ['Tanker/AWACS', 'Strategic Airlift', 'GNSS Jamming', 'FIRMS Thermal'],
    lat: 28.5,
    lon: 49.5,
    severity: 'critical',
  },
  {
    id: 'evt-hist-06',
    dayIndex: 708,
    theaterId: 'east-med',
    theaterLabel: 'East Med / Levant',
    zScore: 3.3,
    headline: 'Elevated RC-135 Rivet Joint SIGINT collection + persistent high-severity GNSS interference hexes',
    layersTriggered: ['ISR/Recon', 'GNSS Jamming'],
    lat: 33.8,
    lon: 35.1,
    severity: 'critical',
  },
];

function seededNoise(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

function gaussianPulse(idx: number, center: number, width: number, height: number): number {
  const d = (idx - center) / width;
  return height * Math.exp(-0.5 * d * d);
}

export class ActivitySpikesPanel extends Panel {
  private selectedTheater: SpikeTheaterId = 'all';
  private refreshTimer: ReturnType<typeof setInterval> | null = null;
  private onLocationClick?: (lat: number, lon: number) => void;
  private lastBucket: number = Math.floor(Date.now() / REFRESH_INTERVAL_MS);

  // Dynamic Timeseries State
  private buckets: SpikeDataPoint[] = [];
  private events: SpikeEventAnnotation[] = [];
  private hiddenSeries: Set<string> = new Set();
  private hoveredSeries: string | null = null;
  private currentZoomTransform: d3.ZoomTransform = d3.zoomIdentity;
  private modalZoomTransform: d3.ZoomTransform = d3.zoomIdentity;
  private isOvhLiveFeed = false;

  // NEETINTEL HFGCS EAM Shaded Band Overlay State
  private eamBands: EamShadedBand[] = [];
  private eamStats: EamActivityStats | null = null;
  private showEamBands = true;
  private eamLoading = false;
  private eamLastSyncAt = 0;

  // UCDP Major Military Action Timestamps Overlay State
  private ucdpActions: UcdpMajorAction[] = [];
  private ucdpSource: 'ucdp' | 'ucdp-fallback' | 'empty' = 'empty';
  private showUcdpActions = true;
  private ucdpLoading = false;
  private ucdpLastSyncAt = 0;

  // Non-Fatal Geopolitical Tension Altercations Overlay State
  private tensionActions: UcdpMajorAction[] = [];
  private showTensionActions = true;
  private tensionsLoading = false;
  private tensionsLastSyncAt = 0;

  // DOM & Modal References
  private resizeObserver: ResizeObserver | null = null;
  private fullscreenModalEl: HTMLElement | null = null;
  private keydownListener: ((e: KeyboardEvent) => void) | null = null;
  private themeHandler: () => void;

  constructor() {
    super({
      id: 'activity-spikes',
      title: t('panels.activitySpikes') || 'Signal Activity Spikes (6mo)',
      showCount: false,
      trackActivity: true,
      infoTooltip:
        '<strong>Signal Activity Spikes (6mo)</strong><br>Interactive 6-month anomaly correlation engine. Mousewheel / pinch to zoom, drag to pan timeline, and click legend items to isolate or compare specific signal streams (Tankers/AWACS, ISR, GNSS Jamming, FIRMS Thermal).<br><br><strong>EAM Density Heatmap:</strong> Toggleable HFGCS Emergency Action Message density heatmap clustered dynamically by zoom level (excluding SKYMASTER &amp; Exercise broadcasts). EAM data attribution: <a href="https://github.com/NEETINTEL" target="_blank" rel="noopener noreferrer" style="color: inherit; text-decoration: underline;">NEET INTEL</a>.<br><br><strong>UCDP Actions (◆) &amp; Non-Fatal Tensions (△):</strong> Filtered strictly to high-intensity or strategic air, missile, naval, EW/radar, and nuclear-posture actions involving NATO/US, Iran/Israel, Ukraine/Russia, Taiwan/China, or North Korea that warrant AWACS, patrol, GNSS jamming, or EAM spikes, color-coded by theater. Sources: <a href="https://ucdp.uu.se/" target="_blank" rel="noopener noreferrer" style="color: inherit; text-decoration: underline;">UCDP</a> &amp; <a href="https://en.wikipedia.org/wiki/Portal:Current_events" target="_blank" rel="noopener noreferrer" style="color: inherit; text-decoration: underline;">Wikipedia Current Events</a>.',
    });

    this.element.classList.add('panel-wide');
    this.showEamBands = this.loadEamTogglePreference();
    this.showUcdpActions = this.loadUcdpTogglePreference();
    this.showTensionActions = this.loadTensionTogglePreference();

    this.themeHandler = () => {
      this.render();
      if (this.fullscreenModalEl) {
        this.renderFullscreenModalChart();
      }
    };
    window.addEventListener('theme-changed', this.themeHandler);

    this.setDataBadge('live', 'dynamic sync');
    this.initFallbackData();
    this.render();
    void this.syncTelemetryData();
    void this.syncEamActivityData();
    void this.syncUcdpActions();
    void this.syncTensionActions();
    this.startAutoRefresh();
  }

  public setLocationClickHandler(handler: (lat: number, lon: number) => void): void {
    this.onLocationClick = handler;
  }

  private initFallbackData(): void {
    const now = Date.now();
    const timeframeMs = 180 * 24 * 3600 * 1000;
    const sixMonthsAgo = now - timeframeMs;
    const bucketDurationMs = timeframeMs / TOTAL_BUCKETS;

    // Attach calculated epoch timestamps and relative dates to sample events
    this.events = BASE_EVENTS.map((ev) => {
      const ts = sixMonthsAgo + ev.dayIndex * bucketDurationMs;
      const daysAgo = Math.max(0, Math.round((now - ts) / 86400000));
      const utcTime = new Date(ts).toISOString().slice(11, 16) + 'Z';
      return {
        ...ev,
        ts,
        dateLabel: `D-${daysAgo} (${utcTime})`,
      };
    });

    const generatedBuckets: SpikeDataPoint[] = [];
    const bucketJitter = (this.lastBucket % 7) * 0.015;

    for (let i = 0; i < TOTAL_BUCKETS; i++) {
      const ts = sixMonthsAgo + i * bucketDurationMs;
      const dateObj = new Date(ts);
      const dateLabel =
        dateObj.toLocaleDateString('en-US', {
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
          timeZone: 'UTC',
        }) + 'Z';

      const n1 = (seededNoise(i * 1.1 + 10) - 0.48) * 0.65;
      const n2 = (seededNoise(i * 1.3 + 20) - 0.48) * 0.65;
      const n3 = (seededNoise(i * 1.7 + 30) - 0.48) * 0.65;
      const n4 = (seededNoise(i * 1.9 + 40) - 0.48) * 0.65;

      const zBlackSea = Math.max(
        -0.6,
        0.35 +
          n1 +
          gaussianPulse(i, 156, 12, 3.1) +
          gaussianPulse(i, 408, 14, 2.2) +
          gaussianPulse(i, 668, 10, 1.8) +
          bucketJitter
      );

      const zEastMed = Math.max(
        -0.6,
        0.45 +
          n2 +
          gaussianPulse(i, 324, 15, 3.7) +
          gaussianPulse(i, 514, 12, 2.5) +
          gaussianPulse(i, 708, 10, 2.9) +
          bucketJitter
      );

      const zTaiwan = Math.max(
        -0.6,
        0.2 +
          n3 +
          gaussianPulse(i, 238, 12, 2.8) +
          gaussianPulse(i, 478, 14, 2.7) +
          bucketJitter
      );

      const zIran = Math.max(
        -0.6,
        0.4 +
          n4 +
          gaussianPulse(i, 196, 12, 2.6) +
          gaussianPulse(i, 596, 16, 4.0) +
          gaussianPulse(i, 682, 10, 2.5) +
          bucketJitter
      );

      const makeLayers = (baseZ: number, seedOff: number) => ({
        tanker_awacs: Math.max(-0.5, baseZ * 1.05 + (seededNoise(i + seedOff + 1) - 0.5) * 0.25),
        isr_recon: Math.max(-0.5, baseZ * 0.88 + (seededNoise(i + seedOff + 2) - 0.45) * 0.35),
        gnss_jamming: Math.max(-0.5, baseZ * 0.96 + (seededNoise(i + seedOff + 3) - 0.5) * 0.3),
        thermal:
          baseZ > 2.0
            ? baseZ * 0.92 + (seededNoise(i + seedOff + 4) - 0.4) * 0.3
            : 0.15 + seededNoise(i + seedOff + 4) * 0.35,
        composite_z: baseZ,
      });

      generatedBuckets.push({
        index: i,
        ts,
        dateLabel,
        composite: {
          'east-med': Number(zEastMed.toFixed(2)),
          'iran-centcom': Number(zIran.toFixed(2)),
          'black-sea': Number(zBlackSea.toFixed(2)),
          'taiwan-scs': Number(zTaiwan.toFixed(2)),
        },
        theaters: {
          'east-med': makeLayers(zEastMed, 100),
          'iran-centcom': makeLayers(zIran, 200),
          'black-sea': makeLayers(zBlackSea, 300),
          'taiwan-scs': makeLayers(zTaiwan, 400),
        },
      });
    }

    this.buckets = generatedBuckets;
  }

  private startAutoRefresh(): void {
    this.refreshTimer = setInterval(() => {
      this.lastBucket = Math.floor(Date.now() / REFRESH_INTERVAL_MS);
      void this.syncTelemetryData();
      if (Date.now() - this.eamLastSyncAt >= EAM_SYNC_MIN_INTERVAL_MS) {
        void this.syncEamActivityData();
      }
      if (Date.now() - this.ucdpLastSyncAt >= UCDP_SYNC_MIN_INTERVAL_MS) {
        void this.syncUcdpActions();
      }
      if (Date.now() - this.tensionsLastSyncAt >= TENSIONS_SYNC_MIN_INTERVAL_MS) {
        void this.syncTensionActions();
      }
    }, REFRESH_INTERVAL_MS);
  }

  private loadTensionTogglePreference(): boolean {
    try {
      const saved = localStorage.getItem(TENSIONS_TOGGLE_STORAGE_KEY);
      if (saved === '0' || saved === 'false') return false;
      if (saved === '1' || saved === 'true') return true;
    } catch {
      // Ignore storage failures
    }
    return true;
  }

  private saveTensionTogglePreference(enabled: boolean): void {
    try {
      localStorage.setItem(TENSIONS_TOGGLE_STORAGE_KEY, enabled ? '1' : '0');
    } catch {
      // Ignore storage failures
    }
  }

  private getVisibleTensionActions(): UcdpMajorAction[] {
    if (this.selectedTheater === 'all') {
      return this.tensionActions.filter((a) => !this.hiddenSeries.has(a.theaterId));
    }
    return this.tensionActions.filter((a) => a.theaterId === this.selectedTheater);
  }

  private async syncTensionActions(): Promise<void> {
    const now = Date.now();
    if (this.tensionsLoading) return;
    if (this.tensionsLastSyncAt > 0 && now - this.tensionsLastSyncAt < TENSIONS_SYNC_MIN_INTERVAL_MS) {
      return;
    }

    const minTs = this.buckets.length > 0 ? this.buckets[0]!.ts : now - 180 * 24 * 60 * 60 * 1000;
    const maxTs = this.buckets.length > 0 ? this.buckets[this.buckets.length - 1]!.ts + 24 * 3600 * 1000 : now;

    this.tensionsLoading = true;
    try {
      const actions = await fetchGeopoliticalTensionActions({ minTs, maxTs });
      this.tensionsLastSyncAt = Date.now();
      this.tensionActions = actions;
      this.render();
      if (this.fullscreenModalEl) {
        this.renderFullscreenModalChart();
      }
    } catch {
      // Retain existing tension markers cleanly
    } finally {
      this.tensionsLoading = false;
    }
  }

  private loadUcdpTogglePreference(): boolean {
    try {
      const saved = localStorage.getItem(UCDP_TOGGLE_STORAGE_KEY);
      if (saved === '0' || saved === 'false') return false;
      if (saved === '1' || saved === 'true') return true;
    } catch {
      // Ignore storage failures
    }
    return true;
  }

  private saveUcdpTogglePreference(enabled: boolean): void {
    try {
      localStorage.setItem(UCDP_TOGGLE_STORAGE_KEY, enabled ? '1' : '0');
    } catch {
      // Ignore storage failures
    }
  }

  private getVisibleUcdpActions(): UcdpMajorAction[] {
    if (this.selectedTheater === 'all') {
      return this.ucdpActions.filter((a) => !this.hiddenSeries.has(a.theaterId));
    }
    return this.ucdpActions.filter((a) => a.theaterId === this.selectedTheater);
  }

  private async syncUcdpActions(): Promise<void> {
    const now = Date.now();
    if (this.ucdpLoading) return;
    if (this.ucdpLastSyncAt > 0 && now - this.ucdpLastSyncAt < UCDP_SYNC_MIN_INTERVAL_MS) {
      return;
    }

    const minTs = this.buckets.length > 0 ? this.buckets[0]!.ts : now - 180 * 24 * 60 * 60 * 1000;
    const maxTs = this.buckets.length > 0 ? this.buckets[this.buckets.length - 1]!.ts + 24 * 3600 * 1000 : now;

    this.ucdpLoading = true;
    try {
      const res = await fetchUcdpTimelineActions({ minTs, maxTs });
      this.ucdpLastSyncAt = Date.now();
      this.ucdpActions = res.actions;
      this.ucdpSource = res.source;
      this.render();
      if (this.fullscreenModalEl) {
        this.renderFullscreenModalChart();
      }
    } catch {
      // Retain existing actions cleanly
    } finally {
      this.ucdpLoading = false;
    }
  }

  private loadEamTogglePreference(): boolean {
    try {
      const saved = localStorage.getItem(EAM_TOGGLE_STORAGE_KEY);
      if (saved === '0' || saved === 'false') return false;
      if (saved === '1' || saved === 'true') return true;
    } catch {
      // Ignore storage failures
    }
    return true;
  }

  private saveEamTogglePreference(enabled: boolean): void {
    try {
      localStorage.setItem(EAM_TOGGLE_STORAGE_KEY, enabled ? '1' : '0');
    } catch {
      // Ignore storage failures
    }
  }

  private async syncEamActivityData(): Promise<void> {
    const now = Date.now();
    if (this.eamLoading) return;
    if (this.eamLastSyncAt > 0 && now - this.eamLastSyncAt < EAM_SYNC_MIN_INTERVAL_MS) {
      return;
    }

    this.eamLoading = true;
    try {
      const data = await fetchEamActivityBands({ days: 180 });
      this.eamLastSyncAt = Date.now();
      if (data && Array.isArray(data.bands)) {
        this.eamBands = data.bands;
        this.eamStats = data.stats ?? null;
        this.render();
        if (this.fullscreenModalEl) {
          this.renderFullscreenModalChart();
        }
      }
    } catch {
      // Retain any existing bands cleanly
    } finally {
      this.eamLoading = false;
    }
  }

  private normalizeEvents(rawEvents: SpikeEventAnnotation[]): SpikeEventAnnotation[] {
    const firstTs = this.buckets[0]?.ts;
    const lastTs = this.buckets[this.buckets.length - 1]?.ts;
    const bucketCount = this.buckets.length;
    const spanMs = firstTs != null && lastTs != null && bucketCount > 1 ? (lastTs - firstTs) / (bucketCount - 1) : 0;

    return rawEvents
      .map((ev) => {
        if (typeof ev.ts === 'number' && Number.isFinite(ev.ts)) {
          return ev;
        }
        if (typeof ev.dayIndex === 'number' && Number.isFinite(ev.dayIndex) && firstTs != null && spanMs > 0) {
          return {
            ...ev,
            ts: firstTs + ev.dayIndex * spanMs,
          };
        }
        return ev;
      })
      .filter((ev) => typeof ev.ts === 'number' && Number.isFinite(ev.ts));
  }

  private async syncTelemetryData(): Promise<void> {
    const baseUrl = (import.meta.env.VITE_OVH_SPIKES_GRAPH_URL as string | undefined)?.trim();
    if (!baseUrl) return;

    try {
      const normalized = baseUrl.replace(/\/$/, '');
      const res = await fetch(`${normalized}/spikes-data.json?v=${this.lastBucket}`);
      if (!res.ok) {
        // Fallback: check events.json if spikes-data.json is not yet generated
        if (res.status === 404) {
          const evRes = await fetch(`${normalized}/events.json?v=${this.lastBucket}`);
          if (evRes.ok) {
            const evData = (await evRes.json()) as { events?: SpikeEventAnnotation[] };
            if (Array.isArray(evData?.events) && evData.events.length > 0) {
              this.events = this.normalizeEvents(evData.events);
              this.isOvhLiveFeed = true;
              this.render();
            }
          }
        }
        return;
      }

      const data = (await res.json()) as {
        buckets?: SpikeDataPoint[];
        events?: SpikeEventAnnotation[];
      };

      if (Array.isArray(data?.buckets) && data.buckets.length > 0) {
        this.buckets = data.buckets;
        if (Array.isArray(data?.events)) {
          this.events = this.normalizeEvents(data.events);
        }
        this.isOvhLiveFeed = true;
        this.render();
        if (this.fullscreenModalEl) {
          this.renderFullscreenModalChart();
        }
      }
    } catch {
      // Retain existing data
    }
  }

  public override destroy(): void {
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    window.removeEventListener('theme-changed', this.themeHandler);
    this.closeFullscreenModal();
    super.destroy();
  }

  private getSeriesForCurrentTheater(): SeriesItem[] {
    const isLight = getCurrentTheme() === 'light';

    if (this.selectedTheater === 'all') {
      return [
        {
          id: 'east-med',
          label: 'East Med / Levant',
          color: isLight ? THEATERS['east-med'].colorLight : THEATERS['east-med'].colorDark,
          getValue: (d) => d.composite['east-med'] ?? 0,
        },
        {
          id: 'iran-centcom',
          label: 'Iran / CENTCOM',
          color: isLight ? THEATERS['iran-centcom'].colorLight : THEATERS['iran-centcom'].colorDark,
          getValue: (d) => d.composite['iran-centcom'] ?? 0,
        },
        {
          id: 'black-sea',
          label: 'Black Sea / Baltic',
          color: isLight ? THEATERS['black-sea'].colorLight : THEATERS['black-sea'].colorDark,
          getValue: (d) => d.composite['black-sea'] ?? 0,
        },
        {
          id: 'taiwan-scs',
          label: 'Taiwan Strait / SCS',
          color: isLight ? THEATERS['taiwan-scs'].colorLight : THEATERS['taiwan-scs'].colorDark,
          getValue: (d) => d.composite['taiwan-scs'] ?? 0,
        },
      ];
    }

    const tid = this.selectedTheater;
    return [
      {
        id: 'tanker_awacs',
        label: 'Tanker / AWACS (Lead)',
        color: isLight ? '#0284c7' : '#38bdf8',
        getValue: (d) => d.theaters[tid]?.tanker_awacs ?? 0,
      },
      {
        id: 'isr_recon',
        label: 'ISR / Recon Patrols',
        color: isLight ? '#7c3aed' : '#a855f7',
        getValue: (d) => d.theaters[tid]?.isr_recon ?? 0,
      },
      {
        id: 'gnss_jamming',
        label: 'GNSS Jamming & Degradation',
        color: isLight ? '#d97706' : '#f59e0b',
        getValue: (d) => d.theaters[tid]?.gnss_jamming ?? 0,
      },
      {
        id: 'thermal',
        label: 'NASA FIRMS Thermal Hotspots',
        color: isLight ? '#dc2626' : '#ef4444',
        getValue: (d) => d.theaters[tid]?.thermal ?? 0,
      },
    ];
  }

  /**
   * Renders the dynamic, interactive D3 SVG timeseries into any container.
   */
  private renderD3Chart(container: HTMLElement, isFullscreen = false): void {
    const isLight = getCurrentTheme() === 'light';
    const width = Math.max(340, container.clientWidth || (isFullscreen ? 1180 : 720));
    const height = isFullscreen ? Math.min(560, window.innerHeight * 0.6) : 340;

    const margin = { top: 24, right: 26, bottom: 34, left: 46 };
    const plotW = width - margin.left - margin.right;
    const plotH = height - margin.top - margin.bottom;

    // Clear previous SVG
    d3.select(container).selectAll('*').remove();

    const seriesList = this.getSeriesForCurrentTheater();
    const activeSeries = seriesList.filter((s) => !this.hiddenSeries.has(s.id));

    // Colors matching theme
    const chartBg = isLight ? '#ffffff' : '#090d16';
    const plotBg = isLight ? '#f8fafc' : 'rgba(15, 23, 42, 0.55)';
    const plotBorder = isLight ? '#cbd5e1' : 'rgba(148, 163, 184, 0.16)';
    const textSub = isLight ? '#64748b' : '#94a3b8';
    const gridNormal = isLight ? 'rgba(100, 116, 139, 0.16)' : 'rgba(148, 163, 184, 0.12)';
    const gridCrit = isLight ? 'rgba(220, 38, 38, 0.45)' : 'rgba(239, 68, 68, 0.45)';
    const gridElev = isLight ? 'rgba(217, 119, 6, 0.45)' : 'rgba(245, 158, 11, 0.45)';
    const textCrit = isLight ? '#dc2626' : '#f87171';
    const textElev = isLight ? '#d97706' : '#fbbf24';

    // Tooltip Element
    const tooltip = document.createElement('div');
    tooltip.className = 'activity-spikes-d3-tooltip';
    tooltip.style.cssText = `
      position: absolute;
      display: none;
      pointer-events: none;
      z-index: 50;
      padding: 8px 12px;
      border-radius: 6px;
      background: ${isLight ? 'rgba(255, 255, 255, 0.96)' : 'rgba(15, 23, 42, 0.95)'};
      border: 1px solid ${isLight ? '#cbd5e1' : '#334155'};
      box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.3);
      font-family: monospace;
      font-size: 11px;
      color: ${isLight ? '#0f172a' : '#f8fafc'};
      max-width: 320px;
    `;
    container.style.position = 'relative';
    container.appendChild(tooltip);

    // Root SVG
    const svg = d3
      .select(container)
      .append('svg')
      .attr('viewBox', `0 0 ${width} ${height}`)
      .attr('width', '100%')
      .attr('height', '100%')
      .style('display', 'block')
      .style('background', chartBg)
      .style('border-radius', '6px');

    const clipId = `spikes-clip-${isFullscreen ? 'modal' : 'panel'}-${Math.random().toString(36).slice(2, 8)}`;
    const defs = svg.append('defs');
    defs
      .append('clipPath')
      .attr('id', clipId)
      .append('rect')
      .attr('x', margin.left)
      .attr('y', margin.top)
      .attr('width', plotW)
      .attr('height', plotH);

    // Scales
    const xExtent = d3.extent(this.buckets, (d) => d.ts) as [number, number];
    const xScale = d3.scaleTime().domain(xExtent).range([margin.left, width - margin.right]);
    const yScale = d3.scaleLinear().domain([-0.8, 5.0]).range([height - margin.bottom, margin.top]);

    // Plot Background
    svg
      .append('rect')
      .attr('x', margin.left)
      .attr('y', margin.top)
      .attr('width', plotW)
      .attr('height', plotH)
      .attr('fill', plotBg)
      .attr('stroke', plotBorder)
      .attr('stroke-width', 1);

    // Grid lines for Y-axis sigma levels (-0.8 to +5σ)
    const sigmaLevels = [0, 1, 2, 3, 4];
    const gridG = svg.append('g').attr('class', 'grid-lines');
    sigmaLevels.forEach((sigma) => {
      const y = yScale(sigma);
      const isCrit = sigma === 3;
      const isElev = sigma === 2;
      const stroke = isCrit ? gridCrit : isElev ? gridElev : gridNormal;
      const textColor = isCrit ? textCrit : isElev ? textElev : textSub;

      gridG
        .append('line')
        .attr('x1', margin.left)
        .attr('y1', y)
        .attr('x2', width - margin.right)
        .attr('y2', y)
        .attr('stroke', stroke)
        .attr('stroke-width', isCrit || isElev ? 1.2 : 1)
        .attr('stroke-dasharray', isCrit || isElev ? '4,3' : 'none');

      gridG
        .append('text')
        .attr('x', margin.left - 6)
        .attr('y', y + 3.5)
        .attr('text-anchor', 'end')
        .attr('fill', textColor)
        .attr('font-size', '9.5px')
        .attr('font-family', 'monospace')
        .attr('font-weight', isCrit || isElev ? '700' : '500')
        .text(`+${sigma}σ`);
    });

    // Clipped Content Group (Zoomable EAM backdrop bands, anomaly bands & curves)
    const plotContent = svg.append('g').attr('clip-path', `url(#${clipId})`);

    // 1. Toggleable HFGCS EAM Vertical Shaded Bands (rendered BEHIND military activity graph)
    const eamBandsG = plotContent.append('g').attr('class', 'eam-shaded-bands');

    // 2. Vertical Anomaly Spike Bands & UCDP Major Action Stems
    const relevantEvents = (
      this.selectedTheater === 'all'
        ? this.events
        : this.events.filter((e) => e.theaterId === this.selectedTheater)
    ).filter((e) => typeof e.ts === 'number' && Number.isFinite(e.ts));

    const bandsG = plotContent.append('g').attr('class', 'anomaly-bands');
    const ucdpStemsG = plotContent.append('g').attr('class', 'ucdp-action-stems');
    const markersG = plotContent.append('g').attr('class', 'anomaly-markers');

    // 3. Curves & Areas Container
    const curvesG = plotContent.append('g').attr('class', 'curves-layer');

    const eamColorScale = d3.interpolateRgbBasis(
      isLight
        ? ['#0d9488', '#0284c7', '#d97706', '#e11d48']
        : ['#0f766e', '#22d3ee', '#f59e0b', '#f43f5e'],
    );
    let renderedEamClusters: EamHeatmapCluster[] = [];

    const updateEamBands = (currentX: d3.ScaleTime<number, number>) => {
      if (!this.showEamBands || this.eamBands.length === 0) {
        renderedEamClusters = [];
        eamBandsG.selectAll('*').remove();
        return;
      }

      const [domainStart, domainEnd] = currentX.domain();
      if (!domainStart || !domainEnd) return;
      const visStart = domainStart.getTime();
      const visEnd = domainEnd.getTime();
      renderedEamClusters = clusterEamBandsForHeatmap(this.eamBands, visStart, visEnd);

      const bandGroups = eamBandsG
        .selectAll<SVGGElement, EamHeatmapCluster>('.eam-band-group')
        .data(renderedEamClusters, (d) => `${d.clusterHours}:${d.startTs}`);

      const bandEnter = bandGroups.enter().append('g').attr('class', 'eam-band-group');

      // Full-height shaded heatmap column behind military activity curves
      bandEnter
        .append('rect')
        .attr('class', 'eam-band-rect')
        .attr('y', margin.top)
        .attr('height', plotH)
        .attr('pointer-events', 'none');

      // High-contrast thermal density ribbon along the bottom plot border for instant scanning
      bandEnter
        .append('rect')
        .attr('class', 'eam-band-ribbon')
        .attr('y', height - margin.bottom - 4)
        .attr('height', 4)
        .attr('pointer-events', 'none');

      const merged = bandEnter.merge(bandGroups);

      merged
        .select<SVGRectElement>('.eam-band-rect')
        .attr('x', (d) => currentX(d.startTs))
        .attr('width', (d) => Math.max(1.5, currentX(d.endTs) - currentX(d.startTs) + 0.6))
        .attr('fill', (d) => eamColorScale(d.density))
        .attr('fill-opacity', (d) => {
          const opacity = isLight
            ? 0.045 + Math.pow(d.density, 1.15) * 0.23
            : 0.055 + Math.pow(d.density, 1.15) * 0.27;
          return opacity.toFixed(3);
        });

      merged
        .select<SVGRectElement>('.eam-band-ribbon')
        .attr('x', (d) => currentX(d.startTs))
        .attr('width', (d) => Math.max(1.5, currentX(d.endTs) - currentX(d.startTs) + 0.6))
        .attr('fill', (d) => eamColorScale(d.density))
        .attr('fill-opacity', (d) => (0.28 + d.density * 0.64).toFixed(3));

      bandGroups.exit().remove();
    };

    const updateSpikeAnnotations = (currentX: d3.ScaleTime<number, number>) => {
      // 1. Bands
      const bandSelection = bandsG
        .selectAll<SVGGElement, SpikeEventAnnotation>('.anomaly-band-group')
        .data(relevantEvents, (d) => d.id);

      const bandEnter = bandSelection.enter().append('g').attr('class', 'anomaly-band-group');

      bandEnter
        .append('rect')
        .attr('class', 'anomaly-band-rect')
        .attr('y', margin.top)
        .attr('width', 18)
        .attr('height', plotH)
        .attr('fill', (d) =>
          d.severity === 'critical'
            ? isLight
              ? 'rgba(220, 38, 38, 0.08)'
              : 'rgba(239, 68, 68, 0.12)'
            : isLight
              ? 'rgba(217, 119, 6, 0.08)'
              : 'rgba(245, 158, 11, 0.12)'
        );

      bandEnter
        .append('line')
        .attr('class', 'anomaly-band-line')
        .attr('y1', margin.top)
        .attr('y2', height - margin.bottom)
        .attr('stroke', (d) => (d.severity === 'critical' ? textCrit : textElev))
        .attr('stroke-width', 1.2)
        .attr('stroke-dasharray', '3,2');

      const allBands = bandEnter.merge(bandSelection);
      allBands.select('.anomaly-band-rect').attr('x', (d) => currentX(d.ts) - 9);
      allBands
        .select('.anomaly-band-line')
        .attr('x1', (d) => currentX(d.ts))
        .attr('x2', (d) => currentX(d.ts));

      bandSelection.exit().remove();

      // 2. Interactive Clickable Markers
      const markerSelection = markersG
        .selectAll<SVGGElement, SpikeEventAnnotation>('.anomaly-pin-group')
        .data(relevantEvents, (d) => d.id);

      const markerEnter = markerSelection
        .enter()
        .append('g')
        .attr('class', 'anomaly-pin-group')
        .style('cursor', 'pointer')
        .on('click', (event, d) => {
          event.stopPropagation();
          this.onLocationClick?.(d.lat, d.lon);
        });

      markerEnter
        .append('rect')
        .attr('class', 'anomaly-pin-bg')
        .attr('y', margin.top + 4)
        .attr('height', 16)
        .attr('rx', 3)
        .attr('fill', isLight ? '#ffffff' : 'rgba(15, 23, 42, 0.95)')
        .attr('stroke', (d) => (d.severity === 'critical' ? textCrit : textElev))
        .attr('stroke-width', 1);

      markerEnter
        .append('text')
        .attr('class', 'anomaly-pin-text')
        .attr('y', margin.top + 15)
        .attr('text-anchor', 'middle')
        .attr('font-size', '9px')
        .attr('font-weight', '700')
        .attr('font-family', 'monospace')
        .attr('fill', (d) => (d.severity === 'critical' ? textCrit : textElev))
        .text((d) => `📍 ${d.theaterId.toUpperCase()} +${d.zScore.toFixed(1)}σ`);

      const allMarkers = markerEnter.merge(markerSelection);
      allMarkers.each(function () {
        const g = d3.select(this);
        const textNode = g.select<SVGTextElement>('.anomaly-pin-text').node();
        const textW = textNode ? textNode.getComputedTextLength() + 14 : 76;
        g.select('.anomaly-pin-bg')
          .attr('width', textW)
          .attr('x', (d) => {
            const ev = d as SpikeEventAnnotation;
            return currentX(ev.ts) - textW / 2;
          });
        g.select('.anomaly-pin-text').attr('x', (d) => {
          const ev = d as SpikeEventAnnotation;
          return currentX(ev.ts);
        });
      });

      markerSelection.exit().remove();
    };

    // Line & Area Generators
    const lineGen = d3
      .line<SpikeDataPoint>()
      .x((d) => xScale(d.ts))
      .y(() => yScale(0))
      .curve(d3.curveMonotoneX);

    const areaGen = d3
      .area<SpikeDataPoint>()
      .x((d) => xScale(d.ts))
      .y0(yScale(0))
      .y1(() => yScale(0))
      .curve(d3.curveMonotoneX);

    const renderCurves = (currentX: d3.ScaleTime<number, number>) => {
      curvesG.selectAll('*').remove();

      activeSeries.forEach((series) => {
        const isHovered = this.hoveredSeries === series.id;
        const isAnyHovered = Boolean(this.hoveredSeries);
        const opacity = isAnyHovered ? (isHovered ? 1.0 : 0.22) : 1.0;
        const strokeWidth = isHovered ? 2.8 : 1.8;

        const currentLine = lineGen.x((d) => currentX(d.ts)).y((d) => yScale(series.getValue(d)));
        const currentArea = areaGen.x((d) => currentX(d.ts)).y1((d) => yScale(series.getValue(d)));

        // Area under curve
        curvesG
          .append('path')
          .datum(this.buckets)
          .attr('class', `area-series area-${series.id}`)
          .attr('fill', series.color)
          .attr('opacity', isLight ? (isHovered ? 0.16 : 0.08) : isHovered ? 0.12 : 0.06)
          .attr('d', currentArea);

        // Main line
        curvesG
          .append('path')
          .datum(this.buckets)
          .attr('class', `line-series line-${series.id}`)
          .attr('fill', 'none')
          .attr('stroke', series.color)
          .attr('stroke-width', strokeWidth)
          .attr('stroke-linecap', 'round')
          .attr('stroke-linejoin', 'round')
          .attr('opacity', opacity)
          .attr('d', currentLine);
      });
    };

    // Initial render
    const currentTransform = isFullscreen ? this.modalZoomTransform : this.currentZoomTransform;
    const initialX = currentTransform.rescaleX(xScale);
    updateEamBands(initialX);
    renderCurves(initialX);
    updateSpikeAnnotations(initialX);

    // Interactive UCDP Action Markers Layer (created after overlay below, wired via updateUcdpMarkers)
    let ucdpMarkersG: d3.Selection<SVGGElement, unknown, null, undefined> | null = null;
    const getTheaterColor = (theaterId: Exclude<SpikeTheaterId, 'all'>): string =>
      isLight ? THEATERS[theaterId].colorLight : THEATERS[theaterId].colorDark;

    const updateUcdpMarkers = (currentX: d3.ScaleTime<number, number>) => {
      const combinedActions: UcdpMajorAction[] = [
        ...(this.showUcdpActions ? this.getVisibleUcdpActions() : []),
        ...(this.showTensionActions ? this.getVisibleTensionActions() : []),
      ].sort((a, b) => a.ts - b.ts);

      if (!combinedActions.length) {
        ucdpStemsG.selectAll('*').remove();
        ucdpMarkersG?.selectAll('*').remove();
        return;
      }

      const [domainStart, domainEnd] = currentX.domain();
      if (!domainStart || !domainEnd) return;
      const visStart = domainStart.getTime();
      const visEnd = domainEnd.getTime();
      const visibleActions = combinedActions.filter((a) => a.ts >= visStart && a.ts <= visEnd);

      // 1. Vertical theater-colored timestamp stems inside plotContent
      const stemSel = ucdpStemsG
        .selectAll<SVGLineElement, UcdpMajorAction>('.ucdp-stem-line')
        .data(visibleActions, (d) => d.id);

      const stemEnter = stemSel
        .enter()
        .append('line')
        .attr('class', 'ucdp-stem-line')
        .attr('y1', margin.top + 22)
        .attr('y2', height - margin.bottom - 5)
        .attr('pointer-events', 'none');

      stemEnter
        .merge(stemSel)
        .attr('x1', (d) => currentX(d.ts))
        .attr('x2', (d) => currentX(d.ts))
        .attr('stroke', (d) => getTheaterColor(d.theaterId))
        .attr('stroke-width', (d) => (d.actionKind === 'tension' ? 1.15 : 1.35))
        .attr('stroke-dasharray', (d) => (d.actionKind === 'tension' ? '4,3' : '2,2.5'))
        .attr('stroke-opacity', (d) =>
          d.actionKind === 'tension' ? (isLight ? 0.48 : 0.52) : isLight ? 0.68 : 0.72,
        );

      stemSel.exit().remove();

      // 2. Clickable bottom markers (filled diamond = UCDP combat, outlined triangle = non-fatal tension)
      if (!ucdpMarkersG) return;
      const markerY = height - margin.bottom - 12;

      const pinSel = ucdpMarkersG
        .selectAll<SVGGElement, UcdpMajorAction>('.ucdp-action-pin')
        .data(visibleActions, (d) => d.id);

      const pinEnter = pinSel
        .enter()
        .append('g')
        .attr('class', 'ucdp-action-pin')
        .style('cursor', 'pointer')
        .on('click', (event, d) => {
          event.stopPropagation();
          this.onLocationClick?.(d.lat, d.lon);
        });

      pinEnter.append('title').attr('class', 'ucdp-pin-title');

      pinEnter.append('polygon').attr('class', 'ucdp-diamond');

      const labelWrap = pinEnter.append('g').attr('class', 'ucdp-label-wrap');
      labelWrap
        .append('rect')
        .attr('class', 'ucdp-label-bg')
        .attr('y', -22)
        .attr('height', 14)
        .attr('rx', 3)
        .attr('fill', isLight ? 'rgba(255, 255, 255, 0.94)' : 'rgba(9, 13, 22, 0.92)')
        .attr('stroke-width', 1);

      labelWrap
        .append('text')
        .attr('class', 'ucdp-label-text')
        .attr('y', -12)
        .attr('text-anchor', 'middle')
        .attr('font-size', '8.5px')
        .attr('font-weight', '700')
        .attr('font-family', 'monospace');

      const mergedPins = pinEnter.merge(pinSel);

      let lastLabelRightX = -Infinity;
      mergedPins.each(function (d) {
        const g = d3.select(this);
        const cx = currentX(d.ts);
        const color = getTheaterColor(d.theaterId);
        const isTension = d.actionKind === 'tension';

        g.attr('transform', `translate(${cx}, ${markerY})`);
        if (isTension) {
          g.select('.ucdp-diamond')
            .attr('points', '0,-5 4.5,3.5 -4.5,3.5')
            .attr('fill', isLight ? '#ffffff' : '#090d16')
            .attr('stroke', color)
            .attr('stroke-width', 1.6);
        } else {
          g.select('.ucdp-diamond')
            .attr('points', '0,-4.5 4.5,0 0,4.5 -4.5,0')
            .attr('fill', color)
            .attr('stroke', isLight ? '#ffffff' : '#090d16')
            .attr('stroke-width', 1.1);
        }

        const dateDisplay = d.endDateIso ? `${d.dateIso} → ${d.endDateIso}` : d.dateIso;
        g.select('.ucdp-pin-title').text(
          isTension
            ? `[NON-FATAL TENSION] ${d.theaterShort} (${dateDisplay}): ${d.title} — Click to focus map`
            : `${d.theaterShort} (${dateDisplay}): ${d.title}${d.fatalities > 0 ? ` • ${d.fatalities} est. fatalities` : ''} — Click to focus map`,
        );

        const textEl = g.select<SVGTextElement>('.ucdp-label-text');
        textEl.attr('fill', color).text(`${isTension ? '⚡' : '⚔'} ${d.dateShort}`);

        const node = textEl.node();
        const textW = node ? node.getComputedTextLength() + 10 : 48;
        const leftEdge = cx - textW / 2;
        const showLabel = leftEdge >= lastLabelRightX + 6 && cx >= margin.left + 18 && cx <= width - margin.right - 18;

        if (showLabel) {
          lastLabelRightX = cx + textW / 2;
          g.select('.ucdp-label-wrap').style('display', null);
          g.select('.ucdp-label-bg')
            .attr('x', -textW / 2)
            .attr('width', textW)
            .attr('stroke', color)
            .attr('stroke-dasharray', isTension ? '2,1.5' : 'none');
        } else {
          g.select('.ucdp-label-wrap').style('display', 'none');
        }
      });

      pinSel.exit().remove();
    };

    // X Axis
    const xAxis = d3
      .axisBottom(xScale)
      .ticks(isFullscreen ? 10 : 7)
      .tickFormat((d) => d3.timeFormat('%b %d')(d as Date));

    const xAxisG = svg
      .append('g')
      .attr('class', 'x-axis')
      .attr('transform', `translate(0, ${height - margin.bottom})`)
      .call(xAxis.scale(initialX));

    xAxisG.select('.domain').attr('stroke', plotBorder);
    xAxisG.selectAll('.tick line').attr('stroke', plotBorder);
    xAxisG
      .selectAll('.tick text')
      .attr('fill', textSub)
      .attr('font-size', '9.5px')
      .attr('font-family', 'monospace');

    // Crosshair Line
    const crosshair = svg
      .append('line')
      .attr('class', 'crosshair-line')
      .attr('y1', margin.top)
      .attr('y2', height - margin.bottom)
      .attr('stroke', isLight ? '#0284c7' : '#38bdf8')
      .attr('stroke-width', 1.2)
      .attr('stroke-dasharray', '3,3')
      .attr('opacity', 0)
      .attr('pointer-events', 'none');

    // Zoom & Pan Configuration
    const zoomBehavior = d3
      .zoom<SVGSVGElement, unknown>()
      .scaleExtent([1, 16])
      .translateExtent([
        [margin.left, 0],
        [width - margin.right, height],
      ])
      .extent([
        [margin.left, margin.top],
        [width - margin.right, height - margin.bottom],
      ])
      .on('zoom', (event) => {
        const transform = event.transform as d3.ZoomTransform;
        if (isFullscreen) {
          this.modalZoomTransform = transform;
        } else {
          this.currentZoomTransform = transform;
        }
        const rescaledX = transform.rescaleX(xScale);

        xAxisG.call(xAxis.scale(rescaledX));
        xAxisG.select('.domain').attr('stroke', plotBorder);
        xAxisG.selectAll('.tick line').attr('stroke', plotBorder);
        xAxisG
          .selectAll('.tick text')
          .attr('fill', textSub)
          .attr('font-size', '9.5px')
          .attr('font-family', 'monospace');

        updateEamBands(rescaledX);
        renderCurves(rescaledX);
        updateSpikeAnnotations(rescaledX);
        updateUcdpMarkers(rescaledX);
        const isZoomed = Math.abs(transform.k - 1) > 0.01 || Math.abs(transform.x) > 2;
        this.updateZoomControlsState(container, isZoomed);
      });

    // Apply existing zoom transform
    svg.call(zoomBehavior);
    if (currentTransform.k !== 1 || currentTransform.x !== 0) {
      svg.call(zoomBehavior.transform, currentTransform);
    }

    // Interactive Hover Overlay (Pointer Events)
    const bisectTime = d3.bisector<SpikeDataPoint, number>((d) => d.ts).center;

    svg
      .append('rect')
      .attr('class', 'chart-interaction-overlay')
      .attr('x', margin.left)
      .attr('y', margin.top)
      .attr('width', plotW)
      .attr('height', plotH)
      .attr('fill', 'transparent')
      .style('cursor', 'crosshair')
      .on('pointermove', (event: PointerEvent) => {
        const [mx, my] = d3.pointer(event, svg.node()!);
        if (mx < margin.left || mx > width - margin.right || my < margin.top || my > height - margin.bottom) {
          crosshair.attr('opacity', 0);
          tooltip.style.display = 'none';
          return;
        }

        const activeTransform = isFullscreen ? this.modalZoomTransform : this.currentZoomTransform;
        const rescaledX = activeTransform.rescaleX(xScale);
        const hoveredTime = rescaledX.invert(mx).getTime();
        const index = bisectTime(this.buckets, hoveredTime);
        const point = this.buckets[index];
        if (!point) return;

        const px = rescaledX(point.ts);
        crosshair.attr('x1', px).attr('x2', px).attr('opacity', 0.9);

        // Tooltip Content
        const matchingEvent = this.events.find(
          (e) => Math.abs(e.ts - point.ts) < 12 * 3600 * 1000 && (this.selectedTheater === 'all' || e.theaterId === this.selectedTheater)
        );

        let tooltipHtml = `
          <div style="font-weight: 700; margin-bottom: 6px; padding-bottom: 4px; border-bottom: 1px solid ${isLight ? '#e2e8f0' : '#334155'}; display: flex; justify-content: space-between; gap: 8px;">
            <span>⏱ ${escapeHtml(point.dateLabel)}</span>
            <span style="opacity: 0.7;">D-${Math.max(0, Math.round((Date.now() - point.ts) / 86400000))}</span>
          </div>
        `;

        seriesList.forEach((s) => {
          const isHidden = this.hiddenSeries.has(s.id);
          const val = s.getValue(point);
          const valColor = val >= 3.0 ? textCrit : val >= 2.0 ? textElev : isLight ? '#0f172a' : '#f8fafc';
          tooltipHtml += `
            <div style="display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-top: 3px; opacity: ${isHidden ? 0.35 : 1};">
              <span style="display: flex; align-items: center; gap: 6px;">
                <span style="display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: ${s.color};"></span>
                <span>${escapeHtml(s.label)}</span>
              </span>
              <span style="font-weight: 700; color: ${valColor};">${val >= 0 ? '+' : ''}${val.toFixed(2)}σ</span>
            </div>
          `;
        });

        if (this.showEamBands && renderedEamClusters.length > 0) {
          const activeCluster = renderedEamClusters.find(
            (c) => point.ts >= c.startTs && point.ts < c.endTs,
          );
          if (activeCluster) {
            const heatColor = eamColorScale(activeCluster.density);
            const tierLabel = activeCluster.tier.toUpperCase();
            const e6bText = activeCluster.e6bCount > 0 ? ` • ${activeCluster.e6bCount} E-6B` : '';
            const prefixText =
              activeCluster.prefixes.length > 0 ? ` • ${escapeHtml(activeCluster.prefixes.join(', '))}` : '';
            const slotBand =
              activeCluster.clusterHours > 6
                ? this.eamBands.find((b) => point.ts >= b.startTs && point.ts < b.endTs)
                : null;
            const slotText = slotBand ? ` • 6h slot: ${slotBand.count}` : '';
            tooltipHtml += `
              <div style="margin-top: 7px; padding-top: 5px; border-top: 1px dashed ${isLight ? '#cbd5e1' : '#334155'}; font-size: 10px; line-height: 1.35;">
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px;">
                  <strong style="color: ${heatColor};">📻 EAM Heatmap (${activeCluster.clusterHours}h): ${activeCluster.count}</strong>
                  <span style="font-size: 9px; font-weight: 700; padding: 0 4px; border-radius: 3px; border: 1px solid ${heatColor}; color: ${heatColor};">${tierLabel}</span>
                </div>
                <div style="opacity: 0.85; font-size: 9.5px; margin-top: 1px;">
                  ${activeCluster.ratePerDay.toFixed(1)}/day${e6bText}${slotText}${prefixText}
                </div>
                <div style="opacity: 0.68; font-size: 9px;">NEET INTEL • SKYMASTER/Exercise filtered</div>
              </div>
            `;
          }
        }

        if (this.showUcdpActions) {
          const visibleUcdp = this.getVisibleUcdpActions();
          let closestAction: UcdpMajorAction | null = null;
          let closestDistPx = Infinity;
          for (const act of visibleUcdp) {
            const distPx = Math.abs(rescaledX(act.ts) - mx);
            if (distPx <= 16 && distPx < closestDistPx) {
              closestDistPx = distPx;
              closestAction = act;
            }
          }
          if (closestAction) {
            const theaterColor = getTheaterColor(closestAction.theaterId);
            const dateRange = closestAction.endDateIso
              ? `${closestAction.dateIso} → ${closestAction.endDateIso}`
              : closestAction.dateIso;
            const fatText = closestAction.fatalities > 0
              ? ` • ${closestAction.fatalities.toLocaleString()} est. fatalities`
              : '';
            const countText = closestAction.eventCount > 1
              ? ` (${closestAction.eventCount} events)`
              : '';
            const srcLabel = closestAction.source === 'ucdp' ? 'UCDP' : 'UCDP Conflict Feed';
            const signalsLine = closestAction.signalHints?.length
              ? `<div style="opacity: 0.72; font-size: 9px; margin-top: 2px;">Signals: ${escapeHtml(closestAction.signalHints.join(' • '))}</div>`
              : '';
            tooltipHtml += `
              <div style="margin-top: 7px; padding-top: 5px; border-top: 1px dashed ${isLight ? '#cbd5e1' : '#334155'}; font-size: 10px; line-height: 1.35;">
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px;">
                  <strong style="color: ${theaterColor};">⚔ ${escapeHtml(closestAction.theaterShort)} • ${escapeHtml(dateRange)}</strong>
                  <span style="font-size: 8.5px; font-weight: 700; padding: 0 4px; border-radius: 3px; border: 1px solid ${theaterColor}; color: ${theaterColor};">${escapeHtml(srcLabel)}</span>
                </div>
                <div style="margin-top: 2px; color: ${isLight ? '#0f172a' : '#f1f5f9'}; font-weight: 600;">${escapeHtml(closestAction.title)}</div>
                <div style="opacity: 0.78; font-size: 9.5px;">${escapeHtml(closestAction.country)}${fatText}${countText}</div>
                ${signalsLine}
              </div>
            `;
          }
        }

        if (this.showTensionActions) {
          const visibleTensions = this.getVisibleTensionActions();
          let closestTension: UcdpMajorAction | null = null;
          let closestTensionPx = Infinity;
          for (const act of visibleTensions) {
            const distPx = Math.abs(rescaledX(act.ts) - mx);
            if (distPx <= 16 && distPx < closestTensionPx) {
              closestTensionPx = distPx;
              closestTension = act;
            }
          }
          if (closestTension) {
            const theaterColor = getTheaterColor(closestTension.theaterId);
            const dateRange = closestTension.endDateIso
              ? `${closestTension.dateIso} → ${closestTension.endDateIso}`
              : closestTension.dateIso;
            const countText = closestTension.eventCount > 1
              ? ` (${closestTension.eventCount} reports)`
              : '';
            const srcText = closestTension.sourceOriginal ? ` • ${escapeHtml(closestTension.sourceOriginal)}` : '';
            const signalsLine = closestTension.signalHints?.length
              ? `<div style="opacity: 0.72; font-size: 9px; margin-top: 2px;">Signals: ${escapeHtml(closestTension.signalHints.join(' • '))}</div>`
              : '';
            tooltipHtml += `
              <div style="margin-top: 7px; padding-top: 5px; border-top: 1px dashed ${isLight ? '#cbd5e1' : '#334155'}; font-size: 10px; line-height: 1.35;">
                <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px;">
                  <strong style="color: ${theaterColor};">⚡ ${escapeHtml(closestTension.theaterShort)} • ${escapeHtml(dateRange)}</strong>
                  <span style="font-size: 8.5px; font-weight: 700; padding: 0 4px; border-radius: 3px; border: 1px dashed ${theaterColor}; color: ${theaterColor};">NON-FATAL</span>
                </div>
                <div style="margin-top: 2px; color: ${isLight ? '#0f172a' : '#f1f5f9'}; font-weight: 600;">${escapeHtml(closestTension.title)}</div>
                <div style="opacity: 0.78; font-size: 9.5px;">${escapeHtml(closestTension.country)}${countText}${srcText}</div>
                ${signalsLine}
              </div>
            `;
          }
        }

        if (matchingEvent) {
          tooltipHtml += `
            <div style="margin-top: 8px; padding-top: 6px; border-top: 1px dashed ${isLight ? '#e2e8f0' : '#334155'}; font-size: 10px; color: ${matchingEvent.severity === 'critical' ? textCrit : textElev}; line-height: 1.35;">
              <strong>⚠️ ${escapeHtml(matchingEvent.theaterLabel)}:</strong> ${escapeHtml(matchingEvent.headline)}
            </div>
          `;
        }

        tooltip.innerHTML = tooltipHtml;
        tooltip.style.display = 'block';

        // Position tooltip intelligently so it doesn't overflow container
        const tipRect = tooltip.getBoundingClientRect();
        let tipX = mx + 16;
        if (tipX + tipRect.width > width - 10) {
          tipX = mx - tipRect.width - 16;
        }
        let tipY = my - tipRect.height / 2;
        tipY = Math.max(margin.top, Math.min(height - margin.bottom - tipRect.height, tipY));

        tooltip.style.left = `${tipX}px`;
        tooltip.style.top = `${tipY}px`;
      })
      .on('pointerleave', () => {
        crosshair.attr('opacity', 0);
        tooltip.style.display = 'none';
      });

    // Mount clickable UCDP timestamp pills above interaction overlay (clipped to plot)
    ucdpMarkersG = svg
      .append('g')
      .attr('class', 'ucdp-action-markers')
      .attr('clip-path', `url(#${clipId})`);
    updateUcdpMarkers(initialX);

    // Wire up Reset Zoom handler
    const resetBtn = this.getResetButton(container);
    if (resetBtn) {
      const isZoomed = Math.abs(currentTransform.k - 1) > 0.01 || Math.abs(currentTransform.x) > 2;
      this.updateZoomControlsState(container, isZoomed);
      resetBtn.onclick = (e) => {
        e.stopPropagation();
        const activeTransform = isFullscreen ? this.modalZoomTransform : this.currentZoomTransform;
        if (activeTransform.k === 1 && activeTransform.x === 0) return;
        svg.transition().duration(400).call(zoomBehavior.transform, d3.zoomIdentity);
        if (isFullscreen) {
          this.modalZoomTransform = d3.zoomIdentity;
        } else {
          this.currentZoomTransform = d3.zoomIdentity;
        }
        this.updateZoomControlsState(container, false);
      };
    }
  }

  private getResetButton(container: HTMLElement): HTMLButtonElement | null {
    const root =
      container.closest<HTMLElement>('#activity-spikes-modal-overlay, .activity-spikes-panel') ??
      this.content;
    return root?.querySelector<HTMLButtonElement>('.activity-spikes-reset-zoom') ?? null;
  }

  private updateZoomControlsState(container: HTMLElement, isZoomed: boolean): void {
    const resetBtn = this.getResetButton(container);
    if (resetBtn) {
      resetBtn.style.opacity = isZoomed ? '1' : '0.45';
      resetBtn.style.cursor = isZoomed ? 'pointer' : 'default';
    }
  }

  public openFullscreenModal(): void {
    if (this.fullscreenModalEl) return;

    const isLight = getCurrentTheme() === 'light';
    const tabs: { id: SpikeTheaterId; label: string }[] = [
      { id: 'all', label: 'All Theaters (Z-Score)' },
      { id: 'east-med', label: 'East Med / Levant' },
      { id: 'iran-centcom', label: 'Iran / CENTCOM' },
      { id: 'black-sea', label: 'Black Sea / Baltic' },
      { id: 'taiwan-scs', label: 'Taiwan / SCS' },
    ];

    const activeTheaterCfg = this.selectedTheater !== 'all' ? THEATERS[this.selectedTheater] : null;

    const overlay = document.createElement('div');
    overlay.id = 'activity-spikes-modal-overlay';
    overlay.style.cssText = `
      position: fixed;
      inset: 0;
      z-index: 99999;
      background: ${isLight ? 'rgba(15, 23, 42, 0.65)' : 'rgba(0, 0, 0, 0.82)'};
      backdrop-filter: blur(5px);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 16px;
      box-sizing: border-box;
      animation: fadeIn 0.15s ease-out;
    `;

    overlay.innerHTML = `
      <div id="activity-spikes-modal-card" style="
        position: relative;
        width: 100%;
        max-width: 1260px;
        max-height: 94vh;
        background: ${isLight ? '#ffffff' : '#0f172a'};
        border: 1px solid ${isLight ? '#cbd5e1' : '#334155'};
        border-radius: 8px;
        box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.4);
        display: flex;
        flex-direction: column;
        overflow: hidden;
      ">
        <div style="
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          justify-content: space-between;
          padding: 10px 16px;
          border-bottom: 1px solid ${isLight ? '#e2e8f0' : '#1e293b'};
          background: ${isLight ? '#f8fafc' : '#0b1120'};
          gap: 10px;
        ">
          <div style="display: flex; align-items: center; gap: 8px;">
            <span style="font-weight: 700; font-size: 13px; color: ${isLight ? '#0f172a' : '#f8fafc'}; font-family: monospace;">SIGNAL ACTIVITY SPIKES (DYNAMIC D3 ENGINE)</span>
            ${
              activeTheaterCfg
                ? `<span style="font-size: 11px; padding: 2px 7px; border-radius: 4px; background: ${isLight ? '#e0f2fe' : '#1e293b'}; color: ${isLight ? '#0284c7' : '#38bdf8'}; font-weight: 600;">${escapeHtml(activeTheaterCfg.shortLabel)}</span>`
                : ''
            }
          </div>

          <div style="display: flex; align-items: center; gap: 8px;">
            <div id="activity-spikes-modal-tabs" style="display: flex; flex-wrap: wrap; gap: 4px;">
              ${tabs
                .map(
                  (tab) => `
                <button
                  type="button"
                  class="social-chip ${this.selectedTheater === tab.id ? 'active' : ''}"
                  data-modal-theater="${tab.id}"
                  style="font-size: 11px; padding: 4px 9px; cursor: pointer;"
                >${escapeHtml(tab.label)}</button>
              `
                )
                .join('')}
            </div>

            <button
              type="button"
              class="social-chip activity-spikes-reset-zoom"
              style="font-size: 11px; padding: 4px 9px; cursor: pointer; opacity: 0.45;"
              title="Reset zoom to 6 months"
            >↺ Reset Zoom</button>

            <button
              type="button"
              id="activity-spikes-modal-close-btn"
              style="
                display: flex;
                align-items: center;
                gap: 5px;
                padding: 5px 12px;
                border-radius: 5px;
                border: 1px solid ${isLight ? '#cbd5e1' : '#475569'};
                background: ${isLight ? '#ffffff' : '#1e293b'};
                color: ${isLight ? '#0f172a' : '#f8fafc'};
                font-size: 12px;
                font-weight: 700;
                cursor: pointer;
                transition: all 0.15s ease;
              "
              title="Close expanded view (Esc)"
            >
              <span>✕</span> Close
              <kbd style="font-size: 9.5px; opacity: 0.75; border: 1px solid ${isLight ? '#cbd5e1' : '#475569'}; padding: 1px 4px; border-radius: 3px; background: ${isLight ? '#f1f5f9' : '#0f172a'};">Esc</kbd>
            </button>
          </div>
        </div>

        <div id="activity-spikes-modal-legend-bar" style="padding: 8px 16px; background: ${isLight ? '#f8fafc' : '#0f172a'}; border-bottom: 1px solid ${isLight ? '#e2e8f0' : '#1e293b'}; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px;">
          ${this.generateLegendHtml()}
        </div>

        <div id="activity-spikes-modal-canvas-wrapper" style="
          flex: 1;
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 12px;
          background: ${isLight ? '#ffffff' : '#090d16'};
          overflow: hidden;
        ">
          <div id="activity-spikes-modal-d3-container" style="width: 100%; height: 100%; min-height: 440px;"></div>
        </div>

        <div style="
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 8px 16px;
          background: ${isLight ? '#f8fafc' : '#0b1120'};
          border-top: 1px solid ${isLight ? '#e2e8f0' : '#1e293b'};
          font-size: 11px;
          color: ${isLight ? '#64748b' : '#94a3b8'};
          font-family: monospace;
        ">
          <span>Scroll mouse wheel to zoom in • Drag left/right to pan timeline • Click legend series to isolate</span>
          <span>Press <kbd style="padding: 1px 4px; border-radius: 3px; border: 1px solid ${isLight ? '#cbd5e1' : '#475569'}; background: ${isLight ? '#ffffff' : '#1e293b'};">Esc</kbd> or click outside to exit</span>
        </div>
      </div>
    `;

    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) {
        this.closeFullscreenModal();
      }
    });

    const closeBtn = overlay.querySelector<HTMLButtonElement>('#activity-spikes-modal-close-btn');
    closeBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.closeFullscreenModal();
    });

    overlay.querySelectorAll<HTMLButtonElement>('[data-modal-theater]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const next = btn.dataset.modalTheater as SpikeTheaterId | undefined;
        if (next && next !== this.selectedTheater) {
          this.selectedTheater = next;
          this.hiddenSeries.clear();
          this.modalZoomTransform = d3.zoomIdentity;
          this.currentZoomTransform = d3.zoomIdentity;
          this.render();
          this.renderFullscreenModalChart();
        }
      });
    });

    this.keydownListener = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        this.closeFullscreenModal();
      }
    };
    window.addEventListener('keydown', this.keydownListener);

    document.body.appendChild(overlay);
    this.fullscreenModalEl = overlay;
    this.modalZoomTransform = d3.zoomIdentity;

    this.renderFullscreenModalChart();
  }

  private renderFullscreenModalChart(): void {
    if (!this.fullscreenModalEl) return;
    const modalContainer = this.fullscreenModalEl.querySelector<HTMLElement>('#activity-spikes-modal-d3-container');
    const legendBar = this.fullscreenModalEl.querySelector<HTMLElement>('#activity-spikes-modal-legend-bar');

    if (legendBar) {
      legendBar.innerHTML = this.generateLegendHtml();
      this.attachLegendListeners(
        legendBar,
        () => {
          if (modalContainer) this.renderD3Chart(modalContainer, true);
        },
        () => {
          this.renderFullscreenModalChart();
          this.syncMainLegendAndChart();
        },
      );
    }

    if (modalContainer) {
      this.renderD3Chart(modalContainer, true);
    }

    this.fullscreenModalEl.querySelectorAll<HTMLButtonElement>('[data-modal-theater]').forEach((btn) => {
      const tid = btn.dataset.modalTheater;
      if (tid === this.selectedTheater) {
        btn.classList.add('active');
      } else {
        btn.classList.remove('active');
      }
    });
  }

  public closeFullscreenModal(): void {
    if (this.keydownListener) {
      window.removeEventListener('keydown', this.keydownListener);
      this.keydownListener = null;
    }
    if (this.fullscreenModalEl) {
      this.fullscreenModalEl.remove();
      this.fullscreenModalEl = null;
    }
    this.modalZoomTransform = d3.zoomIdentity;
  }

  private generateLegendHtml(): string {
    const isLight = getCurrentTheme() === 'light';
    const seriesList = this.getSeriesForCurrentTheater();
    const hasHidden = this.hiddenSeries.size > 0;

    const chips = seriesList
      .map((s) => {
        const isHidden = this.hiddenSeries.has(s.id);
        const isHovered = this.hoveredSeries === s.id;

        return `
          <button
            type="button"
            class="spikes-legend-pill"
            data-series-id="${escapeHtml(s.id)}"
            style="
              display: inline-flex;
              align-items: center;
              gap: 6px;
              padding: 3px 8px;
              border-radius: 4px;
              font-size: 11px;
              font-family: monospace;
              cursor: pointer;
              transition: all 0.15s ease;
              background: ${isHidden ? 'transparent' : isLight ? '#ffffff' : 'rgba(15, 23, 42, 0.8)'};
              border: 1px solid ${isHidden ? (isLight ? '#e2e8f0' : '#334155') : s.color};
              color: ${isHidden ? (isLight ? '#94a3b8' : '#64748b') : isLight ? '#0f172a' : '#f8fafc'};
              font-weight: ${isHovered || !isHidden ? '600' : '400'};
              text-decoration: ${isHidden ? 'line-through' : 'none'};
              opacity: ${isHidden ? '0.6' : '1'};
            "
            title="Click to toggle line • Double-click / Solo to isolate"
          >
            <span style="display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: ${s.color};"></span>
            <span>${escapeHtml(s.label)}</span>
            <span
              class="spikes-solo-btn"
              data-solo-id="${escapeHtml(s.id)}"
              style="font-size: 9px; opacity: 0.65; padding: 0 3px; border-radius: 2px; border: 1px solid ${isLight ? '#cbd5e1' : '#475569'}; margin-left: 2px;"
              title="Solo view this stream"
            >Solo</span>
          </button>
        `;
      })
      .join('');

    const eamAccent = isLight ? '#0d9488' : '#2dd4bf';
    const eamActive = this.showEamBands;
    const eamCountBadge = this.eamStats
      ? ` (${this.eamStats.windowBroadcasts.toLocaleString()})`
      : this.eamLoading
        ? ' (…)'
        : '';
    const eamTooltip = this.eamStats
      ? `Toggle HFGCS EAM density heatmap behind chart — ${this.eamStats.windowBroadcasts.toLocaleString()} broadcasts clustered by zoom (${this.eamStats.windowExcludedBroadcasts} SKYMASTER/Exercise filtered out, NEET INTEL)`
      : 'Toggle HFGCS EAM density heatmap behind chart (NEET INTEL, excluding SKYMASTER/Exercise broadcasts)';
    const heatmapGradient = isLight
      ? 'linear-gradient(90deg, #0d9488 0%, #0284c7 35%, #d97706 70%, #e11d48 100%)'
      : 'linear-gradient(90deg, #0f766e 0%, #22d3ee 35%, #f59e0b 70%, #f43f5e 100%)';

    const visibleUcdpCount = this.getVisibleUcdpActions().length;
    const ucdpActive = this.showUcdpActions;
    const ucdpCountBadge = visibleUcdpCount > 0
      ? ` (${visibleUcdpCount})`
      : this.ucdpLoading
        ? ' (…)'
        : '';
    const ucdpSourceNote = this.ucdpSource === 'ucdp' ? 'UCDP API' : 'UCDP Conflict Feed';
    const ucdpTooltip = visibleUcdpCount > 0
      ? `Toggle UCDP major military action timestamps color-coded by theater — ${visibleUcdpCount} actions in view via ${ucdpSourceNote} (click markers to center map)`
      : 'Toggle UCDP major military action timestamps color-coded by theater';
    const ucdpTheaterOrder: Array<Exclude<SpikeTheaterId, 'all'>> = [
      'east-med',
      'iran-centcom',
      'black-sea',
      'taiwan-scs',
    ];
    const ucdpSwatchHtml = ucdpTheaterOrder
      .map((tid) => {
        const isTheaterVisible =
          this.selectedTheater === 'all' ? !this.hiddenSeries.has(tid) : this.selectedTheater === tid;
        const c = isLight ? THEATERS[tid].colorLight : THEATERS[tid].colorDark;
        const dotColor = ucdpActive && isTheaterVisible ? c : isLight ? '#94a3b8' : '#475569';
        const dotOpacity = ucdpActive && isTheaterVisible ? '1' : '0.35';
        return `<span style="display: inline-block; width: 5px; height: 5px; transform: rotate(45deg); background: ${dotColor}; opacity: ${dotOpacity};"></span>`;
      })
      .join('');

    const visibleTensionCount = this.getVisibleTensionActions().length;
    const tensionsActive = this.showTensionActions;
    const tensionsCountBadge = visibleTensionCount > 0
      ? ` (${visibleTensionCount})`
      : this.tensionsLoading
        ? ' (…)'
        : '';
    const tensionsTooltip = visibleTensionCount > 0
      ? `Toggle non-fatal geopolitical & military tension altercations color-coded by theater — ${visibleTensionCount} events in view (NATO/US, Iran/Israel, Ukraine/Russia, Taiwan/China, DPRK)`
      : 'Toggle non-fatal geopolitical & military tension altercations color-coded by theater';
    const tensionsSwatchHtml = ucdpTheaterOrder
      .map((tid) => {
        const isTheaterVisible =
          this.selectedTheater === 'all' ? !this.hiddenSeries.has(tid) : this.selectedTheater === tid;
        const c = isLight ? THEATERS[tid].colorLight : THEATERS[tid].colorDark;
        const strokeColor = tensionsActive && isTheaterVisible ? c : isLight ? '#94a3b8' : '#475569';
        const dotOpacity = tensionsActive && isTheaterVisible ? '1' : '0.35';
        return `<svg width="7" height="7" viewBox="0 0 8 8" style="display: inline-block; opacity: ${dotOpacity};"><polygon points="4,1 7.2,6.8 0.8,6.8" fill="none" stroke="${strokeColor}" stroke-width="1.4"/></svg>`;
      })
      .join('');

    return `
      <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 6px;">
        <span style="font-size: 10px; color: ${isLight ? '#64748b' : '#94a3b8'}; font-family: monospace; font-weight: 700;">SERIES:</span>
        ${chips}
      </div>
      <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 6px;">
        <button
          type="button"
          class="spikes-eam-toggle-btn"
          aria-pressed="${eamActive ? 'true' : 'false'}"
          style="
            display: inline-flex;
            align-items: center;
            gap: 6px;
            padding: 3px 8px;
            border-radius: 4px;
            font-size: 10.5px;
            font-family: monospace;
            font-weight: ${eamActive ? '600' : '400'};
            cursor: pointer;
            transition: all 0.15s ease;
            background: ${eamActive ? (isLight ? 'rgba(13, 148, 136, 0.10)' : 'rgba(45, 212, 191, 0.12)') : 'transparent'};
            border: 1px solid ${eamActive ? eamAccent : (isLight ? '#cbd5e1' : '#334155')};
            color: ${eamActive ? (isLight ? '#0f172a' : '#f1f5f9') : (isLight ? '#64748b' : '#94a3b8')};
            opacity: ${eamActive ? '1' : '0.68'};
          "
          title="${escapeHtml(eamTooltip)}"
        >
          <span style="display: inline-block; width: 22px; height: 8px; border-radius: 2px; background: ${eamActive ? heatmapGradient : (isLight ? '#cbd5e1' : '#475569')}; opacity: ${eamActive ? '0.92' : '0.5'};"></span>
          <span>EAM Heatmap${escapeHtml(eamCountBadge)}</span>
        </button>
        <button
          type="button"
          class="spikes-ucdp-toggle-btn"
          aria-pressed="${ucdpActive ? 'true' : 'false'}"
          style="
            display: inline-flex;
            align-items: center;
            gap: 6px;
            padding: 3px 8px;
            border-radius: 4px;
            font-size: 10.5px;
            font-family: monospace;
            font-weight: ${ucdpActive ? '600' : '400'};
            cursor: pointer;
            transition: all 0.15s ease;
            background: ${ucdpActive ? (isLight ? 'rgba(15, 23, 42, 0.05)' : 'rgba(148, 163, 184, 0.12)') : 'transparent'};
            border: 1px solid ${ucdpActive ? (isLight ? '#64748b' : '#94a3b8') : (isLight ? '#cbd5e1' : '#334155')};
            color: ${ucdpActive ? (isLight ? '#0f172a' : '#f1f5f9') : (isLight ? '#64748b' : '#94a3b8')};
            opacity: ${ucdpActive ? '1' : '0.68'};
          "
          title="${escapeHtml(ucdpTooltip)}"
        >
          <span style="display: inline-flex; align-items: center; gap: 3px;">${ucdpSwatchHtml}</span>
          <span>UCDP Actions${escapeHtml(ucdpCountBadge)}</span>
        </button>
        <button
          type="button"
          class="spikes-tensions-toggle-btn"
          aria-pressed="${tensionsActive ? 'true' : 'false'}"
          style="
            display: inline-flex;
            align-items: center;
            gap: 6px;
            padding: 3px 8px;
            border-radius: 4px;
            font-size: 10.5px;
            font-family: monospace;
            font-weight: ${tensionsActive ? '600' : '400'};
            cursor: pointer;
            transition: all 0.15s ease;
            background: ${tensionsActive ? (isLight ? 'rgba(15, 23, 42, 0.05)' : 'rgba(148, 163, 184, 0.12)') : 'transparent'};
            border: 1px dashed ${tensionsActive ? (isLight ? '#64748b' : '#94a3b8') : (isLight ? '#cbd5e1' : '#334155')};
            color: ${tensionsActive ? (isLight ? '#0f172a' : '#f1f5f9') : (isLight ? '#64748b' : '#94a3b8')};
            opacity: ${tensionsActive ? '1' : '0.68'};
          "
          title="${escapeHtml(tensionsTooltip)}"
        >
          <span style="display: inline-flex; align-items: center; gap: 2px;">${tensionsSwatchHtml}</span>
          <span>Tensions${escapeHtml(tensionsCountBadge)}</span>
        </button>
        ${
          hasHidden
            ? `<button type="button" class="spikes-show-all-btn social-chip" style="font-size: 10px; padding: 2px 7px; cursor: pointer;">Show All (${seriesList.length})</button>`
            : ''
        }
      </div>
    `;
  }

  private syncMainLegendAndChart(): void {
    const mainLegend = this.content.querySelector<HTMLElement>('#activity-spikes-main-legend-bar');
    const mainCanvas = this.content.querySelector<HTMLElement>('#activity-spikes-d3-canvas');
    if (mainLegend) {
      mainLegend.innerHTML = this.generateLegendHtml();
      this.attachLegendListeners(
        mainLegend,
        () => {
          if (mainCanvas) this.renderD3Chart(mainCanvas);
        },
        () => {
          this.syncMainLegendAndChart();
        },
      );
    }
    if (mainCanvas) {
      this.renderD3Chart(mainCanvas);
    }
  }

  private attachLegendListeners(
    container: HTMLElement,
    onChartUpdate: () => void,
    onLegendChange?: () => void,
  ): void {
    const seriesList = this.getSeriesForCurrentTheater();
    const notifyLegendChange = onLegendChange ?? onChartUpdate;

    container.querySelectorAll<HTMLElement>('.spikes-legend-pill').forEach((pill) => {
      const sid = pill.dataset.seriesId;
      if (!sid) return;

      pill.addEventListener('click', (e) => {
        // If clicking solo button specifically
        const target = e.target as HTMLElement;
        if (target.classList.contains('spikes-solo-btn')) {
          e.stopPropagation();
          this.hiddenSeries.clear();
          seriesList.forEach((s) => {
            if (s.id !== sid) this.hiddenSeries.add(s.id);
          });
          notifyLegendChange();
          return;
        }

        e.stopPropagation();
        if (this.hiddenSeries.has(sid)) {
          this.hiddenSeries.delete(sid);
        } else {
          // Keep at least one line visible
          if (this.hiddenSeries.size < seriesList.length - 1) {
            this.hiddenSeries.add(sid);
          }
        }
        notifyLegendChange();
      });

      pill.addEventListener('mouseenter', () => {
        this.hoveredSeries = sid;
        onChartUpdate();
      });

      pill.addEventListener('mouseleave', () => {
        this.hoveredSeries = null;
        onChartUpdate();
      });
    });

    container.querySelector<HTMLButtonElement>('.spikes-eam-toggle-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.showEamBands = !this.showEamBands;
      this.saveEamTogglePreference(this.showEamBands);
      if (this.showEamBands && this.eamBands.length === 0) {
        void this.syncEamActivityData();
      }
      this.syncMainLegendAndChart();
      if (this.fullscreenModalEl) {
        this.renderFullscreenModalChart();
      }
    });

    container.querySelector<HTMLButtonElement>('.spikes-ucdp-toggle-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.showUcdpActions = !this.showUcdpActions;
      this.saveUcdpTogglePreference(this.showUcdpActions);
      if (this.showUcdpActions && this.ucdpActions.length === 0) {
        void this.syncUcdpActions();
      }
      this.syncMainLegendAndChart();
      if (this.fullscreenModalEl) {
        this.renderFullscreenModalChart();
      }
    });

    container.querySelector<HTMLButtonElement>('.spikes-tensions-toggle-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.showTensionActions = !this.showTensionActions;
      this.saveTensionTogglePreference(this.showTensionActions);
      if (this.showTensionActions && this.tensionActions.length === 0) {
        void this.syncTensionActions();
      }
      this.syncMainLegendAndChart();
      if (this.fullscreenModalEl) {
        this.renderFullscreenModalChart();
      }
    });

    container.querySelector<HTMLButtonElement>('.spikes-show-all-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.hiddenSeries.clear();
      notifyLegendChange();
    });
  }

  public render(): void {
    const isLight = getCurrentTheme() === 'light';
    const tabs: { id: SpikeTheaterId; label: string }[] = [
      { id: 'all', label: 'All Theaters (Z-Score)' },
      { id: 'east-med', label: 'East Med / Levant' },
      { id: 'iran-centcom', label: 'Iran / CENTCOM' },
      { id: 'black-sea', label: 'Black Sea / Baltic' },
      { id: 'taiwan-scs', label: 'Taiwan / SCS' },
    ];

    const filteredEvents =
      this.selectedTheater === 'all'
        ? this.events
        : this.events.filter((e) => e.theaterId === this.selectedTheater);

    const activeTheaterCfg = this.selectedTheater !== 'all' ? THEATERS[this.selectedTheater] : null;

    this.content.innerHTML = `
      <div class="activity-spikes-panel" style="display: flex; flex-direction: column; gap: 10px; padding: 8px 10px; color: var(--text, #1e293b);">
        <div class="activity-spikes-toolbar" style="display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px;">
          <div class="activity-spikes-tabs" style="display: flex; flex-wrap: wrap; gap: 4px;">
            ${tabs
              .map(
                (tab) => `
              <button
                type="button"
                class="social-chip ${this.selectedTheater === tab.id ? 'active' : ''}"
                data-theater="${tab.id}"
                style="font-size: 10.5px; padding: 3px 8px; cursor: pointer;"
              >${escapeHtml(tab.label)}</button>
            `
              )
              .join('')}
          </div>
          <div style="display: flex; align-items: center; gap: 5px;">
            <button
              type="button"
              class="social-chip activity-spikes-reset-zoom"
              style="font-size: 10px; padding: 3px 8px; cursor: pointer; opacity: 0.45;"
              title="Reset zoom to 6 months"
            >↺ Reset</button>
            <button
              type="button"
              id="activity-spikes-fullscreen-btn"
              class="social-chip"
              style="font-size: 10px; padding: 3px 8px; cursor: pointer; display: inline-flex; align-items: center; gap: 4px;"
              title="Expand graph to fullscreen"
            ><span>⛶</span> Fullscreen</button>
            ${
              activeTheaterCfg
                ? `<button type="button" id="activity-spikes-focus-map" class="social-chip" data-lat="${activeTheaterCfg.lat}" data-lon="${activeTheaterCfg.lon}" style="font-size: 10px; padding: 3px 7px; cursor: pointer;" title="Center map on ${escapeHtml(activeTheaterCfg.label)}">📍 Focus Map</button>`
                : ''
            }
            <button
              type="button"
              id="activity-spikes-refresh-btn"
              class="social-chip"
              style="font-size: 10px; padding: 3px 7px; cursor: pointer;"
              title="Refresh telemetry"
            >↻ Sync</button>
          </div>
        </div>

        <div id="activity-spikes-main-legend-bar" style="padding: 6px 8px; background: var(--surface-hover, #f8fafc); border-radius: 6px; border: 1px solid var(--border, #e2e8f0); display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px;">
          ${this.generateLegendHtml()}
        </div>

        <div
          id="activity-spikes-chart-wrapper"
          style="position: relative; width: 100%; border-radius: 6px; overflow: hidden; background: ${isLight ? '#ffffff' : '#090d16'}; border: 1px solid var(--border, #e2e8f0);"
        >
          <div id="activity-spikes-d3-canvas" style="width: 100%; height: 340px;"></div>
        </div>

        <div class="activity-spikes-events-section" style="display: flex; flex-direction: column; gap: 6px;">
          <div style="display: flex; justify-content: space-between; align-items: center; font-size: 10px; color: var(--text-dim, #64748b); font-family: monospace; text-transform: uppercase; letter-spacing: 0.4px;">
            <span>Correlated Multi-Layer Spike Anomalies (> +2.5σ)</span>
            <span>${this.isOvhLiveFeed ? 'Source: OVH Dynamic Timeseries' : 'Source: Synthetic 6mo SQLite Telemetry'}</span>
          </div>
          <div style="display: flex; flex-direction: column; gap: 5px;">
            ${filteredEvents
              .slice()
              .reverse()
              .map((ev) => {
                const badgeBg = ev.severity === 'critical' ? 'rgba(220, 38, 38, 0.12)' : 'rgba(217, 119, 6, 0.12)';
                const badgeBorder = ev.severity === 'critical' ? 'rgba(220, 38, 38, 0.4)' : 'rgba(217, 119, 6, 0.4)';
                const badgeColor = ev.severity === 'critical' ? '#dc2626' : '#d97706';
                return `
                  <div
                    class="activity-spike-event-row"
                    data-lat="${ev.lat}"
                    data-lon="${ev.lon}"
                    style="display: flex; flex-direction: column; gap: 3px; padding: 6px 8px; border-radius: 5px; background: var(--surface, #ffffff); border: 1px solid var(--border, #e2e8f0); cursor: pointer; transition: background 0.15s ease;"
                    title="Click to center map on ${escapeHtml(ev.theaterLabel)}"
                  >
                    <div style="display: flex; align-items: center; justify-content: space-between; gap: 6px;">
                      <div style="display: flex; align-items: center; gap: 6px;">
                        <span style="font-family: monospace; font-size: 10px; font-weight: 700; padding: 1px 5px; border-radius: 3px; background: ${badgeBg}; border: 1px solid ${badgeBorder}; color: ${badgeColor};">+${ev.zScore.toFixed(1)}σ</span>
                        <span style="font-size: 11px; font-weight: 600; color: var(--text, #0f172a);">${escapeHtml(ev.theaterLabel)}</span>
                      </div>
                      <span style="font-family: monospace; font-size: 10px; color: var(--text-dim, #64748b);">${escapeHtml(ev.dateLabel)} ↗</span>
                    </div>
                    <div style="font-size: 11px; color: var(--text-secondary, #334155); line-height: 1.35;">${escapeHtml(ev.headline)}</div>
                    <div style="display: flex; flex-wrap: wrap; gap: 4px; margin-top: 2px;">
                      ${ev.layersTriggered
                        .map(
                          (layer) =>
                            `<span style="font-family: monospace; font-size: 9.5px; padding: 1px 5px; border-radius: 3px; background: ${isLight ? 'rgba(2, 132, 199, 0.08)' : 'rgba(56, 189, 248, 0.1)'}; color: ${isLight ? '#0284c7' : '#7dd3fc'}; border: 1px solid ${isLight ? 'rgba(2, 132, 199, 0.22)' : 'rgba(56, 189, 248, 0.25)'};">${escapeHtml(layer)}</span>`
                        )
                        .join('')}
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>
        </div>
      </div>
    `;

    const chartCanvas = this.content.querySelector<HTMLElement>('#activity-spikes-d3-canvas');
    const legendBar = this.content.querySelector<HTMLElement>('#activity-spikes-main-legend-bar');

    if (legendBar) {
      this.attachLegendListeners(
        legendBar,
        () => {
          if (chartCanvas) this.renderD3Chart(chartCanvas);
        },
        () => {
          this.syncMainLegendAndChart();
        },
      );
    }

    if (chartCanvas) {
      this.renderD3Chart(chartCanvas);

      if (this.resizeObserver) {
        this.resizeObserver.disconnect();
      }
      this.resizeObserver = new ResizeObserver(() => {
        if (chartCanvas && chartCanvas.clientWidth > 0) {
          this.renderD3Chart(chartCanvas);
        }
      });
      this.resizeObserver.observe(chartCanvas);
    }

    this.attachListeners();
  }

  private attachListeners(): void {
    this.content.querySelectorAll<HTMLButtonElement>('[data-theater]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const next = btn.dataset.theater as SpikeTheaterId | undefined;
        if (next && next !== this.selectedTheater) {
          this.selectedTheater = next;
          this.hiddenSeries.clear();
          this.currentZoomTransform = d3.zoomIdentity;
          this.render();
        }
      });
    });

    const fullscreenBtn = this.content.querySelector<HTMLButtonElement>('#activity-spikes-fullscreen-btn');
    fullscreenBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.openFullscreenModal();
    });

    const refreshBtn = this.content.querySelector<HTMLButtonElement>('#activity-spikes-refresh-btn');
    refreshBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.lastBucket = Math.floor(Date.now() / 1000);
      void this.syncTelemetryData();
      void this.syncEamActivityData();
      void this.syncUcdpActions();
      void this.syncTensionActions();
      this.setDataBadge('live', 'synced just now');
    });

    const focusBtn = this.content.querySelector<HTMLButtonElement>('#activity-spikes-focus-map');
    focusBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      const lat = Number(focusBtn.dataset.lat);
      const lon = Number(focusBtn.dataset.lon);
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        this.onLocationClick?.(lat, lon);
      }
    });

    this.content.querySelectorAll<HTMLElement>('.activity-spike-event-row').forEach((row) => {
      row.addEventListener('click', (e) => {
        e.stopPropagation();
        const lat = Number(row.dataset.lat);
        const lon = Number(row.dataset.lon);
        if (Number.isFinite(lat) && Number.isFinite(lon)) {
          this.onLocationClick?.(lat, lon);
        }
      });
    });
  }
}
