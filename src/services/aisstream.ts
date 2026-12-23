import { getSecretValue } from './runtime-config';
import type { AisPositionData } from './maritime';

export interface AisStreamStatus {
  connected: boolean;
  connecting: boolean;
  messagesReceived: number;
  lastMessageTime: number;
  vesselsTracked: number;
  error?: string;
}

export type AisStreamCallback = (data: AisPositionData) => void;

interface VesselStaticMeta {
  shipName?: string;
  shipType?: number;
  lastUpdated: number;
}

// In-memory static metadata cache for MMSI -> vessel name and ship type
const vesselMetaCache = new Map<string, VesselStaticMeta>();
const MAX_META_CACHE_SIZE = 40000;

// Registered position listeners
const streamCallbacks = new Set<AisStreamCallback>();

let socket: WebSocket | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempts = 0;
let isIntentionallyClosed = false;
let messageCount = 0;
let lastMessageTimestamp = 0;
let lastError: string | undefined;

/**
 * Retrieve OpenWaters API key from runtime configuration or environment
 * (falls back to legacy AISSTREAM_API_KEY if set).
 */
export function getAisStreamApiKey(): string | null {
  const envKey = (import.meta as any).env?.VITE_OPENWATERS_API_KEY;
  if (typeof envKey === 'string' && envKey.trim()) return envKey.trim();
  const key = getSecretValue('OPENWATERS_API_KEY') || getSecretValue('AISSTREAM_API_KEY');
  if (key && key.trim()) return key.trim();
  return null;
}

/**
 * Determine the WebSocket endpoint for OpenWaters (/v1/stream with snapshot: true support).
 * In Vite development, routes through /ws/openwaters proxy to avoid browser Origin rejection.
 */
function getAisStreamEndpoint(apiKey?: string): { url: string; isV1: boolean } {
  const configured = (import.meta as any).env?.VITE_OPENWATERS_URL || (import.meta as any).env?.OPENWATERS_URL;
  let baseUrl: string;
  if (typeof configured === 'string' && configured.trim()) {
    baseUrl = configured.trim();
  } else if (typeof window !== 'undefined' && (import.meta as any).env?.DEV) {
    const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    baseUrl = `${wsProto}//${window.location.host}/ws/openwaters/v1/stream`;
  } else {
    baseUrl = 'wss://ais.openwaters.io/v1/stream';
  }
  const isV1 = baseUrl.includes('/v1/stream');
  if (isV1 && apiKey && !baseUrl.includes('key=')) {
    const sep = baseUrl.includes('?') ? '&' : '?';
    return { url: `${baseUrl}${sep}key=${encodeURIComponent(apiKey)}`, isV1: true };
  }
  return { url: baseUrl, isV1 };
}

// OpenWaters.io Contributor plan has no subscribed-area cap (global coverage, up to 200 msg/s per stream,
// up to 5 concurrent streams). Defaults to global; set VITE_OPENWATERS_GLOBAL=false to restrict to
// personal-plan regional boxes (~400 sq deg) or set VITE_OPENWATERS_BBOXES for custom boxes.
const GLOBAL_CONTRIBUTOR_BBOXES: [[number, number], [number, number]][] = [
  [[-85, -180], [85, 180]],
];
const DEFAULT_PERSONAL_BBOXES: [[number, number], [number, number]][] = [
  [[48, -6], [58, 4]],        // English Channel / North Sea / UK approaches (100 sq deg)
  [[23, 52], [30, 62]],       // Strait of Hormuz / Persian Gulf / Gulf of Oman (70 sq deg)
  [[21, 118], [26.5, 123.5]], // Taiwan & Taiwan Strait (~30 sq deg)
];

function toV1Bboxes(boxes: [[number, number], [number, number]][]): [number, number, number, number][] {
  return boxes.map(([c1, c2]) => [
    Math.min(c1[0], c2[0]),
    Math.min(c1[1], c2[1]),
    Math.max(c1[0], c2[0]),
    Math.max(c1[1], c2[1]),
  ]);
}

function getOpenWatersBoundingBoxes(): [[number, number], [number, number]][] {
  if ((import.meta as any).env?.VITE_OPENWATERS_GLOBAL === 'false') {
    return DEFAULT_PERSONAL_BBOXES;
  }
  const raw = (import.meta as any).env?.VITE_OPENWATERS_BBOXES;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    } catch {
      // Fallback to global contributor defaults
    }
  }
  return GLOBAL_CONTRIBUTOR_BBOXES;
}

/**
 * Prune static vessel metadata cache when exceeding limit
 */
function pruneMetaCache(): void {
  if (vesselMetaCache.size <= MAX_META_CACHE_SIZE) return;
  const cutoff = Date.now() - 4 * 60 * 60 * 1000; // 4 hours
  for (const [mmsi, meta] of vesselMetaCache) {
    if (meta.lastUpdated < cutoff) {
      vesselMetaCache.delete(mmsi);
    }
  }
}

function emitPosition(positionData: AisPositionData): void {
  for (const cb of streamCallbacks) {
    try {
      cb(positionData);
    } catch {
      // Guard against subscriber errors
    }
  }
}

/**
 * Process raw JSON message envelope from OpenWaters (/v1/stream or /v0/stream)
 */
function handleIncomingMessage(rawText: string, activeSocket: WebSocket, isV1: boolean): void {
  try {
    const data = JSON.parse(rawText);
    if (!data || typeof data !== 'object') return;

    // Handle /v1/stream control & event frames
    if (isV1 && typeof data.type === 'string') {
      if (data.type === 'welcome') {
        const limits = data.limits || {};
        const hasAreaCap = typeof limits.area === 'number' && limits.area > 0;
        const boxes = hasAreaCap ? DEFAULT_PERSONAL_BBOXES : getOpenWatersBoundingBoxes();
        if (hasAreaCap) {
          console.warn(
            `[OpenWaters] Token role=${data.role || 'unknown'} has area cap (${limits.area} sq deg); falling back to personal regional boxes.`,
          );
        }
        try {
          activeSocket.send(JSON.stringify({
            type: 'subscribe',
            bbox: toV1Bboxes(boxes),
            snapshot: true,
          }));
        } catch (sendErr) {
          console.warn('[OpenWaters] /v1/stream subscribe error:', sendErr);
        }
        return;
      }

      if (data.type === 'error') {
        lastError = String(data.error || 'OpenWaters stream error');
        console.warn('[OpenWaters] Stream error frame:', lastError);
        return;
      }

      if (data.type !== 'event') return;

      messageCount++;
      lastMessageTimestamp = Date.now();

      const msgType = data.msg_type;
      const payload = data.message || {};
      const mmsi = String(data.mmsi || payload.UserID || '');
      if (!mmsi) return;

      const lat = Number.isFinite(data.lat) ? Number(data.lat) : Number(payload.Latitude);
      const lon = Number.isFinite(data.lon) ? Number(data.lon) : Number(payload.Longitude);

      if (msgType === 'ShipStaticData' || msgType === 'StaticDataReport') {
        const rawType = Number(payload.Type ?? payload.ShipType ?? payload.ReportB?.ShipType);
        const shipType = Number.isFinite(rawType) && rawType > 0 ? rawType : undefined;
        const shipName = String(payload.Name || payload.ReportA?.Name || '').trim();
        if (shipType !== undefined || shipName) {
          const existing = vesselMetaCache.get(mmsi);
          vesselMetaCache.set(mmsi, {
            shipName: shipName || existing?.shipName,
            shipType: shipType ?? existing?.shipType,
            lastUpdated: Date.now(),
          });
          pruneMetaCache();
        }
        return;
      }

      if (
        msgType === 'PositionReport' ||
        msgType === 'StandardClassBPositionReport' ||
        msgType === 'ExtendedClassBPositionReport' ||
        msgType === 'LongRangeAisBroadcastMessage'
      ) {
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
        const cached = vesselMetaCache.get(mmsi);
        const rawType = Number(payload.ShipType ?? payload.Type);
        const effectiveShipType = Number.isFinite(rawType) && rawType > 0 ? rawType : cached?.shipType;
        const effectiveShipName = (String(payload.Name || '') || cached?.shipName || '').trim();
        const heading = Number.isFinite(payload.TrueHeading) && payload.TrueHeading < 360 ? payload.TrueHeading : undefined;
        const speed = Number.isFinite(payload.Sog) && payload.Sog < 102.2 ? payload.Sog : undefined;
        const course = Number.isFinite(payload.Cog) && payload.Cog < 360 ? payload.Cog : undefined;

        emitPosition({
          mmsi,
          name: effectiveShipName,
          lat,
          lon,
          shipType: effectiveShipType,
          heading,
          speed,
          course,
        });
      }
      return;
    }

    if (typeof data.error === 'string') {
      lastError = data.error;
      console.warn('[OpenWaters] Upstream error frame:', lastError);
      return;
    }

    messageCount++;
    lastMessageTimestamp = Date.now();

    const msgType = data.MessageType;
    const meta = data.MetaData;

    // 1. Handle ShipStaticData (Type 5 / Type 24) to capture ship names and ship types
    if (msgType === 'ShipStaticData' || msgType === 'StaticDataReport') {
      const staticData = data.Message?.ShipStaticData || data.Message?.StaticDataReport;
      const mmsi = String(staticData?.UserID || meta?.MMSI || meta?.MMSI_String || '');
      if (mmsi) {
        const rawType = Number(staticData?.Type ?? staticData?.ShipType ?? staticData?.ReportB?.ShipType ?? meta?.ShipType);
        const shipType = Number.isFinite(rawType) && rawType > 0 ? rawType : undefined;
        const shipName = (staticData?.Name || staticData?.ReportA?.Name || meta?.ShipName || '').trim();

        if (shipType !== undefined || shipName) {
          const existing = vesselMetaCache.get(mmsi);
          vesselMetaCache.set(mmsi, {
            shipName: shipName || existing?.shipName,
            shipType: shipType ?? existing?.shipType,
            lastUpdated: Date.now(),
          });
          pruneMetaCache();
        }
      }
      return;
    }

    // 2. Handle PositionReport (Type 1, 2, 3, 18, 19, 27)
    if (
      msgType === 'PositionReport' ||
      msgType === 'StandardClassBPositionReport' ||
      msgType === 'ExtendedClassBPositionReport' ||
      msgType === 'LongRangeAisBroadcastMessage'
    ) {
      const pos =
        data.Message?.PositionReport ||
        data.Message?.StandardClassBPositionReport ||
        data.Message?.ExtendedClassBPositionReport ||
        data.Message?.LongRangeAisBroadcastMessage;

      if (!pos && !meta) return;

      const mmsi = String(pos?.UserID || meta?.MMSI || meta?.MMSI_String || '');
      if (!mmsi) return;

      const lat = Number.isFinite(pos?.Latitude) ? pos.Latitude : Number(meta?.latitude);
      const lon = Number.isFinite(pos?.Longitude) ? pos.Longitude : Number(meta?.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;

      const cached = vesselMetaCache.get(mmsi);
      const effectiveShipType = Number.isFinite(Number(meta?.ShipType)) && Number(meta?.ShipType) > 0
        ? Number(meta.ShipType)
        : cached?.shipType;
      const effectiveShipName = (meta?.ShipName || cached?.shipName || '').trim();

      emitPosition({
        mmsi,
        name: effectiveShipName,
        lat,
        lon,
        shipType: effectiveShipType,
        heading: Number.isFinite(pos?.TrueHeading) && pos.TrueHeading < 360 ? pos.TrueHeading : undefined,
        speed: Number.isFinite(pos?.Sog) && pos.Sog < 102.2 ? pos.Sog : undefined,
        course: Number.isFinite(pos?.Cog) && pos.Cog < 360 ? pos.Cog : undefined,
      });
    }
  } catch {
    // Ignore malformed upstream JSON frames
  }
}

/**
 * Connect to OpenWaters WebSocket API
 */
export function connectAisStream(customApiKey?: string): boolean {
  if (typeof window === 'undefined' || typeof WebSocket === 'undefined') {
    return false;
  }

  const apiKey = customApiKey || getAisStreamApiKey();
  if (!apiKey) {
    return false;
  }

  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
    return true;
  }

  isIntentionallyClosed = false;
  const { url: endpoint, isV1 } = getAisStreamEndpoint(apiKey);

  try {
    socket = new WebSocket(endpoint);
  } catch (err: any) {
    lastError = err?.message || 'WebSocket creation failed';
    console.warn('[OpenWaters] Failed to initialize WebSocket connection:', err);
    scheduleReconnect();
    return false;
  }

  const activeSocket = socket;
  activeSocket.onopen = () => {
    reconnectAttempts = 0;
    lastError = undefined;

    if (!isV1) {
      // Legacy /v0/stream (aisstream-compatible) subscription message
      const subscription = {
        APIKey: apiKey,
        BoundingBoxes: getOpenWatersBoundingBoxes(),
        FilterMessageTypes: [
          'PositionReport',
          'ShipStaticData',
          'StandardClassBPositionReport',
          'ExtendedClassBPositionReport',
          'LongRangeAisBroadcastMessage',
        ],
      };

      try {
        activeSocket.send(JSON.stringify(subscription));
      } catch (sendErr) {
        console.warn('[OpenWaters] Subscription send error:', sendErr);
      }
    }
  };

  activeSocket.onmessage = (event) => {
    if (typeof event.data === 'string') {
      handleIncomingMessage(event.data, activeSocket, isV1);
    }
  };

  socket.onerror = (event: Event) => {
    lastError = 'OpenWaters connection error';
    console.warn('[OpenWaters] WebSocket error:', event);
  };

  socket.onclose = (event: CloseEvent) => {
    socket = null;
    if (isIntentionallyClosed) return;

    if (event.code === 4001 || event.reason?.includes('429')) {
      lastError = 'OpenWaters rate limit or invalid API key';
      console.warn('[OpenWaters] Disconnected (rate limited or invalid key):', event.reason || event.code);
    }

    scheduleReconnect();
  };

  return true;
}

/**
 * Disconnect from OpenWaters WebSocket
 */
export function disconnectAisStreamSocket(): void {
  isIntentionallyClosed = true;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (socket) {
    try {
      socket.close();
    } catch {
      // Ignore close errors
    }
    socket = null;
  }
}

/**
 * Schedule reconnection with exponential backoff
 */
function scheduleReconnect(): void {
  if (isIntentionallyClosed || reconnectTimer) return;

  reconnectAttempts++;
  const baseDelay = Math.min(60000, 5000 * Math.pow(1.5, Math.min(reconnectAttempts, 6)));
  const jitter = Math.floor(baseDelay * 0.2 * Math.random());
  const delay = baseDelay + jitter;

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (!isIntentionallyClosed && getAisStreamApiKey()) {
      connectAisStream();
    }
  }, delay);
}

/**
 * Register callback for live OpenWaters positions
 */
export function registerAisStreamListener(callback: AisStreamCallback): () => void {
  streamCallbacks.add(callback);

  // Auto-connect if an API key is available and not yet connected
  if (getAisStreamApiKey() && (!socket || socket.readyState === WebSocket.CLOSED)) {
    connectAisStream();
  }

  return () => {
    streamCallbacks.delete(callback);
    if (streamCallbacks.size === 0) {
      disconnectAisStreamSocket();
    }
  };
}

/**
 * Check if OpenWaters WebSocket is currently active and open
 */
export function isAisStreamConnected(): boolean {
  return socket !== null && socket.readyState === WebSocket.OPEN;
}

/**
 * Get current OpenWaters status telemetry
 */
export function getAisStreamStatus(): AisStreamStatus {
  return {
    connected: isAisStreamConnected(),
    connecting: socket !== null && socket.readyState === WebSocket.CONNECTING,
    messagesReceived: messageCount,
    lastMessageTime: lastMessageTimestamp,
    vesselsTracked: vesselMetaCache.size,
    error: lastError,
  };
}
