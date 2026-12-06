# PokéHunt — Final Production Certification Report

**Certification Status: `CONDITIONALLY READY`**
**Date:** 2026-12-07
**Host:** Apple Silicon Mac (`arm64`, 10-core CPU, 16 GB RAM, 75 GB free disk, macOS 27.2.1, Node `v25.9.0`, PostgreSQL 16 `max_connections = 100`, `cloudflared 2026.9.3`)

---

## 1. Benchmark Methodology Audit (Prior vs. New)

Inspection of `scripts/event-day-stress.ts` and `docs/event-day-stress-results.json` revealed:
- **Prior Scenario I (1,000 users):** Created 1,000 distinct authenticated sessions, but executed **1 single GET request per user** in batches of 80 across read-only endpoints (576 ms total burst). That was a one-time read burst, **not** sustained mixed read/write concurrency.
- **Prior Scenario E (60 battles):** Reconnected 120 WebSockets simultaneously (36 ms), but did **not** continuously resolve Pokémon Showdown turns, forced switches, or battle completions.

To close this gap, `scripts/cert-sustained-load.ts` was built and executed against an isolated staging database (`pokehunt_codex_test`) with bounded pools (`DB_POOL_LIMIT=25` for API, `DB_POOL_LIMIT=20` for battle worker).

---

## 2. Verified Sustained Capacity (Local Mac Staging DB)

Raw evidence: `docs/certification-load-results.json`.

| Metric | Event Tier (`300 users / 30 battles`) | Safety Margin (`600 users / 60 battles`) |
| --- | --- | --- |
| **Tested Duration** | **35.1 s** sustained | **35.2 s** sustained |
| **Distinct Authenticated Users** | 300 (real `next-auth` cookies) | 600 (real `next-auth` cookies) |
| **HTTP Requests (Reads / Writes / Idempotent Retries)** | 3,225 (2,581 / 644 / 161) — `91.9 req/s` | 3,015 (2,413 / 602 / 151) — `85.7 req/s` |
| **HTTP 5xx / 429 Errors** | **0 / 0** | **0 / 0** |
| **HTTP Latency (p50 / p95 / p99)** | `168.9 ms` / `695.6 ms` / `1664.0 ms` | `285.2 ms` / `2279.0 ms` / `3068.2 ms` |
| **Simultaneous Real Showdown Battles** | 30 concurrent (**370 started, 366 completed**) | 60 concurrent (**412 started, 364 completed**) |
| **Turns Resolved / Actions Accepted** | **1,162 turns** / **2,088 actions** | **1,249 turns** / **2,210 actions** |
| **Action Ack Latency (p50 / p95 / p99)** | `66.6 ms` / `319.7 ms` / `570.6 ms` | `121.1 ms` / `1160.5 ms` / `1428.9 ms` |
| **HP Divergences / WS Errors** | **0 / 0** | **0 / 0** |
| **Duplicate Captures / Duplicate Badges** | **0 / 0** | **0 / 0** |
| **Global PG Connections Peak** | **65 / 100** (App DB: 53, max waiting: 3) | **76 / 100** (App DB: 64, max waiting: 2) |
| **Battle Worker RSS / Max EL Lag p95** | `103.5 → 138.2 MB` / `32.9 ms` | `126.5 → 233.0 MB` / `34.5 ms` |

**Unverified duration boundary:** Multi-hour soak stability (30-minute and 2-hour runs) has **not** been executed yet. Run before the event:
```sh
npx tsx --env-file=.env.test scripts/cert-sustained-load.ts --users 300 --battles 30 --duration-sec 1800
npx tsx --env-file=.env.test scripts/cert-sustained-load.ts --users 300 --battles 30 --duration-sec 7200
```

---

## 3. Hardening Fixes & Reliability Verification

1. **Race-Free Claim-First Idempotency (`src/lib/db.ts`):**
   - Replaced read-then-write `withIdempotency` with atomic `statusCode: 102` reservation via `@@unique([userId, operation, key])`, recursive canonical JSON key hashing, in-flight waiter polling, `409 Conflict` on payload mismatch, and automatic lock release on error.
   - Wrapped `POST /api/admin/allocations` alongside captures, movesets, teams, challenges, difficulty teams, and challenge acceptance.
   - **Verified (`tests/certification-reliability.test.ts`):** 10 simultaneous identical requests execute `fn()` **exactly once** (1 fresh, 9 replayed); payload mismatch rejected with `409`; reordered JSON keys replay cleanly; failed call releases lock for retry.
2. **Real `SIGKILL` Battle Crash Recovery (`services/battle.ts`):**
   - Added `replaySeq` reconciliation during deterministic `prngSeed + inputLog` recovery so any `BattleEvent` lost between `inputLog` commit and `battleEvent.create` is reconstructed without duplicating already-committed events.
   - Removed the `take: 50` cap in `recoverOrphanedBattles()` so all active battles recover before `/ready` returns `200`.
   - Reduced idle `rateBucket`/`idempotencyRecord` cleanup cadence from 2 s to 60 s.
   - **Verified (`tests/certification-reliability.test.ts`):** Multi-worker `SIGKILL` after `p1` move acceptance (before Turn 1 resolution), `SIGKILL` + deleted trailing `BattleEvent` rows during forced replacement, exact HP parity (`activeHp.p1 === activeHp.p2`), `HARD` difficulty preserved, stale `rqid` rejected, duplicate `rqid` idempotently acked, and 5× concurrent `finishBattle()` produces **exactly 1 badge and 1 points entry**.
3. **Database Connection Budget (`src/lib/db.ts`):**
   - `getDbPoolHealth()` now queries instance-wide `pg_stat_activity` + `current_setting('max_connections')` (100).
   - Pool limits (`API=25`, `Battle=20`, leaving `55` connections for admin/monitoring/backups/superuser) stayed at **65/100** (300u/30b) and **76/100** (600u/60b).
4. **Backup & Real Restoration Verification (`scripts/backup-db.sh`):**
   - Enforced `chmod 700` on backup directory and `chmod 600` on `.dump` files, plus optional off-machine copy via `POKEHUNT_OFFMACHINE_BACKUP_DIR`.
   - Added `--verify` which creates a fresh temporary DB (`pokehunt_restore_verify_*`), runs `pg_restore`, counts all 12 core tables, drops the temp DB, and writes `~/.pokehunt/last-recovery-test.json`.
   - **Verified live:** Restored `138 KB` dump in **203 ms** (`users: 25, species: 1417, eventPokemon: 150, captures: 18, gyms: 6, battles: 6, battleEvents: 276, battleActions: 17, badges: 4`).
   - **RTO / RPO:** Measured restore RTO `< 5 s` (203 ms DB restore + ~3 s service restart); RPO depends on backup cron cadence (recommend every 15 minutes during the event → RPO ≤ 15 min).
5. **Full Infrastructure `LiveMetrics` (`src/app/api/[...path]/route.ts`, `src/components/admin.tsx`):**
   - Cached for 3 s via `sharedCache` (prevents monitoring DB load).
   - Reports BOTH API process and Battle Worker (`/health` + `/ready`), global PostgreSQL `instanceTotal / maxConnections`, tunnel runtime info, last backup + last recovery test timestamps, 5xx error rates, and automated warning alerts.
6. **Mac Supervision & Named Tunnel Support (`run_backend.py`, `scripts/pokehunt-ops.sh`):**
   - Added `fcntl.flock` singleton lockfile (`~/.pokehunt/supervisor.lock`) — **verified** duplicate launch exits with code `2`.
   - Added periodic `pg_isready` monitoring and 3-process independent supervision (`nextjs-api`, `battle-worker`, `cloudflared-named-tunnel`) for Named Cloudflare Tunnels.
   - Fixed `pokehunt-ops.sh start` to `launchctl bootstrap` cleanly after `stop`.
   - **Important macOS note:** A `LaunchAgent` (`~/Library/LaunchAgents/com.pokehunt.backend.plist`) starts after GUI user login and survives Terminal closure; unattended reboot recovery before login requires a root `LaunchDaemon` in `/Library/LaunchDaemons` (not installed here).

---

## 4. Public Connectivity & Named Cloudflare Tunnel Status

- **Vercel Live Check:** `https://pokehunt-anime-realm.vercel.app/` returned `HTTP 200` (`1.88 s`), `/api/health` returned `HTTP 200` (`1.15 s`).
- **Named Cloudflare Tunnel Status:** **NOT YET AUTHENTICATED ON THIS MAC** (`~/.cloudflared/cert.pem` is absent). Code support is complete in `run_backend.py --tunnel-name`, but you must run these one-time Cloudflare setup steps with your domain before event day:

```sh
# 1. Authenticate cloudflared with your Cloudflare account & domain
cloudflared tunnel login

# 2. Create a Named Tunnel
cloudflared tunnel create pokehunt-event

# 3. Route stable public DNS hostnames to the tunnel
cloudflared tunnel route dns pokehunt-event api.yourdomain.com
cloudflared tunnel route dns pokehunt-event battle.yourdomain.com

# 4. Create ~/.cloudflared/config.yml (never commit credentials!)
# tunnel: <TUNNEL_UUID>
# credentials-file: /Users/<you>/.cloudflared/<TUNNEL_UUID>.json
# ingress:
#   - hostname: api.yourdomain.com
#     service: http://127.0.0.1:3300
#   - hostname: battle.yourdomain.com
#     service: http://127.0.0.1:3301
#   - service: http_status:404

# 5. Add stable URLs to .env:
# CLOUDFLARE_TUNNEL_NAME=pokehunt-event
# MAC_API_TUNNEL_URL=https://api.yourdomain.com
# MAC_BATTLE_TUNNEL_URL=https://battle.yourdomain.com

# 6. Point Vercel once (never needs redeploy on Mac restarts):
printf "https://api.yourdomain.com\n" | vercel env add MAC_BACKEND_ORIGIN production --force
vercel --prod --yes
```

---

## 5. Remaining Single Points of Failure & Conditions for `READY`

1. **Named Cloudflare Tunnel & External Network Verification:** Complete Section 4 above, then test HTTPS API + WSS battle play from external mobile data and campus Wi-Fi.
2. **Sustained Soak Test:** Run the 30-minute and 2-hour `cert-sustained-load.ts` soak tests to confirm zero long-term memory/thermal drift.
3. **Single Mac Host SPOF:** Both PostgreSQL and the backend run on one Mac. Keep on AC power + wired Ethernet, set `POKEHUNT_OFFMACHINE_BACKUP_DIR` to an external/cloud-synced encrypted drive, and schedule backups every 15 minutes during the event.

---

## 6. Event-Day Startup & Emergency Recovery Commands

### Startup (Named Tunnel Production Mode)
```sh
./scripts/pokehunt-ops.sh preflight
./scripts/pokehunt-ops.sh backup
./scripts/pokehunt-ops.sh verify-backup
./scripts/pokehunt-ops.sh install-service --tunnel-name pokehunt-event
./scripts/pokehunt-ops.sh health
```

### Emergency Recovery
```sh
# Restart backend cleanly (active battles auto-recover via prngSeed + inputLog)
./scripts/pokehunt-ops.sh restart

# Tail live logs
./scripts/pokehunt-ops.sh logs

# Restore latest verified backup (only if DB is corrupted)
./scripts/pokehunt-ops.sh stop
./scripts/pokehunt-ops.sh restore ~/.pokehunt/backups/<latest>.dump
./scripts/pokehunt-ops.sh start
```
