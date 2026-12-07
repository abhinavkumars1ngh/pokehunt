# PokéHunt — Production System Design, Scalability & Event Readiness Report

**Audit Date:** 2026-12-06  
**Simulator Pinned Version:** `pokemon-showdown@0.11.11`  
**Measured Load Results:** [docs/production-load-results.json](./production-load-results.json)

---

## 1. Current Architecture Audit & Deployment Topology

### Actual Deployed Topology (Inspected)
- **Frontend & Edge:** Vercel (`pokehunt-anime-realm.vercel.app`, Next.js 16.4.6). `next.config.ts` uses `beforeFiles` rewrites to proxy `/api/:path*` to `MAC_BACKEND_ORIGIN`.
- **API & Auth Server:** Node.js Next.js production server running locally on organiser's Mac (`127.0.0.1:3300`) behind a Cloudflare Tunnel.
- **Battle Service:** Independent persistent Node.js WebSocket worker (`services/battle.ts`, `127.0.0.1:3301`) behind a second Cloudflare WSS Tunnel. `BattleStream` instances live in process-local memory of this single persistent worker.
- **Database:** Local PostgreSQL 16 (`max_connections = 100`, `shared_buffers = 128 MB`, `work_mem = 4 MB`).
- **GitHub Redeploy Impact:** Pushing to GitHub redeploys Vercel's frontend/rewrite layer. Because the API and Battle Worker run on the Mac (or an independent persistent container via `Dockerfile.battle`), a Vercel frontend redeploy does **not** terminate active WebSocket battles. However, restarting Cloudflare Quick Tunnels or the Mac launcher changes tunnel URLs and interrupts active connections.

### Updated Target Architecture Diagram

```mermaid
flowchart LR
  Clients["300–600 Campus Phones (Wi-Fi / 4G)"]
  Vercel["Vercel Edge & Next.js Frontend (Static CDN + Immutable Sprites/Arenas)"]
  TunnelAPI["Named Cloudflare Tunnel / HTTPS Ingress"]
  TunnelWS["Named Cloudflare Tunnel / WSS Ingress"]
  API["Next.js API Server (DB_POOL_LIMIT=20, CoalescingCache, Idempotency, Metrics)"]
  Worker["Persistent Battle Worker (services/battle.ts, DB_POOL_LIMIT=15, Fencing Tokens, InputLog Recovery)"]
  PG["PostgreSQL 16 (max_connections=100 / Pooled PgBouncer in Cloud)"]

  Clients -->|"HTML / Sprites (immutable cache)"| Vercel
  Clients -->|"HTTPS /api/* (Idempotency-Key, X-Request-Id)"| Vercel
  Vercel -->|"beforeFiles rewrite"| TunnelAPI --> API
  Clients -->|"WSS (JWT auth, lastEventId, jittered backoff)"| TunnelWS --> Worker
  API -->|"Bounded Prisma Pool (<=20)"| PG
  Worker -->|"Bounded Prisma Pool (<=15)"| PG
```

---

## 2. Confirmed Production Risks (Found & Remediated)

| Risk | Severity | Status | Remediation |
| --- | --- | --- | --- |
| Cloudflare Quick Tunnel 200 in-flight request cap & rotating URLs | Critical | Documented / Ops Action | Replace Quick Tunnels with Named Cloudflare Tunnels (or deploy `Dockerfile.battle` + managed PG) before event day |
| Unbounded Prisma connections (45+ connections in 300-user wave) | High | **Fixed** | Added `DB_POOL_LIMIT` (API=20, Worker=15) & `pool_timeout=10` in `src/lib/db.ts` |
| Worker crash/restart permanently cancelled all active battles | Critical | **Fixed** | Added `prngSeed`, `inputLog`, `fencingToken`, `BattleAction`, and automatic deterministic replay recovery + graceful detach on `SIGTERM` |
| No database-backed `Idempotency-Key` protection on mutations | High | **Fixed** | Added `IdempotencyRecord` table and `withIdempotency()` with payload SHA-256 conflict checks |
| Global `Event FOR SHARE` + `Encounter FOR UPDATE` serialized all QR scans | High | **Fixed** | Replaced with per-user row lock + atomic conditional `UPDATE "Encounter" SET claims = claims + 1 WHERE ...` |
| `RateBucket` DB write on every GET request | High | **Fixed** | Added fast bounded in-memory sliding-window `memoryRateLimit` for GETs with `Retry-After` headers; DB `rateLimit` reserved for sensitive mutations |
| No shared read caching for `public`, `pokedex`, `gyms`, `rules`, `leaderboard` | Medium | **Fixed** | Added `CoalescingCache` (singleflight anti-stampede + mutation invalidation) |
| Fixed 2s WebSocket reconnect causing thundering herd | Medium | **Fixed** | Replaced with jittered exponential backoff (1s→15s), `lastEventId` incremental replay, and HTTP polling fallback |
| Background tabs polling `/api/gyms` & `/api/gym-leader/dashboard` | Low | **Fixed** | Added `document.hidden` visibility guard |

---

## 3. Requirement Implementation Status Matrix

| Area | Status | Notes |
| --- | --- | --- |
| Next.js + Prisma + PostgreSQL + Showdown core | Implemented and verified | 58 passing automated tests + clean production build |
| Bounded PostgreSQL connection pooling (`DB_POOL_LIMIT`) | Implemented and verified | Measured 42–55 total connections (0 waiting) under 600 users + 300 battles |
| Schema integrity, partial unique indexes & CHECK constraints | Implemented and verified | Migration `202612060002_production_hardening` applied to main & test DBs |
| Scoped DB-backed idempotency (`Idempotency-Key`) | Implemented and verified | 30/30 idempotent replays confirmed in load test + 409 conflict unit test |
| Concurrency control (row locks, `expectedVersion`, retries) | Implemented and verified | Bounded exponential backoff + jitter on `P2034`/`40001`/`40P01` |
| Durable battle checkpointing & crash-restart recovery | Implemented and verified | Live `SIGTERM` restart recovered active battle in 740 ms with exact state |
| Per-battle sequential action queue & fencing tokens | Implemented and verified | Unrelated battles run concurrently; `(battleId, slot, rqid)` unique |
| Real-time WebSocket sync, heartbeats & slow-client cap | Implemented and verified | 25s ping/pong, 256 KB buffer cap, `lastEventId` incremental replay |
| Caching hierarchy (immutable assets + bounded Dex + CoalescingCache) | Implemented and verified | Static assets cached 1y; `learnsetCache` capped at 500; singleflight verified |
| QR burst handling without global lock | Implemented and verified | 300 captures in 1,520 ms (p95 380 ms), 0 errors, exact 300 DB rows |
| Gym leader single-active-battle enforcement | Implemented and verified | Enforced by PostgreSQL partial unique index `Battle_one_active_per_leader_idx` |
| Rate limiting with `Retry-After` & user-scoped keys | Implemented and verified | Campus NAT safe (scoped by authenticated `user.id`, not shared IP) |
| Observability (`/api/admin/metrics`, `/health`, `/ready`) | Implemented and verified | Tracks p50/p95/p99 latency, event-loop lag, RSS, DB pool, cache hit rate |
| Local load tests (300/600 users, 150/300 battles, QR burst, restart) | Implemented and verified | Recorded in `docs/production-load-results.json` |
| Cloud staging soak test (2h) & 1,000-user external stress test | Implemented but unverified | Requires external staging cluster / named tunnel (script ready: `scripts/production-load.ts`) |
| Multi-replica horizontal battle routing (Redis/sticky routing) | Partially implemented | Fencing tokens & DB ownership implemented; single persistent worker verified up to 300 simultaneous battles (600 sockets), exceeding campus gym leader concurrency |

---

## 4. Connection Budget Calculation

With PostgreSQL `max_connections = 100`:
- **Next.js API server (1 persistent Mac/Node instance):** `DB_POOL_LIMIT = 20`
- **Battle Worker (1 persistent replica):** `DB_POOL_LIMIT = 15`
- **Migrations / Admin / Monitoring / Reserved Superuser:** `15`
- **Headroom:** `50` connections unused (or supports scaling API to 2–3 instances if moved to PgBouncer/Neon transaction pooling).

---

## 5. Actual Measured Load-Test Results (Local Production Build + Isolated PG 16)

All numbers below are **real measured values** from `npx tsx --env-file=.env.test scripts/production-load.ts` (`docs/production-load-results.json`). They verify local application, simulator, and database capacity; cloud/network latency through campus Wi-Fi and named tunnels must still be validated before event start.

| Scenario | Workload | Result | Measured Latency | Target | DB Pool / Worker |
| --- | --- | --- | --- | --- | --- |
| **C — QR Scan Burst** | 300 logical captures + 30 idempotent replays | **300/300 HTTP 200**, 300 DB rows, 30/30 replays | Wall **1,520 ms**, p50 **154 ms**, p95 **380 ms** | p95 < 800 ms | 0 errors |
| **A — Mixed API (300 users)** | 300 authenticated sessions | **300/300 HTTP 200** | Cached p95 **25.3 ms**, Auth p95 **26.9 ms** | < 150 / 400 ms | 42 total, 0 waiting |
| **B — Mixed API (600 users)** | 600 authenticated sessions | **600/600 HTTP 200** | Cached p95 **19.6 ms**, Auth p95 **20.5 ms** | < 150 / 400 ms | 42 total, 0 waiting |
| **D — 150 Simultaneous Battles** | 150 battles / 300 live WS | **150/150 completed**, 0 errors | Action ack p95 **80.2 ms**, wall **899 ms** | p95 < 250 ms | EL lag p95 **21.1 ms**, RSS **425.6 MB** |
| **D — 300 Simultaneous Battles** | 300 battles / 600 live WS | **300/300 completed**, 0 errors | Action ack p95 **121.4 ms**, wall **1,657 ms** | p95 < 250 ms | EL lag p95 **21.6 ms**, RSS **517.5 MB**, DB 55/0 waiting |
| **G — Live Worker Restart** | `SIGTERM` mid-battle + restart | **Recovered & finished** (`fencingToken` 1→2) | Restart + ready **740 ms** | < 3,000 ms | Zero lost actions or duplicate rewards |

### Remaining Bottlenecks & Safe Operating Limit
1. **Transport layer (Cloudflare Quick Tunnels):** Quick Tunnels cap at 200 in-flight requests. Replace with **Named Cloudflare Tunnels** (free) or host `Dockerfile.battle` on Railway/Render/Fly.io (Mumbai/Singapore region) for 600+ concurrent users.
2. **Memory under extreme battle saturation:** 300 simultaneous active battles consumed **517.5 MB RSS** on the single battle worker. A 1 GB RAM container safely handles ~400–500 simultaneous battles; in a real campus event with 8–20 Gym Leaders (1 active battle per leader), peak simultaneous gym battles is **8–20** (well under 10% of measured capacity).

---

## 6. Infrastructure Cost Estimate (Campus Event — 1–2 Days)

| Configuration | Monthly / Event Cost | Capacity | Notes |
| --- | --- | --- | --- |
| **Minimum-Cost (Current Recommended):** Vercel Hobby + Organiser Mac (PostgreSQL 16 + API + Battle Worker) + **Named Cloudflare Tunnels** | **\$0 / event** | 300–600 users (subject to campus uplink bandwidth) | Zero cloud DB/host cost; requires reliable power + wired Ethernet on Mac |
| **Higher-Capacity Cloud Option:** Vercel Pro (\$20/mo) + Neon Launch PG (\$19/mo, Singapore/Mumbai pooled) + 1× 1 GB Persistent Battle Worker on Fly.io/Railway (~\$7–10/mo) | **~\$46–49 / month** (or ~\$10–15 prorated for event week) | 600–1,000 users | Eliminates Mac single-point-of-failure; zero-downtime independent deploys |
| **Idle Outside Event:** Vercel Hobby + paused/local DB | **\$0 / month** | — | Keep production DB backed up via `pg_dump` |

---

## 7. Deployment, Migration & Rollback Procedures

### Controlled Migration & Deployment
1. Take a PostgreSQL backup before migrating:
   ```sh
   pg_dump "$DATABASE_URL" > "backup-$(date +%Y%m%d-%H%M%S).sql"
   ```
2. Apply migrations explicitly (never rely on runtime auto-migration):
   ```sh
   DATABASE_URL="${DIRECT_URL:-$DATABASE_URL}" npm run db:migrate
   ```
3. Build and verify:
   ```sh
   npm run typecheck && npm test && npm run build
   ```
4. Deploy frontend via GitHub push to `main` (Vercel) and restart persistent battle worker (`Dockerfile.battle` or `npm run battle`). Freeze code deployments during the live event window.

### Rollback
- **Application rollback:** Redeploy previous Git commit in Vercel dashboard (1-click instant rollback) and restart the previous battle worker image.
- **Database rollback:** All migrations in `202612060001_custom_movesets` and `202612060002_production_hardening` are additive/backward-compatible; if full restoration is needed, restore from the pre-event `pg_dump` snapshot.

---

## 8. Event-Day Operational Runbook

1. **T-60 min:** Verify `GET /api/health`, `GET /ready` (battle worker), and `GET /api/admin/metrics` (confirm DB `waiting: 0`, `eventLoopLagMs.p95 < 50`, `rssMb < 400`).
2. **During Event — Warning Thresholds:**
   - API p95 > 400 ms or DB pool `waiting > 5` → Pause non-essential admin bulk exports; verify tunnel uplink.
   - Battle worker RSS > 800 MB or event-loop lag p95 > 100 ms → Check for stuck battles; worker can be restarted cleanly with `SIGTERM` and will auto-recover all active battles in < 1 second.
   - HTTP 5xx > 0.5% → Check structured JSON logs by `requestId` (`api.error` / `battle.boot.failed`).
3. **Emergency Brake:** Toggle `Emergency pause new captures and battles` in `/admin` → `event` tab. Existing battles finish cleanly; no new captures or challenges are accepted until unpaused.

---

## 3-Hour Endurance Certification Summary (2026-12-08 — Release Freeze)

All three mandatory sustained endurance runs completed cleanly against the isolated staging database on the production Mac host (see `docs/FINAL_CERTIFICATION_REPORT.md` for full breakdown):

- **Combined 3.0-hour endurance volume:** `1,741,877` HTTP requests + `87,093` duplicate idempotent retries = **`1,828,970` total HTTP responses** (`0` HTTP 5xx, `48` safe-retry HTTP 429 = `0.0026%`), **`3,729` completed battles**, **`19,971` resolved turns**, **`32,602` accepted actions**, **0 HP divergences**, **0 WebSocket errors**, **0 duplicate logical captures**, **0 duplicate badges**.
- **600 Users / 60 Battles (30 min):** `251.3 req/s`, API `p95 = 28.8 ms`, Battle Ack `p95 = 5.6 ms`, PG peak `57 / 100`, Worker RSS `336.4 → peak 376.4 → end 356.8 MB` (bounded), EL lag `p95 = 22.94 ms`.
- **300 Users / 30 Battles (2 Hours):** `144.1 req/s`, API `p95 = 25.3 ms`, Battle Ack `p95 = 6.2 ms`, PG peak `55 / 100`, Worker RSS `102.3 → peak 339.2 → end 319.2 MB` (zero leak across 2,145 completed battles), EL lag `p95 = 22.10 ms`.
- **Status:** Local backend capacity **CERTIFIED**; public event availability **CONDITIONALLY READY** pending Named Cloudflare Tunnel setup, live Admin gym/leader setup, and off-machine AES-256-GCM backup destination. **Codebase frozen** (critical bug fixes only).
