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
 * Determine the WebSocket endpoint for OpenWaters (aisstream-compatible /v0/stream).
 * In Vite development, routes through /ws/openwaters proxy to avoid browser Origin rejection.
 */
function getAisStreamEndpoint(): string {
  const configured = (import.meta as any).env?.VITE_OPENWATERS_URL || (import.meta as any).env?.OPENWATERS_URL;
  if (typeof configured === 'string' && configured.trim()) {
    return configured.trim();
  }
  if (typeof window !== 'undefined' && (import.meta as any).env?.DEV) {
    const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${wsProto}//${window.location.host}/ws/openwaters/v0/stream`;
  }
  return 'wss://ais.openwaters.io/v0/stream';
}

// OpenWaters.io Contributor plan has no subscribed-area cap (global coverage, up to 200 msg/s per stream,
// up to 5 concurrent streams). Defaults to global; set VITE_OPENWATERS_GLOBAL=false to restrict to
// personal-plan regional boxes (~400 sq deg) or set VITE_OPENWATERS_BBOXES for custom boxes.
const GLOBAL_CONTRIBUTOR_BBOXES: [[number, number], [number, number]][] = [
  [[-90, -180], [90, 180]],
];
const DEFAULT_PERSONAL_BBOXES: [[number, number], [number, number]][] = [
  [[48, -6], [58, 4]],        // English Channel / North Sea / UK approaches (100 sq deg)
  [[23, 52], [30, 62]],       // Strait of Hormuz / Persian Gulf / Gulf of Oman (70 sq deg)
  [[21, 118], [26.5, 123.5]], // Taiwan & Taiwan Strait (~30 sq deg)
];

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

/**
 * Process raw JSON message envelope from OpenWaters
 */
function handleIncomingMessage(rawText: string): void {
  try {
    const data = JSON.parse(rawText);
    if (!data || typeof data !== 'object') return;

    messageCount++;
    lastMessageTimestamp = Date.now();

    const msgType = data.MessageType;
    const meta = data.MetaData;

    // 1. Handle ShipStaticData (Type 5 / Type 24) to capture ship names and ship types
    if (msgType === 'ShipStaticData') {
      const staticData = data.Message?.ShipStaticData;
      const mmsi = String(staticData?.UserID || meta?.MMSI || meta?.MMSI_String || '');
      if (mmsi) {
        const rawType = Number(staticData?.Type ?? staticData?.ShipType ?? meta?.ShipType);
        const shipType = Number.isFinite(rawType) && rawType > 0 ? rawType : undefined;
        const shipName = (staticData?.Name || meta?.ShipName || '').trim();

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

    // 2. Handle PositionReport (Type 1, 2, 3, 18, 19)
    if (
      msgType === 'PositionReport' ||
      msgType === 'StandardClassBPositionReport' ||
      msgType === 'ExtendedClassBPositionReport'
    ) {
      const pos =
        data.Message?.PositionReport ||
        data.Message?.StandardClassBPositionReport ||
        data.Message?.ExtendedClassBPositionReport;

      if (!pos && !meta) return;

      const mmsi = String(pos?.UserID || meta?.MMSI || meta?.MMSI_String || '');
      if (!mmsi) return;

      const lat = Number.isFinite(pos?.Latitude) ? pos.Latitude : Number(meta?.latitude);
      const lon = Number.isFinite(pos?.Longitude) ? pos.Longitude : Number(meta?.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;

      const cached = vesselMetaCache.get(mmsi);
      const effectiveShipType = Number.isFinite(Number(meta?.ShipType))
        ? Number(meta.ShipType)
        : cached?.shipType;
      const effectiveShipName = (meta?.ShipName || cached?.shipName || '').trim();

      const positionData: AisPositionData = {
        mmsi,
        name: effectiveShipName,
        lat,
        lon,
        shipType: effectiveShipType,
        heading: Number.isFinite(pos?.TrueHeading) ? pos.TrueHeading : undefined,
        speed: Number.isFinite(pos?.Sog) ? pos.Sog : undefined,
        course: Number.isFinite(pos?.Cog) ? pos.Cog : undefined,
      };

      for (const cb of streamCallbacks) {
        try {
          cb(positionData);
        } catch {
          // Guard against subscriber errors
        }
      }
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
  const endpoint = getAisStreamEndpoint();

  try {
    socket = new WebSocket(endpoint);
  } catch (err: any) {
    lastError = err?.message || 'WebSocket creation failed';
    console.warn('[OpenWaters] Failed to initialize WebSocket connection:', err);
    scheduleReconnect();
    return false;
  }

  socket.onopen = () => {
    reconnectAttempts = 0;
    lastError = undefined;

    // Send OpenWaters (aisstream-compatible /v0/stream) subscription message
    const subscription = {
      APIKey: apiKey,
      BoundingBoxes: getOpenWatersBoundingBoxes(),
      FilterMessageTypes: [
        'PositionReport',
        'ShipStaticData',
        'StandardClassBPositionReport',
        'ExtendedClassBPositionReport',
      ],
    };

    try {
      socket?.send(JSON.stringify(subscription));
    } catch (sendErr) {
      console.warn('[OpenWaters] Subscription send error:', sendErr);
    }
  };

  socket.onmessage = (event) => {
    if (typeof event.data === 'string') {
      handleIncomingMessage(event.data);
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
