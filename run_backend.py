#!/usr/bin/env python3
"""
PokéHunt Persistent Backend Supervisor
======================================
Starts PostgreSQL, the Next.js API server, and the persistent Pokémon Showdown
battle worker (or the full public Vercel+Cloudflare Mac host via --public),
keeps macOS awake with caffeinate, continuously monitors health, and
automatically restarts crashed/unhealthy services until killed (Ctrl+C / SIGTERM).

Usage:
  python3 run_backend.py                  # Local API (3300) + Battle Worker (3301)
  python3 run_backend.py --public         # Full Vercel + Cloudflare tunnel host
  python3 run_backend.py --rebuild        # Force `npm run build` before starting
  python3 run_backend.py --skip-migrate   # Skip `npm run db:migrate` on startup
"""

from __future__ import annotations

import argparse
import os
import shutil
import signal
import subprocess
import sys
import time
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Dict, List, Optional
from urllib.error import URLError
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parent
DEFAULT_SITE = "https://pokehunt-anime-realm.vercel.app"
API_PORT = int(os.environ.get("API_PORT", "3300"))
BATTLE_PORT = int(os.environ.get("BATTLE_PORT", "3301"))
HEALTH_INTERVAL_S = 5.0
UNHEALTHY_RESTART_THRESHOLD = 4


def log(msg: str) -> None:
    ts = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    print(f"[{ts}] [pokehunt-supervisor] {msg}", flush=True)


def load_dotenv(path: Path) -> Dict[str, str]:
    env = dict(os.environ)
    if not path.exists():
        return env
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
            value = value[1:-1]
        env.setdefault(key, value)
    return env


def check_http_ok(url: str, timeout_s: float = 3.0) -> bool:
    try:
        with urlopen(url, timeout=timeout_s) as resp:
            return 200 <= resp.status < 300
    except (URLError, OSError, ValueError):
        return False


def ensure_postgres() -> None:
    if shutil.which("brew"):
        log("Ensuring PostgreSQL (postgresql@16) service is running...")
        subprocess.run(
            ["brew", "services", "start", "postgresql@16"],
            cwd=ROOT,
            check=False,
        )


def run_preflight(env: Dict[str, str], rebuild: bool, skip_migrate: bool) -> None:
    if not skip_migrate:
        log("Applying pending Prisma database migrations...")
        subprocess.run(["npm", "run", "db:migrate"], cwd=ROOT, env=env, check=True)
    if rebuild or not (ROOT / ".next" / "BUILD_ID").exists():
        log("Building Next.js production bundle...")
        build_env = dict(env)
        build_env["MAC_BACKEND_ORIGIN"] = ""
        subprocess.run(["npm", "run", "build"], cwd=ROOT, env=build_env, check=True)


@dataclass
class ManagedService:
    name: str
    cmd: List[str]
    env: Dict[str, str]
    health_url: Optional[str] = None
    proc: Optional[subprocess.Popen] = None
    restarts: int = 0
    consecutive_failures: int = 0
    started_at: float = 0.0
    grace_period_s: float = 15.0
    backoff_s: float = 1.0
    next_start_at: float = 0.0
    extra_note: str = field(default="")

    def is_running(self) -> bool:
        return self.proc is not None and self.proc.poll() is None

    def start(self) -> None:
        now = time.monotonic()
        if now < self.next_start_at:
            return
        log(f"Starting {self.name}: {' '.join(self.cmd)}")
        self.proc = subprocess.Popen(
            self.cmd,
            cwd=ROOT,
            env=self.env,
        )
        self.started_at = now
        self.consecutive_failures = 0

    def stop(self, timeout_s: float = 8.0) -> None:
        if not self.proc:
            return
        if self.proc.poll() is None:
            log(f"Stopping {self.name} (pid={self.proc.pid})...")
            try:
                self.proc.terminate()
                self.proc.wait(timeout=timeout_s)
            except subprocess.TimeoutExpired:
                log(f"Force-killing {self.name} (pid={self.proc.pid})...")
                self.proc.kill()
                self.proc.wait(timeout=5)
        self.proc = None

    def tick(self) -> None:
        now = time.monotonic()
        if not self.is_running():
            if self.proc is not None:
                code = self.proc.returncode
                self.proc = None
                self.restarts += 1
                self.backoff_s = min(30.0, max(1.0, self.backoff_s * 1.5))
                self.next_start_at = now + self.backoff_s
                log(
                    f"{self.name} exited with code {code} (restarts={self.restarts}). "
                    f"Restarting in {self.backoff_s:.1f}s..."
                )
            if now >= self.next_start_at:
                self.start()
            return

        # Reset backoff once service has stayed healthy for 30s
        if now - self.started_at > 30.0 and self.backoff_s > 1.0:
            self.backoff_s = 1.0

        if self.health_url and (now - self.started_at) > self.grace_period_s:
            if check_http_ok(self.health_url):
                self.consecutive_failures = 0
            else:
                self.consecutive_failures += 1
                log(
                    f"{self.name} health check failed ({self.consecutive_failures}/"
                    f"{UNHEALTHY_RESTART_THRESHOLD}): {self.health_url}"
                )
                if self.consecutive_failures >= UNHEALTHY_RESTART_THRESHOLD:
                    log(f"{self.name} unhealthy; restarting gracefully...")
                    self.stop()
                    self.restarts += 1
                    self.next_start_at = now + 1.0


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Start and continuously supervise the PokéHunt backend until killed."
    )
    parser.add_argument(
        "--public",
        action="store_true",
        help="Run the full Vercel + Cloudflare tunnel Mac host (scripts/host-mac.mjs).",
    )
    parser.add_argument(
        "--site",
        default=DEFAULT_SITE,
        help=f"Canonical HTTPS site URL for --public mode (default: {DEFAULT_SITE}).",
    )
    parser.add_argument(
        "--sync-vercel",
        action="store_true",
        help="In --public mode, update MAC_BACKEND_ORIGIN and redeploy Vercel.",
    )
    parser.add_argument(
        "--rebuild",
        action="store_true",
        help="Force a fresh `npm run build` before starting.",
    )
    parser.add_argument(
        "--skip-migrate",
        action="store_true",
        help="Skip `npm run db:migrate` on startup.",
    )
    args = parser.parse_args()

    os.chdir(ROOT)
    base_env = load_dotenv(ROOT / ".env")
    base_env.setdefault("NODE_ENV", "production")
    base_env["MAC_BACKEND_ORIGIN"] = ""
    base_env.setdefault("NODE_EXTRA_CA_CERTS", "/etc/ssl/cert.pem")

    ensure_postgres()
    run_preflight(base_env, rebuild=args.rebuild, skip_migrate=args.skip_migrate)

    services: List[ManagedService] = []
    if args.public:
        host_cmd = ["node", "scripts/host-mac.mjs", args.site]
        if args.sync_vercel:
            host_cmd.append("--sync-vercel")
        services.append(
            ManagedService(
                name="mac-host",
                cmd=host_cmd,
                env=base_env,
                health_url=f"http://127.0.0.1:{API_PORT}/api/health",
                grace_period_s=45.0,
            )
        )
    else:
        api_env = dict(base_env)
        api_env["DB_POOL_LIMIT"] = api_env.get("DB_POOL_LIMIT", "20")
        api_env["PORT"] = str(API_PORT)
        api_env.setdefault("APP_URL", f"http://127.0.0.1:{API_PORT}")
        api_env.setdefault("NEXTAUTH_URL", f"http://127.0.0.1:{API_PORT}")
        api_env.setdefault("BATTLE_SERVICE_URL", f"ws://127.0.0.1:{BATTLE_PORT}")

        battle_env = dict(base_env)
        battle_env["DB_POOL_LIMIT"] = battle_env.get("BATTLE_DB_POOL_LIMIT", "15")
        battle_env["BATTLE_HOST"] = "127.0.0.1"
        battle_env["BATTLE_PORT"] = str(BATTLE_PORT)
        battle_env.setdefault("APP_URL", api_env["APP_URL"])

        services.append(
            ManagedService(
                name="nextjs-api",
                cmd=["npx", "next", "start", "-H", "127.0.0.1", "-p", str(API_PORT)],
                env=api_env,
                health_url=f"http://127.0.0.1:{API_PORT}/api/health",
                grace_period_s=20.0,
            )
        )
        services.append(
            ManagedService(
                name="battle-worker",
                cmd=["npx", "tsx", "services/battle.ts"],
                env=battle_env,
                health_url=f"http://127.0.0.1:{BATTLE_PORT}/ready",
                grace_period_s=15.0,
            )
        )

    caffeinate_proc: Optional[subprocess.Popen] = None
    if shutil.which("caffeinate"):
        caffeinate_proc = subprocess.Popen(["caffeinate", "-dims"])
        log(f"Started caffeinate (pid={caffeinate_proc.pid}) to keep Mac awake.")

    stopping = False

    def handle_signal(signum: int, _frame: object) -> None:
        nonlocal stopping
        if stopping:
            return
        stopping = True
        log(f"Received signal {signum}. Shutting down backend cleanly...")

    signal.signal(signal.SIGINT, handle_signal)
    signal.signal(signal.SIGTERM, handle_signal)

    log("Backend supervisor active. Press Ctrl+C to stop.")
    try:
        for svc in services:
            svc.start()
        while not stopping:
            for svc in services:
                if stopping:
                    break
                svc.tick()
            time.sleep(HEALTH_INTERVAL_S)
    finally:
        for svc in reversed(services):
            svc.stop()
        if caffeinate_proc and caffeinate_proc.poll() is None:
            caffeinate_proc.terminate()
            try:
                caffeinate_proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                caffeinate_proc.kill()
        log("All PokéHunt backend services stopped cleanly.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
