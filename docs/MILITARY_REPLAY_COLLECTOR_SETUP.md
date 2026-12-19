# Server-Side Military Replay Collector Setup (Standalone Server)

This guide explains how to enable continuous server-side recording of military activity replay frames with automatic **7-day rolling retention** on the standalone production server ([`server/standalone.mjs`](file:///c:/Users/lepko/Documents/GitHub/worldmonitor/server/standalone.mjs)) — **no Vercel required**.

[`server/standalone.mjs`](file:///c:/Users/lepko/Documents/GitHub/worldmonitor/server/standalone.mjs) automatically mounts the API handlers in `api/` alongside your built static site (`dist/`), so both `/api/military-replay-collect` and `/api/military-replay` are served directly from your Node process.

---

## Architecture

```mermaid
flowchart LR
    Cron["Linux Cron / systemd timer<br/>(every 5–15 min)"] -->|"POST with Authorization: Bearer CRON_SECRET"| Server["server/standalone.mjs<br/>(/api/military-replay-collect)"]
    Server -->|"parallel fetch"| ADSB["adsb.fi & adsb.lol<br/>(/v2/mil)"]
    Server -.->|"optional"| Vessels["REPLAY_VESSEL_SOURCE_URL"]
    Server -->|"SETEX 604800s + ZADD"| Redis[("Upstash Redis<br/>(7-day TTL)")]
    Server -->|"ZREMRANGEBYSCORE<br/>(< now - 7d)"| Redis
    Client["WorldMonitor Browser<br/>(loadMilitary)"] -->|"GET /api/military-replay?window=7d&limit=300"| Read["server/standalone.mjs<br/>(/api/military-replay)"]
    Read -->|"ZRANGE + MGET (downsampled)"| Redis
    Client --> Store["MilitaryReplayStore<br/>(smooth playback + trails)"]
```

### Files Involved
- `api/_military-replay-store.js` — Shared Upstash Redis client, 7-day retention constants, frame pruning, and downsampling helpers.
- `api/military-replay-collect.js` — Authenticated collector endpoint (`POST` or `GET`) that fetches live military contacts, writes compact frames with a 7-day TTL, and prunes expired/overflow index entries.
- `api/military-replay.js` — Public read endpoint (`GET /api/military-replay?window=24h|48h|7d&limit=300`).
- `server/standalone.mjs` — Standalone production server that serves `dist/` and mounts `api/*.js` automatically.
- `src/app/data-loader.ts` — Calls `hydrateServerMilitaryReplay()` once during `loadMilitary()` to merge server-recorded frames into `MilitaryReplayStore`.

---

## Step 1: Configure Environment Variables

Add these variables to the `.env` file loaded by `server/standalone.mjs` (it checks `.env` in cwd, project root, `/etc/worldmonitor/worldmonitor.env`, `/var/www/worldmonitor/.env`, `/opt/worldmonitor/.env`, and `/opt/dashboard/C4Dashboard/.env`):

| Variable | Required | Description |
| --- | --- | --- |
| `UPSTASH_REDIS_REST_URL` | Yes | Upstash Redis REST URL (same variable already used by `api/outbreaks.js` and `api/radiation.js`). |
| `UPSTASH_REDIS_REST_TOKEN` | Yes | Upstash Redis REST write token. |
| `CRON_SECRET` | Yes | Random bearer secret protecting `/api/military-replay-collect`. |
| `REPLAY_VESSEL_SOURCE_URL` | Optional | HTTP JSON endpoint returning naval vessel positions (`Array` or `{ vessels: [...] }`) if you also run a server-side AIS collector. |

Generate a strong `CRON_SECRET`:

```bash
openssl rand -hex 32
```

Example `.env` block:

```env
UPSTASH_REDIS_REST_URL=https://YOUR-DB.upstash.io
UPSTASH_REDIS_REST_TOKEN=YOUR_UPSTASH_REST_TOKEN
CRON_SECRET=your-64-char-hex-secret
# Optional:
# REPLAY_VESSEL_SOURCE_URL=http://127.0.0.1:3004/vessels
```

Rebuild/restart your standalone server after editing `.env` so the new environment variables are loaded:

```bash
sudo systemctl restart worldmonitor
# or if running with Docker Compose:
docker compose up -d --build
```

---

## Step 2: Schedule Periodic Collection (No Vercel Needed)

Since you control the server, trigger `http://127.0.0.1:3000/api/military-replay-collect` locally over loopback every **5 or 15 minutes** (adjust the port if `PORT` differs from `3000`).

### Option A: `systemd` Timer (Recommended on Linux VPS)

Create `/etc/systemd/system/worldmonitor-replay-collect.service`:

```ini
[Unit]
Description=Collect WorldMonitor military replay frame
After=network-online.target worldmonitor.service

[Service]
Type=oneshot
EnvironmentFile=/etc/worldmonitor/worldmonitor.env
ExecStart=/usr/bin/curl -sfS -X POST "http://127.0.0.1:3000/api/military-replay-collect" -H "Authorization: Bearer ${CRON_SECRET}"
```

Create `/etc/systemd/system/worldmonitor-replay-collect.timer`:

```ini
[Unit]
Description=Run WorldMonitor military replay collector every 15 minutes

[Timer]
OnBootSec=1min
OnUnitActiveSec=15min
Persistent=true

[Install]
WantedBy=timers.target
```

Enable and start the timer:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now worldmonitor-replay-collect.timer
sudo systemctl list-timers worldmonitor-replay-collect.timer
```

> [!TIP]
> For smoother replay trails, change `OnUnitActiveSec=15min` to `OnUnitActiveSec=5min` (`REPLAY_MAX_FRAMES = 2100` already holds a full 7 days of 5-minute frames).

### Option B: Linux `crontab`

Run `crontab -e` and add (replace the `.env` path and port as needed):

```cron
*/15 * * * * . /etc/worldmonitor/worldmonitor.env && curl -sfS -X POST "http://127.0.0.1:3000/api/military-replay-collect" -H "Authorization: Bearer $CRON_SECRET" >/dev/null 2>&1
```

### Option C: External Scheduler (Optional)

If you prefer calling from outside the VPS (e.g. GitHub Actions, Uptime Kuma, cron-job.org), point a `POST` request at `https://YOUR_DOMAIN/api/military-replay-collect` with header:

```text
Authorization: Bearer <CRON_SECRET>
```

> [!NOTE]
> `vercel.json` is no longer used in a serverful deployment — you can safely ignore or remove its `"crons"` entry whenever you clean up legacy Vercel config.

---

## Retention & Pruning Details (7 Days)

Two independent mechanisms guarantee frames older than 7 days are discarded:

1. **Redis Key TTL (`SETEX`)**: Every frame payload (`wm:military-replay:frame:<timestamp>`) is written with a TTL of `604800` seconds (7 days) and expires automatically in Redis.
2. **Sorted-Set Index Pruning**: On every collector execution, `pruneExpiredReplayFrames()` runs:
   - `ZREMRANGEBYSCORE wm:military-replay:index:v1 -inf <now - 7d>` to purge expired timestamps.
   - `ZREMRANGEBYRANK wm:military-replay:index:v1 0 <excess - 1>` if indexed frames ever exceed `REPLAY_MAX_FRAMES` (`2100`, enough for 5-minute collection over 7 full days).

### Redis Key Schema
| Key | Type | TTL | Purpose |
| --- | --- | --- | --- |
| `wm:military-replay:index:v1` | Sorted Set | None (pruned on every collect) | Maps `score = timestampMs` → `member = frameKey` |
| `wm:military-replay:frame:<timestampMs>` | String (JSON) | `604800s` (7 days) | Compact frame `{ timestamp, flights, vessels }` |

### Approximate Storage Sizing
Each compact military flight record is ~250–300 bytes JSON. For ~150 active military aircraft:
- **1 frame**: ~40 KB
- **15-min cadence × 7 days (672 frames)**: ~27 MB
- **5-min cadence × 7 days (2,016 frames)**: ~80 MB

---

## Verification

### Test the Collector Manually

**bash (on the VPS):**
```bash
curl -sS -X POST "http://127.0.0.1:3000/api/military-replay-collect" \
  -H "Authorization: Bearer $CRON_SECRET"
```

**PowerShell:**
```powershell
Invoke-RestMethod -Method Post `
  -Uri "http://127.0.0.1:3000/api/military-replay-collect" `
  -Headers @{ Authorization = "Bearer $env:CRON_SECRET" }
```

Expected response:
```json
{
  "recorded": true,
  "timestamp": 1766100000000,
  "flights": 142,
  "vessels": 0,
  "retentionDays": 7,
  "expiredRemoved": 0,
  "overflowRemoved": 0,
  "totalFrames": 1
}
```

### Verify the Read Endpoint

```bash
curl -sS "http://127.0.0.1:3000/api/military-replay?window=24h&limit=300"
```

If Upstash Redis is not configured yet, the endpoint safely returns `{ "frames": [], "meta": { "source": "unconfigured" } }` with HTTP `200`, and the browser continues recording locally without errors.
