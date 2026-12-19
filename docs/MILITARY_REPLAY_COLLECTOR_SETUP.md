# Server-Side Military Replay Collector Setup

This guide explains how to enable continuous server-side recording of military activity replay frames with automatic **7-day rolling retention**. Once configured, clients automatically hydrate historical frames on load even when no browser tab was open.

---

## Architecture

```mermaid
flowchart LR
    Cron["Scheduler / Vercel Cron<br/>(*/15 * * * *)"] -->|"Authorization: Bearer CRON_SECRET"| Collect["GET/POST /api/military-replay-collect"]
    Collect -->|"parallel fetch"| ADSB["adsb.fi & adsb.lol<br/>(/v2/mil)"]
    Collect -.->|"optional"| Vessels["REPLAY_VESSEL_SOURCE_URL"]
    Collect -->|"SETEX 604800s + ZADD"| Redis[("Upstash Redis<br/>(7-day TTL)")]
    Collect -->|"ZREMRANGEBYSCORE<br/>(< now - 7d)"| Redis
    Client["WorldMonitor Browser<br/>(loadMilitary)"] -->|"GET /api/military-replay?window=7d&limit=300"| Read["GET /api/military-replay"]
    Read -->|"ZRANGE + MGET (downsampled)"| Redis
    Client --> Store["MilitaryReplayStore<br/>(smooth playback + trails)"]
```

### Files Added
- `api/_military-replay-store.js` — Shared Upstash Redis client, 7-day retention constants, frame pruning, and downsampling helpers.
- `api/military-replay-collect.js` — Authenticated collector endpoint that fetches live contacts, stores compact frames with a 7-day TTL, and prunes expired/overflow index entries.
- `api/military-replay.js` — Public edge-cached read endpoint (`GET /api/military-replay?window=24h|48h|7d&limit=300`).
- `vercel.json` — Registers the `*/15 * * * *` cron job targeting `/api/military-replay-collect`.
- `src/app/data-loader.ts` — Calls `hydrateServerMilitaryReplay()` once during `loadMilitary()` to merge server-recorded frames into `MilitaryReplayStore`.

---

## Required Environment Variables

Add these environment variables in your Vercel project (or hosting provider):

| Variable | Required | Description |
| --- | --- | --- |
| `UPSTASH_REDIS_REST_URL` | Yes | REST URL for your Upstash Redis database (already used by `outbreaks`, `radiation`, etc.). |
| `UPSTASH_REDIS_REST_TOKEN` | Yes | REST write token for your Upstash Redis database. |
| `CRON_SECRET` | Yes | Random bearer secret protecting `/api/military-replay-collect`. Vercel automatically sends `Authorization: Bearer $CRON_SECRET` when invoking Vercel Crons. |
| `REPLAY_VESSEL_SOURCE_URL` | Optional | JSON endpoint returning naval vessel positions (`Array` or `{ vessels: [...] }`) if you also run a server-side AIS collector. |

Generate a strong `CRON_SECRET`:

```bash
openssl rand -hex 32
```

PowerShell equivalent:

```powershell
[Convert]::ToHexString((1..32 | ForEach-Object { Get-Random -Maximum 256 }))
```

---

## Step-by-Step Setup

### 1. Provision Upstash Redis
1. Go to [Upstash Console](https://console.upstash.com/) and create a Redis database (closest region to your Vercel deployment).
2. Copy the **REST URL** and **REST Token**.
3. Add `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` to **Vercel → Project Settings → Environment Variables**.

### 2. Configure `CRON_SECRET`
1. Generate a secret using one of the commands above.
2. Add `CRON_SECRET` to **Vercel → Project Settings → Environment Variables** (Production scope at minimum).

### 3. Deploy & Choose a Collection Cadence

`vercel.json` ships with a 15-minute cron schedule:

```json
"crons": [
  {
    "path": "/api/military-replay-collect",
    "schedule": "*/15 * * * *"
  }
]
```

> [!NOTE]
> **Vercel Plan Limits**
> - **Vercel Pro / Enterprise**: Supports `*/15 * * * *` (and up to every minute).
> - **Vercel Hobby**: Limits crons to **once per day**. If you are on Hobby, remove the `"crons"` block from `vercel.json` and trigger `/api/military-replay-collect` from an external scheduler (see Option B below) so deploys don't fail cron validation.

#### Option A: Vercel Cron (Pro+)
Just deploy. Vercel automatically calls `GET /api/military-replay-collect` every 15 minutes with `Authorization: Bearer <CRON_SECRET>`.

#### Option B: External Cron (5–15 min cadence on any plan)
Use GitHub Actions, Cloudflare Workers Cron Triggers, cron-job.org, or Upstash QStash to send a `POST` request every 5 or 15 minutes with header:

```text
Authorization: Bearer <CRON_SECRET>
```

Example GitHub Actions workflow (`.github/workflows/military-replay-collect.yml`):

```yaml
name: Military Replay Collector
on:
  schedule:
    - cron: '*/15 * * * *'
  workflow_dispatch:

jobs:
  collect:
    runs-on: ubuntu-latest
    steps:
      - name: Trigger replay frame collector
        run: |
          curl -sfS -X POST "https://YOUR_DOMAIN/api/military-replay-collect" \
            -H "Authorization: Bearer ${{ secrets.CRON_SECRET }}"
```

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

**bash:**
```bash
curl -sS -X POST "https://YOUR_DOMAIN/api/military-replay-collect" \
  -H "Authorization: Bearer $CRON_SECRET"
```

**PowerShell:**
```powershell
Invoke-RestMethod -Method Post `
  -Uri "https://YOUR_DOMAIN/api/military-replay-collect" `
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
curl -sS "https://YOUR_DOMAIN/api/military-replay?window=24h&limit=300"
```

If Upstash Redis is not configured yet, the endpoint safely returns `{ "frames": [], "meta": { "source": "unconfigured" } }` with HTTP `200`, and the browser continues recording locally without errors.
