import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  parseAlertColorFromItemText,
  parseAlertReasonDetails,
  extractLatestAlertStatusFromXml,
} from '../src/services/alert-status.ts';

describe('Alert Status RSS parsing & chronological ordering', () => {
  it('parses explicit Discord/RSS status declarations and avoids false substring matches', () => {
    assert.equal(
      parseAlertColorFromItemText('**ALERT STATUS STEP DOWN** Alert status has been downgraded to R E D.'),
      'RED',
    );
    assert.equal(
      parseAlertColorFromItemText('The US PNW Alert Status has been Elevated to B L U E (&lt;img src="https://cdn.discordapp.com/emojis/1.png" alt=":BlueAlert:"&gt;)'),
      'BLUE',
    );
    assert.equal(
      parseAlertColorFromItemText('Atlantic Canada: **Condition Yellow** Information: Step down to condition Yellow.'),
      'YELLOW',
    );
    assert.equal(
      parseAlertColorFromItemText('**Condition Green** All clear across region.'),
      'GREEN',
    );

    // News bulletins with words containing "red" ("injured", "declared", "hundred") must NOT match RED
    assert.equal(
      parseAlertColorFromItemText('**ALERT UPDATE BULLETIN** 1 dead and at least 5 injured after explosion. Gov declared state of emergency; hundreds affected.'),
      null,
    );
    assert.equal(
      parseAlertColorFromItemText('Major Tornado leaves 5 dead and multiple injured in southeastern Missouri. https://example.com/red-alert-url'),
      null,
    );
  });

  it('sorts out-of-order RSS items chronologically newest-first and skips non-status bulletins', () => {
    // Mirrors real alert-status-us-pnw feed where item[0] is older BLUE and item[2] is newer RED step-down
    const pnwXml = `<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0"><channel>
        <item>
          <pubDate>Thu, 11 Dec 2025 20:01:07 +0000</pubDate>
          <description>**MAJOR ALERT** The US PNW Alert Status has been Elevated to B L U E (:BlueAlert:)</description>
        </item>
        <item>
          <pubDate>Sat, 17 May 2025 22:25:58 +0000</pubDate>
          <description>**ALERT UPDATE BULLETIN** 5 injured in local incident.</description>
        </item>
        <item>
          <pubDate>Fri, 07 Aug 2026 17:40:04 +0000</pubDate>
          <description>**ALERT STATUS STEP DOWN** Alert status has been downgraded to R E D.</description>
        </item>
      </channel></rss>`;

    const pnw = extractLatestAlertStatusFromXml(pnwXml);
    assert.equal(pnw.color, 'RED');

    // Mirrors real alert-status-us-ca feed where newest items are bulletins and status is in an older item
    const caXml = `<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0"><channel>
        <item>
          <pubDate>Sat, 17 May 2025 22:25:58 +0000</pubDate>
          <description>**ALERT UPDATE BULLETIN** Explosion investigation underway, 5 injured.</description>
        </item>
        <item>
          <pubDate>Fri, 16 Sep 2022 01:45:36 +0000</pubDate>
          <description>**CURRENT CALIFORNIA ALERT STATUS** R E D (&lt;:RedAlert:1010311917056819281&gt;)</description>
        </item>
      </channel></rss>`;

    const ca = extractLatestAlertStatusFromXml(caXml);
    assert.equal(ca.color, 'RED');
  });

  it('extracts structured reasons, sub-sector, instructions, and step-down baseline reasons', () => {
    const caParsed = parseAlertReasonDetails(
      '**CURRENT CALIFORNIA ALERT STATUS**\n\nR E D (&lt;img src="https://cdn.discordapp.com/emojis/1.png" alt=":RedAlert:"&gt;) R E D\n\nREASON:\n\nThreat of Wildfires\n\nProximity to hostile nations\n\nTake note of channel topic for key',
    );
    assert.deepEqual(caParsed.reasons, ['Threat of Wildfires', 'Proximity to hostile nations']);
    assert.equal(caParsed.instructions, null);

    const westCanadaParsed = parseAlertReasonDetails(
      '&lt;@&amp;1251725197103337483&gt;\n**Condition Red**\nAlberta Sub Sector\nInformation: A fire has broken out at CFB Wainwright.\nInstructions: Follow instructions from local authorities.',
    );
    assert.equal(westCanadaParsed.subSector, 'Alberta Sub Sector');
    assert.deepEqual(westCanadaParsed.reasons, ['A fire has broken out at CFB Wainwright.']);
    assert.equal(westCanadaParsed.instructions, 'Follow instructions from local authorities.');

    // Step-down notice enriches with baseline reasons of the same color
    const pnwXml = `<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0"><channel>
        <item>
          <pubDate>Fri, 16 Sep 2022 01:53:41 +0000</pubDate>
          <description>**CURRENT PNW ALERT STATUS**\nR E D (&lt;:RedAlert:123&gt;) R E D\nREASON:\nThreat of Wildfire\nProximity to hostile nations</description>
        </item>
        <item>
          <pubDate>Fri, 07 Aug 2026 17:40:04 +0000</pubDate>
          <description>**ALERT STATUS STEP DOWN**\nAlert status has been downgraded to R E D.</description>
        </item>
      </channel></rss>`;
    const pnw = extractLatestAlertStatusFromXml(pnwXml);
    assert.equal(pnw.color, 'RED');
    assert.equal(pnw.summary, 'Alert status has been downgraded to RED.');
    assert.deepEqual(pnw.reasons, ['Threat of Wildfire', 'Proximity to hostile nations']);
  });

  it('wires periodic refresh, force refresh on toggle, popup click handlers, and shorter proxy TTL', () => {
    const deckSrc = readFileSync(resolve(process.cwd(), 'src/components/DeckGLMap.ts'), 'utf8');
    const mapSrc = readFileSync(resolve(process.cwd(), 'src/components/Map.ts'), 'utf8');
    const popupSrc = readFileSync(resolve(process.cwd(), 'src/components/MapPopup.ts'), 'utf8');
    const proxySrc = readFileSync(resolve(process.cwd(), 'api/rss-proxy.js'), 'utf8');

    assert.ok(deckSrc.includes('startAlertStatusRefreshLoop'), 'DeckGLMap should periodically refresh Alert Status while enabled');
    assert.ok(deckSrc.includes('stopAlertStatusRefreshLoop'), 'DeckGLMap should clean up Alert Status refresh timer');
    assert.ok(deckSrc.includes('alertStatusService.getVersion()'), 'GeoJsonLayer should key getFillColor trigger on status version');
    assert.ok(deckSrc.includes("if (layerId === 'alert-status-layer')"), 'DeckGLMap should open Alert Status popup on state click');
    assert.ok(deckSrc.includes("type: 'alertStatus'"), 'DeckGLMap should pass alertStatus popup type');
    assert.ok(mapSrc.includes("type: 'alertStatus'"), 'SVG Map should also open alertStatus popup on state click');
    assert.ok(popupSrc.includes('private renderAlertStatusPopup('), 'MapPopup should render Alert Status reason popups');
    assert.ok(proxySrc.includes('ALERT_FEED_CACHE_TTL_MS'), 'rss-proxy should use shorter cache TTL for C4 alert feeds');
  });
});
