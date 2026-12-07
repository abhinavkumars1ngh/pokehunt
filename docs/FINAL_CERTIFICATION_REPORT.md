# PokéHunt — Final Endurance Certification & Release Freeze Report

**Local Backend Capacity Status:** **`CERTIFIED` (3 Hours Continuous Endurance Verified)**
**Public Event Availability Status:** **`CONDITIONALLY READY`** *(pending Named Cloudflare Tunnel setup, live gym/leader setup in Admin, and off-machine backup destination)*
**Release Freeze:** Active as of 2026-12-08. Only critical bug fixes may be introduced prior to the campus event.
**Certified Host:** Apple Silicon Mac (`arm64`, 10-core CPU, 16 GB RAM, 75 GB free disk, macOS 27.2.1, Node `v25.9.0`, PostgreSQL 16 `max_connections = 100`, `cloudflared 2026.9.3`)

---

## 1. Three-Hour Endurance Certification Results (Local Mac Staging DB)

All three mandatory sustained endurance runs completed cleanly against the isolated staging database (`pokehunt_codex_test`) with bounded pools (`DB_POOL_LIMIT=25` API, `20` Battle Worker, `5` LoadGen; `PG max_connections=100`).

### Combined Totals Across All 3 Endurance Runs (3.0 Hours)
- **HTTP Requests (excluding retries):** `1,741,877`
- **Duplicate Idempotent Retries:** `87,093`
- **Total HTTP Responses:** `1,828,970` (`1,828,922` HTTP 200 + `48` HTTP 429 = `0.0026%`, **0 HTTP 5xx**)
- **Battles:** `3,847` started, **`3,729` completed**, `118` active in-flight at cutoff (`29` / `59` / `30` — matching the `30` / `60` / `30` concurrent battle slots)
- **Turns Resolved / Actions Accepted:** **`19,971` turns** / **`32,602` actions**
- **Correctness & Integrity:** **0 HP divergences**, **0 WebSocket errors**, **0 duplicate logical captures**, **0 duplicate badges**
- **Peak Global PostgreSQL Client Connections:** **`57 / 100`** (43 reserved for admin, monitoring, backups, and recovery)

### Per-Run Endurance Breakdown

| Metric | 300 Users / 30 Battles (30 min) | 600 Users / 60 Battles (30 min) | 300 Users / 30 Battles (2 Hours) | Target |
| --- | --- | --- | --- | --- |
| **Wall Duration** | `1,800.1 s` (361 samples) | `1,800.1 s` (361 samples) | `7,200.1 s` (1,441 samples) | 30m / 30m / 2h ✅ |
| **HTTP Requests (+ dup retries)** | `251,744` (+`12,587`) | `452,366` (+`22,618`) | `1,037,767` (+`51,888`) | — |
| **Throughput** | `139.9 req/s` | `251.3 req/s` | `144.1 req/s` | Scales cleanly ✅ |
| **HTTP Status (200 / 429 / 5xx)** | `264,326` / `5` / **`0`** | `474,980` / `4` / **`0`** | `1,089,616` / `39` / **`0`** | `< 0.5%` 5xx ✅ |
| **API Latency (p50 / p95 / p99)** | `23.5` / **`35.1`** / `46.6 ms` | `19.7` / **`28.8`** / `40.6 ms` | `18.2` / **`25.3`** / `36.5 ms` | `p95 < 400 ms` ✅ |
| **QR Capture `POST /api/captures/claim` p95** | **`39.4 ms`** (`50,348` reqs) | **`31.1 ms`** (`90,472` reqs) | **`27.8 ms`** (`207,552` reqs) | `p95 < 800 ms` ✅ |
| **Battles Started / Completed / In-Flight** | `556` / `527` / `29` | `1,116` / `1,057` / `59` | `2,175` / `2,145` / `30` | Continuous ✅ |
| **Turns Resolved / Actions Accepted** | `2,837` / `4,628` | `5,689` / `9,286` | `11,445` / `18,688` | — |
| **Battle Action Ack (p50 / p95 / p99)** | `4.4` / **`7.8`** / `13.4 ms` | `2.8` / **`5.6`** / `9.5 ms` | `3.5` / **`6.2`** / `8.1 ms` | `p95 < 250 ms` ✅ |
| **HP Divergences / WS Errors** | **`0` / `0`** | **`0` / `0`** | **`0` / `0`** | Zero ✅ |
| **Duplicate Captures / Badges** | **`0` / `0`** | **`0` / `0`** | **`0` / `0`** | Zero ✅ |
| **PG Client Connections Peak (Waiting)** | **`55 / 100`** (max wait `2`) | **`57 / 100`** (max wait `3`) | **`55 / 100`** (max wait `3`) | `≤ 70–80` ✅ |
| **Battle Worker RSS (Start → Peak → End)** | `83.8 → 238.3 → 238.3 MB` | `336.4 → 376.4 → 356.8 MB` | `102.3 → 339.2 → 319.2 MB` | Bounded (no leak) ✅ |
| **Worker Max Event-Loop Lag p95** | **`21.23 ms`** | **`22.94 ms`** | **`22.10 ms`** | `< 50 ms` ✅ |
| **Host Max CPU 1m Load** | `16.06` (startup burst + loadgen) | `4.56` | `7.55` | Thermally stable ✅ |

### Long-Term Degradation & Resource-Leak Analysis
- **Memory:** Over 2 full hours and **2,145 completed battles**, Battle Worker RSS peaked at `339.2 MB` and **reclaimed 20.0 MB down to `319.2 MB`** (`600u-30m` likewise reclaimed `19.6 MB` from `376.4 → 356.8 MB`). Zero memory leak.
- **Latency & Event-Loop Stability:** API p95 actually *improved* from `35.1 ms` (30m) to `25.3 ms` (2h) as V8 JIT warmed; event-loop lag p95 never exceeded `22.94 ms` across 2,163 total 5-second samples.
- **Rate-Limited Retry Safety (`48` total 429s = `0.0026%`):** `memoryRateLimit` executes **before** `withIdempotency` and before any DB write, returning `Retry-After` without reserving an idempotency lock or mutating state. Retrying with the same `Idempotency-Key` after `Retry-After` succeeds cleanly.
- **Boundary Cleanup:** Staging DB leftovers from pre-cleanup runs were purged cleanly (`certUsers: 0, certGyms: 0`). The `118` unfinished battles (`29 + 59 + 30`) were exact active slots in-flight when each run's wall timer expired.

---

## 2. Security, Runtime & HTTP Audit

- **`npm audit --omit=dev` Review:** `0` critical, `0` high, `0` low, `8` moderate advisories (`sqlite3`, `node-gyp`, `make-fetch-happen`, `cacache`, `glob`, `rimraf`, `@npmcli/move-file`). All 8 are transitive build/optional dependencies of `pokemon-showdown@0.11.11` (`sqlite3` is never imported or executed by PokéHunt). `npm audit fix --force` was deliberately **not** run because it would downgrade `pokemon-showdown` to `0.11.10`.
- **Node.js Runtime Compatibility:** Local Mac runs `Node.js 25.9.0` (where all 3 hours of endurance tests and 76/76 tests passed); Vercel uses `Node.js 24 LTS`. Updated `package.json` `engines.node` to `">=24 <26"` so both runtimes are explicitly supported without invasive downgrade.
- **HTTP Compression, Browser Caching & Polling:**
  - Next.js gzip/brotli compression enabled by default (`compress: true`).
  - `/sprites/*` and `/arenas/*` served with `Cache-Control: public, max-age=31536000, immutable`.
  - Added `Cache-Control: private, max-age=30` to `GET /api/pokedex` (~70 KB) and `GET /api/learnsets/:species` (~35 KB) to cut repeated campus Wi-Fi downloads; all dynamic authenticated endpoints remain `Cache-Control: no-store`.
  - All frontend polling intervals (`hunt-app.tsx` 4–5 s, `leader-dashboard.tsx` 5 s, `admin.tsx` 5 s) are visibility-aware (`document.hidden`).
- **`start_pokehunt.py`:** Local modifications (`diagnose`, `healthy`, `repair`, `status`) inspected and preserved untouched.

---

## 3. Verified Reliability, Multi-Leader Gyms & Disaster Recovery

- **Multi-Leader Gyms (`20261207083500_multi_leader_gyms`):** Supports 2 independent leaders per Gym (`leaderId` + `coLeaderId`), isolated per-leader Easy/Medium/Hard teams (`GymTeam(gymId, leaderId, difficulty)`), simultaneous independent battles within the same gym, and Admin **Event Gym Readiness** panel (`GET /api/admin/gym-readiness`).
- **Crash-Safe Battle Recovery & Idempotency (`tests/certification-reliability.test.ts`):** Verified 10× concurrent idempotency serialization, `409` payload-mismatch rejection, abandoned `102` lock expiry recovery, multi-stage `SIGKILL` recovery (before turn resolution AND after deleted trailing `BattleEvent` rows during forced switch), exact HP parity, and 5× concurrent `finishBattle()` single-badge guarantee.
- **Authenticated AES-256-GCM Backups (`scripts/backup-db.sh`):** Verified live (`138 KB` dump encrypted with PBKDF2-SHA512 + AES-256-GCM, decrypted, integrity-checked, and restored into fresh temporary DB in **300 ms**). Production `--restore` requires `--confirm-production-restore` and creates an automatic pre-restore safety snapshot first.
- **Spare-Host Disaster Recovery:** On total Mac failure, provision PostgreSQL 16 + Node 24/25 on a spare host, clone repo, restore latest off-machine `.gcm` backup (`POKEHUNT_BACKUP_PASSPHRASE=... ./scripts/backup-db.sh --restore <file.gcm> --confirm-production-restore`), authenticate/copy Named Cloudflare Tunnel credentials, and run `./scripts/pokehunt-ops.sh event-start`.

---

## 4. Remaining Operator Prerequisites for Public Event Availability

1. **Live Event Gym & Leader Setup (Admin UI):** Live DB currently has `0` active gyms and `2` gym leader accounts (`Ayush Shivam`, `Rohan Agarwal 25BAI1167`). Create the 8 regular gyms (+ 6–7 duo gyms), assign 2 leaders per gym, allocate Pokémon from the 150-Pokémon catalog, and configure valid Easy/Medium/Hard teams.
2. **Named Cloudflare Tunnel & External Mobile/Wi-Fi Verification:** `~/.cloudflared/cert.pem` is not yet configured on this Mac. Run:
   ```sh
   cloudflared tunnel login
   cloudflared tunnel create pokehunt-event
   cloudflared tunnel route dns pokehunt-event api.yourdomain.com
   cloudflared tunnel route dns pokehunt-event battle.yourdomain.com
   # Create ~/.cloudflared/config.yml (never commit!) forwarding api -> 127.0.0.1:3300 and battle -> 127.0.0.1:3301
   # Set CLOUDFLARE_TUNNEL_NAME, MAC_API_TUNNEL_URL, MAC_BATTLE_TUNNEL_URL in .env
   printf "https://api.yourdomain.com\n" | vercel env add MAC_BACKEND_ORIGIN production --force
   vercel --prod --yes
   ```
   Then verify live HTTPS API + WSS battle play from external mobile data and campus Wi-Fi.
3. **Independent Off-Machine Encrypted Backup Destination:** Mount an external/cloud-synced destination and set `POKEHUNT_OFFMACHINE_BACKUP_DIR` and `POKEHUNT_BACKUP_PASSPHRASE` (≥12 chars) in `.env`, running `./scripts/pokehunt-ops.sh backup` every 15 minutes during the event.

---

## 5. Event-Day Startup & Emergency Recovery Commands

```sh
# Single Event-Day Startup Command
./scripts/pokehunt-ops.sh event-start

# Emergency Recovery
./scripts/pokehunt-ops.sh restart        # Auto-recovers active battles via prngSeed + inputLog
./scripts/pokehunt-ops.sh logs           # Tail live logs
./scripts/pokehunt-ops.sh stop
./scripts/backup-db.sh --restore ~/.pokehunt/backups/<dump-or-gcm> --confirm-production-restore
./scripts/pokehunt-ops.sh start
```
