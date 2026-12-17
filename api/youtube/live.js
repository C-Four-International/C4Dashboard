// YouTube Live Stream Detection API
// Scrapes YouTube channel /live and /streams pages to detect active, embeddable live streams

import { getCorsHeaders, isDisallowedOrigin } from '../_cors.js';

export const config = {
  runtime: 'edge',
};

// In-memory cache for warm isolates to eliminate repeated HTML scraping of YouTube
const liveChannelCache = new Map();
const LIVE_CACHE_TTL_MS = 3 * 60 * 1000; // 3 minutes for active live streams
const OFFLINE_CACHE_TTL_MS = 15 * 1000; // 15 seconds when offline so new streams are picked up quickly

const YT_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const YT_FETCH_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
  'Accept-Language': 'en-US,en;q=0.9',
  // Standard YouTube consent cookie to avoid EU/UK consent.youtube.com interstitials on edge servers
  'Cookie': 'SOCS=CAESEwgDEgk2NDg4NTY2NjQaAmVuIAEaBgiA_LyaBg',
};

/**
 * Extracts a balanced JSON object starting at the first '{' after marker.
 * Avoids regex backtracking on multi-megabyte YouTube HTML responses.
 */
export function extractJsonAfterMarker(html, marker) {
  const markerIdx = html.indexOf(marker);
  if (markerIdx === -1) return null;

  const startIdx = html.indexOf('{', markerIdx + marker.length);
  if (startIdx === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = startIdx; i < html.length; i++) {
    const ch = html[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(html.slice(startIdx, i + 1));
        } catch {
          return null;
        }
      }
    }
  }

  return null;
}

/**
 * Parses a YouTube /@handle/live or /watch?v=... HTML page and returns
 * the videoId ONLY if it is actively live, playable, and embeddable.
 * Rejects ended VODs (isLiveContent:true without isLive:true) and upcoming streams.
 */
export function extractLiveVideoFromLivePage(html) {
  if (!html || typeof html !== 'string') {
    return { videoId: null, channelName: null, channelExists: false };
  }

  const channelExists = html.includes('"channelId"') || html.includes('og:url');
  let channelName = null;

  const playerResponse =
    extractJsonAfterMarker(html, 'var ytInitialPlayerResponse =') ||
    extractJsonAfterMarker(html, 'ytInitialPlayerResponse =');

  if (playerResponse && typeof playerResponse === 'object') {
    const details = playerResponse.videoDetails || {};
    const playability = playerResponse.playabilityStatus || {};
    channelName = details.author || playerResponse.microformat?.playerMicroformatRenderer?.ownerChannelName || null;

    const candidateId = typeof details.videoId === 'string' && YT_VIDEO_ID_RE.test(details.videoId)
      ? details.videoId
      : null;
    const isActivelyLive = details.isLive === true && details.isUpcoming !== true;
    const isPlayable = !playability.status || playability.status === 'OK';
    const isEmbeddable = playability.playableInEmbed !== false;

    if (candidateId && isActivelyLive && isPlayable && isEmbeddable) {
      return { videoId: candidateId, channelName, channelExists: true };
    }

    return { videoId: null, channelName, channelExists };
  }

  // Fallback parser for simplified or altered HTML without ytInitialPlayerResponse wrapper
  const ownerMatch = html.match(/"ownerChannelName"\s*:\s*"([^"]+)"/);
  if (ownerMatch) {
    channelName = ownerMatch[1];
  } else {
    const authorMatch = html.match(/"author"\s*:\s*"([^"]+)"/);
    if (authorMatch) channelName = authorMatch[1];
  }

  const playabilityIdx = html.indexOf('"playabilityStatus"');
  if (playabilityIdx !== -1) {
    const pBlock = html.substring(playabilityIdx, playabilityIdx + 1500);
    if (
      /"status"\s*:\s*"(?:LIVE_STREAM_OFFLINE|UNPLAYABLE|ERROR|LOGIN_REQUIRED|AGE_CHECK_REQUIRED)"/.test(pBlock) ||
      /"playableInEmbed"\s*:\s*false/.test(pBlock)
    ) {
      return { videoId: null, channelName, channelExists };
    }
  }

  const detailsIdx = html.indexOf('"videoDetails"');
  if (detailsIdx !== -1) {
    const block = html.substring(detailsIdx, detailsIdx + 5000);
    const vidMatch = block.match(/"videoId"\s*:\s*"([A-Za-z0-9_-]{11})"/);
    const liveMatch = block.match(/"isLive"\s*:\s*true/);
    const upcomingMatch = block.match(/"isUpcoming"\s*:\s*true/);
    if (vidMatch && liveMatch && !upcomingMatch) {
      return { videoId: vidMatch[1], channelName, channelExists };
    }
  }

  return { videoId: null, channelName, channelExists };
}

/**
 * Parses a YouTube /@handle/streams HTML page and returns currently LIVE
 * video candidates (ignoring upcoming/scheduled broadcasts and past VODs).
 */
export function extractLiveVideosFromStreamsPage(html) {
  if (!html || typeof html !== 'string') return [];

  const initData =
    extractJsonAfterMarker(html, 'var ytInitialData =') ||
    extractJsonAfterMarker(html, 'ytInitialData =');

  if (!initData || typeof initData !== 'object') return [];

  const candidates = [];
  const seen = new Set();

  function addCandidate(videoId, title, watchingText) {
    if (!videoId || !YT_VIDEO_ID_RE.test(videoId) || seen.has(videoId)) return;
    seen.add(videoId);
    candidates.push({
      videoId,
      title: title || '',
      watchingText: watchingText || '',
    });
  }

  function walk(node) {
    if (!node || typeof node !== 'object') return;

    // Modern YouTube channel /streams grid item (lockupViewModel)
    if (node.lockupViewModel && typeof node.lockupViewModel === 'object') {
      const lvm = node.lockupViewModel;
      const videoId = lvm.contentId;
      if (typeof videoId === 'string' && YT_VIDEO_ID_RE.test(videoId)) {
        const overlays = lvm.contentImage?.thumbnailViewModel?.overlays || [];
        const badges = overlays.flatMap((o) => o?.thumbnailBottomOverlayViewModel?.badges || []);
        const isLiveBadge = badges.some((b) => {
          const vm = b?.thumbnailBadgeViewModel;
          if (!vm) return false;
          return (
            vm.badgeStyle === 'THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE' ||
            (typeof vm.text === 'string' && vm.text.trim().toUpperCase() === 'LIVE')
          );
        });
        const isUpcomingBadge = badges.some((b) => {
          const text = b?.thumbnailBadgeViewModel?.text;
          return typeof text === 'string' && /upcoming|premiere/i.test(text);
        });

        const metaRows = lvm.metadata?.lockupMetadataViewModel?.metadata?.contentMetadataViewModel?.metadataRows || [];
        const metaText = metaRows
          .map((r) => (r?.metadataParts || []).map((p) => p?.text?.content || '').join(' '))
          .join(' ');
        const isScheduled = /scheduled for|waiting/i.test(metaText);
        const title = lvm.metadata?.lockupMetadataViewModel?.title?.content || '';

        if (isLiveBadge && !isUpcomingBadge && !isScheduled) {
          addCandidate(videoId, title, metaText);
        }
      }
    }

    // Classic YouTube videoRenderer / gridVideoRenderer
    const vr = node.videoRenderer || node.gridVideoRenderer;
    if (vr && typeof vr === 'object' && typeof vr.videoId === 'string' && YT_VIDEO_ID_RE.test(vr.videoId)) {
      if (!vr.upcomingEventData) {
        const badges = vr.badges || [];
        const overlays = vr.thumbnailOverlays || [];
        const isLiveBadge =
          badges.some((b) => {
            const mbr = b?.metadataBadgeRenderer;
            return (
              mbr?.style === 'BADGE_STYLE_TYPE_LIVE_NOW' ||
              mbr?.icon?.iconType === 'LIVE' ||
              (typeof mbr?.label === 'string' && mbr.label.trim().toUpperCase() === 'LIVE')
            );
          }) ||
          overlays.some((o) => o?.thumbnailOverlayTimeStatusRenderer?.style === 'LIVE');

        if (isLiveBadge) {
          const title = vr.title?.runs?.map((r) => r.text).join('') || vr.title?.simpleText || '';
          const watching = vr.viewCountText?.runs?.map((r) => r.text).join('') || vr.viewCountText?.simpleText || '';
          addCandidate(vr.videoId, title, watching);
        }
      }
    }

    if (Array.isArray(node)) {
      for (const item of node) walk(item);
    } else {
      for (const key of Object.keys(node)) walk(node[key]);
    }
  }

  // Prefer the selected Live/Streams tab if present so we don't scan unrelated shelves
  const tabs = initData.contents?.twoColumnBrowseResultsRenderer?.tabs;
  const selectedTab = Array.isArray(tabs) ? tabs.find((t) => t?.tabRenderer?.selected) : null;
  walk(selectedTab || initData);

  // Prefer main 24/7 live streams (e.g. "Watch Sky News live") if multiple streams are live
  candidates.sort((a, b) => {
    const score = (c) => {
      let s = 0;
      if (/\bwatch\b.*\blive\b|\b24\/7\b|\blive\s*stream\b|\bnews\s+live\b/i.test(c.title)) s += 2;
      if (/watching/i.test(c.watchingText)) s += 1;
      return s;
    };
    return score(b) - score(a);
  });

  return candidates;
}

function parseExcludeParam(raw) {
  const excluded = new Set();
  if (!raw) return excluded;
  for (const part of raw.split(',')) {
    const id = part.trim();
    if (YT_VIDEO_ID_RE.test(id)) excluded.add(id);
  }
  return excluded;
}

async function verifyWatchPageLive(videoId) {
  try {
    const res = await fetch(`https://www.youtube.com/watch?v=${videoId}`, {
      headers: YT_FETCH_HEADERS,
      redirect: 'follow',
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return false;
    const html = await res.text();
    const extracted = extractLiveVideoFromLivePage(html);
    return extracted.videoId === videoId;
  } catch {
    return false;
  }
}

export default async function handler(request) {
  const cors = getCorsHeaders(request);
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (isDisallowedOrigin(request)) {
    return new Response(JSON.stringify({ error: 'Origin not allowed' }), { status: 403, headers: cors });
  }
  const url = new URL(request.url);
  const channel = (url.searchParams.get('channel') || '').trim();
  const videoIdParam = url.searchParams.get('videoId');

  // Video ID lookup: resolve author name via oembed
  if (videoIdParam && YT_VIDEO_ID_RE.test(videoIdParam)) {
    try {
      const oembedRes = await fetch(
        `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${videoIdParam}&format=json`,
        { headers: { 'User-Agent': YT_FETCH_HEADERS['User-Agent'] }, signal: AbortSignal.timeout(6000) },
      );
      if (oembedRes.ok) {
        const data = await oembedRes.json();
        return new Response(JSON.stringify({ channelName: data.author_name || null, title: data.title || null, videoId: videoIdParam }), {
          status: 200,
          headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600, s-maxage=3600, stale-while-revalidate=86400' },
        });
      }
    } catch {}
    return new Response(JSON.stringify({ channelName: null, title: null, videoId: videoIdParam }), {
      status: 200,
      headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=300, s-maxage=300' },
    });
  }

  if (!channel) {
    return new Response(JSON.stringify({ error: 'Missing channel parameter' }), {
      status: 400,
      headers: { ...cors, 'Content-Type': 'application/json' },
    });
  }

  const channelKey = channel.toLowerCase();
  const force = url.searchParams.get('force') === 'true' || url.searchParams.get('refresh') === 'true';
  const excludeSet = parseExcludeParam(url.searchParams.get('exclude'));
  const bypassCache = force || excludeSet.size > 0;

  const cached = liveChannelCache.get(channelKey);
  if (!bypassCache && cached && Date.now() < cached.expiresAt) {
    return new Response(cached.body, {
      status: 200,
      headers: {
        ...cors,
        'Content-Type': 'application/json',
        'Cache-Control': cached.isLive
          ? 'public, max-age=180, s-maxage=300, stale-while-revalidate=60'
          : 'public, max-age=15, s-maxage=15',
        'X-Cache': 'HIT',
      },
    });
  }

  try {
    const channelHandle = channel.startsWith('@') ? channel : `@${channel}`;
    const liveUrl = `https://www.youtube.com/${channelHandle}/live`;

    const response = await fetch(liveUrl, {
      headers: YT_FETCH_HEADERS,
      redirect: 'follow',
      signal: AbortSignal.timeout(8000),
    });

    if (!response.ok) {
      const notFoundPayload = JSON.stringify({ videoId: null, isLive: false, channelExists: false });
      return new Response(notFoundPayload, {
        status: 200,
        headers: {
          ...cors,
          'Content-Type': 'application/json',
          'Cache-Control': bypassCache ? 'no-store, no-cache, must-revalidate' : 'public, max-age=30, s-maxage=30',
        },
      });
    }

    const html = await response.text();
    const parsedLive = extractLiveVideoFromLivePage(html);
    let { channelExists, channelName } = parsedLive;
    let videoId = parsedLive.videoId && !excludeSet.has(parsedLive.videoId) ? parsedLive.videoId : null;

    // Fallback: if /live returned offline, upcoming, non-embeddable, or an excluded videoId,
    // check the channel's /streams tab for any active live broadcast.
    if (!videoId) {
      try {
        const streamsUrl = `https://www.youtube.com/${channelHandle}/streams`;
        const streamsRes = await fetch(streamsUrl, {
          headers: YT_FETCH_HEADERS,
          redirect: 'follow',
          signal: AbortSignal.timeout(8000),
        });
        if (streamsRes.ok) {
          const streamsHtml = await streamsRes.text();
          if (streamsHtml.includes('"channelId"') || streamsHtml.includes('og:url')) {
            channelExists = true;
          }
          const candidates = extractLiveVideosFromStreamsPage(streamsHtml).filter(
            (c) => !excludeSet.has(c.videoId),
          );
          for (const candidate of candidates.slice(0, 3)) {
            if (await verifyWatchPageLive(candidate.videoId)) {
              videoId = candidate.videoId;
              break;
            }
          }
        }
      } catch (streamsErr) {
        console.warn(`YouTube /streams fallback check failed for ${channelHandle}:`, streamsErr?.message || streamsErr);
      }
    }

    const isLive = videoId !== null;
    const payload = JSON.stringify({ videoId, isLive, channelExists, channelName });

    // Only populate shared cache when not filtering with excludeSet
    if (excludeSet.size === 0) {
      if (liveChannelCache.size > 100) liveChannelCache.clear();
      liveChannelCache.set(channelKey, {
        body: payload,
        isLive,
        expiresAt: Date.now() + (isLive ? LIVE_CACHE_TTL_MS : OFFLINE_CACHE_TTL_MS),
      });
    }

    const cacheControl = bypassCache
      ? 'no-store, no-cache, must-revalidate'
      : isLive
        ? 'public, max-age=180, s-maxage=300, stale-while-revalidate=60'
        : 'public, max-age=15, s-maxage=15';

    return new Response(payload, {
      status: 200,
      headers: {
        ...cors,
        'Content-Type': 'application/json',
        'Cache-Control': cacheControl,
        ...(bypassCache ? { 'Pragma': 'no-cache' } : {}),
        'X-Cache': bypassCache ? 'BYPASS' : 'MISS',
      },
    });
  } catch (error) {
    console.error('YouTube live check error:', error);
    return new Response(JSON.stringify({ videoId: null, isLive: false, error: error.message }), {
      status: 200,
      headers: {
        ...cors,
        'Content-Type': 'application/json',
        'Cache-Control': bypassCache ? 'no-store, no-cache, must-revalidate' : 'public, max-age=15, s-maxage=15',
      },
    });
  }
}
