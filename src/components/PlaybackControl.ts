import { getSnapshotTimestamps, getSnapshotAt, type DashboardSnapshot } from '@/services/storage';
import type { ReplayTimelineSummary } from '@/components/MapContainer';
import { t } from '@/services/i18n';

export type ReplayWindowKey = '24h' | '48h' | '7d';
export type ReplayMilFilter = 'all' | 'air' | 'naval';

export interface ReplayCursorState {
  active: boolean;
  cursorMs: number;
  windowMs: number;
  windowKey: ReplayWindowKey;
  milFilter: ReplayMilFilter;
  showProjected: boolean;
  isPlaying: boolean;
}

const WINDOW_MS_MAP: Record<ReplayWindowKey, number> = {
  '24h': 24 * 60 * 60 * 1000,
  '48h': 48 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
};

const SPEED_OPTIONS = [0.25, 0.5, 1, 4, 12, 36] as const;
const SLIDER_MAX = 1000;
const MAP_TICK_INTERVAL_MS = 33; // Cap autoplay map updates to ~30 FPS to reduce CPU/GPU churn
const UI_REFRESH_INTERVAL_MS = 120;

export class PlaybackControl {
  private element: HTMLElement;
  private isPlaybackMode = false;
  private isPlaying = false;
  private windowKey: ReplayWindowKey = '24h';
  private milFilter: ReplayMilFilter = 'all';
  private showProjected = false;
  private speedIndex = 2; // default 1x
  private anchorEndMs = Date.now();
  private cursorMs = Date.now();
  private playRafId: number | null = null;
  private lastRafTs = 0;
  private lastMapTickTs = 0;
  private lastUiRefreshTs = 0;

  private timestamps: number[] = [];
  private lastRestoredSnapshotTs: number | null = null;

  private onSnapshotChange: ((snapshot: DashboardSnapshot | null) => void) | null = null;
  private onTimelineChangeCb: ((state: ReplayCursorState | null) => void) | null = null;
  private summaryProvider: ((windowMs: number, cursorMs?: number) => ReplayTimelineSummary | null) | null = null;

  constructor() {
    this.element = document.createElement('div');
    this.element.className = 'playback-control';
    this.element.innerHTML = `
      <button type="button" class="playback-toggle" title="${t('components.playback.toggleMode')} (24h–7d Multi-Layer Replay)">
        <span class="playback-icon">«</span>
        <span class="playback-toggle-label">Replay</span>
      </button>
      <div class="playback-panel hidden">
        <div class="playback-header">
          <span class="playback-header-title">TIMELINE REPLAY</span>
          <div class="playback-window-tabs" role="tablist" aria-label="Replay window">
            <button type="button" class="playback-win-btn active" data-window="24h">24h</button>
            <button type="button" class="playback-win-btn" data-window="48h">48h</button>
            <button type="button" class="playback-win-btn" data-window="7d">7d</button>
          </div>
          <button type="button" class="playback-close" aria-label="Close replay">×</button>
        </div>
        <div class="playback-slider-container">
          <div class="playback-sparkline" title="Click bar to jump to event spike"></div>
          <input type="range" class="playback-slider" min="0" max="${SLIDER_MAX}" value="${SLIDER_MAX}">
          <div class="playback-time-row">
            <div class="playback-time">${t('components.playback.live')}</div>
            <div class="playback-offset">Now</div>
          </div>
          <div class="playback-layer-stats"></div>
          <div class="playback-filter-row" role="group" aria-label="Military replay filters">
            <div class="playback-filter-group">
              <button type="button" class="playback-filter-btn active" data-mil-filter="all" title="Show all military contacts">All</button>
              <button type="button" class="playback-filter-btn" data-mil-filter="air" title="Show military aircraft only">Air</button>
              <button type="button" class="playback-filter-btn" data-mil-filter="naval" title="Show naval vessels only">Naval</button>
            </div>
            <button type="button" class="playback-proj-btn" title="Show estimated/back-projected straight trails when only one observation exists">Projected</button>
          </div>
        </div>
        <div class="playback-controls">
          <button type="button" class="playback-btn" data-action="start" title="Jump to start of window">⏮</button>
          <button type="button" class="playback-btn" data-action="prev" title="Step backward">◀</button>
          <button type="button" class="playback-btn playback-play-btn" data-action="play-pause" title="Play / Pause replay">▶</button>
          <button type="button" class="playback-btn" data-action="next" title="Step forward">▶|</button>
          <button type="button" class="playback-btn playback-speed-btn" data-action="speed" title="Cycle playback speed">1x</button>
          <button type="button" class="playback-btn playback-live active" data-action="live">${t('components.playback.live')}</button>
        </div>
      </div>
    `;

    this.setupEventListeners();
  }

  private get windowMs(): number {
    return WINDOW_MS_MAP[this.windowKey];
  }

  private get windowStartMs(): number {
    return this.anchorEndMs - this.windowMs;
  }

  private setupEventListeners(): void {
    const toggle = this.element.querySelector('.playback-toggle')!;
    const panel = this.element.querySelector('.playback-panel')!;
    const closeBtn = this.element.querySelector('.playback-close')!;
    const slider = this.element.querySelector('.playback-slider') as HTMLInputElement;
    const sparkline = this.element.querySelector('.playback-sparkline')!;

    toggle.addEventListener('click', async () => {
      panel.classList.toggle('hidden');
      if (!panel.classList.contains('hidden')) {
        if (!this.isPlaybackMode) {
          this.anchorEndMs = Date.now();
          this.cursorMs = this.anchorEndMs;
          slider.value = String(SLIDER_MAX);
        }
        await this.loadTimestamps();
        this.renderSparklineAndStats();
        this.updateTimeDisplay();
      }
    });

    closeBtn.addEventListener('click', () => {
      panel.classList.add('hidden');
      this.goLive();
    });

    slider.addEventListener('input', () => {
      const ratio = Number(slider.value) / SLIDER_MAX;
      if (ratio >= 0.999) {
        this.goLive();
        return;
      }
      this.stopAutoPlay();
      this.seekToTimestamp(this.windowStartMs + ratio * this.windowMs);
    });

    sparkline.addEventListener('click', (e) => {
      const bar = (e.target as HTMLElement).closest<HTMLElement>('[data-bucket-ratio]');
      if (!bar) return;
      const ratio = Number(bar.dataset.bucketRatio);
      if (!Number.isFinite(ratio)) return;
      this.stopAutoPlay();
      const clamped = Math.max(0, Math.min(0.995, ratio));
      slider.value = String(Math.round(clamped * SLIDER_MAX));
      this.seekToTimestamp(this.windowStartMs + clamped * this.windowMs);
    });

    this.element.querySelectorAll<HTMLButtonElement>('.playback-win-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.window as ReplayWindowKey | undefined;
        if (!key || key === this.windowKey) return;
        this.setWindowKey(key);
      });
    });

    this.element.querySelectorAll<HTMLButtonElement>('.playback-filter-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const filter = btn.dataset.milFilter as ReplayMilFilter | undefined;
        if (!filter || filter === this.milFilter) return;
        this.milFilter = filter;
        this.element.querySelectorAll<HTMLButtonElement>('.playback-filter-btn').forEach((b) => {
          b.classList.toggle('active', b.dataset.milFilter === filter);
        });
        if (this.isPlaybackMode) this.emitTimelineState();
      });
    });

    const projBtn = this.element.querySelector<HTMLButtonElement>('.playback-proj-btn');
    projBtn?.addEventListener('click', () => {
      this.showProjected = !this.showProjected;
      projBtn.classList.toggle('active', this.showProjected);
      if (this.isPlaybackMode) this.emitTimelineState();
    });

    this.element.querySelectorAll<HTMLButtonElement>('.playback-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const action = btn.dataset.action;
        if (action) this.handleAction(action);
      });
    });
  }

  private setWindowKey(key: ReplayWindowKey): void {
    this.windowKey = key;
    this.element.querySelectorAll<HTMLButtonElement>('.playback-win-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.window === key);
    });

    if (!this.isPlaybackMode) {
      this.anchorEndMs = Date.now();
      this.cursorMs = this.anchorEndMs;
    } else {
      const minTs = this.windowStartMs;
      if (this.cursorMs < minTs) this.cursorMs = minTs;
      this.syncSliderFromCursor();
      this.emitTimelineState();
    }
    this.renderSparklineAndStats();
    this.updateTimeDisplay();
  }

  private async loadTimestamps(): Promise<void> {
    try {
      this.timestamps = await getSnapshotTimestamps();
      this.timestamps.sort((a, b) => a - b);
    } catch {
      this.timestamps = [];
    }
  }

  private seekToTimestamp(targetMs: number, refreshUi = true): void {
    const start = this.windowStartMs;
    const end = this.anchorEndMs;
    const clamped = Math.max(start, Math.min(end, Math.round(targetMs)));

    if (clamped >= end - 5_000) {
      this.goLive();
      return;
    }

    this.cursorMs = clamped;
    this.isPlaybackMode = true;
    this.syncSliderFromCursor();
    if (refreshUi) {
      this.updateTimeDisplay();
      this.renderSparklineAndStats();
    }
    this.emitTimelineState();
    void this.syncNearestSnapshot(clamped);

    document.body.classList.add('playback-mode');
    this.element.querySelector('.playback-toggle')?.classList.add('active');
    this.element.querySelector('.playback-live')?.classList.remove('active');
  }

  private emitTimelineState(): void {
    this.onTimelineChangeCb?.({
      active: true,
      cursorMs: this.cursorMs,
      windowMs: this.windowMs,
      windowKey: this.windowKey,
      milFilter: this.milFilter,
      showProjected: this.showProjected,
      isPlaying: this.isPlaying,
    });
  }

  private async syncNearestSnapshot(targetMs: number): Promise<void> {
    if (this.timestamps.length === 0) return;
    let bestTs: number | null = null;
    let bestDiff = 20 * 60 * 1000; // within 20 minutes
    for (const ts of this.timestamps) {
      const diff = Math.abs(ts - targetMs);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestTs = ts;
      }
    }
    if (bestTs !== null && bestTs !== this.lastRestoredSnapshotTs) {
      this.lastRestoredSnapshotTs = bestTs;
      try {
        const snapshot = await getSnapshotAt(bestTs);
        if (snapshot && this.isPlaybackMode) {
          this.onSnapshotChange?.(snapshot);
        }
      } catch {
        // Ignore snapshot read failure
      }
    }
  }

  private syncSliderFromCursor(): void {
    const slider = this.element.querySelector('.playback-slider') as HTMLInputElement | null;
    if (!slider) return;
    const ratio = (this.cursorMs - this.windowStartMs) / Math.max(1, this.windowMs);
    slider.value = String(Math.max(0, Math.min(SLIDER_MAX, Math.round(ratio * SLIDER_MAX))));
  }

  private startAutoPlay(): void {
    if (this.isPlaying) return;
    if (!this.isPlaybackMode || this.cursorMs >= this.anchorEndMs - 10_000) {
      this.anchorEndMs = Date.now();
      this.seekToTimestamp(this.windowStartMs);
    }
    this.isPlaying = true;
    this.lastRafTs = 0;
    this.lastMapTickTs = 0;
    this.lastUiRefreshTs = 0;
    this.updatePlayButton();

    const step = (now: number): void => {
      if (!this.isPlaying) return;
      if (this.lastRafTs === 0) {
        this.lastRafTs = now;
        this.lastMapTickTs = now;
        this.playRafId = requestAnimationFrame(step);
        return;
      }
      if (now - this.lastMapTickTs < MAP_TICK_INTERVAL_MS) {
        this.playRafId = requestAnimationFrame(step);
        return;
      }
      const dtSec = Math.min(0.1, Math.max(0, (now - this.lastRafTs) / 1000));
      this.lastRafTs = now;
      this.lastMapTickTs = now;

      const speedMult = SPEED_OPTIONS[this.speedIndex] ?? 1;
      // At 1x: advances 15 minutes of replay time per second (full 24h in ~96s; at 0.25x in ~6.4m; at 4x in ~24s)
      const scaleFactor = this.windowKey === '7d' ? 3 : this.windowKey === '48h' ? 1.5 : 1;
      const advanceMs = speedMult * 15 * 60 * 1000 * scaleFactor * dtSec;
      const nextMs = this.cursorMs + advanceMs;
      if (nextMs >= this.anchorEndMs) {
        this.stopAutoPlay();
        this.goLive();
        return;
      }
      const shouldRefreshUi = now - this.lastUiRefreshTs >= UI_REFRESH_INTERVAL_MS;
      if (shouldRefreshUi) this.lastUiRefreshTs = now;
      this.seekToTimestamp(nextMs, shouldRefreshUi);
      this.playRafId = requestAnimationFrame(step);
    };

    this.playRafId = requestAnimationFrame(step);
  }

  private stopAutoPlay(): void {
    const wasPlaying = this.isPlaying;
    if (this.playRafId !== null) {
      cancelAnimationFrame(this.playRafId);
      this.playRafId = null;
    }
    this.lastRafTs = 0;
    this.isPlaying = false;
    this.updatePlayButton();
    if (wasPlaying && this.isPlaybackMode) {
      this.emitTimelineState();
    }
  }

  private updatePlayButton(): void {
    const btn = this.element.querySelector<HTMLButtonElement>('.playback-play-btn');
    if (!btn) return;
    btn.textContent = this.isPlaying ? '⏸' : '▶';
    btn.classList.toggle('playing', this.isPlaying);
  }

  private goLive(): void {
    this.stopAutoPlay();
    const wasInPlayback = this.isPlaybackMode;
    this.isPlaybackMode = false;
    this.lastRestoredSnapshotTs = null;
    this.anchorEndMs = Date.now();
    this.cursorMs = this.anchorEndMs;

    const slider = this.element.querySelector('.playback-slider') as HTMLInputElement | null;
    if (slider) slider.value = String(SLIDER_MAX);

    this.updateTimeDisplay();
    this.renderSparklineAndStats();

    if (wasInPlayback) {
      this.onTimelineChangeCb?.(null);
      this.onSnapshotChange?.(null);
    }

    document.body.classList.remove('playback-mode');
    this.element.querySelector('.playback-toggle')?.classList.remove('active');
    this.element.querySelector('.playback-live')?.classList.add('active');
  }

  private handleAction(action: string): void {
    const stepMs = this.windowKey === '7d'
      ? 6 * 60 * 60 * 1000
      : this.windowKey === '48h'
        ? 2 * 60 * 60 * 1000
        : 60 * 60 * 1000;

    switch (action) {
      case 'start':
        this.stopAutoPlay();
        this.anchorEndMs = Date.now();
        this.seekToTimestamp(this.windowStartMs);
        return;
      case 'prev':
        this.stopAutoPlay();
        if (!this.isPlaybackMode) this.anchorEndMs = Date.now();
        this.seekToTimestamp((this.isPlaybackMode ? this.cursorMs : this.anchorEndMs) - stepMs);
        return;
      case 'next':
        this.stopAutoPlay();
        if (!this.isPlaybackMode) return;
        this.seekToTimestamp(this.cursorMs + stepMs);
        return;
      case 'play-pause':
        if (this.isPlaying) this.stopAutoPlay();
        else this.startAutoPlay();
        return;
      case 'speed': {
        this.speedIndex = (this.speedIndex + 1) % SPEED_OPTIONS.length;
        const speedBtn = this.element.querySelector<HTMLButtonElement>('.playback-speed-btn');
        if (speedBtn) speedBtn.textContent = `${SPEED_OPTIONS[this.speedIndex]}x`;
        return;
      }
      case 'live':
        this.goLive();
        return;
    }
  }

  private updateTimeDisplay(): void {
    const display = this.element.querySelector('.playback-time');
    const offsetEl = this.element.querySelector('.playback-offset');
    if (!display) return;

    if (!this.isPlaybackMode) {
      display.textContent = t('components.playback.live');
      display.classList.remove('historical');
      if (offsetEl) offsetEl.textContent = `Window: ${this.windowKey}`;
      return;
    }

    const date = new Date(this.cursorMs);
    display.textContent = date.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: 'UTC',
    }) + ' UTC';
    display.classList.add('historical');

    if (offsetEl) {
      const diffMs = Math.max(0, this.anchorEndMs - this.cursorMs);
      const hrs = Math.floor(diffMs / 3_600_000);
      const mins = Math.floor((diffMs % 3_600_000) / 60_000);
      offsetEl.textContent = hrs >= 24
        ? `-${Math.floor(hrs / 24)}d ${hrs % 24}h`
        : hrs > 0
          ? `-${hrs}h ${mins}m`
          : `-${mins}m`;
    }
  }

  private renderSparklineAndStats(): void {
    const sparklineEl = this.element.querySelector('.playback-sparkline');
    const statsEl = this.element.querySelector('.playback-layer-stats');
    const summary = this.summaryProvider?.(this.windowMs, this.isPlaybackMode ? this.cursorMs : undefined) ?? null;

    if (sparklineEl) {
      if (!summary || summary.buckets.length === 0) {
        sparklineEl.innerHTML = '';
      } else {
        const cursorRatio = this.isPlaybackMode
          ? (this.cursorMs - this.windowStartMs) / Math.max(1, this.windowMs)
          : 1;
        const maxVal = Math.max(1, summary.maxBucket);
        const count = summary.buckets.length;
        sparklineEl.innerHTML = summary.buckets.map((val, idx) => {
          const barRatio = (idx + 0.5) / count;
          const heightPct = val > 0 ? Math.max(14, Math.round((val / maxVal) * 100)) : 6;
          const past = barRatio <= cursorRatio + 0.01;
          return `<span class="playback-spark-bar ${past ? 'past' : 'future'} ${val > 0 ? 'has-events' : ''}" data-bucket-ratio="${barRatio.toFixed(4)}" style="height:${heightPct}%" title="${val} events"></span>`;
        }).join('');
      }
    }

    if (statsEl) {
      if (!summary) {
        statsEl.innerHTML = '';
      } else {
        const c = summary.layerCounts;
        const pills: string[] = [];
        if (c.flights + c.vessels > 0) pills.push(`<span>Mil ${c.flights + c.vessels}</span>`);
        if (c.ships > 0) pills.push(`<span>Ships ${c.ships}</span>`);
        if (c.fires > 0) pills.push(`<span>Fires ${c.fires}</span>`);
        if (c.earthquakes > 0) pills.push(`<span>Quakes ${c.earthquakes}</span>`);
        if (c.conflicts > 0) pills.push(`<span>Conflict ${c.conflicts}</span>`);
        if (c.protests > 0) pills.push(`<span>Unrest ${c.protests}</span>`);
        if (c.news > 0) pills.push(`<span>News ${c.news}</span>`);
        if (c.outages > 0) pills.push(`<span>Outages ${c.outages}</span>`);
        statsEl.innerHTML = pills.length > 0
          ? pills.join('')
          : '<span class="playback-stat-empty">Scrub timeline to replay events</span>';
      }
    }
  }

  public onSnapshot(callback: (snapshot: DashboardSnapshot | null) => void): void {
    this.onSnapshotChange = callback;
  }

  public onTimelineChange(callback: (state: ReplayCursorState | null) => void): void {
    this.onTimelineChangeCb = callback;
  }

  public setTimelineSummaryProvider(
    provider: (windowMs: number, cursorMs?: number) => ReplayTimelineSummary | null,
  ): void {
    this.summaryProvider = provider;
  }

  public exitReplay(): void {
    this.goLive();
  }

  public getElement(): HTMLElement {
    return this.element;
  }

  public isInPlaybackMode(): boolean {
    return this.isPlaybackMode;
  }

  public destroy(): void {
    this.stopAutoPlay();
  }
}
