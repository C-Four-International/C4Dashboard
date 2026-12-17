import { Panel } from './Panel';
import { escapeHtml } from '@/utils/sanitize';
import { fetchLiveVideoId, clearLiveVideoCache } from '@/services/live-news';
import { isDesktopRuntime, getRemoteApiBaseUrl, getApiBaseUrl } from '@/services/runtime';
import { t } from '../services/i18n';
import { loadFromStorage, saveToStorage } from '@/utils';
import { STORAGE_KEYS, SITE_VARIANT } from '@/config';
import { getStreamQuality } from '@/services/ai-flow-settings';

// YouTube IFrame Player API types
type YouTubePlayer = {
  mute(): void;
  unMute(): void;
  playVideo(): void;
  pauseVideo(): void;
  loadVideoById(videoId: string): void;
  cueVideoById(videoId: string): void;
  setPlaybackQuality?(quality: string): void;
  getIframe?(): HTMLIFrameElement;
  getVolume?(): number;
  destroy(): void;
};

type YouTubePlayerConstructor = new (
  elementId: string | HTMLElement,
  options: {
    videoId: string;
    host?: string;
    playerVars: Record<string, number | string>;
    events: {
      onReady: () => void;
      onError?: (event: { data: number }) => void;
      onStateChange?: (event: { data: number }) => void;
    };
  },
) => YouTubePlayer;

type YouTubeNamespace = {
  Player: YouTubePlayerConstructor;
};

declare global {
  interface Window {
    YT?: YouTubeNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

export interface LiveChannel {
  id: string;
  name: string;
  handle: string; // YouTube channel handle (e.g., @bloomberg)
  fallbackVideoId?: string; // Fallback if no live stream detected
  fallbackVideoIds?: string[]; // Multiple fallback streams if primary is unavailable
  videoId?: string; // Dynamically fetched live video ID
  isLive?: boolean;
  useFallbackOnly?: boolean; // Skip auto-detection, always use fallback
}


// Full variant: World news channels (24/7 live streams)
const FULL_LIVE_CHANNELS: LiveChannel[] = [
  { id: 'bloomberg', name: 'Bloomberg', handle: '@markets', fallbackVideoId: 'QB5BNdBFujE' },
  { id: 'sky', name: 'SkyNews', handle: '@SkyNews', fallbackVideoId: '53SxFKpbKDE' },
  { id: 'euronews', name: 'Euronews', handle: '@euronews', fallbackVideoId: 'pykpO5kQJ98' },
  { id: 'dw', name: 'DW', handle: '@DWNews', fallbackVideoId: 'LuKwFajn37U' },
  { id: 'cnbc', name: 'CNBC', handle: '@CNBC', fallbackVideoId: '9NyxcX3rhQs' },
  { id: 'france24', name: 'France24', handle: '@France24_en', fallbackVideoId: 'HvZt-nh9sGg' },
  { id: 'alarabiya', name: 'AlArabiya', handle: '@AlArabiya', fallbackVideoId: 'n7eQejkXbnM', useFallbackOnly: true },
  { id: 'aljazeera', name: 'AlJazeera', handle: '@AlJazeeraEnglish', fallbackVideoId: 'gCNeDWCI0vo', useFallbackOnly: true },
];

// Tech variant: Tech & business channels
const TECH_LIVE_CHANNELS: LiveChannel[] = [
  { id: 'bloomberg', name: 'Bloomberg', handle: '@markets', fallbackVideoId: 'QB5BNdBFujE' },
  { id: 'yahoo', name: 'Yahoo Finance', handle: '@YahooFinance', fallbackVideoId: 'KQp-e_XQnDE' },
  { id: 'cnbc', name: 'CNBC', handle: '@CNBC', fallbackVideoId: '9NyxcX3rhQs' },
  { id: 'nasa', name: 'Sen Space Live', handle: '@NASA', fallbackVideoId: 'fO9e9jnhYK8', useFallbackOnly: true },
];

// Optional channels users can add from the "Available Channels" tab UI
export const OPTIONAL_LIVE_CHANNELS: LiveChannel[] = [
  // North America
  { id: 'abc-news', name: 'ABC News', handle: '@ABCNews', fallbackVideoId: 'wF8X-K_l5kY' },
  { id: 'cbs-news', name: 'CBS News', handle: '@CBSNews', fallbackVideoId: '74WjpIH4jeE' },
  { id: 'nbc-news', name: 'NBC News', handle: '@NBCNews', fallbackVideoId: 'yifzmO4ueG8' },
  // Europe
  { id: 'bbc-news', name: 'BBC News', handle: '@BBCNews', fallbackVideoId: '-NabWfv-VdA' },
  { id: 'france24-en', name: 'France 24 English', handle: '@France24_en', fallbackVideoId: 'HvZt-nh9sGg' },
  { id: 'welt', name: 'WELT', handle: '@WELTVideoTV', fallbackVideoId: 'mZRsKuHQWuU' },
  { id: 'trt-haber', name: 'TRT Haber', handle: '@trthaber', fallbackVideoId: 'SiB4y9mXhHI' },
  { id: 'ntv-turkey', name: 'NTV', handle: '@NTV', fallbackVideoId: 'pqq5c6k70kk' },
  { id: 'cnn-turk', name: 'CNN TURK', handle: '@cnnturk', fallbackVideoId: 'KUapJ0XknMk' },
  { id: 'tv-rain', name: 'TV Rain', handle: '@tvrain', fallbackVideoId: 't9Ilev-uk4w' },
  // Latin America & Portuguese
  { id: 'jovem-pan', name: 'Jovem Pan News', handle: '@jovempannews', fallbackVideoId: 'olLn7Sv5xdc' },
  { id: 'record-news', name: 'Record News', handle: '@recordnews', fallbackVideoId: 'rimksoGb2YY' },
  { id: 'band-jornalismo', name: 'Band Jornalismo', handle: '@bandjornalismo', fallbackVideoId: 'Gqc1rQtzWUk' },
  { id: 'tn-argentina', name: 'TN (Todo Noticias)', handle: '@todonoticias', fallbackVideoId: 'cb12KmMMDJA' },
  { id: 'milenio', name: 'MILENIO', handle: '@MILENIO', fallbackVideoId: 'oPy8a-TCjzA' },
  { id: 'noticias-caracol', name: 'Noticias Caracol', handle: '@NoticiasCaracol', fallbackVideoId: 'MYZi0THS3B0' },
  { id: 'ntn24', name: 'NTN24', handle: '@ntn24', fallbackVideoId: 'b4tE5aKhtlg' },
  { id: 't13', name: 'T13', handle: '@T13_cl', fallbackVideoId: '-gsqpuZk6GY' },
  // Asia
  { id: 'ann-news', name: 'ANN News', handle: '@ANNnewsCH', fallbackVideoId: '03NgzV4u-vc' },
  { id: 'ntv-news', name: 'NTV News (Japan)', handle: '@ntv_news', fallbackVideoId: 'VIpQThu78Ig' },
  { id: 'cti-news', name: 'CTI News (Taiwan)', handle: '@%E4%B8%AD%E5%A4%A9%E6%96%B0%E8%81%9ECtiNews', fallbackVideoId: 'vr3XyVCR4T0' },
  { id: 'tvbs-news', name: 'TVBS News (Taiwan)', handle: '@TVBSNEWS01', fallbackVideoId: 'm_dhMSvUCIc' },
  { id: 'wion', name: 'WION', handle: '@WION', fallbackVideoId: 'tcTI2_bwow4' },
  { id: 'vtc-now', name: 'VTC NOW', handle: '@vtcnowofficial', fallbackVideoId: 'm_dhMSvUCIc' },
  { id: 'cna-asia', name: 'CNA (NewsAsia)', handle: '@channelnewsasia', fallbackVideoId: '-PWMxjBgr0k' },
  { id: 'nhk-world', name: 'NHK World Japan', handle: '@NHKWORLDJAPAN', fallbackVideoId: 'IimtbuqYIE8' },
  { id: 'india-today', name: 'India Today', handle: '@indiatoday', fallbackVideoId: 'aXPO9gpZM9U' },
  { id: 'ytn-news', name: 'YTN News (Korea)', handle: '@ytnnews24', fallbackVideoId: '1gM6TpojPvY', fallbackVideoIds: ['OxQQsIvJTTU'] },
  { id: 'phoenix-news', name: 'Phoenix TV (Hong Kong)', handle: '@phoenixTV', fallbackVideoId: 'Ry--eMIjYLQ' },
  // Middle East
  { id: 'al-hadath', name: 'Al Hadath', handle: '@AlHadath', fallbackVideoId: 'au8t81S0tag' },
  { id: 'sky-news-arabia', name: 'Sky News Arabia', handle: '@skynewsarabia', fallbackVideoId: 'ppgTP8xQQsM' },
  { id: 'trt-world', name: 'TRT World', handle: '@trtworld', fallbackVideoId: 'adUSssjOCLY' },
  { id: 'iran-intl', name: 'Iran International', handle: '@IranIntl', fallbackVideoId: '5JDxjsAVaGk' },
  { id: 'al-ghad', name: 'Al Ghad', handle: '@alghadtv', fallbackVideoId: 'fCaS2PBaJgI' },
  { id: 'asharq-news', name: 'Asharq News', handle: '@asharqnews', fallbackVideoId: '5UH6569mJx4' },
  { id: 'cgtn-arabic', name: 'CGTN Arabic', handle: '@CGTNArabic', fallbackVideoId: 'au8t81S0tag' },
  // Africa
  { id: 'africanews', name: 'Africanews', handle: '@africanews', fallbackVideoId: 'NQjabLGdP5g' },
  { id: 'channels-tv', name: 'Channels TV', handle: '@ChannelsTelevision', fallbackVideoId: '9mzRZCI3AUI' },
  { id: 'ktn-news', name: 'KTN News', handle: '@ktnnews_kenya', fallbackVideoId: 'E7SkI8eoZNU' },
  { id: 'enca', name: 'eNCA', handle: '@encanews', fallbackVideoId: 'NQjabLGdP5g' },
  { id: 'sabc-news', name: 'SABC News', handle: '@sabcdigitalnews', fallbackVideoId: 'NQjabLGdP5g' },
];

export const OPTIONAL_CHANNEL_REGIONS: { key: string; labelKey: string; channelIds: string[] }[] = [
  { key: 'na', labelKey: 'components.liveNews.regionNorthAmerica', channelIds: ['abc-news', 'cbs-news', 'nbc-news'] },
  { key: 'eu', labelKey: 'components.liveNews.regionEurope', channelIds: ['bbc-news', 'france24-en', 'welt', 'trt-haber', 'ntv-turkey', 'cnn-turk', 'tv-rain'] },
  { key: 'latam', labelKey: 'components.liveNews.regionLatinAmerica', channelIds: ['jovem-pan', 'record-news', 'band-jornalismo', 'tn-argentina', 'milenio', 'noticias-caracol', 'ntn24', 't13'] },
  { key: 'asia', labelKey: 'components.liveNews.regionAsia', channelIds: ['ann-news', 'ntv-news', 'cti-news', 'tvbs-news', 'wion', 'cna-asia', 'nhk-world', 'india-today', 'vtc-now', 'ytn-news', 'phoenix-news'] },
  { key: 'me', labelKey: 'components.liveNews.regionMiddleEast', channelIds: ['al-hadath', 'sky-news-arabia', 'trt-world', 'iran-intl', 'al-ghad', 'asharq-news', 'cgtn-arabic'] },
  { key: 'africa', labelKey: 'components.liveNews.regionAfrica', channelIds: ['africanews', 'channels-tv', 'ktn-news', 'enca', 'sabc-news'] },
];

const DEFAULT_LIVE_CHANNELS = SITE_VARIANT === 'tech' ? TECH_LIVE_CHANNELS : SITE_VARIANT === 'happy' ? [] : FULL_LIVE_CHANNELS;

/** Default channel list for the current variant (for restore in channel management). */
export function getDefaultLiveChannels(): LiveChannel[] {
  return [...DEFAULT_LIVE_CHANNELS];
}

export interface StoredLiveChannels {
  order: string[];
  custom?: LiveChannel[];
  /** Display name overrides for built-in channels (and custom). */
  displayNameOverrides?: Record<string, string>;
}

const DEFAULT_STORED: StoredLiveChannels = {
  order: DEFAULT_LIVE_CHANNELS.map((c) => c.id),
};

export const BUILTIN_IDS = new Set([
  ...FULL_LIVE_CHANNELS.map((c) => c.id),
  ...TECH_LIVE_CHANNELS.map((c) => c.id),
  ...OPTIONAL_LIVE_CHANNELS.map((c) => c.id),
]);

export function loadChannelsFromStorage(): LiveChannel[] {
  const isFoxChannel = (c: { id?: string; name?: string; handle?: string }) =>
    c.id === 'fox-news' ||
    c.id === 'livenow-fox' ||
    /@?(foxnews|livenowfromfox)\b/i.test(c.handle ?? '') ||
    /fox\s*news|livenow.*fox/i.test(c.name ?? '');

  const stored = loadFromStorage<StoredLiveChannels>(STORAGE_KEYS.liveChannels, DEFAULT_STORED);
  const order = (stored.order?.length ? stored.order : DEFAULT_STORED.order).filter(
    (id) => id !== 'fox-news' && id !== 'livenow-fox'
  );
  const channelMap = new Map<string, LiveChannel>();
  for (const c of FULL_LIVE_CHANNELS) channelMap.set(c.id, { ...c });
  for (const c of TECH_LIVE_CHANNELS) channelMap.set(c.id, { ...c });
  for (const c of OPTIONAL_LIVE_CHANNELS) channelMap.set(c.id, { ...c });
  for (const c of stored.custom ?? []) {
    if (c.id && c.handle && !isFoxChannel(c)) channelMap.set(c.id, { ...c });
  }
  const overrides = stored.displayNameOverrides ?? {};
  for (const [id, name] of Object.entries(overrides)) {
    const ch = channelMap.get(id);
    if (ch) ch.name = name;
  }
  const result: LiveChannel[] = [];
  for (const id of order) {
    const ch = channelMap.get(id);
    if (ch && !isFoxChannel(ch)) result.push(ch);
  }
  return result;
}

export function saveChannelsToStorage(channels: LiveChannel[]): void {
  const filtered = channels.filter(
    (c) =>
      c.id !== 'fox-news' &&
      c.id !== 'livenow-fox' &&
      !/@?(foxnews|livenowfromfox)\b/i.test(c.handle ?? '') &&
      !/fox\s*news|livenow.*fox/i.test(c.name ?? '')
  );
  const order = filtered.map((c) => c.id);
  const custom = filtered.filter((c) => !BUILTIN_IDS.has(c.id));
  const builtinNames = new Map<string, string>();
  for (const c of [...FULL_LIVE_CHANNELS, ...TECH_LIVE_CHANNELS, ...OPTIONAL_LIVE_CHANNELS]) builtinNames.set(c.id, c.name);
  const displayNameOverrides: Record<string, string> = {};
  for (const c of channels) {
    if (builtinNames.has(c.id) && c.name !== builtinNames.get(c.id)) {
      displayNameOverrides[c.id] = c.name;
    }
  }
  saveToStorage(STORAGE_KEYS.liveChannels, { order, custom, displayNameOverrides });
}

export class LiveNewsPanel extends Panel {
  private failedVideoIdsByChannel = new Map<string, Set<string>>();
  private isRecoveringStream = false;
  private isCheckingForStream = false;
  private streamAutoCheckInterval: ReturnType<typeof setInterval> | null = null;
  private autoCheckChannelId: string | null = null;
  private static readonly STREAM_AUTO_CHECK_MS = 15_000;
  private static apiPromise: Promise<void> | null = null;
  private channels: LiveChannel[] = [];
  private activeChannel!: LiveChannel;
  private channelSwitcher: HTMLElement | null = null;
  private isMuted = true;
  private isPlaying = true;
  private wasPlayingBeforeIdle = true;
  private muteBtn: HTMLButtonElement | null = null;
  private liveBtn: HTMLButtonElement | null = null;
  private idleTimeout: ReturnType<typeof setTimeout> | null = null;
  private readonly IDLE_PAUSE_MS = 5 * 60 * 1000; // 5 minutes
  private boundVisibilityHandler!: () => void;
  private boundIdleResetHandler!: () => void;

  // YouTube Player API state
  private player: YouTubePlayer | null = null;
  private playerContainer: HTMLDivElement | null = null;
  private playerElement: HTMLDivElement | null = null;
  private playerElementId: string;
  private isPlayerReady = false;
  private currentVideoId: string | null = null;
  private readonly youtubeOrigin: string | null;
  private forceFallbackVideoForNextInit = false;

  // Desktop fallback: embed via cloud bridge page to avoid YouTube 153.
  // Starts false — try native JS API first; switches to true on Error 153.
  private useDesktopEmbedProxy = false;
  private desktopEmbedIframe: HTMLIFrameElement | null = null;
  private desktopEmbedRenderToken = 0;
  private suppressChannelClick = false;
  private boundMessageHandler!: (e: MessageEvent) => void;
  private muteSyncInterval: ReturnType<typeof setInterval> | null = null;
  private static readonly MUTE_SYNC_POLL_MS = 500;

  // Bot-check detection: if player doesn't become ready within this timeout,
  // YouTube is likely showing "Sign in to confirm you're not a bot".
  private botCheckTimeout: ReturnType<typeof setTimeout> | null = null;
  private static readonly BOT_CHECK_TIMEOUT_MS = 15_000;

  private deferredInit = false;
  private lazyObserver: IntersectionObserver | null = null;
  private idleCallbackId: number | ReturnType<typeof setTimeout> | null = null;

  constructor() {
    super({ id: 'live-news', title: t('panels.liveNews') });
    this.youtubeOrigin = LiveNewsPanel.resolveYouTubeOrigin();
    this.playerElementId = `live-news-player-${Date.now()}`;
    this.element.classList.add('panel-wide');
    this.channels = loadChannelsFromStorage();
    if (this.channels.length === 0) this.channels = getDefaultLiveChannels();
    this.activeChannel = this.channels[0]!;
    this.createLiveButton();
    this.createMuteButton();
    this.createChannelSwitcher();
    this.setupBridgeMessageListener();
    this.renderPlaceholder();
    this.setupLazyInit();
    this.setupIdleDetection();
  }

  private renderPlaceholder(): void {
    this.content.innerHTML = '';
    const container = document.createElement('div');
    container.className = 'live-news-placeholder';
    container.style.cssText = 'display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;gap:12px;cursor:pointer;';

    const label = document.createElement('div');
    label.style.cssText = 'color:var(--text-secondary);font-size:13px;';
    label.textContent = this.activeChannel.name;

    const playBtn = document.createElement('button');
    playBtn.className = 'offline-retry';
    playBtn.textContent = 'Load Player';
    playBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.triggerInit();
    });

    container.appendChild(label);
    container.appendChild(playBtn);
    container.addEventListener('click', () => this.triggerInit());
    this.content.appendChild(container);
  }

  private setupLazyInit(): void {
    this.lazyObserver = new IntersectionObserver(
      (entries) => {
        if (entries.some(e => e.isIntersecting)) {
          this.lazyObserver?.disconnect();
          this.lazyObserver = null;
          if ('requestIdleCallback' in window) {
            this.idleCallbackId = (window as any).requestIdleCallback(
              () => { this.idleCallbackId = null; this.triggerInit(); },
              { timeout: 1000 },
            );
          } else {
            this.idleCallbackId = setTimeout(() => { this.idleCallbackId = null; this.triggerInit(); }, 1000);
          }
        }
      },
      { threshold: 0.1 },
    );
    this.lazyObserver.observe(this.element);
  }

  private triggerInit(): void {
    if (this.deferredInit) return;
    this.deferredInit = true;
    if (this.lazyObserver) { this.lazyObserver.disconnect(); this.lazyObserver = null; }
    if (this.idleCallbackId !== null) {
      if ('cancelIdleCallback' in window) (window as any).cancelIdleCallback(this.idleCallbackId);
      else clearTimeout(this.idleCallbackId as ReturnType<typeof setTimeout>);
      this.idleCallbackId = null;
    }
    this.renderPlayer();
  }

  private saveChannels(): void {
    saveChannelsToStorage(this.channels);
  }

  private get embedOrigin(): string {
    try { return new URL(getRemoteApiBaseUrl()).origin; } catch { return 'https://worldmonitor.app'; }
  }

  private setupBridgeMessageListener(): void {
    this.boundMessageHandler = (e: MessageEvent) => {
      if (e.source !== this.desktopEmbedIframe?.contentWindow) return;
      const expected = this.embedOrigin;
      const localOrigin = getApiBaseUrl();
      if (e.origin !== expected && (!localOrigin || e.origin !== localOrigin)) return;
      const msg = e.data;
      if (!msg || typeof msg !== 'object' || !msg.type) return;
      if (msg.type === 'yt-ready') {
        this.clearBotCheckTimeout();
        this.stopStreamAutoCheck();
        this.isPlayerReady = true;
        this.syncDesktopEmbedState();
      } else if (msg.type === 'yt-error') {
        this.clearBotCheckTimeout();
        const code = Number(msg.code ?? 0);
        void this.handleStreamPlaybackFailure(this.activeChannel, code);
      } else if (msg.type === 'yt-state' && msg.state === 1) {
        this.failedVideoIdsByChannel.delete(this.activeChannel.id);
      } else if (msg.type === 'yt-state' && msg.state === 0) {
        void this.handleStreamPlaybackFailure(this.activeChannel, 0);
      } else if (msg.type === 'yt-mute-state') {
        const muted = msg.muted === true;
        if (this.isMuted !== muted) {
          this.isMuted = muted;
          this.updateMuteIcon();
        }
      }
    };
    window.addEventListener('message', this.boundMessageHandler);
  }

  private static resolveYouTubeOrigin(): string | null {
    const fallbackOrigin = SITE_VARIANT === 'tech'
      ? 'https://worldmonitor.app'
      : 'https://worldmonitor.app';

    try {
      const { protocol, origin, host } = window.location;
      if (protocol === 'http:' || protocol === 'https:') {
        // Desktop webviews commonly run from tauri.localhost which can trigger
        // YouTube embed restrictions. Use canonical public origin instead.
        if (host === 'tauri.localhost' || host.endsWith('.tauri.localhost')) {
          return fallbackOrigin;
        }
        return origin;
      }
      if (protocol === 'tauri:' || protocol === 'asset:') {
        return fallbackOrigin;
      }
    } catch {
      // Ignore invalid location values.
    }
    return fallbackOrigin;
  }

  private setupIdleDetection(): void {
    // Suspend idle timer when hidden, resume when visible
    this.boundVisibilityHandler = () => {
      if (document.hidden) {
        // Suspend idle timer so background playback isn't killed
        if (this.idleTimeout) clearTimeout(this.idleTimeout);
      } else {
        this.resumeFromIdle();
        this.boundIdleResetHandler();
        if (this.autoCheckChannelId === this.activeChannel.id && this.isPlaying) {
          void this.checkForNewStream(this.activeChannel, { manual: false });
        }
      }
    };
    document.addEventListener('visibilitychange', this.boundVisibilityHandler);

    // Track user activity to detect idle (pauses after 5 min inactivity)
    this.boundIdleResetHandler = () => {
      if (this.idleTimeout) clearTimeout(this.idleTimeout);
      this.resumeFromIdle();
      this.idleTimeout = setTimeout(() => this.pauseForIdle(), this.IDLE_PAUSE_MS);
    };

    ['mousedown', 'keydown', 'scroll', 'touchstart', 'mousemove'].forEach(event => {
      document.addEventListener(event, this.boundIdleResetHandler, { passive: true });
    });

    // Start the idle timer
    this.boundIdleResetHandler();
  }

  private pauseForIdle(): void {
    this.stopStreamAutoCheck();
    if (this.isPlaying) {
      this.wasPlayingBeforeIdle = true;
      this.isPlaying = false;
      this.updateLiveIndicator();
    }
    this.destroyPlayer();
  }

  private stopMuteSyncPolling(): void {
    if (this.muteSyncInterval !== null) {
      clearInterval(this.muteSyncInterval);
      this.muteSyncInterval = null;
    }
  }

  private startMuteSyncPolling(): void {
    this.stopMuteSyncPolling();
    this.muteSyncInterval = setInterval(() => this.syncMuteStateFromPlayer(), LiveNewsPanel.MUTE_SYNC_POLL_MS);
  }

  private syncMuteStateFromPlayer(): void {
    if (this.useDesktopEmbedProxy || !this.player || !this.isPlayerReady) return;
    const p = this.player as { getVolume?(): number; isMuted?(): boolean };
    const muted = typeof p.isMuted === 'function'
      ? p.isMuted()
      : (p.getVolume?.() === 0);
    if (typeof muted === 'boolean' && muted !== this.isMuted) {
      this.isMuted = muted;
      this.updateMuteIcon();
    }
  }

  private destroyPlayer(): void {
    this.clearBotCheckTimeout();
    this.stopMuteSyncPolling();
    if (this.player) {
      if (typeof this.player.destroy === 'function') this.player.destroy();
      this.player = null;
    }

    this.desktopEmbedIframe = null;
    this.desktopEmbedRenderToken += 1;
    this.isPlayerReady = false;
    this.currentVideoId = null;

    // Clear the container to remove player/iframe
    if (this.playerContainer) {
      this.playerContainer.innerHTML = '';

      if (!this.useDesktopEmbedProxy) {
        // Recreate player element for JS API mode
        this.playerElement = document.createElement('div');
        this.playerElement.id = this.playerElementId;
        this.playerContainer.appendChild(this.playerElement);
      } else {
        this.playerElement = null;
      }
    }
  }

  private resumeFromIdle(): void {
    if (this.wasPlayingBeforeIdle && !this.isPlaying) {
      this.isPlaying = true;
      this.updateLiveIndicator();
      void this.initializePlayer();
    }
  }

  private createLiveButton(): void {
    this.liveBtn = document.createElement('button');
    this.liveBtn.className = 'live-indicator-btn';
    this.liveBtn.title = 'Toggle playback';
    this.updateLiveIndicator();
    this.liveBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.togglePlayback();
    });

    const header = this.element.querySelector('.panel-header');
    header?.appendChild(this.liveBtn);
  }

  private updateLiveIndicator(): void {
    if (!this.liveBtn) return;
    this.liveBtn.innerHTML = this.isPlaying
      ? '<span class="live-dot"></span>Live'
      : '<span class="live-dot paused"></span>Paused';
    this.liveBtn.classList.toggle('paused', !this.isPlaying);
  }

  private togglePlayback(): void {
    this.isPlaying = !this.isPlaying;
    this.wasPlayingBeforeIdle = this.isPlaying;
    this.updateLiveIndicator();
    if (this.isPlaying && !this.player && !this.desktopEmbedIframe) {
      this.ensurePlayerContainer();
      void this.initializePlayer();
    } else {
      this.syncPlayerState();
    }
  }

  private createMuteButton(): void {
    this.muteBtn = document.createElement('button');
    this.muteBtn.className = 'live-mute-btn';
    this.muteBtn.title = 'Toggle sound';
    this.updateMuteIcon();
    this.muteBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleMute();
    });

    const header = this.element.querySelector('.panel-header');
    header?.appendChild(this.muteBtn);
  }

  private updateMuteIcon(): void {
    if (!this.muteBtn) return;
    this.muteBtn.innerHTML = this.isMuted
      ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 5L6 9H2v6h4l5 4V5z"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>'
      : '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 5L6 9H2v6h4l5 4V5z"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>';
    this.muteBtn.classList.toggle('unmuted', !this.isMuted);
  }

  private toggleMute(): void {
    this.isMuted = !this.isMuted;
    this.updateMuteIcon();
    this.syncPlayerState();
  }

  /** Creates a single channel tab button with click and drag handlers. */
  private createChannelButton(channel: LiveChannel): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.className = `live-channel-btn ${channel.id === this.activeChannel.id ? 'active' : ''}`;
    btn.dataset.channelId = channel.id;
    btn.textContent = channel.name;
    btn.style.cursor = 'grab';
    btn.addEventListener('click', (e) => {
      if (this.suppressChannelClick) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      e.preventDefault();
      this.switchChannel(channel);
    });
    return btn;
  }

  private createChannelSwitcher(): void {
    this.channelSwitcher = document.createElement('div');
    this.channelSwitcher.className = 'live-news-switcher';

    for (const channel of this.channels) {
      this.channelSwitcher.appendChild(this.createChannelButton(channel));
    }

    // Mouse-based drag reorder (works in WKWebView/Tauri)
    let dragging: HTMLElement | null = null;
    let dragStarted = false;
    let startX = 0;
    const THRESHOLD = 6;

    this.channelSwitcher.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      const btn = (e.target as HTMLElement).closest('.live-channel-btn') as HTMLElement | null;
      if (!btn) return;
      this.suppressChannelClick = false;
      dragging = btn;
      dragStarted = false;
      startX = e.clientX;
      e.preventDefault();
    });

    document.addEventListener('mousemove', (e) => {
      if (!dragging || !this.channelSwitcher) return;
      if (!dragStarted) {
        if (Math.abs(e.clientX - startX) < THRESHOLD) return;
        dragStarted = true;
        dragging.classList.add('live-channel-dragging');
      }
      const target = document.elementFromPoint(e.clientX, e.clientY)?.closest('.live-channel-btn') as HTMLElement | null;
      if (!target || target === dragging) return;
      const all = Array.from(this.channelSwitcher!.querySelectorAll('.live-channel-btn'));
      const idx = all.indexOf(dragging);
      const targetIdx = all.indexOf(target);
      if (idx === -1 || targetIdx === -1) return;
      if (idx < targetIdx) {
        target.parentElement?.insertBefore(dragging, target.nextSibling);
      } else {
        target.parentElement?.insertBefore(dragging, target);
      }
    });

    document.addEventListener('mouseup', () => {
      if (!dragging) return;
      if (dragStarted) {
        dragging.classList.remove('live-channel-dragging');
        this.applyChannelOrderFromDom();
        this.suppressChannelClick = true;
        setTimeout(() => {
          this.suppressChannelClick = false;
        }, 0);
      }
      dragging = null;
      dragStarted = false;
    });

    const toolbar = document.createElement('div');
    toolbar.className = 'live-news-toolbar';
    toolbar.appendChild(this.channelSwitcher);
    this.createManageButton(toolbar);
    this.element.insertBefore(toolbar, this.content);
  }

  private createManageButton(toolbar: HTMLElement): void {
    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'live-news-settings-btn';
    openBtn.title = t('components.liveNews.channelSettings') ?? 'Channel Settings';
    openBtn.innerHTML =
      '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';
    openBtn.addEventListener('click', () => {
      this.openChannelManagementModal();
    });
    toolbar.appendChild(openBtn);
  }

  private openChannelManagementModal(): void {
    const existing = document.querySelector('.live-channels-modal-overlay');
    if (existing) return;

    const overlay = document.createElement('div');
    overlay.className = 'live-channels-modal-overlay';
    overlay.setAttribute('aria-modal', 'true');

    const modal = document.createElement('div');
    modal.className = 'live-channels-modal';

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'live-channels-modal-close';
    closeBtn.setAttribute('aria-label', t('common.close') ?? 'Close');
    closeBtn.innerHTML = '&times;';

    const container = document.createElement('div');

    modal.appendChild(closeBtn);
    modal.appendChild(container);
    overlay.appendChild(modal);
    document.body.appendChild(overlay);

    requestAnimationFrame(() => overlay.classList.add('active'));

    import('@/live-channels-window').then(({ initLiveChannelsWindow }) => {
      initLiveChannelsWindow(container);
    });

    const close = () => {
      overlay.remove();
      this.refreshChannelsFromStorage();
    };
    closeBtn.addEventListener('click', close);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) close();
    });
  }

  private refreshChannelSwitcher(): void {
    if (!this.channelSwitcher) return;
    this.channelSwitcher.innerHTML = '';
    for (const channel of this.channels) {
      this.channelSwitcher.appendChild(this.createChannelButton(channel));
    }
  }

  private applyChannelOrderFromDom(): void {
    if (!this.channelSwitcher) return;
    const ids = Array.from(this.channelSwitcher.querySelectorAll<HTMLElement>('.live-channel-btn'))
      .map((el) => el.dataset.channelId)
      .filter((id): id is string => !!id);
    const orderMap = new Map(this.channels.map((c) => [c.id, c]));
    this.channels = ids.map((id) => orderMap.get(id)).filter((c): c is LiveChannel => !!c);
    this.saveChannels();
  }

  private async resolveChannelVideo(channel: LiveChannel, forceFallback = false): Promise<void> {
    const useFallbackVideo = channel.useFallbackOnly || forceFallback;
    const liveVideoId = useFallbackVideo ? null : await fetchLiveVideoId(channel.handle);
    channel.videoId = liveVideoId || channel.fallbackVideoId;
    channel.isLive = !!liveVideoId;
  }

  private async switchChannel(channel: LiveChannel): Promise<void> {
    if (channel.id === this.activeChannel.id) return;

    this.stopStreamAutoCheck();
    this.activeChannel = channel;

    this.channelSwitcher?.querySelectorAll('.live-channel-btn').forEach(btn => {
      const btnEl = btn as HTMLElement;
      btnEl.classList.toggle('active', btnEl.dataset.channelId === channel.id);
      if (btnEl.dataset.channelId === channel.id) {
        btnEl.classList.add('loading');
      }
    });

    await this.resolveChannelVideo(channel);

    this.channelSwitcher?.querySelectorAll('.live-channel-btn').forEach(btn => {
      const btnEl = btn as HTMLElement;
      btnEl.classList.remove('loading');
      if (btnEl.dataset.channelId === channel.id && !channel.videoId) {
        btnEl.classList.add('offline');
      }
    });

    if (!channel.videoId || !/^[\w-]{10,12}$/.test(channel.videoId)) {
      this.showOfflineMessage(channel);
      return;
    }

    if (this.useDesktopEmbedProxy) {
      this.renderDesktopEmbed(true);
      return;
    }

    if (!this.player) {
      this.ensurePlayerContainer();
      void this.initializePlayer();
      return;
    }

    this.syncPlayerState();
  }

  /** Starts periodic polling while offline so the stream loads as soon as it becomes available. */
  private startStreamAutoCheck(channel: LiveChannel): void {
    this.stopStreamAutoCheck();
    this.autoCheckChannelId = channel.id;
    this.streamAutoCheckInterval = setInterval(() => {
      if (this.activeChannel.id !== channel.id) {
        this.stopStreamAutoCheck();
        return;
      }
      if (document.hidden || !this.isPlaying) return;
      void this.checkForNewStream(channel, { manual: false });
    }, LiveNewsPanel.STREAM_AUTO_CHECK_MS);
  }

  private stopStreamAutoCheck(): void {
    if (this.streamAutoCheckInterval !== null) {
      clearInterval(this.streamAutoCheckInterval);
      this.streamAutoCheckInterval = null;
    }
    this.autoCheckChannelId = null;
  }

  /**
   * Actively queries YouTube for a live stream on the channel (bypassing caches).
   * Used both by the manual "Check for New Stream" button and automatic polling.
   */
  private async checkForNewStream(channel: LiveChannel, options: { manual?: boolean } = {}): Promise<boolean> {
    const manual = options.manual === true;
    if (this.isCheckingForStream || this.isRecoveringStream || channel.id !== this.activeChannel.id) {
      return false;
    }

    this.isCheckingForStream = true;
    const btn = this.content.querySelector<HTMLButtonElement>('.btn-check-stream');
    const statusEl = this.content.querySelector<HTMLElement>('.stream-offline-status');
    const originalBtnText = btn?.dataset.defaultLabel || btn?.textContent || 'Check for New Stream';

    if (btn) {
      if (!btn.dataset.defaultLabel) btn.dataset.defaultLabel = originalBtnText;
      btn.disabled = true;
      btn.textContent = manual ? 'Searching...' : 'Checking...';
    }
    if (statusEl) {
      statusEl.textContent = `Checking ${channel.handle} for an active live stream...`;
    }

    try {
      clearLiveVideoCache(channel.handle);
      const failedSet = this.failedVideoIdsByChannel.get(channel.id) ?? new Set<string>();
      const excludeIds = Array.from(failedSet);

      // Prefer a brand-new stream ID not in the failed set
      let freshLiveId = await fetchLiveVideoId(channel.handle, true, excludeIds);
      if (channel.id !== this.activeChannel.id) return false;

      // On manual click, if no alternate ID was found, also check without exclusions
      // in case the stream came back live on the same video ID or recovered from a transient error.
      if (!freshLiveId && manual && excludeIds.length > 0) {
        freshLiveId = await fetchLiveVideoId(channel.handle, true);
        if (channel.id !== this.activeChannel.id) return false;
        if (freshLiveId) {
          failedSet.delete(freshLiveId);
        }
      }

      if (freshLiveId && (manual || !failedSet.has(freshLiveId))) {
        console.log(`[LiveNews] Discovered active live stream for ${channel.name}: ${freshLiveId}`);
        this.stopStreamAutoCheck();
        channel.videoId = freshLiveId;
        channel.isLive = true;
        this.destroyPlayer();
        this.ensurePlayerContainer();
        if (this.useDesktopEmbedProxy) {
          this.renderDesktopEmbed(true);
        } else {
          void this.initializePlayer(true);
        }
        return true;
      }

      if (statusEl && channel.id === this.activeChannel.id) {
        const checkedAt = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
        statusEl.textContent = `No active live stream yet (${checkedAt}) — auto-checking every 15s`;
      }
      if (manual && channel.id === this.activeChannel.id) {
        this.startStreamAutoCheck(channel);
      }
      return false;
    } finally {
      this.isCheckingForStream = false;
      if (btn && btn.isConnected) {
        btn.disabled = false;
        btn.textContent = btn.dataset.defaultLabel || 'Check for New Stream';
      }
    }
  }

  /** Automatically checks for a new active stream link when current stream fails to display. */
  private async handleStreamPlaybackFailure(channel: LiveChannel, errorCode: number): Promise<void> {
    if (this.isRecoveringStream || channel.id !== this.activeChannel.id) return;
    this.isRecoveringStream = true;

    try {
      const failedId = channel.videoId || channel.fallbackVideoId;
      if (failedId) {
        if (!this.failedVideoIdsByChannel.has(channel.id)) {
          this.failedVideoIdsByChannel.set(channel.id, new Set());
        }
        this.failedVideoIdsByChannel.get(channel.id)!.add(failedId);
      }

      console.warn(`[LiveNews] Stream failure on ${channel.name} (${failedId}, error ${errorCode}). Checking for new stream link...`);

      // 1. Desktop embed proxy fallback on error 153
      if (errorCode === 153 && isDesktopRuntime() && !this.useDesktopEmbedProxy) {
        this.useDesktopEmbedProxy = true;
        this.destroyPlayer();
        this.ensurePlayerContainer();
        this.renderDesktopEmbed(true);
        return;
      }

      // 2. Query YouTube directly for a new/active live stream link (bypassing caches and failed IDs)
      clearLiveVideoCache(channel.handle);
      const failedSet = this.failedVideoIdsByChannel.get(channel.id) ?? new Set<string>();
      const freshLiveId = await fetchLiveVideoId(channel.handle, true, Array.from(failedSet));
      if (channel.id !== this.activeChannel.id) return;

      if (freshLiveId && !failedSet.has(freshLiveId)) {
        console.log(`[LiveNews] Successfully discovered new live stream for ${channel.name}: ${freshLiveId}`);
        this.stopStreamAutoCheck();
        channel.videoId = freshLiveId;
        channel.isLive = true;
        this.destroyPlayer();
        this.ensurePlayerContainer();
        if (this.useDesktopEmbedProxy) {
          this.renderDesktopEmbed(true);
        } else {
          void this.initializePlayer(true);
        }
        return;
      }

      // 3. Try primary fallback if not yet failed
      if (channel.fallbackVideoId && !failedSet.has(channel.fallbackVideoId)) {
        console.log(`[LiveNews] Falling back to known fallback stream for ${channel.name}: ${channel.fallbackVideoId}`);
        this.stopStreamAutoCheck();
        channel.videoId = channel.fallbackVideoId;
        channel.isLive = false;
        this.destroyPlayer();
        this.ensurePlayerContainer();
        if (this.useDesktopEmbedProxy) {
          this.renderDesktopEmbed(true);
        } else {
          void this.initializePlayer(true);
        }
        return;
      }

      // 4. Try any alternative fallback stream IDs
      if (channel.fallbackVideoIds && channel.fallbackVideoIds.length > 0) {
        const nextFallback = channel.fallbackVideoIds.find((id) => !failedSet.has(id));
        if (nextFallback) {
          console.log(`[LiveNews] Falling back to alternative stream for ${channel.name}: ${nextFallback}`);
          this.stopStreamAutoCheck();
          channel.videoId = nextFallback;
          channel.isLive = false;
          this.destroyPlayer();
          this.ensurePlayerContainer();
          if (this.useDesktopEmbedProxy) {
            this.renderDesktopEmbed(true);
          } else {
            void this.initializePlayer(true);
          }
          return;
        }
      }

      // 5. All stream links exhausted for now; display offline screen and auto-poll for new stream
      this.destroyPlayer();
      this.showEmbedError(channel, errorCode);
    } finally {
      this.isRecoveringStream = false;
    }
  }

  private showOfflineMessage(channel: LiveChannel): void {
    this.destroyPlayer();
    const retryLabel = t('common.retry') || 'Check for New Stream';
    this.content.innerHTML = `
      <div class="live-offline">
        <div class="offline-icon">📺</div>
        <div class="offline-text">${t('components.liveNews.notLive', { name: channel.name })}</div>
        <div class="stream-offline-status" style="font-size:11px;opacity:0.7;margin-top:4px;">Auto-checking ${escapeHtml(channel.handle)} every 15s...</div>
        <button class="offline-retry btn-check-stream" data-default-label="${escapeHtml(retryLabel)}">${retryLabel}</button>
      </div>
    `;
    this.content.querySelector('.btn-check-stream')?.addEventListener('click', () => {
      void this.checkForNewStream(channel, { manual: true });
    });
    this.startStreamAutoCheck(channel);
  }

  private showEmbedError(channel: LiveChannel, errorCode: number): void {
    this.destroyPlayer();
    const channelHandle = channel.handle.startsWith('@') ? channel.handle : `@${channel.handle}`;
    const safeHandle = channelHandle.replace(/[^@A-Za-z0-9._%-]/g, '');
    const watchUrl = `https://www.youtube.com/${safeHandle}/live`;

    this.content.innerHTML = `
      <div class="stream-offline-screen">
        <div class="stream-offline-radar">
          <div class="stream-offline-radar-ring outer"></div>
          <div class="stream-offline-radar-ring inner"></div>
          <div class="stream-offline-radar-crosshair-h"></div>
          <div class="stream-offline-radar-crosshair-v"></div>
          <div class="stream-offline-radar-sweep"></div>
          <div class="stream-offline-radar-dot"></div>
        </div>
        <div class="stream-offline-title">Stream Offline - No Fallbacks Available</div>
        <div class="stream-offline-subtitle">${escapeHtml(channel.name.toUpperCase())} &bull; ${t('components.liveNews.cannotEmbed', { name: channel.name, code: String(errorCode) })}</div>
        <div class="stream-offline-status" style="font-size:11px;opacity:0.75;margin-top:6px;">Auto-checking ${escapeHtml(channelHandle)} every 15s...</div>
        <div style="display:flex;gap:8px;align-items:center;margin-top:10px;">
          <button class="stream-offline-retry-btn btn-check-stream" data-default-label="Check for New Stream">Check for New Stream</button>
          <a class="stream-offline-retry-btn" href="${watchUrl}" target="_blank" rel="noopener noreferrer">${t('components.liveNews.openOnYouTube')}</a>
        </div>
      </div>
    `;
    this.content.querySelector('.btn-check-stream')?.addEventListener('click', () => {
      void this.checkForNewStream(channel, { manual: true });
    });
    this.startStreamAutoCheck(channel);
  }

  private renderPlayer(): void {
    this.ensurePlayerContainer();
    void this.initializePlayer();
  }

  private ensurePlayerContainer(): void {
    this.stopStreamAutoCheck();
    this.deferredInit = true;
    this.content.innerHTML = '';
    this.playerContainer = document.createElement('div');
    this.playerContainer.className = 'live-news-player';

    if (!this.useDesktopEmbedProxy) {
      this.playerElement = document.createElement('div');
      this.playerElement.id = this.playerElementId;
      this.playerContainer.appendChild(this.playerElement);
    } else {
      this.playerElement = null;
    }

    this.content.appendChild(this.playerContainer);
  }

  private get parentPostMessageOrigin(): string | null {
    try {
      const { origin, protocol } = window.location;
      if (origin && origin !== 'null') return origin;
      if (protocol === 'tauri:' || protocol === 'asset:') return '*';
    } catch {
      // Ignore invalid location values.
    }
    return null;
  }

  private buildDesktopEmbedPath(videoId: string): string {
    const params = new URLSearchParams({
      videoId,
      autoplay: this.isPlaying ? '1' : '0',
      mute: this.isMuted ? '1' : '0',
    });
    if (this.youtubeOrigin) params.set('origin', this.youtubeOrigin);
    const parentOrigin = this.parentPostMessageOrigin;
    if (parentOrigin) params.set('parentOrigin', parentOrigin);
    const quality = getStreamQuality();
    if (quality !== 'auto') params.set('vq', quality);
    return `/api/youtube/embed?${params.toString()}`;
  }



  private postToEmbed(msg: Record<string, unknown>): void {
    if (!this.desktopEmbedIframe?.contentWindow) return;
    this.desktopEmbedIframe.contentWindow.postMessage(msg, this.embedOrigin);
  }

  private syncDesktopEmbedState(): void {
    this.postToEmbed({ type: this.isPlaying ? 'play' : 'pause' });
    this.postToEmbed({ type: this.isMuted ? 'mute' : 'unmute' });
  }

  private renderDesktopEmbed(force = false): void {
    if (!this.useDesktopEmbedProxy) return;
    void this.renderDesktopEmbedAsync(force);
  }

  private async renderDesktopEmbedAsync(force = false): Promise<void> {
    const videoId = this.activeChannel.videoId;
    if (!videoId) {
      this.showOfflineMessage(this.activeChannel);
      return;
    }

    // Only recreate iframe when video ID changes (not for play/mute toggling).
    if (!force && this.currentVideoId === videoId && this.desktopEmbedIframe) {
      this.syncDesktopEmbedState();
      return;
    }

    const renderToken = ++this.desktopEmbedRenderToken;
    this.currentVideoId = videoId;
    this.isPlayerReady = true;

    // Always recreate if container was removed from DOM (e.g. showEmbedError replaced content).
    if (!this.playerContainer || !this.playerContainer.parentElement) {
      this.ensurePlayerContainer();
    }

    if (!this.playerContainer) {
      return;
    }

    this.playerContainer.innerHTML = '';

    // Always use cloud URL for iframe embeds — the local sidecar requires
    // an Authorization header that iframe src requests cannot carry.
    const remoteBase = getRemoteApiBaseUrl();
    const embedUrl = `${remoteBase}${this.buildDesktopEmbedPath(videoId)}`;

    if (renderToken !== this.desktopEmbedRenderToken) {
      return;
    }

    const iframe = document.createElement('iframe');
    iframe.className = 'live-news-embed-frame';
    iframe.src = embedUrl;
    iframe.title = `${this.activeChannel.name} live feed`;
    iframe.style.width = '100%';
    iframe.style.height = '100%';
    iframe.style.border = '0';
    iframe.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
    iframe.allowFullscreen = true;
    iframe.referrerPolicy = 'strict-origin-when-cross-origin';
    iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-presentation');
    iframe.setAttribute('loading', 'eager');

    this.playerContainer.appendChild(iframe);
    this.desktopEmbedIframe = iframe;
    this.startBotCheckTimeout();
  }

  private static loadYouTubeApi(): Promise<void> {
    if (LiveNewsPanel.apiPromise) return LiveNewsPanel.apiPromise;

    LiveNewsPanel.apiPromise = new Promise((resolve) => {
      if (window.YT?.Player) {
        resolve();
        return;
      }

      const existingScript = document.querySelector<HTMLScriptElement>(
        'script[data-youtube-iframe-api="true"]',
      );

      if (existingScript) {
        if (window.YT?.Player) {
          resolve();
          return;
        }
        const previousReady = window.onYouTubeIframeAPIReady;
        window.onYouTubeIframeAPIReady = () => {
          previousReady?.();
          resolve();
        };
        return;
      }

      const previousReady = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        previousReady?.();
        resolve();
      };

      const script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      script.async = true;
      script.dataset.youtubeIframeApi = 'true';
      script.onerror = () => {
        console.warn('[LiveNews] YouTube IFrame API failed to load (ad blocker or network issue)');
        LiveNewsPanel.apiPromise = null;
        script.remove();
        resolve();
      };
      document.head.appendChild(script);
    });

    return LiveNewsPanel.apiPromise;
  }

  private async initializePlayer(skipResolve = false): Promise<void> {
    if (!this.useDesktopEmbedProxy && this.player) return;

    const useFallbackVideo = this.activeChannel.useFallbackOnly || this.forceFallbackVideoForNextInit;
    this.forceFallbackVideoForNextInit = false;
    if (!skipResolve || !this.activeChannel.videoId) {
      await this.resolveChannelVideo(this.activeChannel, useFallbackVideo);
    }

    if (!this.activeChannel.videoId || !/^[\w-]{10,12}$/.test(this.activeChannel.videoId)) {
      this.showOfflineMessage(this.activeChannel);
      return;
    }

    if (this.useDesktopEmbedProxy) {
      this.renderDesktopEmbed(true);
      return;
    }

    await LiveNewsPanel.loadYouTubeApi();
    if (this.player || !this.playerElement || !window.YT?.Player) return;

    this.player = new window.YT!.Player(this.playerElement, {
      host: 'https://www.youtube.com',
      videoId: this.activeChannel.videoId,
      playerVars: {
        autoplay: this.isPlaying ? 1 : 0,
        mute: this.isMuted ? 1 : 0,
        rel: 0,
        playsinline: 1,
        enablejsapi: 1,
        ...(this.youtubeOrigin
          ? {
            origin: this.youtubeOrigin,
            widget_referrer: this.youtubeOrigin,
          }
          : {}),
      },
      events: {
        onReady: () => {
          this.clearBotCheckTimeout();
          this.stopStreamAutoCheck();
          this.isPlayerReady = true;
          this.currentVideoId = this.activeChannel.videoId || null;
          const iframe = this.player?.getIframe?.();
          if (iframe) iframe.referrerPolicy = 'strict-origin-when-cross-origin';
          const quality = getStreamQuality();
          if (quality !== 'auto') this.player?.setPlaybackQuality?.(quality);
          this.syncPlayerState();
          this.startMuteSyncPolling();
        },
        onError: (event) => {
          this.clearBotCheckTimeout();
          const errorCode = Number(event?.data ?? 0);
          void this.handleStreamPlaybackFailure(this.activeChannel, errorCode);
        },
        onStateChange: (event: { data: number }) => {
          // 1 = YT.PlayerState.PLAYING (playback confirmed healthy)
          if (event?.data === 1) {
            this.failedVideoIdsByChannel.delete(this.activeChannel.id);
          }
          // 0 = YT.PlayerState.ENDED (stream ended, check for new stream)
          if (event?.data === 0) {
            void this.handleStreamPlaybackFailure(this.activeChannel, 0);
          }
        },
      },
    });

    this.startBotCheckTimeout();
  }

  private startBotCheckTimeout(): void {
    this.clearBotCheckTimeout();
    this.botCheckTimeout = setTimeout(() => {
      this.botCheckTimeout = null;
      if (!this.isPlayerReady) {
        this.showBotCheckPrompt();
      }
    }, LiveNewsPanel.BOT_CHECK_TIMEOUT_MS);
  }

  private clearBotCheckTimeout(): void {
    if (this.botCheckTimeout) {
      clearTimeout(this.botCheckTimeout);
      this.botCheckTimeout = null;
    }
  }

  private showBotCheckPrompt(): void {
    const channel = this.activeChannel;
    const watchUrl = channel.videoId
      ? `https://www.youtube.com/watch?v=${encodeURIComponent(channel.videoId)}`
      : `https://www.youtube.com/${encodeURIComponent(channel.handle)}`;

    this.destroyPlayer();
    this.content.innerHTML = '';

    const wrapper = document.createElement('div');
    wrapper.className = 'live-offline';

    const icon = document.createElement('div');
    icon.className = 'offline-icon';
    icon.textContent = '\u26A0\uFE0F';

    const text = document.createElement('div');
    text.className = 'offline-text';
    text.textContent = t('components.liveNews.botCheck', { name: channel.name }) || 'YouTube is requesting sign-in verification';

    const actions = document.createElement('div');
    actions.className = 'bot-check-actions';

    const signinBtn = document.createElement('button');
    signinBtn.className = 'offline-retry bot-check-signin';
    signinBtn.textContent = t('components.liveNews.signInToYouTube') || 'Sign in to YouTube';
    signinBtn.addEventListener('click', () => this.openYouTubeSignIn());

    const retryBtn = document.createElement('button');
    retryBtn.className = 'offline-retry bot-check-retry';
    retryBtn.textContent = t('common.retry') || 'Retry';
    retryBtn.addEventListener('click', () => {
      this.ensurePlayerContainer();
      if (this.useDesktopEmbedProxy) {
        this.renderDesktopEmbed(true);
      } else {
        void this.initializePlayer();
      }
    });

    const ytLink = document.createElement('a');
    ytLink.className = 'offline-retry';
    ytLink.href = watchUrl;
    ytLink.target = '_blank';
    ytLink.rel = 'noopener noreferrer';
    ytLink.textContent = t('components.liveNews.openOnYouTube') || 'Open on YouTube';

    actions.append(signinBtn, retryBtn, ytLink);
    wrapper.append(icon, text, actions);
    this.content.appendChild(wrapper);
  }

  private async openYouTubeSignIn(): Promise<void> {
    const youtubeLoginUrl = 'https://accounts.google.com/ServiceLogin?service=youtube&continue=https://www.youtube.com/';
    if (isDesktopRuntime()) {
      try {
        const { tryInvokeTauri } = await import('@/services/tauri-bridge');
        await tryInvokeTauri('open_youtube_login');
      } catch {
        window.open(youtubeLoginUrl, '_blank');
      }
    } else {
      window.open(youtubeLoginUrl, '_blank');
    }
  }

  private syncPlayerState(): void {
    if (this.useDesktopEmbedProxy) {
      const videoId = this.activeChannel.videoId;
      if (videoId && this.currentVideoId !== videoId) {
        this.renderDesktopEmbed(true);
      } else {
        this.syncDesktopEmbedState();
      }
      return;
    }

    if (!this.player || !this.isPlayerReady) return;

    const videoId = this.activeChannel.videoId;
    if (!videoId) return;

    // Handle channel switch
    const isNewVideo = this.currentVideoId !== videoId;
    if (isNewVideo) {
      this.currentVideoId = videoId;
      if (!this.playerElement || !document.getElementById(this.playerElementId)) {
        this.ensurePlayerContainer();
        void this.initializePlayer();
        return;
      }
      if (this.isPlaying) {
        this.player.loadVideoById(videoId);
      } else {
        this.player.cueVideoById(videoId);
      }
    }

    if (this.isMuted) {
      this.player.mute?.();
    } else {
      this.player.unMute?.();
    }

    if (this.isPlaying) {
      if (isNewVideo) {
        // WKWebView loses user gesture context after await.
        // Pause then play after a delay — mimics the manual workaround.
        this.player.pauseVideo();
        setTimeout(() => {
          if (this.player && this.isPlaying) {
            this.player.mute?.();
            this.player.playVideo?.();
            // Restore mute state after play starts
            if (!this.isMuted) {
              setTimeout(() => { this.player?.unMute?.(); }, 500);
            }
          }
        }, 800);
      } else {
        this.player.playVideo?.();
      }
    } else {
      this.player.pauseVideo?.();
    }
  }

  public refresh(): void {
    this.syncPlayerState();
  }

  /** Reload channel list from storage (e.g. after edit in separate channel management window). */
  public refreshChannelsFromStorage(): void {
    this.channels = loadChannelsFromStorage();
    if (this.channels.length === 0) this.channels = getDefaultLiveChannels();
    if (!this.channels.some((c) => c.id === this.activeChannel.id)) {
      this.activeChannel = this.channels[0]!;
      void this.switchChannel(this.activeChannel);
    }
    this.refreshChannelSwitcher();
  }

  public destroy(): void {
    this.stopStreamAutoCheck();
    this.destroyPlayer();

    if (this.lazyObserver) { this.lazyObserver.disconnect(); this.lazyObserver = null; }
    if (this.idleCallbackId !== null) {
      if ('cancelIdleCallback' in window) (window as any).cancelIdleCallback(this.idleCallbackId);
      else clearTimeout(this.idleCallbackId as ReturnType<typeof setTimeout>);
      this.idleCallbackId = null;
    }

    if (this.idleTimeout) {
      clearTimeout(this.idleTimeout);
      this.idleTimeout = null;
    }

    document.removeEventListener('visibilitychange', this.boundVisibilityHandler);
    window.removeEventListener('message', this.boundMessageHandler);
    ['mousedown', 'keydown', 'scroll', 'touchstart', 'mousemove'].forEach(event => {
      document.removeEventListener(event, this.boundIdleResetHandler);
    });

    this.playerContainer = null;

    super.destroy();
  }
}
