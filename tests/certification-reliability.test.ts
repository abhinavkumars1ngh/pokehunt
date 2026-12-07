import { randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { describe, it, expect, afterAll } from "vitest";
import { SignJWT } from "jose";
import { WebSocket } from "ws";
import { db, withIdempotency, getDbPoolHealth } from "../src/lib/db";
import { casualSet, finishBattle } from "../src/lib/game";
import { allocatePokemonToLeader, saveGymDifficultyTeam, getGymReadinessOverview } from "../src/lib/gym-teams";

const TEST_BATTLE_PORT = 3495;
const TEST_APP_ORIGIN = "http://127.0.0.1:3494";
const TEST_BATTLE_WS = `ws://127.0.0.1:${TEST_BATTLE_PORT}`;
const TEST_BATTLE_HTTP = `http://127.0.0.1:${TEST_BATTLE_PORT}`;

async function waitForUrl(url: string, timeoutMs = 15000): Promise<Response> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return res;
    } catch {
      // still booting
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function spawnWorker(): ChildProcess {
  return spawn("node_modules/.bin/tsx", ["services/battle.ts"], {
    env: {
      ...process.env,
      APP_URL: TEST_APP_ORIGIN,
      BATTLE_HOST: "127.0.0.1",
      BATTLE_PORT: String(TEST_BATTLE_PORT),
      BATTLE_SERVICE_URL: TEST_BATTLE_WS,
      DB_POOL_LIMIT: "10",
    },
    stdio: "pipe",
    detached: true,
  });
}

async function killWorkerHard(proc: ChildProcess) {
  if (proc.exitCode !== null) return;
  try {
    if (proc.pid) process.kill(-proc.pid, "SIGKILL");
  } catch {
    try {
      proc.kill("SIGKILL");
    } catch {}
  }
  await new Promise<void>((resolve) => {
    proc.once("exit", () => resolve());
    setTimeout(resolve, 2000);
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

type WsMsg = Record<string, unknown>;

async function connectPlayer(battleId: string, slot: "p1" | "p2", userId: string) {
  const token = await signBattleToken(battleId, slot, userId);
  const ws = new WebSocket(TEST_BATTLE_WS, { origin: TEST_APP_ORIGIN });
  const inbox: WsMsg[] = [];
  const waiters: Array<(m: WsMsg) => void> = [];

  ws.on("message", (raw) => {
    const msg = JSON.parse(raw.toString()) as WsMsg;
    inbox.push(msg);
    for (let i = waiters.length - 1; i >= 0; i--) {
      waiters[i](msg);
    }
  });

  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => {
      ws.send(JSON.stringify({ type: "auth", token }));
      resolve();
    });
    ws.once("error", reject);
  });

  const waitFor = (predicate: (m: WsMsg) => boolean, label = "event", timeoutMs = 8000): Promise<WsMsg> => {
    const existing = inbox.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`WS waitFor timed out (${slot}:${label}) inbox=${JSON.stringify(inbox.slice(-3))}`)),
        timeoutMs,
      );
      const listener = (m: WsMsg) => {
        if (predicate(m)) {
          clearTimeout(timer);
          const idx = waiters.indexOf(listener);
          if (idx >= 0) waiters.splice(idx, 1);
          resolve(m);
        }
      };
      waiters.push(listener);
    });
  };

  const replay = await waitFor((m) => m.type === "replay");
  return { ws, inbox, waitFor, replay };
}

function extractLatestRequest(events: Array<{ data: string }>): { rqid: number; teamPreview?: boolean; forceSwitch?: boolean[] } {
  let latest: { rqid: number; teamPreview?: boolean; forceSwitch?: boolean[] } = { rqid: 0 };
  for (const ev of events) {
    for (const line of ev.data.split("\n")) {
      if (line.startsWith("|request|")) {
        const parsed = JSON.parse(line.slice(9)) as { rqid?: number; teamPreview?: boolean; forceSwitch?: boolean[] };
        if (typeof parsed.rqid === "number" && parsed.rqid > latest.rqid) {
          latest = { rqid: parsed.rqid, teamPreview: parsed.teamPreview, forceSwitch: parsed.forceSwitch };
        }
      }
    }
  }
  return latest;
}

describe("Production Certification: Concurrency, Idempotency & SIGKILL Battle Recovery", () => {
  const createdUserIds: string[] = [];
  const createdGymIds: string[] = [];

  afterAll(async () => {
    await db.idempotencyRecord.deleteMany({ where: { userId: { in: createdUserIds } } }).catch(() => {});
    for (const gymId of createdGymIds) {
      await db.battleEvent.deleteMany({ where: { battle: { gymId } } }).catch(() => {});
      await db.battleAction.deleteMany({ where: { battle: { gymId } } }).catch(() => {});
      await db.userBadge.deleteMany({ where: { gymId } }).catch(() => {});
      await db.battle.deleteMany({ where: { gymId } }).catch(() => {});
      await db.challenge.deleteMany({ where: { gymId } }).catch(() => {});
      await db.gym.delete({ where: { id: gymId } }).catch(() => {});
    }
    if (createdUserIds.length) {
      await db.points.deleteMany({ where: { userId: { in: createdUserIds } } }).catch(() => {});
      await db.user.deleteMany({ where: { id: { in: createdUserIds } } }).catch(() => {});
    }
  });

  it("serializes 10 simultaneous identical idempotent requests so fn() executes exactly once", async () => {
    const runId = randomUUID();
    const user = await db.user.create({
      data: {
        googleSub: `idem-race-${runId}`,
        email: `idem-race-${runId}@vitstudent.ac.in`,
        name: "Idempotency Racer",
      },
    });
    createdUserIds.push(user.id);

    const key = `race-key-${runId}`;
    let execCount = 0;

    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        withIdempotency(
          user.id,
          "test:concurrent-race",
          key,
          { pokemon: "eelektross", slot: 1 },
          async () => {
            execCount += 1;
            await new Promise((r) => setTimeout(r, 80));
            return { txId: `tx-${execCount}`, ok: true };
          },
        ),
      ),
    );

    expect(execCount).toBe(1);
    const fresh = results.filter((r) => !r.replayed);
    const replayed = results.filter((r) => r.replayed);
    expect(fresh).toHaveLength(1);
    expect(replayed).toHaveLength(9);
    for (const r of results) {
      expect(r.data).toEqual({ txId: "tx-1", ok: true });
    }

    // Reusing key with reordered JSON keys matches canonically
    const reordered = await withIdempotency(
      user.id,
      "test:concurrent-race",
      key,
      { slot: 1, pokemon: "eelektross" },
      async () => ({ txId: "should-not-run", ok: false }),
    );
    expect(reordered.replayed).toBe(true);
    expect(reordered.data).toEqual({ txId: "tx-1", ok: true });

    // Reusing same key with DIFFERENT payload must throw 409
    await expect(
      withIdempotency(
        user.id,
        "test:concurrent-race",
        key,
        { pokemon: "garchomp", slot: 1 },
        async () => ({ txId: "bad", ok: false }),
      ),
    ).rejects.toMatchObject({ status: 409 });

    // Failed execution releases the 102 reservation so subsequent retry succeeds
    const retryKey = `retry-key-${runId}`;
    let attempts = 0;
    await expect(
      withIdempotency(user.id, "test:retry-after-fail", retryKey, { x: 1 }, async () => {
        attempts++;
        throw new Error("transient boom");
      }),
    ).rejects.toThrow("transient boom");

    const recovered = await withIdempotency(
      user.id,
      "test:retry-after-fail",
      retryKey,
      { x: 1 },
      async () => {
        attempts++;
        return { recovered: true };
      },
    );
    expect(attempts).toBe(2);
    expect(recovered.replayed).toBe(false);
    expect(recovered.data).toEqual({ recovered: true });
  });

  it("recovers active battle across hard SIGKILL before turn resolution AND after missing BattleEvent write, with exact HP and zero duplicate badges", async () => {
    const runId = randomUUID();
    const [trainer, leader] = await Promise.all([
      db.user.create({
        data: {
          googleSub: `crash-t-${runId}`,
          email: `crash-t-${runId}@vitstudent.ac.in`,
          name: "Crash Trainer",
        },
      }),
      db.user.create({
        data: {
          googleSub: `crash-l-${runId}`,
          email: `crash-l-${runId}@vitstudent.ac.in`,
          name: "Crash Leader",
          role: "GYM_LEADER",
        },
      }),
    ]);
    createdUserIds.push(trainer.id, leader.id);

    const gym = await db.gym.create({
      data: {
        name: `Crash Gym ${runId.slice(-5)}`,
        type: "Electric",
        description: "Crash recovery test gym",
        badgeName: "Resilience Badge",
        roster: ["eelektross", "snorlax"],
        team: [casualSet("eelektross"), casualSet("snorlax")] as never,
        leaderId: leader.id,
      },
    });
    createdGymIds.push(gym.id);

    const challenge = await db.challenge.create({
      data: { trainerId: trainer.id, gymId: gym.id, status: "ACCEPTED" },
    });
    const battle = await db.battle.create({
      data: {
        challengeId: challenge.id,
        gymId: gym.id,
        trainerId: trainer.id,
        leaderId: leader.id,
        difficulty: "HARD",
        trainerTeam: [casualSet("garchomp"), casualSet("charizard")] as never,
        leaderTeam: [casualSet("eelektross"), casualSet("snorlax")] as never,
      },
    });

    let worker1 = spawnWorker();
    let worker2: ChildProcess | null = null;
    let worker3: ChildProcess | null = null;
    try {
      await waitForUrl(`${TEST_BATTLE_HTTP}/ready`);

      // Connect both players to worker 1
      const c1p1 = await connectPlayer(battle.id, "p1", trainer.id);
      const c1p2 = await connectPlayer(battle.id, "p2", leader.id);
      const waitForReq = async (client: Awaited<ReturnType<typeof connectPlayer>>) => {
        const fromReplay = extractLatestRequest((client.replay.events as Array<{ data: string }>) || []);
        if (fromReplay.rqid > 0) return fromReplay;
        await client.waitFor((m) => m.type === "event" && String(m.data).includes("|request|"));
        const allEv = [
          ...((client.replay.events as Array<{ data: string }>) || []),
          ...client.inbox.filter((m) => m.type === "event").map((m) => ({ data: String(m.data) })),
        ];
        return extractLatestRequest(allEv);
      };
      let p1Req = await waitForReq(c1p1);
      let p2Req = await waitForReq(c1p2);
      expect(p1Req.rqid).toBeGreaterThan(0);

      // Complete Team Preview if format uses team preview
      if (p1Req.teamPreview) {
        c1p1.ws.send(JSON.stringify({ type: "choice", choice: "team 12", rqid: p1Req.rqid }));
        c1p2.ws.send(JSON.stringify({ type: "choice", choice: "team 12", rqid: p2Req.rqid }));
        await c1p1.waitFor((m) => m.type === "event" && String(m.data).includes('"rqid":2'), "p1-rqid2");
        await c1p2.waitFor((m) => m.type === "event" && String(m.data).includes('"rqid":2'), "p2-rqid2");
        p1Req = extractLatestRequest([
          ...((c1p1.replay.events as Array<{ data: string }>) || []),
          ...c1p1.inbox.filter((m) => m.type === "event").map((m) => ({ data: String(m.data) })),
        ]);
      }

      // Crash Point 1: p1 submits Turn 1 move 1 and receives accepted, then worker1 is hard SIGKILLed BEFORE p2 acts!
      c1p1.ws.send(JSON.stringify({ type: "choice", choice: "move 1", rqid: p1Req.rqid }));
      const acc1 = await c1p1.waitFor((m) => m.type === "accepted" && m.rqid === p1Req.rqid);
      expect(acc1.rqid).toBe(p1Req.rqid);

      // Duplicate submission of same rqid must return replayed: true
      c1p1.ws.send(JSON.stringify({ type: "choice", choice: "move 1", rqid: p1Req.rqid }));
      const dupAcc = await c1p1.waitFor((m) => m.type === "accepted" && m.replayed === true);
      expect(dupAcc.replayed).toBe(true);

      c1p1.ws.close();
      c1p2.ws.close();
      await killWorkerHard(worker1);

      // Boot worker2: must recover battle from prngSeed + inputLog BEFORE /ready returns 200
      worker2 = spawnWorker();
      const readyRes2 = await waitForUrl(`${TEST_BATTLE_HTTP}/ready`);
      const readyJson2 = (await readyRes2.json()) as { ok: boolean; recovered: number };
      expect(readyJson2.ok).toBe(true);
      expect(readyJson2.recovered).toBeGreaterThanOrEqual(1);

      // Reconnect both players: p1's committed move must still be waiting; p2 now submits move 1 to resolve Turn 1
      const c2p1 = await connectPlayer(battle.id, "p1", trainer.id);
      const c2p2 = await connectPlayer(battle.id, "p2", leader.id);
      const p2Rqid1 = extractLatestRequest(c2p2.replay.events as Array<{ data: string }>).rqid;
      expect(p2Rqid1).toBeGreaterThan(0);

      // Stale rqid rejection check
      c2p2.ws.send(JSON.stringify({ type: "choice", choice: "move 1", rqid: p2Rqid1 + 99 }));
      const staleErr = await c2p2.waitFor((m) => m.type === "error");
      expect(String(staleErr.message)).toContain("Stale turn");

      // Valid p2 move resolves Turn 1 (either |turn|2 or |faint| + forced switch)!
      c2p2.ws.send(JSON.stringify({ type: "choice", choice: "move 1", rqid: p2Rqid1 }));
      const turn1EvP1 = await c2p1.waitFor(
        (m) => m.type === "event" && (String(m.data).includes("|turn|2") || String(m.data).includes("|faint|")),
        "p1-turn1-resolve",
      );
      const turn1EvP2 = await c2p2.waitFor(
        (m) => m.type === "event" && (String(m.data).includes("|turn|2") || String(m.data).includes("|faint|")),
        "p2-turn1-resolve",
      );
      // Wait for post-turn |request| (rqid 3) on both sides
      await c2p1.waitFor((m) => m.type === "event" && String(m.data).includes('"rqid":3'), "p1-rqid3");
      await c2p2.waitFor((m) => m.type === "event" && String(m.data).includes('"rqid":3'), "p2-rqid3");

      // Exact HP consistency between p1 and p2
      expect(turn1EvP1.activeHp).toEqual(turn1EvP2.activeHp);
      const hpBeforeCrash2 = turn1EvP1.activeHp;

      c2p1.ws.close();
      c2p2.ws.close();
      await killWorkerHard(worker2);

      // Crash Point 2: Simulate SIGKILL right AFTER inputLog commit and BEFORE latest BattleEvent DB write
      // (while also testing recovery during forced replacement!)
      const latestEvents = await db.battleEvent.findMany({
        where: { battleId: battle.id },
        orderBy: { id: "desc" },
        take: 2,
      });
      await db.battleEvent.deleteMany({
        where: { id: { in: latestEvents.map((e) => e.id) } },
      });

      // Boot worker3: must reconstruct missing BattleEvent rows from prngSeed + inputLog!
      worker3 = spawnWorker();
      await waitForUrl(`${TEST_BATTLE_HTTP}/ready`);

      const c3p1 = await connectPlayer(battle.id, "p1", trainer.id);
      const c3p2 = await connectPlayer(battle.id, "p2", leader.id);

      // Recovered activeHp must match exact pre-crash HP!
      expect(c3p1.replay.activeHp).toEqual(hpBeforeCrash2);
      expect(c3p2.replay.activeHp).toEqual(hpBeforeCrash2);

      // And Turn 1 outcome + rqid 3 must be reconstructed in replay history!
      const p1AllData = (c3p1.replay.events as Array<{ data: string }>).map((e) => e.data).join("\n");
      expect(p1AllData.includes("|turn|2") || p1AllData.includes("|faint|")).toBe(true);

      // If forced replacement is active, verify p2 can submit switch 2 after SIGKILL recovery and reach Turn 2!
      const p2AfterCrash = extractLatestRequest(c3p2.replay.events as Array<{ data: string }>);
      if (p2AfterCrash.forceSwitch?.some(Boolean)) {
        c3p2.ws.send(JSON.stringify({ type: "choice", choice: "switch 2", rqid: p2AfterCrash.rqid }));
        await c3p1.waitFor((m) => m.type === "event" && String(m.data).includes("|turn|2"), "p1-after-force-switch");
        await c3p2.waitFor((m) => m.type === "event" && String(m.data).includes("|turn|2"), "p2-after-force-switch");
      }

      // Confirm difficulty preserved in DB
      const dbBattle = await db.battle.findUniqueOrThrow({ where: { id: battle.id } });
      expect(dbBattle.difficulty).toBe("HARD");

      c3p1.ws.close();
      c3p2.ws.close();
      await killWorkerHard(worker3);

      // Crash Point 3: Concurrent finishBattle calls must never double-award badge or points
      await Promise.all([
        finishBattle(battle.id, trainer.id),
        finishBattle(battle.id, trainer.id),
        finishBattle(battle.id, trainer.id),
        finishBattle(battle.id, trainer.id),
        finishBattle(battle.id, trainer.id),
      ]);
      const [badgeCount, pointsCount] = await Promise.all([
        db.userBadge.count({ where: { userId: trainer.id, gymId: gym.id } }),
        db.points.count({ where: { source: `badge:${gym.id}:${trainer.id}` } }),
      ]);
      expect(badgeCount).toBe(1);
      expect(pointsCount).toBe(1);
    } finally {
      await killWorkerHard(worker1);
      if (worker2) await killWorkerHard(worker2);
      if (worker3) await killWorkerHard(worker3);
    }
  }, 40000);

  it("handles abandoned 102 idempotency reservations after crash without permanently blocking retries", async () => {
    const runId = randomUUID();
    const user = await db.user.create({
      data: {
        googleSub: `idem-crash-${runId}`,
        email: `idem-crash-${runId}@vitstudent.ac.in`,
        name: "Idempotency Crash",
      },
    });
    createdUserIds.push(user.id);

    const key = `abandoned-key-${runId}`;
    // Simulate process crash right after claiming 102 lock (expired 1s ago)
    await db.idempotencyRecord.create({
      data: {
        userId: user.id,
        operation: "test:crash-recovery",
        key,
        requestHash: "stale-hash",
        statusCode: 102,
        response: {},
        expiresAt: new Date(Date.now() - 1000),
      },
    });

    const recovered = await withIdempotency(
      user.id,
      "test:crash-recovery",
      key,
      { action: "retry-after-crash" },
      async () => ({ ok: true, recovered: true }),
    );
    expect(recovered.replayed).toBe(false);
    expect(recovered.data).toEqual({ ok: true, recovered: true });
  });

  it("allows two independent leaders of the same gym to maintain isolated Easy/Medium/Hard teams and battle simultaneously", async () => {
    const runId = randomUUID();
    const [admin, l1, l2, t1, t2] = await Promise.all([
      db.user.create({ data: { googleSub: `dl-a-${runId}`, email: `dl-a-${runId}@vitstudent.ac.in`, name: "Admin", role: "ADMIN" } }),
      db.user.create({ data: { googleSub: `dl-l1-${runId}`, email: `dl-l1-${runId}@vitstudent.ac.in`, name: "Leader 1", role: "GYM_LEADER" } }),
      db.user.create({ data: { googleSub: `dl-l2-${runId}`, email: `dl-l2-${runId}@vitstudent.ac.in`, name: "Leader 2", role: "GYM_LEADER" } }),
      db.user.create({ data: { googleSub: `dl-t1-${runId}`, email: `dl-t1-${runId}@vitstudent.ac.in`, name: "Trainer 1" } }),
      db.user.create({ data: { googleSub: `dl-t2-${runId}`, email: `dl-t2-${runId}@vitstudent.ac.in`, name: "Trainer 2" } }),
    ]);
    createdUserIds.push(admin.id, l1.id, l2.id, t1.id, t2.id);

    const gym = await db.gym.create({
      data: {
        name: `Dual Leader Gym ${runId.slice(-5)}`,
        type: "Electric",
        description: "Two independent leaders",
        badgeName: "Dual Badge",
        leaderId: l1.id,
        coLeaderId: l2.id,
        available: true,
        roster: ["eelektross", "pikachu", "raichu"],
        team: [casualSet("eelektross")] as never,
      },
    });
    createdGymIds.push(gym.id);

    const alloc1 = await allocatePokemonToLeader(admin.id, l1.id, ["eelektross", "garchomp", "charizard"], {
      operationId: `dl-op1-${runId}`,
      reason: "Leader 1 allocation",
    });
    const alloc2 = await allocatePokemonToLeader(admin.id, l2.id, ["snorlax", "dragonite", "scizor"], {
      operationId: `dl-op2-${runId}`,
      reason: "Leader 2 allocation",
    });

    // Each leader saves their own independent EASY, MEDIUM, HARD teams for the SAME gym
    for (const diff of ["EASY", "MEDIUM", "HARD"] as const) {
      await saveGymDifficultyTeam(
        l1.id,
        diff,
        alloc1.captures.map((c) => ({ captureId: c.id })),
      );
      await saveGymDifficultyTeam(
        l2.id,
        diff,
        alloc2.captures.map((c) => ({ captureId: c.id })),
      );
    }

    // Both leaders start simultaneous ACTIVE battles in the SAME gym without interference!
    const [ch1, ch2] = await Promise.all([
      db.challenge.create({ data: { trainerId: t1.id, gymId: gym.id, status: "ACCEPTED" } }),
      db.challenge.create({ data: { trainerId: t2.id, gymId: gym.id, status: "ACCEPTED" } }),
    ]);
    const [b1, b2] = await Promise.all([
      db.battle.create({
        data: {
          challengeId: ch1.id,
          gymId: gym.id,
          trainerId: t1.id,
          leaderId: l1.id,
          status: "ACTIVE",
          difficulty: "EASY",
          trainerTeam: [casualSet("garchomp")] as never,
          leaderTeam: [casualSet("eelektross")] as never,
        },
      }),
      db.battle.create({
        data: {
          challengeId: ch2.id,
          gymId: gym.id,
          trainerId: t2.id,
          leaderId: l2.id,
          status: "ACTIVE",
          difficulty: "HARD",
          trainerTeam: [casualSet("charizard")] as never,
          leaderTeam: [casualSet("snorlax")] as never,
        },
      }),
    ]);
    expect(b1.gymId).toBe(gym.id);
    expect(b2.gymId).toBe(gym.id);
    expect(b1.leaderId).not.toBe(b2.leaderId);

    const readiness = await getGymReadinessOverview();
    const found = readiness.gyms.find((g) => g.id === gym.id);
    expect(found).toBeDefined();
    expect(found?.primaryLeader?.ready).toBe(true);
    expect(found?.coLeader?.ready).toBe(true);
    expect(found?.ready).toBe(true);
  });

  it("reports global PostgreSQL connection budget within safe threshold", async () => {
    const health = await getDbPoolHealth();
    expect(health.maxConnections).toBeGreaterThanOrEqual(50);
    expect(health.instanceTotal).toBeLessThan(health.maxConnections * 0.8);
    expect(health.utilizationPct).toBeLessThan(80);
  });
});
