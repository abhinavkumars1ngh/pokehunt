# PokéHunt — Event-Day Mac Backend & Fault-Tolerance Operations Runbook

## 1. Host Machine & Capacity Summary (Audited)

- **Mac Host:** Apple Silicon (`arm64`), 10-core CPU, 16 GB RAM, 75 GB free disk, macOS 27.2.1, Node `v25.9.0`, `cloudflared 2026.9.3`.
- **Database:** Local PostgreSQL 16 (`max_connections = 100`, `shared_buffers = 128 MB`, Prisma `6.19.3`).
- **Connection Budget:** Next.js API `DB_POOL_LIMIT=20` + Battle Worker `DB_POOL_LIMIT=15` + 15 reserved (admin/backups/migrations) = 50/100 used, 50 headroom.
- **Verified Local Benchmarks** ([production-load-results.json](./production-load-results.json), [event-day-stress-results.json](./event-day-stress-results.json)):
  - **300-user QR capture burst:** 300/300 HTTP 200 in 1,520 ms (`p95 = 380.1 ms`), 30/30 idempotent replays.
  - **600-user mixed API wave:** 600/600 HTTP 200 in 196 ms (cached `p95 = 19.6 ms`, auth `p95 = 20.5 ms`).
  - **1,000-user stress wave:** 1,000/1,000 HTTP 200 in 576 ms (`p95 = 173.2 ms`, DB pool 41 total / 0 waiting).
  - **60-battle mass reconnection (120 WebSockets):** 120/120 reconnected in 36 ms (`p95 = 28.2 ms`).
  - **300 simultaneous battles (600 WebSockets):** 300/300 completed, 0 errors, ack `p95 = 121.4 ms`, EL lag `p95 = 21.6 ms`, RSS `517.5 MB`.
  - **Live worker `SIGTERM` crash recovery:** 740 ms restart + deterministic recovery (`prngSeed` + `inputLog`, `fencingToken` 1→2).

> **Remaining Single Point of Failure:** Hosting PostgreSQL and the backend on a single Mac means a total Mac hardware/power/internet outage takes both offline. For a zero-SPOF event, move PostgreSQL to Neon/Supabase (Singapore/Mumbai pooled) and keep `Dockerfile.battle` ready on a spare Mac or Fly.io/Railway standby container.

---

## 2. Production Startup (Independent of Terminal via `launchd`)

Use [scripts/pokehunt-ops.sh](../scripts/pokehunt-ops.sh):

```sh
# 1. Pre-event readiness verification
./scripts/pokehunt-ops.sh preflight

# 2. Take a compressed backup before opening the event
./scripts/pokehunt-ops.sh backup

# 3. Install & start as a persistent macOS LaunchAgent (survives closing Terminal)
./scripts/pokehunt-ops.sh install-service --public --sync-vercel

# Day-of operations
./scripts/pokehunt-ops.sh health     # Check API, Battle liveness/readiness, disk, tunnels
./scripts/pokehunt-ops.sh status     # Check launchd supervisor state
./scripts/pokehunt-ops.sh logs       # Tail ~/.pokehunt/logs/backend.{out,err}.log
./scripts/pokehunt-ops.sh restart    # Graceful restart (active battles auto-recover)
./scripts/pokehunt-ops.sh stop       # Clean shutdown
```

---

## 3. Mac Power, Network & Named Cloudflare Tunnel Checklist

1. **Power & Thermals:** Keep Mac plugged into wall power on a ventilated surface; keep the lid **open** (`caffeinate -dims` prevents idle sleep but does not override closed-lid sleep without external display). Pause macOS automatic updates before event day.
2. **Connectivity:** Prefer wired Ethernet (USB-C adapter); keep a mobile 5G hotspot tested and ready as backup.
3. **Named Cloudflare Tunnel (Strongly Recommended over Quick Tunnels):**
   - Quick Tunnels cap at 200 in-flight requests and rotate URLs on restart.
   - Configure two stable hostnames (e.g., `api.<yourdomain>` → `127.0.0.1:3300`, `battle.<yourdomain>` → `127.0.0.1:3301`) via `cloudflared tunnel create pokehunt`, set `MAC_API_TUNNEL_URL` and `MAC_BATTLE_TUNNEL_URL`, and point Vercel's `MAC_BACKEND_ORIGIN` to `https://api.<yourdomain>` once.

---

## 4. Backup, Restore & Standby Takeover

- **Backups:** Run `./scripts/pokehunt-ops.sh backup` before the event and every 2 hours during the event (writes compressed `pg_dump` to `~/.pokehunt/backups/pokehunt-*.dump`, 14-day retention; copy dumps to an external USB drive or cloud storage).
- **Restore:** `./scripts/pokehunt-ops.sh restore ~/.pokehunt/backups/<file>.dump`
- **Standby Container:** Build & run `Dockerfile.battle` on a spare host pointing at the shared PostgreSQL database. Fencing tokens (`Battle.fencingToken`) prevent split-brain between Mac and standby workers; `/ready` remains `503` until all unfinished battles are recovered.

---

## 5. Incident Response Playbook

| Incident | Action |
| --- | --- |
| **Backend process crashes** | `launchd` + `run_backend.py` auto-restart within 1–5s; battle worker auto-recovers active battles via `prngSeed` + `inputLog` before `/ready` returns 200. |
| **Mac loses internet** | Switch to backup 5G hotspot; clients auto-reconnect with jittered exponential backoff + `lastEventId` incremental replay. If using Quick Tunnels, run `./scripts/pokehunt-ops.sh restart`. |
| **PostgreSQL unreachable** | Restart `brew services restart postgresql@16`; API rejects mutations cleanly rather than acknowledging uncommitted captures. |
| **Slow requests / overload** | Open `/admin` → `monitor` tab (check DB `waiting`, `p95`, `RSS`); toggle `Emergency pause` in `/admin` → `event` if needed to pause new captures/challenges while letting active battles finish. |
| **Stuck gym challenge** | Gym leader declines pending challenge or finishes/forfeits active match; stale unrecoverable battles auto-cancel after `BATTLE_STALE_MS` (120s). |
| **Total Mac failure** | Restore latest `.dump` onto standby Mac or cloud PostgreSQL, start `Dockerfile.battle` + Next.js API, and update Vercel `MAC_BACKEND_ORIGIN`. |
