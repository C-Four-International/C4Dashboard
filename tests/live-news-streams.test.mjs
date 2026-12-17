import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import liveHandler, {
  extractLiveVideoFromLivePage,
  extractLiveVideosFromStreamsPage,
} from '../api/youtube/live.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const panelTs = readFileSync(resolve(__dirname, '../src/components/LiveNewsPanel.ts'), 'utf-8');
const liveNewsTs = readFileSync(resolve(__dirname, '../src/services/live-news.ts'), 'utf-8');
const checkerScript = readFileSync(resolve(__dirname, '../scripts/check-news-streams.mjs'), 'utf-8');

describe('Live News Streams Configuration', () => {
  it('configures active Sky News stream as fallback in FULL_LIVE_CHANNELS', () => {
    assert.match(
      panelTs,
      /id:\s*'sky',\s*name:\s*'SkyNews',\s*handle:\s*'@SkyNews',\s*fallbackVideoId:\s*'53SxFKpbKDE'/,
      'Sky News fallbackVideoId must be the verified active live stream 53SxFKpbKDE'
    );
  });

  it('corrects channel handles for Euronews and TRT World', () => {
    assert.ok(panelTs.includes("handle: '@euronews'"), 'Euronews handle must be @euronews');
    assert.ok(!panelTs.includes('@euabortnews'), 'Mangled @euabortnews handle must not exist');
    assert.ok(panelTs.includes("handle: '@trtworld'"), 'TRT World handle must be @trtworld');
    assert.ok(!panelTs.includes('@taborrtworld'), 'Mangled @taborrtworld handle must not exist');
  });

  it('supports multiple fallback streams via optional fallbackVideoIds property', () => {
    assert.ok(
      panelTs.includes('fallbackVideoIds?: string[];'),
      'LiveChannel interface must support fallbackVideoIds array'
    );
  });
});

describe('Live News Stream Auto-Recovery and Failure Handling', () => {
  it('listens for YouTube player errors and stream ending to trigger recovery', () => {
    assert.ok(
      panelTs.includes('void this.handleStreamPlaybackFailure(this.activeChannel, errorCode);'),
      'onError must trigger handleStreamPlaybackFailure'
    );
    assert.ok(
      panelTs.includes('onStateChange: (event: { data: number }) => {') &&
      panelTs.includes('void this.handleStreamPlaybackFailure(this.activeChannel, 0);'),
      'onStateChange must trigger handleStreamPlaybackFailure when live stream ends (0)'
    );
    assert.ok(
      panelTs.includes("msg.type === 'yt-state' && msg.state === 0"),
      'Desktop embed bridge must trigger recovery when live stream ends (state 0)'
    );
  });

  it('checks for new live stream links directly from YouTube when playback fails', () => {
    assert.ok(
      panelTs.includes('clearLiveVideoCache(channel.handle);') &&
      panelTs.includes('const freshLiveId = await fetchLiveVideoId(channel.handle, true, Array.from(failedSet));'),
      'handleStreamPlaybackFailure must force-refresh and query YouTube for a new non-failed stream link'
    );
    assert.ok(
      panelTs.includes('this.failedVideoIdsByChannel'),
      'Must track failed video IDs per channel to avoid loops'
    );
    assert.ok(
      panelTs.includes('void this.initializePlayer(true);'),
      'Recovery must skip re-resolving channel video so freshly discovered or fallback ID is not overwritten'
    );
  });

  it('falls back through known and alternative streams before giving up', () => {
    assert.ok(
      panelTs.includes('channel.fallbackVideoId') &&
      panelTs.includes('channel.fallbackVideoIds'),
      'Must test fallbackVideoId and fallbackVideoIds'
    );
  });

  it('provides manual Check for New Stream action and automatic polling on error screen', () => {
    assert.ok(
      panelTs.includes('Check for New Stream') &&
      panelTs.includes('.btn-check-stream'),
      'Error screen must offer an interactive button to re-check stream links'
    );
    assert.ok(
      panelTs.includes('private async checkForNewStream(') &&
      panelTs.includes('this.startStreamAutoCheck(channel);') &&
      panelTs.includes('private stopStreamAutoCheck(): void'),
      'Panel must support checkForNewStream and periodic auto-checking while offline'
    );
  });

  it('service supports forceRefresh, cache busting, excludeVideoIds, and cache clearing', () => {
    assert.ok(
      liveNewsTs.includes('export async function fetchLiveVideoId(') &&
      liveNewsTs.includes('forceRefresh = false') &&
      liveNewsTs.includes('excludeVideoIds?: string[]'),
      'fetchLiveVideoId must support forceRefresh and excludeVideoIds'
    );
    assert.ok(
      liveNewsTs.includes("cache: bypassCache ? 'no-store' : 'default'") &&
      liveNewsTs.includes("params.set('_t', String(Date.now()))"),
      'fetchLiveVideoId must bypass HTTP/CDN caches on forceRefresh'
    );
    assert.ok(
      liveNewsTs.includes('export function clearLiveVideoCache'),
      'Service must export clearLiveVideoCache'
    );
  });
});

describe('YouTube Live Stream Detection API Parsing', () => {
  it('extracts active embeddable live stream from /live HTML', () => {
    const html = `<html><script>var ytInitialPlayerResponse = ${JSON.stringify({
      playabilityStatus: { status: 'OK', playableInEmbed: true },
      videoDetails: { videoId: '53SxFKpbKDE', isLive: true, isLiveContent: true, author: 'Sky News' },
    })};</script></html>`;

    const result = extractLiveVideoFromLivePage(html);
    assert.equal(result.videoId, '53SxFKpbKDE');
    assert.equal(result.channelName, 'Sky News');
    assert.equal(result.channelExists, true);
  });

  it('rejects ended VOD broadcasts even when isLiveContent is true', () => {
    const html = `<html><link rel="canonical" href="https://www.youtube.com/watch?v=8xJlCGML1sE"><script>var ytInitialPlayerResponse = ${JSON.stringify({
      playabilityStatus: { status: 'OK', playableInEmbed: true },
      videoDetails: { videoId: '8xJlCGML1sE', isLiveContent: true, author: 'Sky News' },
    })};</script></html>`;

    const result = extractLiveVideoFromLivePage(html);
    assert.equal(result.videoId, null);
  });

  it('rejects upcoming scheduled streams with LIVE_STREAM_OFFLINE status', () => {
    const html = `<html><script>var ytInitialPlayerResponse = ${JSON.stringify({
      playabilityStatus: { status: 'LIVE_STREAM_OFFLINE', playableInEmbed: true },
      videoDetails: { videoId: '7q3wIbcaXL4', isLiveContent: true, isUpcoming: true, author: 'Sky News' },
    })};</script></html>`;

    const result = extractLiveVideoFromLivePage(html);
    assert.equal(result.videoId, null);
  });

  it('rejects non-embeddable live streams', () => {
    const html = `<html><script>var ytInitialPlayerResponse = ${JSON.stringify({
      playabilityStatus: { status: 'OK', playableInEmbed: false },
      videoDetails: { videoId: 'abcDEF12345', isLive: true, isLiveContent: true, author: 'Sky News' },
    })};</script></html>`;

    const result = extractLiveVideoFromLivePage(html);
    assert.equal(result.videoId, null);
  });

  it('extracts only LIVE broadcasts from /streams lockupViewModel HTML and ignores Upcoming and VODs', () => {
    const initData = {
      contents: {
        twoColumnBrowseResultsRenderer: {
          tabs: [
            {
              tabRenderer: {
                title: 'Live',
                selected: true,
                content: {
                  richGridRenderer: {
                    contents: [
                      {
                        richItemRenderer: {
                          content: {
                            lockupViewModel: {
                              contentId: '7q3wIbcaXL4',
                              contentImage: {
                                thumbnailViewModel: {
                                  overlays: [{
                                    thumbnailBottomOverlayViewModel: {
                                      badges: [{ thumbnailBadgeViewModel: { text: 'Upcoming', badgeStyle: 'THUMBNAIL_OVERLAY_BADGE_STYLE_DEFAULT' } }],
                                    },
                                  }],
                                },
                              },
                              metadata: {
                                lockupMetadataViewModel: {
                                  title: { content: 'Mornings with Ridge and Frost' },
                                  metadata: {
                                    contentMetadataViewModel: {
                                      metadataRows: [{ metadataParts: [{ text: { content: 'Scheduled for 12/16/26, 10:00 PM' } }] }],
                                    },
                                  },
                                },
                              },
                            },
                          },
                        },
                      },
                      {
                        richItemRenderer: {
                          content: {
                            lockupViewModel: {
                              contentId: '53SxFKpbKDE',
                              contentImage: {
                                thumbnailViewModel: {
                                  overlays: [{
                                    thumbnailBottomOverlayViewModel: {
                                      badges: [{ thumbnailBadgeViewModel: { text: 'LIVE', badgeStyle: 'THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE' } }],
                                    },
                                  }],
                                },
                              },
                              metadata: {
                                lockupMetadataViewModel: {
                                  title: { content: 'Watch Sky News live' },
                                  metadata: {
                                    contentMetadataViewModel: {
                                      metadataRows: [{ metadataParts: [{ text: { content: '2.3K watching' } }] }],
                                    },
                                  },
                                },
                              },
                            },
                          },
                        },
                      },
                      {
                        richItemRenderer: {
                          content: {
                            lockupViewModel: {
                              contentId: 'Z6Ox3znVGik',
                              contentImage: {
                                thumbnailViewModel: {
                                  overlays: [{
                                    thumbnailBottomOverlayViewModel: {
                                      badges: [{ thumbnailBadgeViewModel: { text: '2:02:35', badgeStyle: 'THUMBNAIL_OVERLAY_BADGE_STYLE_DEFAULT' } }],
                                    },
                                  }],
                                },
                              },
                              metadata: {
                                lockupMetadataViewModel: {
                                  title: { content: 'The Wrap with Anna Botting' },
                                  metadata: {
                                    contentMetadataViewModel: {
                                      metadataRows: [{ metadataParts: [{ text: { content: 'Streamed 1h ago' } }] }],
                                    },
                                  },
                                },
                              },
                            },
                          },
                        },
                      },
                    ],
                  },
                },
              },
            },
          ],
        },
      },
    };

    const html = `<html><script>var ytInitialData = ${JSON.stringify(initData)};</script></html>`;
    const candidates = extractLiveVideosFromStreamsPage(html);
    assert.equal(candidates.length, 1);
    assert.equal(candidates[0].videoId, '53SxFKpbKDE');
    assert.equal(candidates[0].title, 'Watch Sky News live');
  });

  it('sets no-store Cache-Control when force=true is requested', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => new Response(
      `<html><script>var ytInitialPlayerResponse = ${JSON.stringify({
        playabilityStatus: { status: 'OK', playableInEmbed: true },
        videoDetails: { videoId: '53SxFKpbKDE', isLive: true, author: 'Sky News' },
      })};</script></html>`,
      { status: 200 },
    );
    try {
      const req = new Request('http://localhost:5173/api/youtube/live?channel=@SkyNews&force=true');
      const res = await liveHandler(req);
      assert.equal(res.status, 200);
      assert.match(res.headers.get('Cache-Control') || '', /no-store/);
      assert.equal(res.headers.get('X-Cache'), 'BYPASS');
      const body = await res.json();
      assert.equal(body.videoId, '53SxFKpbKDE');
      assert.equal(body.isLive, true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe('News Stream Checker Script', () => {
  it('defines verifyVideoPlayable and findChannelLiveStream in script', () => {
    assert.ok(
      checkerScript.includes('export async function verifyVideoPlayable'),
      'Script must export verifyVideoPlayable'
    );
    assert.ok(
      checkerScript.includes('export async function findChannelLiveStream'),
      'Script must export findChannelLiveStream'
    );
  });

  it('supports --update flag to automatically fix broken streams in LiveNewsPanel.ts', () => {
    assert.ok(
      checkerScript.includes('--update') && checkerScript.includes('--fix'),
      'Script must support --update and --fix flags'
    );
  });
});


describe('Optional Channels in Manage Channels Modal', () => {
  it('corrects all official handles and removes dead 404 handles', () => {
    // Verified official handles
    assert.ok(panelTs.includes("handle: '@WELTVideoTV'"), 'WELT must use official @WELTVideoTV handle');
    assert.ok(panelTs.includes("handle: '@recordnews'"), 'Record News must use @recordnews handle');
    assert.ok(panelTs.includes("handle: '@T13_cl'"), 'T13 must use official @T13_cl handle');
    assert.ok(panelTs.includes("handle: '@ChannelsTelevision'"), 'Channels TV must use @ChannelsTelevision');
    assert.ok(panelTs.includes("handle: '@ktnnews_kenya'"), 'KTN News must use @ktnnews_kenya');
    assert.ok(panelTs.includes("handle: '@sabcdigitalnews'"), 'SABC News must use @sabcdigitalnews');
    assert.ok(panelTs.includes("handle: '@WION'"), 'WION must use @WION');

    // Confirm dead/mangled handles are gone
    assert.ok(!panelTs.includes('@WELTNachrichtensender'), 'Defunct @WELTNachrichtensender must be removed');
    assert.ok(!panelTs.includes('@recordnewsoficial'), '404 @recordnewsoficial must be removed');
    assert.ok(!panelTs.includes("@channelstv'"), '404 @channelstv must be removed');
    assert.ok(!panelTs.includes('@KTNNewsKE'), '404 @KTNNewsKE must be removed');
    assert.ok(!panelTs.includes("@SABCNews'"), '404 @SABCNews must be removed');
  });

  it('provides a valid fallbackVideoId for every channel in OPTIONAL_LIVE_CHANNELS', () => {
    const optMatch = panelTs.match(/export const OPTIONAL_LIVE_CHANNELS: LiveChannel\[\] = (\[[\s\S]*?\]);/);
    assert.ok(optMatch, 'OPTIONAL_LIVE_CHANNELS array must exist');
    const channels = eval(optMatch[1]);
    for (const ch of channels) {
      assert.ok(
        ch.fallbackVideoId && /^[a-zA-Z0-9_-]{11}$/.test(ch.fallbackVideoId),
        `Channel ${ch.id} (${ch.name}) must have a valid 11-char fallbackVideoId`
      );
    }
  });

  it('ensures all channel IDs in OPTIONAL_CHANNEL_REGIONS exist in OPTIONAL_LIVE_CHANNELS', () => {
    const optMatch = panelTs.match(/export const OPTIONAL_LIVE_CHANNELS: LiveChannel\[\] = (\[[\s\S]*?\]);/);
    const regMatch = panelTs.match(/export const OPTIONAL_CHANNEL_REGIONS:[^=]*= (\[[\s\S]*?\]);/);
    const channels = eval(optMatch[1]);
    const regions = eval(regMatch[1]);

    const channelIdSet = new Set(channels.map((c) => c.id));
    for (const reg of regions) {
      for (const id of reg.channelIds) {
        assert.ok(channelIdSet.has(id), `Region ${reg.key} contains unknown channel ID "${id}"`);
      }
    }
  });
});
