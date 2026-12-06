import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { encode } from "next-auth/jwt";
import { SignJWT } from "jose";
import { WebSocket } from "ws";
import { db, getDbPoolHealth } from "../src/lib/db";
import { casualSet } from "../src/lib/game";

const APP_PORT = 3490;
const BATTLE_PORT = 3491;
const APP_URL = `http://127.0.0.1:${APP_PORT}`;
const BATTLE_URL = `ws://127.0.0.1:${BATTLE_PORT}`;

function pct(values: number[], p: number): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor(s.length * p))] * 10) / 10;
}

async function waitForHttp(url: string) {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("Timed out waiting for " + url);
}

async function signToken(battleId: string, slot: "p1" | "p2", userId: string) {
  return new SignJWT({ battleId, slot })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setAudience("pokehunt-battle")
    .setIssuer("pokehunt")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(new TextEncoder().encode(process.env.BATTLE_SERVICE_SECRET!));
}

async function main() {
  if (!process.env.DATABASE_URL?.includes("pokehunt_codex_test")) {
    throw new Error("Stress test requires isolated pokehunt_codex_test database");
  }
  const runId = randomUUID();
  const nextProc = spawn("npx", ["next", "start", "-H", "127.0.0.1", "-p", String(APP_PORT)], {
    env: { ...process.env, APP_URL, NEXTAUTH_URL: APP_URL, BATTLE_SERVICE_URL: BATTLE_URL, DB_POOL_LIMIT: "20" },
    stdio: "pipe",
  });
  const workerProc = spawn("npx", ["tsx", "services/battle.ts"], {
    env: { ...process.env, APP_URL, BATTLE_HOST: "127.0.0.1", BATTLE_PORT: String(BATTLE_PORT), BATTLE_SERVICE_URL: BATTLE_URL, DB_POOL_LIMIT: "15" },
    stdio: "pipe",
  });

  try {
    await Promise.all([
      waitForHttp(`${APP_URL}/api/health`),
      waitForHttp(`http://127.0.0.1:${BATTLE_PORT}/ready`),
    ]);

    // Scenario I: 1,000 concurrent authenticated sessions stress test
    const users = await Promise.all(
      Array.from({ length: 1000 }, (_, i) =>
        db.user.create({
          data: {
            googleSub: `stress1k-${runId}-${i}`,
            email: `stress1k-${runId}-${i}@vitstudent.ac.in`,
            name: `Stress ${i}`,
          },
        }),
      ),
    );
    const cookies = await Promise.all(
      users.map(
        async (u) =>
          `next-auth.session-token=${await encode({
            token: { googleSub: u.googleSub },
            secret: process.env.NEXTAUTH_SECRET!,
            maxAge: 3600,
          })}`,
      ),
    );

    const endpoints = ["/api/public", "/api/pokedex", "/api/gyms", "/api/rules", "/api/me", "/api/collection", "/api/learnsets/eelektross", "/api/leaderboard"];
    const sStart = performance.now();
    const results: { ep: string; status: number; ms: number }[] = [];
    for (let off = 0; off < 1000; off += 80) {
      const batch = await Promise.all(
        cookies.slice(off, Math.min(1000, off + 80)).map(async (cookie, idx) => {
          const ep = endpoints[(off + idx) % endpoints.length];
          const t0 = performance.now();
          try {
            const res = await fetch(`${APP_URL}${ep}`, { headers: { Cookie: cookie } });
            await res.text();
            return { ep, status: res.status, ms: performance.now() - t0 };
          } catch {
            return { ep, status: 0, ms: performance.now() - t0 };
          }
        }),
      );
      results.push(...batch);
    }
    const stress1kWall = Math.round(performance.now() - sStart);
    const statusCounts = results.reduce((o, r) => ({ ...o, [r.status]: (o[r.status] || 0) + 1 }), {} as Record<number, number>);
    const stressPool = await getDbPoolHealth();

    // Scenario E: Mass reconnection of 60 simultaneous battles (120 live WebSockets dropped & reconnected at once)
    const gym = await db.gym.create({
      data: { name: `Recon Gym ${runId.slice(-5)}`, type: "Electric", description: "Mass reconnect", badgeName: "Recon Badge", roster: ["eelektross"], team: [casualSet("eelektross")] as never },
    });
    const battleCount = 60;
    const battles: { id: string; p1: string; p2: string }[] = [];
    for (let i = 0; i < battleCount; i++) {
      const p1 = users[i * 2].id;
      const p2 = users[i * 2 + 1].id;
      const c = await db.challenge.create({ data: { trainerId: p1, gymId: gym.id, status: "ACCEPTED" } });
      const b = await db.battle.create({
        data: {
          challengeId: c.id, gymId: gym.id, trainerId: p1, leaderId: p2,
          trainerTeam: [casualSet("garchomp")] as never, leaderTeam: [casualSet("eelektross")] as never,
        },
      });
      battles.push({ id: b.id, p1, p2 });
    }

    // Connect all 120 sockets, wait for replay, then drop ALL 120 simultaneously!
    const connectAll = async () => {
      const latencies: number[] = [];
      const socks: WebSocket[] = [];
      let replayed = 0;
      await Promise.all(
        battles.flatMap((b) =>
          (["p1", "p2"] as const).map(async (slot) => {
            const token = await signToken(b.id, slot, slot === "p1" ? b.p1 : b.p2);
            const t0 = performance.now();
            const ws = new WebSocket(BATTLE_URL, { origin: APP_URL });
            socks.push(ws);
            await new Promise<void>((res, rej) => {
              ws.on("message", (raw) => {
                const m = JSON.parse(raw.toString());
                if (m.type === "replay") {
                  latencies.push(performance.now() - t0);
                  replayed++;
                  res();
                }
              });
              ws.once("open", () => ws.send(JSON.stringify({ type: "auth", token })));
              ws.once("error", rej);
            });
          }),
        ),
      );
      return { socks, latencies, replayed };
    };

    const firstWave = await connectAll();
    for (const s of firstWave.socks) s.close();
    await new Promise((r) => setTimeout(r, 150));

    // Simultaneous mass reconnect of all 120 battle participants!
    const reconStart = performance.now();
    const secondWave = await connectAll();
    const reconWallMs = Math.round(performance.now() - reconStart);
    const workerHealth = await fetch(`http://127.0.0.1:${BATTLE_PORT}/health`).then((r) => r.json());
    const reconPool = await getDbPoolHealth();
    for (const s of secondWave.socks) s.close();

    const report = {
      timestamp: new Date().toISOString(),
      scenarioI_stress1000Users: {
        users: 1000,
        wallMs: stress1kWall,
        p50Ms: pct(results.map((r) => r.ms), 0.5),
        p95Ms: pct(results.map((r) => r.ms), 0.95),
        p99Ms: pct(results.map((r) => r.ms), 0.99),
        statusCounts,
        dbPool: stressPool,
      },
      scenarioE_massReconnect60Battles: {
        battles: battleCount,
        simultaneousParticipants: battleCount * 2,
        reconnected: secondWave.replayed,
        wallMs: reconWallMs,
        reconnectP50Ms: pct(secondWave.latencies, 0.5),
        reconnectP95Ms: pct(secondWave.latencies, 0.95),
        reconnectP99Ms: pct(secondWave.latencies, 0.99),
        workerHealth,
        dbPool: reconPool,
      },
    };
    await writeFile("docs/event-day-stress-results.json", JSON.stringify(report, null, 2) + "\n");
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  } finally {
    nextProc.kill("SIGTERM");
    workerProc.kill("SIGTERM");
    await db.$disconnect();
  }
}

main().catch((e) => {
  process.stderr.write(String(e) + "\n");
  process.exit(1);
});
