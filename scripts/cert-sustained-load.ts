import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { encode } from "next-auth/jwt";
import { SignJWT } from "jose";
import { WebSocket } from "ws";
import { db, getDbPoolHealth } from "../src/lib/db";
import { casualSet } from "../src/lib/game";
import { hashToken, newToken } from "../src/lib/security";

const APP_PORT = 3496;
const BATTLE_PORT = 3497;
const APP_URL = `http://127.0.0.1:${APP_PORT}`;
const BATTLE_WS = `ws://127.0.0.1:${BATTLE_PORT}`;
const BATTLE_HTTP = `http://127.0.0.1:${BATTLE_PORT}`;

function parseArg(name: string, fallback: number): number {
  const idx = process.argv.indexOf(name);
  if (idx >= 0 && process.argv[idx + 1]) {
    const v = Number(process.argv[idx + 1]);
    if (Number.isFinite(v) && v > 0) return v;
  }
  return fallback;
}

function pct(values: number[], p: number): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor(s.length * p))] * 10) / 10;
}

async function waitForHttp(url: string) {
  for (let i = 0; i < 100; i++) {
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
    .setExpirationTime("3h")
    .sign(new TextEncoder().encode(process.env.BATTLE_SERVICE_SECRET!));
}

function parseLatestReq(data: string): { rqid: number; teamPreview?: boolean; forceSwitch?: boolean[]; wait?: boolean; active?: Array<{ moves?: Array<{ disabled?: boolean }> }> } | null {
  let latest: { rqid: number; teamPreview?: boolean; forceSwitch?: boolean[]; wait?: boolean; active?: Array<{ moves?: Array<{ disabled?: boolean }> }> } | null = null;
  for (const line of data.split("\n")) {
    if (line.startsWith("|request|")) {
      try {
        const parsed = JSON.parse(line.slice(9));
        if (typeof parsed.rqid === "number") latest = parsed;
      } catch {}
    }
  }
  return latest;
}

type ScenarioSummary = {
  label: string;
  distinctUsers: number;
  simultaneousBattles: number;
  durationSec: number;
  http: {
    totalRequests: number;
    reads: number;
    writes: number;
    duplicateIdempotentRetries: number;
    throughputRps: number;
    statusCounts: Record<string, number>;
    p50Ms: number;
    p95Ms: number;
    p99Ms: number;
  };
  battles: {
    started: number;
    turnsResolved: number;
    actionsAccepted: number;
    completed: number;
    hpDivergences: number;
    wsErrors: number;
    actionAckP50Ms: number;
    actionAckP95Ms: number;
    actionAckP99Ms: number;
  };
  integrity: {
    duplicateLogicalCaptures: number;
    duplicateBadges: number;
  };
  resources: {
    maxPgInstanceConnections: number;
    maxPgAppConnections: number;
    maxPgWaiting: number;
    pgMaxConnections: number;
    workerStartRssMb: number;
    workerEndRssMb: number;
    workerMaxElLagP95Ms: number;
    samples: number;
  };
};

async function runTier(
  label: string,
  userCount: number,
  battleCount: number,
  durationSec: number,
): Promise<ScenarioSummary> {
  const runId = randomUUID().slice(0, 8);
  const gymTypes = ["Electric", "Fire", "Water", "Grass", "Dragon", "Ghost", "Steel", "Fairy"];
  const gyms = await Promise.all(
    gymTypes.map((type, idx) =>
      db.gym.create({
        data: {
          name: `Cert ${label} Gym ${idx + 1} ${runId}`,
          type,
          description: "Certification gym",
          badgeName: `${type} Cert Badge ${runId}`,
          roster: ["eelektross", "garchomp", "snorlax"],
          team: [casualSet("eelektross"), casualSet("snorlax")] as never,
        },
      }),
    ),
  );

  // Create N distinct authenticated users + real session cookies
  const users = await Promise.all(
    Array.from({ length: userCount }, (_, i) =>
      db.user.create({
        data: {
          googleSub: `cert-${label}-${runId}-${i}`,
          email: `cert-${label}-${runId}-${i}@vitstudent.ac.in`,
          name: `CertUser ${i}`,
          role: i < 24 ? "GYM_LEADER" : "TRAINER",
        },
      }),
    ),
  );
  const cookies = await Promise.all(
    users.map(async (u) => {
      const tok = await encode({
        token: { googleSub: u.googleSub },
        secret: process.env.NEXTAUTH_SECRET!,
        maxAge: 10800,
      });
      return `next-auth.session-token=${tok}`;
    }),
  );

  // Create encounters for real QR capture writes
  const qrTokens: string[] = [];
  for (let i = 0; i < 6; i++) {
    const rawTok = newToken();
    qrTokens.push(rawTok);
    await db.encounter.create({
      data: {
        speciesId: i % 2 === 0 ? "eelektross" : "garchomp",
        tokenHash: hashToken(rawTok),
        location: `Cert Location ${i + 1}`,
        hint: "Certification QR",
        active: true,
        randomPool: false,
        createdBy: users[0].id,
      },
    });
  }

  // Track metrics
  const httpLatencies: number[] = [];
  const statusCounts: Record<string, number> = {};
  let reads = 0;
  let writes = 0;
  let dupRetries = 0;
  const ackLatencies: number[] = [];
  let turnsResolved = 0;
  let actionsAccepted = 0;
  let battlesCompleted = 0;
  let hpDivergences = 0;
  let wsErrors = 0;
  let battlesStarted = 0;

  const endAt = Date.now() + durationSec * 1000;
  const activeSockets = new Set<WebSocket>();

  // Spawn a real continuously-playing battle (and auto-replace when finished until endAt)
  async function runBattleLoop(slotIdx: number) {
    while (Date.now() < endAt - 1500) {
      const gym = gyms[slotIdx % gyms.length];
      const trainer = users[(slotIdx * 2) % users.length];
      const leader = users[(slotIdx * 2 + 1) % users.length];
      const ch = await db.challenge.create({
        data: { trainerId: trainer.id, gymId: gym.id, status: "ACCEPTED" },
      });
      const b = await db.battle.create({
        data: {
          challengeId: ch.id,
          gymId: gym.id,
          trainerId: trainer.id,
          leaderId: leader.id,
          difficulty: "MEDIUM",
          trainerTeam: [casualSet("garchomp"), casualSet("charizard")] as never,
          leaderTeam: [casualSet("eelektross"), casualSet("snorlax")] as never,
        },
      });
      battlesStarted++;

      const [t1, t2] = await Promise.all([
        signToken(b.id, "p1", trainer.id),
        signToken(b.id, "p2", leader.id),
      ]);

      const lastTurnHp: Record<number, { p1?: string; p2?: string }> = {};

      await new Promise<void>((resolveBattle) => {
        let done = false;
        const sockets: WebSocket[] = [];
        const finish = () => {
          if (done) return;
          done = true;
          for (const s of sockets) {
            activeSockets.delete(s);
            try { s.close(); } catch {}
          }
          resolveBattle();
        };

        const endTimer = setTimeout(finish, Math.max(1000, endAt - Date.now()));

        const setupSide = (slot: "p1" | "p2", token: string) => {
          const ws = new WebSocket(BATTLE_WS, { origin: APP_URL });
          sockets.push(ws);
          activeSockets.add(ws);
          const sentRqids = new Set<number>();
          const sentAt = new Map<number, number>();
          let aliveSlot = 2;

          const handleReqData = (data: string) => {
            if (done || Date.now() >= endAt) return;
            const req = parseLatestReq(data);
            if (!req || req.wait || sentRqids.has(req.rqid)) return;
            sentRqids.add(req.rqid);

            let choice = "move 1";
            if (req.teamPreview) {
              choice = "team 12";
            } else if (req.forceSwitch?.some(Boolean)) {
              choice = `switch ${aliveSlot}`;
              aliveSlot = aliveSlot === 2 ? 1 : 2;
            } else if (req.active?.[0]?.moves) {
              const legalIdx = req.active[0].moves.findIndex((m) => !m.disabled);
              choice = `move ${(legalIdx >= 0 ? legalIdx : 0) + 1}`;
            }

            // Realistic small decision jitter (120–350ms) to keep turns continuously progressing
            const delay = 120 + Math.floor(Math.random() * 230);
            setTimeout(() => {
              if (done || ws.readyState !== WebSocket.OPEN) return;
              sentAt.set(req.rqid, performance.now());
              ws.send(JSON.stringify({ type: "choice", choice, rqid: req.rqid }));
            }, delay);
          };

          ws.on("open", () => ws.send(JSON.stringify({ type: "auth", token })));
          ws.on("message", (raw) => {
            try {
              const msg = JSON.parse(raw.toString());
              if (msg.type === "replay") {
                const allData = (msg.events || []).map((e: { data: string }) => e.data).join("\n");
                handleReqData(allData);
              } else if (msg.type === "event") {
                const d = String(msg.data || "");
                if (slot === "p1" && d.includes("|turn|")) turnsResolved++;
                if (msg.activeHp && typeof msg.activeHp.turn === "number" && d.includes("|turn|")) {
                  const t = msg.activeHp.turn;
                  const sig = `${msg.activeHp.p1?.currentHp}/${msg.activeHp.p1?.maxHp}|${msg.activeHp.p2?.currentHp}/${msg.activeHp.p2?.maxHp}`;
                  lastTurnHp[t] = lastTurnHp[t] || {};
                  lastTurnHp[t][slot] = sig;
                  if (lastTurnHp[t].p1 && lastTurnHp[t].p2 && lastTurnHp[t].p1 !== lastTurnHp[t].p2) {
                    hpDivergences++;
                  }
                }
                handleReqData(d);
              } else if (msg.type === "accepted") {
                actionsAccepted++;
                const t0 = sentAt.get(msg.rqid);
                if (t0 !== undefined) ackLatencies.push(performance.now() - t0);
              } else if (msg.type === "ended") {
                if (slot === "p1") battlesCompleted++;
                clearTimeout(endTimer);
                finish();
              }
            } catch {
              wsErrors++;
            }
          });
          ws.on("error", () => {
            wsErrors++;
          });
        };

        setupSide("p1", t1);
        setupSide("p2", t2);
      });
    }
  }

  // Sustained HTTP mixed read+write workers representing the N distinct users
  const readEndpoints = ["/api/me", "/api/collection", "/api/gyms", "/api/pokedex", "/api/leaderboard", "/api/learnsets/eelektross"];
  const httpConcurrency = Math.min(60, Math.max(20, Math.floor(userCount / 10)));
  let reqCounter = 0;

  async function runHttpWorker(workerIdx: number) {
    while (Date.now() < endAt) {
      const seq = reqCounter++;
      const uIdx = (seq + workerIdx * 7) % userCount;
      const cookie = cookies[uIdx];
      const roll = seq % 10;
      const t0 = performance.now();
      let status = 0;

      try {
        if (roll < 7) {
          // 70% authenticated reads
          reads++;
          const ep = readEndpoints[seq % readEndpoints.length];
          const res = await fetch(`${APP_URL}${ep}`, { headers: { Cookie: cookie } });
          await res.text();
          status = res.status;
        } else if (roll < 9) {
          // 20% QR captures (with intentional idempotent duplicate retry on every 5th capture!)
          writes++;
          const qr = qrTokens[uIdx % qrTokens.length];
          const idemKey = `cert-cap-${runId}-${uIdx}-${uIdx % qrTokens.length}`;
          const res = await fetch(`${APP_URL}/api/captures/claim`, {
            method: "POST",
            headers: {
              Cookie: cookie,
              Origin: APP_URL,
              "Content-Type": "application/json",
              "Idempotency-Key": idemKey,
            },
            body: JSON.stringify({ token: qr }),
          });
          await res.text();
          status = res.status;
          if (seq % 20 === 7) {
            dupRetries++;
            const res2 = await fetch(`${APP_URL}/api/captures/claim`, {
              method: "POST",
              headers: {
                Cookie: cookie,
                Origin: APP_URL,
                "Content-Type": "application/json",
                "Idempotency-Key": idemKey,
              },
              body: JSON.stringify({ token: qr }),
            });
            await res2.text();
            statusCounts[String(res2.status)] = (statusCounts[String(res2.status)] || 0) + 1;
          }
        } else {
          // 10% public/rules reads
          reads++;
          const res = await fetch(`${APP_URL}/api/public`, { headers: { Cookie: cookie } });
          await res.text();
          status = res.status;
        }
      } catch {
        status = 0;
      }

      httpLatencies.push(performance.now() - t0);
      statusCounts[String(status)] = (statusCounts[String(status)] || 0) + 1;
      await new Promise((r) => setTimeout(r, 40));
    }
  }

  // Resource sampler every 5 seconds
  let maxPgInstance = 0;
  let maxPgApp = 0;
  let maxPgWaiting = 0;
  let pgMaxConn = 100;
  let workerStartRss = 0;
  let workerEndRss = 0;
  let workerMaxElLag = 0;
  let sampleCount = 0;

  const sampleOnce = async () => {
    try {
      const [pool, wh] = await Promise.all([
        getDbPoolHealth(),
        fetch(`${BATTLE_HTTP}/health`).then((r) => r.json()),
      ]);
      sampleCount++;
      pgMaxConn = pool.maxConnections;
      if (pool.instanceTotal > maxPgInstance) maxPgInstance = pool.instanceTotal;
      if (pool.total > maxPgApp) maxPgApp = pool.total;
      if (pool.waiting > maxPgWaiting) maxPgWaiting = pool.waiting;
      if (!workerStartRss && wh.rssMb) workerStartRss = wh.rssMb;
      if (wh.rssMb) workerEndRss = wh.rssMb;
      if (wh.eventLoopLagP95Ms > workerMaxElLag) workerMaxElLag = wh.eventLoopLagP95Ms;
    } catch {}
  };

  await sampleOnce();
  const sampler = setInterval(() => void sampleOnce(), 5000);

  const wallStart = performance.now();
  await Promise.all([
    ...Array.from({ length: battleCount }, (_, i) => runBattleLoop(i)),
    ...Array.from({ length: httpConcurrency }, (_, i) => runHttpWorker(i)),
  ]);
  const actualDurationSec = Math.round(((performance.now() - wallStart) / 1000) * 10) / 10;
  clearInterval(sampler);
  await sampleOnce();

  for (const s of activeSockets) {
    try { s.close(); } catch {}
  }

  // Integrity check: verify zero duplicate (userId, encounterId) captures and zero duplicate (userId, gymId) badges
  const dupCaptures = await db.$queryRaw<{ c: number }[]>`
    SELECT count(*)::int AS c FROM (
      SELECT "userId", "encounterId" FROM "Capture"
      WHERE "encounterId" IS NOT NULL
      GROUP BY "userId", "encounterId" HAVING count(*) > 1
    ) t
  `;
  const dupBadges = await db.$queryRaw<{ c: number }[]>`
    SELECT count(*)::int AS c FROM (
      SELECT "userId", "gymId" FROM "UserBadge"
      GROUP BY "userId", "gymId" HAVING count(*) > 1
    ) t
  `;

  return {
    label,
    distinctUsers: userCount,
    simultaneousBattles: battleCount,
    durationSec: actualDurationSec,
    http: {
      totalRequests: httpLatencies.length,
      reads,
      writes,
      duplicateIdempotentRetries: dupRetries,
      throughputRps: Math.round((httpLatencies.length / Math.max(1, actualDurationSec)) * 10) / 10,
      statusCounts,
      p50Ms: pct(httpLatencies, 0.5),
      p95Ms: pct(httpLatencies, 0.95),
      p99Ms: pct(httpLatencies, 0.99),
    },
    battles: {
      started: battlesStarted,
      turnsResolved,
      actionsAccepted,
      completed: battlesCompleted,
      hpDivergences,
      wsErrors,
      actionAckP50Ms: pct(ackLatencies, 0.5),
      actionAckP95Ms: pct(ackLatencies, 0.95),
      actionAckP99Ms: pct(ackLatencies, 0.99),
    },
    integrity: {
      duplicateLogicalCaptures: dupCaptures[0]?.c ?? 0,
      duplicateBadges: dupBadges[0]?.c ?? 0,
    },
    resources: {
      maxPgInstanceConnections: maxPgInstance,
      maxPgAppConnections: maxPgApp,
      maxPgWaiting,
      pgMaxConnections: pgMaxConn,
      workerStartRssMb: workerStartRss,
      workerEndRssMb: workerEndRss,
      workerMaxElLagP95Ms: workerMaxElLag,
      samples: sampleCount,
    },
  };
}

async function main() {
  if (!process.env.DATABASE_URL?.includes("pokehunt_codex_test")) {
    throw new Error("Certification load test requires isolated pokehunt_codex_test database");
  }
  const durationSec = parseArg("--duration-sec", 35);
  const singleUsers = parseArg("--users", 0);
  const singleBattles = parseArg("--battles", 0);

  const nextProc = spawn("npx", ["next", "start", "-H", "127.0.0.1", "-p", String(APP_PORT)], {
    env: {
      ...process.env,
      APP_URL,
      NEXTAUTH_URL: APP_URL,
      BATTLE_SERVICE_URL: BATTLE_WS,
      BATTLE_PORT: String(BATTLE_PORT),
      DB_POOL_LIMIT: "25",
    },
    stdio: "ignore",
  });
  const workerProc = spawn("npx", ["tsx", "services/battle.ts"], {
    env: {
      ...process.env,
      APP_URL,
      BATTLE_HOST: "127.0.0.1",
      BATTLE_PORT: String(BATTLE_PORT),
      BATTLE_SERVICE_URL: BATTLE_WS,
      DB_POOL_LIMIT: "20",
    },
    stdio: "ignore",
  });

  try {
    await Promise.all([
      waitForHttp(`${APP_URL}/api/health`),
      waitForHttp(`${BATTLE_HTTP}/ready`),
    ]);

    const tiers: ScenarioSummary[] = [];
    if (singleUsers > 0 && singleBattles > 0) {
      tiers.push(await runTier("custom", singleUsers, singleBattles, durationSec));
    } else {
      tiers.push(await runTier("event-300u-30b", 300, 30, durationSec));
      tiers.push(await runTier("margin-600u-60b", 600, 60, durationSec));
    }

    const report = {
      timestamp: new Date().toISOString(),
      environment: "local-mac-isolated-staging-db",
      poolConfig: { apiPoolLimit: 25, battleWorkerPoolLimit: 20, pgMaxConnections: 100 },
      tiers,
    };
    await writeFile("docs/certification-load-results.json", JSON.stringify(report, null, 2) + "\n");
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
