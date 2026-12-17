import { escapeHtml } from '@/utils/sanitize';
import {
  formatWhatChangedMarkdown,
  type WhatChangedReport,
  type VisitEventItem,
} from '@/services/what-changed';

type WhatChangedTab = 'all' | 'threats' | 'events' | 'infra' | 'headlines';

export interface WhatChangedCallbacks {
  onFlyTo?: (lat: number, lon: number) => void;
  onSelectCountry?: (code: string, name: string) => void;
  onAcknowledge?: () => void;
  onRefresh?: () => void;
}

export class WhatChangedModal {
  private buttonEl: HTMLButtonElement;
  private overlayEl: HTMLElement;
  private bannerEl: HTMLElement | null = null;
  private report: WhatChangedReport | null = null;
  private activeTab: WhatChangedTab = 'all';
  private callbacks: WhatChangedCallbacks;
  private bannerDismissed = false;
  private keydownHandler: (e: KeyboardEvent) => void;

  constructor(callbacks: WhatChangedCallbacks = {}) {
    this.callbacks = callbacks;

    this.buttonEl = document.createElement('button');
    this.buttonEl.type = 'button';
    this.buttonEl.className = 'what-changed-btn';
    this.buttonEl.title = 'What Changed Since Last Visit';
    this.buttonEl.setAttribute('aria-label', 'What Changed Since Last Visit');
    this.buttonEl.innerHTML = `
      <span class="what-changed-delta-icon" aria-hidden="true">△</span>
      <span class="what-changed-btn-label">Changes</span>
      <span class="what-changed-btn-badge hidden"></span>
    `;
    this.buttonEl.addEventListener('click', () => this.open());

    this.overlayEl = document.createElement('div');
    this.overlayEl.className = 'what-changed-overlay hidden';
    this.overlayEl.setAttribute('role', 'dialog');
    this.overlayEl.setAttribute('aria-modal', 'true');
    this.overlayEl.setAttribute('aria-label', 'What Changed Since Last Visit');
    this.overlayEl.addEventListener('click', (e) => {
      if (e.target === this.overlayEl) this.close();
    });
    document.body.appendChild(this.overlayEl);

    this.keydownHandler = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !this.overlayEl.classList.contains('hidden')) {
        this.close();
      }
    };
    document.addEventListener('keydown', this.keydownHandler);
  }

  public getButton(): HTMLButtonElement {
    return this.buttonEl;
  }

  public updateReport(report: WhatChangedReport, showReturningBanner = false): void {
    this.report = report;
    this.updateButtonBadge();

    if (!this.overlayEl.classList.contains('hidden')) {
      this.renderModal();
    }

    if (
      showReturningBanner &&
      !this.bannerDismissed &&
      report.hasBaseline &&
      report.totalChanges > 0 &&
      report.elapsedMs >= 5 * 60 * 1000
    ) {
      this.showBanner(report);
    } else if (report.totalChanges === 0) {
      this.hideBanner();
    }
  }

  private updateButtonBadge(): void {
    const badge = this.buttonEl.querySelector('.what-changed-btn-badge');
    if (!badge) return;
    const count = this.report?.hasBaseline ? this.report.totalChanges : 0;
    if (count > 0) {
      badge.textContent = count > 99 ? '99+' : String(count);
      badge.classList.remove('hidden');
      this.buttonEl.classList.add('has-changes');
    } else {
      badge.textContent = '';
      badge.classList.add('hidden');
      this.buttonEl.classList.remove('has-changes');
    }
  }

  private showBanner(report: WhatChangedReport): void {
    if (!this.bannerEl) {
      const el = document.createElement('div');
      el.className = 'what-changed-banner';
      document.body.appendChild(el);
      this.bannerEl = el;
    }

    const parts: string[] = [];
    if (report.ciiDeltas.length > 0) parts.push(`${report.ciiDeltas.length} CII mover${report.ciiDeltas.length === 1 ? '' : 's'}`);
    const eventTotal = report.newConflicts.length + report.newEarthquakes.length + report.newProtests.length + report.newCyberThreats.length;
    if (eventTotal > 0) parts.push(`${eventTotal} new event${eventTotal === 1 ? '' : 's'}`);
    if (report.degradedCables.length + report.newOutages.length > 0) {
      parts.push(`${report.degradedCables.length + report.newOutages.length} infra/outage`);
    }
    if (report.fireDelta >= 20) parts.push(`+${report.fireDelta} fires`);
    if (parts.length === 0 && report.newHeadlines.length > 0) {
      parts.push(`${report.newHeadlines.length} new headline${report.newHeadlines.length === 1 ? '' : 's'}`);
    }

    this.bannerEl.innerHTML = `
      <span class="what-changed-banner-dot"></span>
      <span class="what-changed-banner-text">
        <strong>Since your last visit (${escapeHtml(report.elapsedLabel)}):</strong>
        ${escapeHtml(parts.join(' · ') || `${report.totalChanges} updates`)}
      </span>
      <button type="button" class="what-changed-banner-action" data-wc-banner="open">View Digest</button>
      <button type="button" class="what-changed-banner-close" data-wc-banner="dismiss" aria-label="Dismiss">×</button>
    `;

    this.bannerEl.querySelector('[data-wc-banner="open"]')?.addEventListener('click', () => {
      this.hideBanner();
      this.open();
    });
    this.bannerEl.querySelector('[data-wc-banner="dismiss"]')?.addEventListener('click', () => {
      this.bannerDismissed = true;
      this.hideBanner();
    });
  }

  private hideBanner(): void {
    if (this.bannerEl) {
      this.bannerEl.remove();
      this.bannerEl = null;
    }
  }

  public open(): void {
    this.hideBanner();
    this.callbacks.onRefresh?.();
    this.renderModal();
    this.overlayEl.classList.remove('hidden');
  }

  public close(): void {
    this.overlayEl.classList.add('hidden');
  }

  private renderEventRows(items: VisitEventItem[], badgeLabel: string, badgeClass: string): string {
    if (items.length === 0) return '';
    return items.slice(0, 18).map((item) => {
      const hasGeo = typeof item.lat === 'number' && typeof item.lon === 'number' && Number.isFinite(item.lat) && Number.isFinite(item.lon);
      return `
        <div class="wc-row ${hasGeo ? 'clickable' : ''}" ${hasGeo ? `data-wc-fly="${item.lat},${item.lon}"` : ''}>
          <span class="wc-pill ${badgeClass}">${escapeHtml(badgeLabel)}</span>
          <div class="wc-row-main">
            <div class="wc-row-title">${escapeHtml(item.title)}</div>
            ${item.detail ? `<div class="wc-row-detail">${escapeHtml(item.detail)}</div>` : ''}
          </div>
          ${hasGeo ? '<span class="wc-row-go" title="Fly to location">⌖</span>' : ''}
        </div>
      `;
    }).join('');
  }

  private renderModal(): void {
    const r = this.report;
    if (!r) {
      this.overlayEl.innerHTML = `
        <div class="what-changed-modal">
          <div class="wc-header">
            <span class="wc-title">△ WHAT CHANGED</span>
            <button type="button" class="wc-close" data-wc-act="close">×</button>
          </div>
          <div class="wc-body"><div class="wc-empty">Loading current intelligence baseline...</div></div>
        </div>
      `;
      this.bindModalEvents();
      return;
    }

    const sinceStr = r.previousVisitAt
      ? `${new Date(r.previousVisitAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })} (${r.elapsedLabel})`
      : 'First recorded session — baseline saved';

    const newEventsTotal = r.newConflicts.length + r.newEarthquakes.length + r.newProtests.length + r.newCyberThreats.length;
    const infraTotal = r.degradedCables.length + r.newOutages.length;
    const threatTotal = r.ciiDeltas.length + r.hotspotDeltas.length;

    let bodyHtml = '';

    if (!r.hasBaseline) {
      bodyHtml = `
        <div class="wc-empty">
          <strong>Baseline recorded!</strong><br/>
          Tracking ${Object.keys(r.ciiDeltas).length === 0 ? 'CII country scores' : 'scores'}, hotspots, undersea cables, internet outages, wildfires (${r.currentFireCount}), earthquakes, conflict events, and headlines.<br/><br/>
          When you return in your next session (or after new events arrive), this digest will highlight every score jump, new outage, wildfire surge, and breaking incident since now.
        </div>
      `;
    } else if (r.totalChanges === 0 && r.fireDelta === 0) {
      bodyHtml = `
        <div class="wc-empty">
          No significant changes detected since <strong>${escapeHtml(r.elapsedLabel)}</strong>.
          <div class="wc-empty-sub">Active fires: ${r.currentFireCount.toLocaleString()} · Baseline: ${escapeHtml(sinceStr)}</div>
        </div>
      `;
    } else {
      const sections: string[] = [];

      // Threat & CII section
      if ((this.activeTab === 'all' || this.activeTab === 'threats') && (r.ciiDeltas.length > 0 || r.hotspotDeltas.length > 0)) {
        const ciiRows = r.ciiDeltas.slice(0, 12).map((c) => {
          const isUp = c.delta > 0;
          return `
            <div class="wc-row clickable" data-wc-country="${escapeHtml(c.code)}" data-wc-country-name="${escapeHtml(c.name)}">
              <span class="wc-delta-badge ${isUp ? 'up' : 'down'}">${isUp ? '+' : ''}${c.delta}</span>
              <div class="wc-row-main">
                <div class="wc-row-title">${escapeHtml(c.name)} <span class="wc-code">(${escapeHtml(c.code)})</span></div>
                <div class="wc-row-detail">CII Score ${c.previousScore} → ${c.currentScore} · ${escapeHtml(c.level)}</div>
              </div>
              <span class="wc-row-go" title="Open Country Brief">→</span>
            </div>
          `;
        }).join('');

        const hotspotRows = r.hotspotDeltas.map((h) => `
          <div class="wc-row">
            <span class="wc-pill warn">HOTSPOT</span>
            <div class="wc-row-main">
              <div class="wc-row-title">${escapeHtml(h.id)}</div>
              <div class="wc-row-detail">Alert level: ${escapeHtml(h.previousLevel)} → <strong>${escapeHtml(h.currentLevel)}</strong></div>
            </div>
          </div>
        `).join('');

        sections.push(`
          <div class="wc-section">
            <div class="wc-section-title">Threat &amp; CII Score Deltas (${threatTotal})</div>
            ${ciiRows}${hotspotRows}
          </div>
        `);
      }

      // Events section
      if ((this.activeTab === 'all' || this.activeTab === 'events') && newEventsTotal > 0) {
        const eventRows = [
          this.renderEventRows(r.newConflicts, 'CONFLICT', 'crit'),
          this.renderEventRows(r.newEarthquakes, 'QUAKE', 'warn'),
          this.renderEventRows(r.newProtests, 'UNREST', 'warn'),
          this.renderEventRows(r.newCyberThreats, 'CYBER', 'purple'),
        ].join('');

        sections.push(`
          <div class="wc-section">
            <div class="wc-section-title">New High-Impact Events (${newEventsTotal})</div>
            ${eventRows}
          </div>
        `);
      }

      // Infrastructure, Outages & Wildfires section
      if (
        (this.activeTab === 'all' || this.activeTab === 'infra') &&
        (infraTotal > 0 || r.fireDelta !== 0 || r.fireRegionDeltas.length > 0 || r.militaryFlightDelta !== 0 || r.militaryVesselDelta !== 0)
      ) {
        const cableRows = r.degradedCables.map((c) => `
          <div class="wc-row">
            <span class="wc-pill crit">CABLE</span>
            <div class="wc-row-main">
              <div class="wc-row-title">${escapeHtml(c.name)}</div>
              <div class="wc-row-detail">Health degraded: ${escapeHtml(c.previousStatus)} → <strong>${escapeHtml(c.currentStatus)}</strong></div>
            </div>
          </div>
        `).join('');

        const outageRows = this.renderEventRows(r.newOutages, 'OUTAGE', 'crit');

        const fireRow = (r.fireDelta !== 0 || r.fireRegionDeltas.length > 0)
          ? `<div class="wc-row">
              <span class="wc-pill ${r.fireDelta > 0 ? 'warn' : 'info'}">FIRES</span>
              <div class="wc-row-main">
                <div class="wc-row-title">Satellite Thermal Detections: ${r.fireDelta >= 0 ? '+' : ''}${r.fireDelta.toLocaleString()} (${r.previousFireCount.toLocaleString()} → ${r.currentFireCount.toLocaleString()})</div>
                ${r.fireRegionDeltas.length > 0
                  ? `<div class="wc-row-detail">${r.fireRegionDeltas.slice(0, 4).map((fr) => `${escapeHtml(fr.region)} ${fr.delta >= 0 ? '+' : ''}${fr.delta}`).join(' · ')}</div>`
                  : ''}
              </div>
            </div>`
          : '';

        const milRow = (Math.abs(r.militaryFlightDelta) >= 3 || Math.abs(r.militaryVesselDelta) >= 2)
          ? `<div class="wc-row">
              <span class="wc-pill info">POSTURE</span>
              <div class="wc-row-main">
                <div class="wc-row-title">Tracked Military Contacts Delta</div>
                <div class="wc-row-detail">Airborne: ${r.militaryFlightDelta >= 0 ? '+' : ''}${r.militaryFlightDelta} · Naval: ${r.militaryVesselDelta >= 0 ? '+' : ''}${r.militaryVesselDelta}</div>
              </div>
            </div>`
          : '';

        sections.push(`
          <div class="wc-section">
            <div class="wc-section-title">Infrastructure, Outages &amp; Fires</div>
            ${cableRows}${outageRows}${fireRow}${milRow}
          </div>
        `);
      }

      // Headlines section
      if ((this.activeTab === 'all' || this.activeTab === 'headlines') && r.newHeadlines.length > 0) {
        sections.push(`
          <div class="wc-section">
            <div class="wc-section-title">New Breaking Headlines (${r.newHeadlines.length})</div>
            ${this.renderEventRows(r.newHeadlines, 'NEWS', 'info')}
          </div>
        `);
      }

      bodyHtml = sections.length > 0
        ? sections.join('')
        : '<div class="wc-empty">No changes in this category since last visit.</div>';
    }

    const tabs: Array<{ id: WhatChangedTab; label: string; count?: number }> = [
      { id: 'all', label: 'All', count: r.totalChanges },
      { id: 'threats', label: 'CII & Threats', count: threatTotal },
      { id: 'events', label: 'Events', count: newEventsTotal },
      { id: 'infra', label: 'Infra & Fires', count: infraTotal },
      { id: 'headlines', label: 'Headlines', count: r.newHeadlines.length },
    ];

    this.overlayEl.innerHTML = `
      <div class="what-changed-modal">
        <div class="wc-header">
          <div class="wc-header-left">
            <span class="wc-title">△ WHAT CHANGED</span>
            <span class="wc-subtitle">Since ${escapeHtml(sinceStr)}</span>
          </div>
          <div class="wc-header-actions">
            <button type="button" class="wc-btn-sm" data-wc-act="copy-md" title="Copy Markdown digest">Copy MD</button>
            <button type="button" class="wc-close" data-wc-act="close" aria-label="Close">×</button>
          </div>
        </div>
        <div class="wc-kpis">
          <div class="wc-kpi"><span class="wc-kpi-val">${threatTotal}</span><span class="wc-kpi-lbl">CII / Threats</span></div>
          <div class="wc-kpi"><span class="wc-kpi-val">${newEventsTotal}</span><span class="wc-kpi-lbl">New Events</span></div>
          <div class="wc-kpi"><span class="wc-kpi-val">${infraTotal}</span><span class="wc-kpi-lbl">Outages / Cables</span></div>
          <div class="wc-kpi"><span class="wc-kpi-val">${r.fireDelta >= 0 ? '+' : ''}${r.fireDelta}</span><span class="wc-kpi-lbl">Fire Delta</span></div>
        </div>
        <div class="wc-tabs">
          ${tabs.map((tb) => `
            <button type="button" class="wc-tab ${this.activeTab === tb.id ? 'active' : ''}" data-wc-tab="${tb.id}">
              ${tb.label}${tb.count ? ` <span>${tb.count}</span>` : ''}
            </button>
          `).join('')}
        </div>
        <div class="wc-body">${bodyHtml}</div>
        <div class="wc-footer">
          <button type="button" class="wc-btn-sm" data-wc-act="refresh">Refresh</button>
          <button type="button" class="wc-btn-sm primary" data-wc-act="ack">Mark as Seen &amp; Update Baseline</button>
        </div>
      </div>
    `;

    this.bindModalEvents();
  }

  private bindModalEvents(): void {
    this.overlayEl.querySelectorAll<HTMLElement>('[data-wc-act]').forEach((el) => {
      el.addEventListener('click', () => {
        const act = el.dataset.wcAct;
        if (act === 'close') {
          this.close();
        } else if (act === 'refresh') {
          this.callbacks.onRefresh?.();
        } else if (act === 'ack') {
          this.callbacks.onAcknowledge?.();
          this.close();
        } else if (act === 'copy-md' && this.report) {
          const md = formatWhatChangedMarkdown(this.report);
          if (navigator.clipboard?.writeText) {
            void navigator.clipboard.writeText(md).then(() => {
              el.textContent = 'Copied!';
              setTimeout(() => { el.textContent = 'Copy MD'; }, 1600);
            });
          }
        }
      });
    });

    this.overlayEl.querySelectorAll<HTMLElement>('[data-wc-tab]').forEach((el) => {
      el.addEventListener('click', () => {
        const tab = el.dataset.wcTab as WhatChangedTab | undefined;
        if (tab && tab !== this.activeTab) {
          this.activeTab = tab;
          this.renderModal();
        }
      });
    });

    this.overlayEl.querySelectorAll<HTMLElement>('[data-wc-fly]').forEach((el) => {
      el.addEventListener('click', () => {
        const [latStr, lonStr] = (el.dataset.wcFly || '').split(',');
        const lat = Number(latStr);
        const lon = Number(lonStr);
        if (Number.isFinite(lat) && Number.isFinite(lon)) {
          this.close();
          this.callbacks.onFlyTo?.(lat, lon);
        }
      });
    });

    this.overlayEl.querySelectorAll<HTMLElement>('[data-wc-country]').forEach((el) => {
      el.addEventListener('click', () => {
        const code = el.dataset.wcCountry;
        const name = el.dataset.wcCountryName || code || '';
        if (code) {
          this.close();
          this.callbacks.onSelectCountry?.(code, name);
        }
      });
    });
  }

  public destroy(): void {
    document.removeEventListener('keydown', this.keydownHandler);
    this.hideBanner();
    this.buttonEl.remove();
    this.overlayEl.remove();
  }
}
