import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { encode } from "next-auth/jwt";
import { SignJWT } from "jose";
import { WebSocket } from "ws";
import { db, getDbPoolHealth } from "../src/lib/db";
import { casualSet } from "../src/lib/game";
import { newToken, hashToken } from "../src/lib/security";

const APP_PORT = 3450;
const BATTLE_PORT = 3451;
const APP_URL = `http://127.0.0.1:${APP_PORT}`;
const BATTLE_URL = `ws://127.0.0.1:${BATTLE_PORT}`;

function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] * 10) / 10;
}

async function waitForHttp(url: string, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function spawnWorker() {
  return spawn(process.execPath, ["--import", "tsx", "services/battle.ts"], {
    env: {
      ...process.env,
      APP_URL,
      BATTLE_PORT: String(BATTLE_PORT),
      BATTLE_HOST: "127.0.0.1",
      BATTLE_SERVICE_URL: BATTLE_URL,
      DB_POOL_LIMIT: "15",
    },
    stdio: "pipe",
  });
}

async function signBattleToken(battleId: string, slot: "p1" | "p2", userId: string) {
  return new SignJWT({ battleId, slot })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setAudience("pokehunt-battle")
    .setIssuer("pokehunt")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(new TextEncoder().encode(process.env.BATTLE_SERVICE_SECRET!));
}

async function runBattleWave(battleCount: number, runId: string) {
  const gym = await db.gym.create({
    data: {
      name: `Load Gym ${battleCount}-${runId.slice(-4)}`,
      type: "Water",
      description: "Load benchmark gym",
      badgeName: "Load Badge",
      roster: ["pikachu", "squirtle"],
      team: [casualSet("squirtle")] as never,
    },
  });

  const battles: { id: string; trainerId: string; leaderId: string }[] = [];
  for (let i = 0; i < battleCount; i++) {
    const [u1, u2] = await Promise.all([
      db.user.create({
        data: {
          googleSub: `bload-${runId}-${battleCount}-${i}-a`,
          email: `bload-${runId}-${battleCount}-${i}-a@vitstudent.ac.in`,
          name: `BLoad A ${i}`,
        },
      }),
      db.user.create({
        data: {
          googleSub: `bload-${runId}-${battleCount}-${i}-b`,
          email: `bload-${runId}-${battleCount}-${i}-b@vitstudent.ac.in`,
          name: `BLoad B ${i}`,
        },
      }),
    ]);
    const c = await db.challenge.create({
      data: { trainerId: u1.id, gymId: gym.id, status: "ACCEPTED" },
    });
    const b = await db.battle.create({
      data: {
        challengeId: c.id,
        gymId: gym.id,
        trainerId: u1.id,
        leaderId: u2.id,
        trainerTeam: [casualSet("pikachu")] as never,
        leaderTeam: [casualSet("squirtle")] as never,
      },
    });
    battles.push({ id: b.id, trainerId: u1.id, leaderId: u2.id });
  }

  const sockets: WebSocket[] = [];
  const ackLatencies: number[] = [];
  const sentAt = new Map<WebSocket, number>();
  let ready = 0;
  let errors = 0;
  let play = false;
  const pending = new Map<WebSocket, { rqid: number; choice: string }>();

  function decide(socket: WebSocket, data: string) {
    for (const line of data.split("\n")) {
      if (!line.startsWith("|request|")) continue;
      const r = JSON.parse(line.slice(9));
      if (r.wait) continue;
      const choice = r.teamPreview
        ? "team 1"
        : r.forceSwitch
          ? "switch " +
            (r.side.pokemon.findIndex(
              (p: { condition: string; active: boolean }) =>
                !p.condition.includes("fnt") && !p.active,
            ) +
              1)
          : "move " +
            (r.active[0].moves.findIndex(
              (m: { disabled: boolean; pp: number }) => !m.disabled && m.pp > 0,
            ) +
              1);
      if (play) {
        sentAt.set(socket, performance.now());
        socket.send(JSON.stringify({ type: "choice", rqid: r.rqid, choice }));
      } else {
        pending.set(socket, { rqid: r.rqid, choice });
      }
    }
  }

  const started = performance.now();
  await Promise.all(
    battles.flatMap((b) =>
      (["p1", "p2"] as const).map(async (slot) => {
        const token = await signBattleToken(
          b.id,
          slot,
          slot === "p1" ? b.trainerId : b.leaderId,
        );
        const socket = new WebSocket(BATTLE_URL, { origin: APP_URL });
        sockets.push(socket);
        await new Promise<void>((resolve, reject) => {
          socket.once("open", () => {
            socket.send(JSON.stringify({ type: "auth", token }));
            resolve();
          });
          socket.once("error", reject);
        });
        socket.on("message", (raw) => {
          const m = JSON.parse(raw.toString());
          if (m.type === "replay") {
            ready++;
            for (const ev of m.events) decide(socket, ev.data);
          }
          if (m.type === "accepted") {
            const t0 = sentAt.get(socket);
            if (t0 !== undefined) {
              ackLatencies.push(performance.now() - t0);
              sentAt.delete(socket);
            }
          }
          if (m.type === "event") decide(socket, m.data);
          if (m.type === "error") errors++;
        });
      }),
    ),
  );

  for (let i = 0; i < 150 && ready < battleCount * 2; i++) {
    await new Promise((r) => setTimeout(r, 100));
  }
  const simultaneousOpen = sockets.filter(
    (s) => s.readyState === WebSocket.OPEN,
  ).length;
  play = true;
  for (const [socket, payload] of pending) {
    sentAt.set(socket, performance.now());
    socket.send(JSON.stringify({ type: "choice", ...payload }));
  }

  let completed = 0;
  for (let i = 0; i < 200; i++) {
    completed = await db.battle.count({
      where: { id: { in: battles.map((b) => b.id) }, status: "FINISHED" },
    });
    if (completed === battleCount) break;
    await new Promise((r) => setTimeout(r, 200));
  }

  const health = await fetch(`http://127.0.0.1:${BATTLE_PORT}/health`).then((r) =>
    r.json(),
  );
  const pool = await getDbPoolHealth();
  for (const s of sockets) s.close();

  return {
    battles: battleCount,
    simultaneousConnections: simultaneousOpen,
    authenticatedPlayers: ready,
    completed,
    protocolErrors: errors,
    totalWallMs: Math.round(performance.now() - started),
    ackLatencyMs: {
      p50: percentile(ackLatencies, 0.5),
      p95: percentile(ackLatencies, 0.95),
      p99: percentile(ackLatencies, 0.99),
    },
    workerHealth: health,
    dbPool: pool,
  };
}

async function runCrashRecoveryTest(runId: string, workerRef: { proc: ReturnType<typeof spawnWorker> }) {
  const gym = await db.gym.create({
    data: {
      name: `Recovery Gym ${runId.slice(-4)}`,
      type: "Fire",
      description: "Crash recovery test",
      badgeName: "Phoenix Badge",
      roster: ["charizard"],
      team: [casualSet("charizard")] as never,
    },
  });
  const [u1, u2] = await Promise.all([
    db.user.create({
      data: {
        googleSub: `rec-${runId}-1`,
        email: `rec-${runId}-1@vitstudent.ac.in`,
        name: "Recovery Trainer",
      },
    }),
    db.user.create({
      data: {
        googleSub: `rec-${runId}-2`,
        email: `rec-${runId}-2@vitstudent.ac.in`,
        name: "Recovery Leader",
      },
    }),
  ]);
  const c = await db.challenge.create({
    data: { trainerId: u1.id, gymId: gym.id, status: "ACCEPTED" },
  });
  const b = await db.battle.create({
    data: {
      challengeId: c.id,
      gymId: gym.id,
      trainerId: u1.id,
      leaderId: u2.id,
      trainerReady: true, leaderReady: true,
      trainerTeam: [casualSet("pikachu")] as never,
      leaderTeam: [casualSet("charizard")] as never,
    },
  });

  // Connect both players, submit team preview so battle enters Turn 1
  const connectAndSendTeam = async (slot: "p1" | "p2", userId: string) => {
    const token = await signBattleToken(b.id, slot, userId);
    const ws = new WebSocket(BATTLE_URL, { origin: APP_URL });
    await new Promise<void>((res, rej) => {
      ws.once("open", () => {
        ws.send(JSON.stringify({ type: "auth", token }));
        res();
      });
      ws.once("error", rej);
    });
    await new Promise<void>((res) => {
      ws.on("message", (raw) => {
        const m = JSON.parse(raw.toString());
        const chunks: string[] =
          m.type === "replay"
            ? m.events.map((e: { data: string }) => e.data)
            : m.type === "event"
              ? [m.data]
              : [];
        for (const chunk of chunks) {
          for (const line of chunk.split("\n")) {
            if (!line.startsWith("|request|")) continue;
            const r = JSON.parse(line.slice(9));
            if (!r.wait && r.active?.[0]?.moves) {
              res();
            }
          }
        }
      });
    });
    return ws;
  };

  const [ws1, ws2] = await Promise.all([
    connectAndSendTeam("p1", u1.id),
    connectAndSendTeam("p2", u2.id),
  ]);

  // Commit one side's choice while the opponent is still deciding.
  const requestEvent=await db.battleEvent.findFirstOrThrow({where:{battleId:b.id,slot:"p2",data:{contains:"|request|"}},orderBy:{seq:"desc"}});
  const requestLine=requestEvent.data.split("\n").reverse().find(line=>line.startsWith("|request|"))!;
  ws2.send(JSON.stringify({type:"choice",rqid:JSON.parse(requestLine.slice(9)).rqid,choice:"move 1"}));
  for(let i=0;i<100;i++){
    if(await db.battleAction.count({where:{battleId:b.id}}))break;
    await new Promise(r=>setTimeout(r,30));
  }
  const beforeRestart = await db.battle.findUniqueOrThrow({ where: { id: b.id } });
  if(!beforeRestart.inputLog.length)throw Error("Expected a durable action before restart");
  ws1.close();
  ws2.close();

  // Terminate worker with SIGTERM and restart a brand-new worker process!
  const restartStarted = performance.now();
  workerRef.proc.kill("SIGKILL");
  await new Promise<void>((res) => workerRef.proc.once("exit", () => res()));
  workerRef.proc = spawnWorker();
  await waitForHttp(`http://127.0.0.1:${BATTLE_PORT}/ready`, 15000);
  const restartMs = Math.round(performance.now() - restartStarted);

  // Reconnect both players and play the recovered battle to completion!
  const playToEnd = async (slot: "p1" | "p2", userId: string) => {
    const token = await signBattleToken(b.id, slot, userId);
    const ws = new WebSocket(BATTLE_URL, { origin: APP_URL });
    await new Promise<void>((res, rej) => {
      ws.on("message", (raw) => {
        const m = JSON.parse(raw.toString());
        if (m.type === "ended") {
          ws.close();
          res();
          return;
        }
        const chunks: string[] =
          m.type === "replay"
            ? m.events.map((e: { data: string }) => e.data)
            : m.type === "event"
              ? [m.data]
              : [];
        for (const chunk of chunks) {
          for (const line of chunk.split("\n")) {
            if (!line.startsWith("|request|")) continue;
            const r = JSON.parse(line.slice(9));
            if (r.wait) continue;
            if (r.active?.[0]?.moves) {
              const idx = r.active[0].moves.findIndex(
                (mv: { disabled: boolean; pp: number }) => !mv.disabled && mv.pp > 0,
              );
              ws.send(
                JSON.stringify({
                  type: "choice",
                  rqid: r.rqid,
                  choice: `move ${Math.max(1, idx + 1)}`,
                }),
              );
            }
          }
        }
      });
      ws.once("open", () => {
        ws.send(JSON.stringify({ type: "auth", token }));
      });
      ws.once("error", rej);
    });
  };

  await Promise.all([playToEnd("p1", u1.id), playToEnd("p2", u2.id)]);
  const afterRestart = await db.battle.findUniqueOrThrow({ where: { id: b.id } });
  const badgeCount = await db.userBadge.count({
    where: { userId: u1.id, gymId: gym.id },
  });

  return {
    battleId: b.id,
    statusBeforeRestart: beforeRestart.status,
    inputLogBeforeRestart: beforeRestart.inputLog.length,
    fencingTokenBeforeRestart: beforeRestart.fencingToken,
    restartMs,
    statusAfterRecovery: afterRestart.status,
    fencingTokenAfterRecovery: afterRestart.fencingToken,
    winnerId: afterRestart.winnerId,
    badgeCount,
    recoveredSuccessfully:
      afterRestart.status === "FINISHED" &&
      afterRestart.fencingToken > beforeRestart.fencingToken,
  };
}

async function main() {
  if (!process.env.DATABASE_URL?.includes("pokehunt_codex_test")) {
    throw new Error("Load suite requires isolated pokehunt_codex_test database");
  }
  const runId = randomUUID();
  if(process.argv.includes("--recovery-only")){
    const workerRef={proc:spawnWorker()};
    try{
      await waitForHttp("http://127.0.0.1:"+BATTLE_PORT+"/ready");
      const result=await runCrashRecoveryTest(runId,workerRef);
      await writeFile("docs/prepared-battle-recovery.json",JSON.stringify(result,null,2)+"\n");
      if(!result.recoveredSuccessfully)throw Error("Recovery failed");
      console.log(result);
    }finally{workerRef.proc.kill("SIGTERM");await db.$disconnect();}
    return;
  }
  console.log("Starting isolated Next.js production server and Battle worker...");

  const nextProc = spawn("npx", ["next", "start", "-H", "127.0.0.1", "-p", String(APP_PORT)], {
    env: {
      ...process.env,
      APP_URL,
      NEXTAUTH_URL: APP_URL,
      BATTLE_SERVICE_URL: BATTLE_URL,
      DB_POOL_LIMIT: "20",
    },
    stdio: "pipe",
  });
  const workerRef = { proc: spawnWorker() };

  try {
    await Promise.all([
      waitForHttp(`${APP_URL}/api/health`, 25000),
      waitForHttp(`http://127.0.0.1:${BATTLE_PORT}/ready`, 25000),
    ]);

    // Prepare 600 synthetic test users + session cookies
    console.log("Seeding 600 synthetic test users...");
    const users = await Promise.all(
      Array.from({ length: 600 }, (_, i) =>
        db.user.create({
          data: {
            googleSub: `suite-${runId}-${i}`,
            email: `suite-${runId}-${i}@vitstudent.ac.in`,
            name: `Suite Trainer ${i}`,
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

    await db.event.update({
      where: { id: "campus" },
      data: { phase: "HUNTING", paused: false },
    });

    // Scenario C: 300-user QR capture burst within 10 seconds (6 waves of 50 concurrent = 300 captures)
    console.log("Running Scenario C: 300-user QR capture burst...");
    const qrToken = newToken();
    const encounter = await db.encounter.create({
      data: {
        speciesId: "pikachu",
        tokenHash: hashToken(qrToken),
        location: "Main Auditorium",
        createdBy: users[0].id,
        maxClaims: 300,
      },
    });
    const qrStart = performance.now();
    const qrResults: { status: number; ms: number }[] = [];
    for (let offset = 0; offset < 300; offset += 50) {
      const wave = await Promise.all(
        cookies.slice(offset, offset + 50).map(async (cookie, idx) => {
          const i = offset + idx;
          const t0 = performance.now();
          try {
            const res = await fetch(`${APP_URL}/api/captures/claim`, {
              method: "POST",
              headers: {
                Cookie: cookie,
                Origin: APP_URL,
                "Content-Type": "application/json",
                "Idempotency-Key": `qr-${runId}-${i}`,
              },
              body: JSON.stringify({ token: qrToken }),
            });
            await res.text();
            return { status: res.status, ms: performance.now() - t0 };
          } catch {
            return { status: 0, ms: performance.now() - t0 };
          }
        }),
      );
      qrResults.push(...wave);
    }
    const qrWallMs = Math.round(performance.now() - qrStart);
    // Replay 30 of the same requests with same Idempotency-Key
    const replayResults = await Promise.all(
      cookies.slice(0, 30).map(async (cookie, i) => {
        const res = await fetch(`${APP_URL}/api/captures/claim`, {
          method: "POST",
          headers: {
            Cookie: cookie,
            Origin: APP_URL,
            "Content-Type": "application/json",
            "Idempotency-Key": `qr-${runId}-${i}`,
          },
          body: JSON.stringify({ token: qrToken }),
        });
        await res.text();
        return {
          status: res.status,
          replayed: res.headers.get("x-idempotent-replay") === "true",
        };
      }),
    );
    const actualCaptures = await db.capture.count({
      where: { encounterId: encounter.id },
    });

    // Scenario A & B: Mixed API traffic at 300 and 600 concurrent authenticated sessions
    const runMixedApiWave = async (n: number) => {
      const endpoints = [
        "/api/public",
        "/api/pokedex",
        "/api/gyms",
        "/api/rules",
        "/api/me",
        "/api/collection",
        "/api/learnsets/charizard",
        "/api/leaderboard",
      ];
      const started = performance.now();
      const resList: { ep: string; status: number; ms: number }[] = [];
      for (let offset = 0; offset < n; offset += 60) {
        const batch = await Promise.all(
          cookies.slice(offset, Math.min(n, offset + 60)).map(async (cookie, idx) => {
            const i = offset + idx;
            const ep = endpoints[i % endpoints.length];
            const t0 = performance.now();
            try {
              const res = await fetch(`${APP_URL}${ep}`, {
                headers: { Cookie: cookie },
              });
              await res.text();
              return { ep, status: res.status, ms: performance.now() - t0 };
            } catch {
              return { ep, status: 0, ms: performance.now() - t0 };
            }
          }),
        );
        resList.push(...batch);
      }
      const cached = resList
        .filter((r) => ["/api/public", "/api/pokedex", "/api/gyms", "/api/rules", "/api/learnsets/charizard"].includes(r.ep))
        .map((r) => r.ms);
      const authReads = resList
        .filter((r) => ["/api/me", "/api/collection", "/api/leaderboard"].includes(r.ep))
        .map((r) => r.ms);
      const statusCounts = resList.reduce(
        (acc, r) => ({ ...acc, [r.status]: (acc[r.status] || 0) + 1 }),
        {} as Record<number, number>,
      );
      return {
        concurrentUsers: n,
        wallMs: Math.round(performance.now() - started),
        cachedCatalogMs: {
          p50: percentile(cached, 0.5),
          p95: percentile(cached, 0.95),
          p99: percentile(cached, 0.99),
        },
        authReadMs: {
          p50: percentile(authReads, 0.5),
          p95: percentile(authReads, 0.95),
          p99: percentile(authReads, 0.99),
        },
        statusCounts,
        dbPool: await getDbPoolHealth(),
      };
    };

    console.log("Running Mixed API 300-user & 600-user waves...");
    const mixed300 = await runMixedApiWave(300);
    const mixed600 = await runMixedApiWave(600);

    // Scenario D: Battle saturation (150 simultaneous battles = 300 WS, then 300 simultaneous battles = 600 WS)
    console.log("Running Scenario D: 150 simultaneous battles...");
    const battles150 = await runBattleWave(150, runId);
    console.log("Running Scenario D: 300 simultaneous battles...");
    const battles300 = await runBattleWave(300, runId);

    // Scenario G: Failure injection — restart battle worker mid-battle and verify recovery
    console.log("Running Scenario G: Worker crash/restart recovery mid-battle...");
    const crashRecovery = await runCrashRecoveryTest(runId, workerRef);

    const summary = {
      timestamp: new Date().toISOString(),
      environment:
        "Local macOS Apple Silicon host, isolated PostgreSQL 16 (max_connections=100), Next.js production server (DB_POOL_LIMIT=20) + persistent Battle Worker (DB_POOL_LIMIT=15). Measured locally; not a cloud/tunnel guarantee.",
      scenarioC_qrBurst300: {
        requests: 300,
        wallMs: qrWallMs,
        p50Ms: percentile(qrResults.map((r) => r.ms), 0.5),
        p95Ms: percentile(qrResults.map((r) => r.ms), 0.95),
        p99Ms: percentile(qrResults.map((r) => r.ms), 0.99),
        statusCounts: qrResults.reduce(
          (acc, r) => ({ ...acc, [r.status]: (acc[r.status] || 0) + 1 }),
          {} as Record<number, number>,
        ),
        actualCapturesInDb: actualCaptures,
        idempotentReplaysConfirmed: replayResults.filter((r) => r.status === 200 && r.replayed).length,
      },
      scenarioA_mixed300: mixed300,
      scenarioB_mixed600: mixed600,
      scenarioD_battles150: battles150,
      scenarioD_battles300: battles300,
      scenarioG_workerRestartRecovery: crashRecovery,
    };

    await writeFile(
      "docs/production-load-results.json",
      JSON.stringify(summary, null, 2) + "\n",
    );
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    nextProc.kill("SIGTERM");
    workerRef.proc.kill("SIGTERM");
    await db.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
