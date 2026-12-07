# PokéHunt — Final Production Certification Report

**Certification Status: `CONDITIONALLY READY`**
**Date:** 2026-12-07
**Host:** Apple Silicon Mac (`arm64`, 10-core CPU, 16 GB RAM, 75 GB free disk, macOS 27.2.1, Node `v25.9.0`, PostgreSQL 16 `max_connections = 100`, `cloudflared 2026.9.3`)

---

## 1. Root-Cause Bottlenecks Identified & Fixed (Post-`ee79b83`)

1. **Completed `BattleStream` Memory Leak (`services/battle.ts`):** Normal battle completion closed sockets and deleted the `rooms` map entry without calling `await room.stream.destroy()` or clearing `room.history`, leaking every completed `BattleStream` (~106 MB over 364 battles). Fixed by destroying the stream, clearing `room.history`, and tracking `cleanupTimer`.
2. **Redundant DB Queries & Uncached Hot Reads (`src/lib/auth.ts`, `src/app/api/[...path]/route.ts`):**
   - `GET /api/me` executed 4 sequential DB queries + uncached `event.findUnique`. Parallelized with `Promise.all` and `sharedCache("event:public", 5s)`.
   - `GET /api/collection`, `/api/learnsets/:species`, and `/api/captures/:id/moveset` now share `sharedCache("event:public", 5s)`, and `/api/learnsets/:species` responses are cached for 30 s (invalidated on admin rule changes).
   - `POST /api/captures/claim` and `GET /api/encounters/:token` switched from DB `RateBucket` upsert to `memoryRateLimit` (removing 1 DB write transaction per QR scan/capture).
   - `currentUser()` added a bounded 3 s in-memory TTL cache (bypassed on all `admin/*` routes).
3. **Database Connection Attribution (`src/lib/db.ts`):** Added `application_name` (`pokehunt-api` / `pokehunt-battle`) to Prisma URLs and filtered `getDbPoolHealth()` by `backend_type = 'client backend'` with `byApp` breakdown. The prior `76` reading included `5` PG background processes + `20` connections from the load generator's own Prisma client.
4. **Crash-Safe Idempotency & Backup Restore Guard (`src/lib/db.ts`, `scripts/backup-db.sh`):** Bounded jittered in-flight waiter polling (max 15 polls / 5 s), verified abandoned `102` lock expiry recovery, required `--confirm-production-restore` with automatic pre-restore safety snapshot before `--restore`, and added optional AES-256-CBC off-machine encryption (`POKEHUNT_BACKUP_PASSPHRASE`).

---

## 2. Before vs. After Performance Comparison (Isolated Mac Staging DB)

Raw evidence: `docs/certification-load-results.json`. Pool limits: `API=25`, `Battle=20`, `LoadGen=5`, `PG max_connections=100`.

| Metric | 300u/30b BEFORE (`ee79b83`) | 300u/30b AFTER (Realistic) | 300u/30b AFTER (Accelerated) | 600u/60b BEFORE (`ee79b83`) | 600u/60b AFTER (Accelerated) | Target |
| --- | --- | --- | --- | --- | --- | --- |
| **Tested Duration** | 35.1 s | 35.1 s | 35.0 s | 35.2 s | 35.0 s | 30m / 2h soak pending |
| **HTTP Throughput** | `91.9 req/s` | `150.9 req/s` | **`623.6 req/s` (6.8×)** | `85.7 req/s` | **`1,046.6 req/s` (12.2×)** | Scales cleanly |
| **API p95 Latency** | `695.6 ms` | **`21.3 ms`** | **`16.7 ms` (41×)** | `2,279.0 ms` | **`35.1 ms` (65×)** | `< 400 ms` ✅ |
| **QR Capture `POST /api/captures/claim` p95** | — | **`27.1 ms`** | — | — | **`38.9 ms`** | `< 800 ms` ✅ |
| **Battle Action Ack p95** | `319.7 ms` | **`5.0 ms`** | — | `1,160.5 ms` | **`14.5 ms` (80×)** | `< 250 ms` ✅ |
| **Worker EL Lag p95** | `32.9 ms` | **`21.76 ms`** | **`21.25 ms`** | `34.5 ms` | **`21.25 ms`** | `< 50 ms` ✅ |
| **Global PG Client Connections Peak** | `65 / 100` | **`48 / 100`** | **`57 / 100`** | `76 / 100` | **`57 / 100`** | `≤ 70–80 / 100` ✅ |
| **Battle Worker RSS** | `103.5 → 138.2 MB` | `312.5 → 234.0 MB` (GC reclaimed) | `234.0 → 562.8 MB` | `126.5 → 233.0 MB` (leaked) | **`562.8 → 556.9 MB`** (flat over 1,323 battles) | Bounded ✅ |
| **Battles Completed / Turns Resolved** | 366 / 1,162 | 30 active / 51 turns | — | 364 / 1,249 | **1,323 completed / 4,138 turns** | Continuous ✅ |
| **HTTP 5xx / HP Divergences / Dups** | `0 / 0 / 0` | **`0 / 0 / 0`** | **`0 / 0 / 0`** | `0 / 0 / 0` | **`0 / 0 / 0`** | Zero ✅ |

### Per-Endpoint Latency Profile (`accelerated-600u-60b`, 36,632 HTTP requests)
- `GET /api/public`: `p50=9.1 ms`, `p95=26.5 ms`, `p99=46.1 ms` (`582 B`)
- `GET /api/me`: `p50=12.1 ms`, `p95=32.2 ms`, `p99=48.0 ms` (`773 B`)
- `GET /api/collection`: `p50=12.2 ms`, `p95=31.5 ms`, `p99=47.8 ms` (`1,008 B`)
- `GET /api/leaderboard`: `p50=13.6 ms`, `p95=33.7 ms`, `p99=49.3 ms` (`6,944 B`)
- `GET /api/gyms`: `p50=11.1 ms`, `p95=35.6 ms`, `p99=71.1 ms` (`40,331 B`)
- `GET /api/learnsets/eelektross`: `p50=11.3 ms`, `p95=35.7 ms`, `p99=69.5 ms` (`35,243 B`)
- `GET /api/pokedex`: `p50=12.1 ms`, `p95=37.7 ms`, `p99=98.0 ms` (`69,868 B`)
- `POST /api/captures/claim`: `p50=15.5 ms`, `p95=38.9 ms`, `p99=68.9 ms` (`752 B`)

### Verified PostgreSQL Connection Budget (`pg_stat_activity` by `application_name`)
- `pokehunt-api`: **25** (`DB_POOL_LIMIT=25`)
- `pokehunt-battle`: **20** (`DB_POOL_LIMIT=20`)
- `pokehunt-loadgen`: **5** (test harness only; `0` in production)
- `unnamed` (existing local DB sessions): **7**
- **Peak Global Client Connections:** **57 / 100** (43 reserved for admin, monitoring, backups, and recovery).

---

## 3. Verified Reliability, Multi-Leader Gyms & Disaster Recovery Evidence

- **Multi-Leader Gyms & Readiness Overview (`20261207083500_multi_leader_gyms`, `src/lib/gym-teams.ts`, `src/components/admin.tsx`):**
  - Added `Gym.coLeaderId` and scoped `GymTeam` uniquely per `(gymId, leaderId, difficulty)` so **two independent leaders of the same gym** share one badge, maintain separate Easy/Medium/Hard teams from their own allocated collections, and run simultaneous independent battles without interference.
  - Added `GET /api/admin/gym-readiness` and an Admin **Event Gym Readiness** panel showing leader slots, owned collection sizes, Easy/Medium/Hard legality, and outstanding items.
  - Added immediate `invalidateUserCache(googleSub)` on admin role/disable updates and `sharedCache.invalidate("learnset-resp:")` on admin rule updates.
- **Hard `SIGKILL` Battle Recovery, Dual-Leader Battles & Idempotency (`tests/certification-reliability.test.ts`):**
  - 10 simultaneous identical idempotent requests execute `fn()` **exactly once**; `409` on payload mismatch; abandoned `102` lock expires and recovers cleanly.
  - Hard `SIGKILL` after `p1` move acceptance (before Turn 1 resolution) + second `SIGKILL` with deleted trailing `BattleEvent` rows during forced replacement → recovered before `/ready` returns `200`, exact HP parity across `p1` & `p2`, `HARD` difficulty preserved, 5× concurrent `finishBattle()` awards **exactly 1 badge & 1 points entry**.
  - Verified two independent leaders assigned to the same gym save isolated Easy/Medium/Hard teams and run simultaneous `ACTIVE` battles in the same gym without interference.
- **Authenticated AES-256-GCM Backup & Restore Verification (`scripts/backup-db.sh`):**
  - Off-machine copies use authenticated **AES-256-GCM** (`PBKDF2-SHA512`, 210,000 iterations, random 16B salt + 12B IV + 16B GCM auth tag, `chmod 600`).
  - Verified live: `138 KB` dump encrypted to `.gcm`, decrypted, integrity-checked, and restored into fresh temporary DB in **300 ms** (`authenticatedGcm: true`, all 12 core tables verified), then temp DB dropped cleanly.
  - Production `--restore` requires `--confirm-production-restore` and takes an automatic pre-restore safety snapshot first.
  - **Spare-Host Disaster Recovery:** On total Mac failure, provision PostgreSQL 16 + Node 22+ on a spare Mac/Linux host, clone repo, restore latest off-machine `.gcm` backup via `POKEHUNT_BACKUP_PASSPHRASE=... ./scripts/backup-db.sh --restore <file.gcm> --confirm-production-restore`, copy/authenticate the Named Cloudflare Tunnel credentials, and run `./scripts/pokehunt-ops.sh event-start`.
- **Endurance Harness Hardening (`scripts/cert-sustained-load.ts`):**
  - Isolated to `pokehunt_codex_test` (refuses production `DATABASE_URL`), runs on dedicated ports `3496`/`3497`, writes 60 s incremental checkpoints to `docs/certification-load-progress.json` (preserving measurements if interrupted), tracks CPU `loadavg` + RSS + PG connections, and automatically cleans up all created staging records.
- **Mac Supervision & Public Vercel Check:**
  - `run_backend.py` singleton lockfile verified (`exit 2` on duplicate start); `LaunchAgent` survives Terminal closure and auto-starts after GUI user login (pre-login reboot recovery requires a root `LaunchDaemon`).
  - Live Vercel check: `https://pokehunt-anime-realm.vercel.app/` → `HTTP 200` (`1.88 s`), `/api/health` → `HTTP 200` (`1.15 s`).

---

## 4. Live Event Configuration Audit (Requires Operator Input)

Inspection of the live database (`pokehunt_codex_20261202`) found:
- **Active Gyms (`deletedAt: null`):** **`0`** (6 historical gyms are soft-deleted; **8 regular gyms** need to be created/activated in Admin).
- **Gym Leader Accounts (`role = GYM_LEADER`):** **`2`** (`Ayush Shivam`, `Rohan Agarwal 25BAI1167`). Missing **14 additional regular gym leaders** (for 2 per gym across 8 gyms) + **12–14 leaders** for the 6–7 additional gym leader duos.
- **Admin Pokémon Allocations & Difficulty Teams:** `0` allocations, `0` Easy/Medium/Hard gym teams configured yet.

*(Per policy, no gym leader accounts or admin configurations were fabricated or overwritten.)*

---

## 5. Remaining Conditions to Reach `READY`

1. **Sustained Soak Runs (30m / 30m / 2h):** Only 35 s verification runs were executed interactively. Run the full mandatory soak suite against the isolated staging DB before event day:
   ```sh
   DB_POOL_LIMIT=5 PG_APP_NAME=pokehunt-loadgen npx tsx --env-file=.env.test scripts/cert-sustained-load.ts --mode realistic --users 300 --battles 30 --duration-sec 1800
   DB_POOL_LIMIT=5 PG_APP_NAME=pokehunt-loadgen npx tsx --env-file=.env.test scripts/cert-sustained-load.ts --mode realistic --users 600 --battles 60 --duration-sec 1800
   DB_POOL_LIMIT=5 PG_APP_NAME=pokehunt-loadgen npx tsx --env-file=.env.test scripts/cert-sustained-load.ts --mode realistic --users 300 --battles 30 --duration-sec 7200
   ```
2. **Named Cloudflare Tunnel & External Network Test:** `~/.cloudflared/cert.pem` is not yet configured. Run:
   ```sh
   cloudflared tunnel login
   cloudflared tunnel create pokehunt-event
   cloudflared tunnel route dns pokehunt-event api.yourdomain.com
   cloudflared tunnel route dns pokehunt-event battle.yourdomain.com
   # Configure ~/.cloudflared/config.yml forwarding api -> 127.0.0.1:3300 and battle -> 127.0.0.1:3301
   # Add CLOUDFLARE_TUNNEL_NAME, MAC_API_TUNNEL_URL, MAC_BATTLE_TUNNEL_URL to .env
   printf "https://api.yourdomain.com\n" | vercel env add MAC_BACKEND_ORIGIN production --force
   vercel --prod --yes
   ```
   Then verify HTTPS API + WSS battle play from external mobile data and campus Wi-Fi.
3. **Off-Machine Encrypted Backup Destination:** Mount an external/cloud-synced backup directory and set `POKEHUNT_OFFMACHINE_BACKUP_DIR` + `POKEHUNT_BACKUP_PASSPHRASE` in `.env`, running `./scripts/pokehunt-ops.sh backup` every 15 minutes during the event.
4. **Live Event Gym & Leader Setup:** Create the 8 regular gyms, assign all gym leaders, allocate Pokémon, and configure Easy/Medium/Hard teams in the Admin UI.

---

## 6. One-Command Event-Day Startup & Emergency Recovery

```sh
# Single Event-Day Startup Command (checks tools, PG, Named Tunnel, build, gym readiness, backup, starts launchd, verifies health)
./scripts/pokehunt-ops.sh event-start

# Emergency Recovery
./scripts/pokehunt-ops.sh restart        # Auto-recovers active battles via prngSeed + inputLog
./scripts/pokehunt-ops.sh logs           # Tail live logs
./scripts/pokehunt-ops.sh stop
./scripts/backup-db.sh --restore ~/.pokehunt/backups/<dump-or-gcm> --confirm-production-restore
./scripts/pokehunt-ops.sh start
```
