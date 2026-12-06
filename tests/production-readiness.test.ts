import { randomUUID } from "node:crypto";
import { beforeAll, afterAll, beforeEach, describe, it, expect } from "vitest";
import { BattleStream, getPlayerStreams, Teams } from "pokemon-showdown";
import { db, withIdempotency, getDbPoolHealth } from "../src/lib/db";
import { memoryRateLimit } from "../src/lib/auth";
import { CoalescingCache } from "../src/lib/metrics";
import { claim, casualSet } from "../src/lib/game";
import { newToken, hashToken } from "../src/lib/security";

const prefix = "prod-ready-" + randomUUID();
let userA: string;
let userB: string;
let leaderA: string;
let gymId: string;

beforeAll(async () => {
  if (!process.env.DATABASE_URL?.includes("pokehunt_codex_test")) {
    throw new Error("Tests require isolated test database");
  }
  userA = (
    await db.user.create({
      data: {
        googleSub: prefix + "-a",
        email: `${prefix}-a@vitstudent.ac.in`,
        name: "Prod Trainer A",
      },
    })
  ).id;
  userB = (
    await db.user.create({
      data: {
        googleSub: prefix + "-b",
        email: `${prefix}-b@vitstudent.ac.in`,
        name: "Prod Trainer B",
      },
    })
  ).id;
  leaderA = (
    await db.user.create({
      data: {
        googleSub: prefix + "-leader",
        email: `${prefix}-leader@vitstudent.ac.in`,
        name: "Prod Leader A",
        role: "GYM_LEADER",
      },
    })
  ).id;
  gymId = (
    await db.gym.create({
      data: {
        name: "Prod Gym " + prefix.slice(-6),
        type: "Electric",
        description: "Production test gym",
        badgeName: "Prod Badge",
        leaderId: leaderA,
        available: true,
        roster: ["pikachu", "charizard"],
        team: [casualSet("pikachu")] as never,
      },
    })
  ).id;
});

beforeEach(async () => {
  await db.event.update({
    where: { id: "campus" },
    data: { phase: "HUNTING", paused: false },
  });
});

afterAll(async () => {
  await db.$disconnect();
});

describe("Production readiness invariants", () => {
  it("enforces database-backed idempotency keys and rejects payload conflicts", async () => {
    const key = "idem-" + randomUUID();
    let executions = 0;
    const first = await withIdempotency(
      userA,
      "test.op",
      key,
      { a: 1 },
      async () => {
        executions++;
        return { ok: true, seq: executions };
      },
    );
    expect(first.replayed).toBe(false);
    expect(first.data).toEqual({ ok: true, seq: 1 });

    // Retry with identical payload replays without re-executing
    const second = await withIdempotency(
      userA,
      "test.op",
      key,
      { a: 1 },
      async () => {
        executions++;
        return { ok: true, seq: executions };
      },
    );
    expect(second.replayed).toBe(true);
    expect(second.data).toEqual({ ok: true, seq: 1 });
    expect(executions).toBe(1);

    // Reuse of same key with conflicting payload fails with 409
    await expect(
      withIdempotency(userA, "test.op", key, { a: 2 }, async () => ({
        ok: true,
      })),
    ).rejects.toThrow(/different request payload/i);
  });

  it("enforces one active/queued battle per gym leader and per trainer at the database level", async () => {
    const c1 = await db.challenge.create({
      data: { trainerId: userA, gymId, status: "ACCEPTED" },
    });
    const c2 = await db.challenge.create({
      data: { trainerId: userB, gymId, status: "ACCEPTED" },
    });
    const b1 = await db.battle.create({
      data: {
        challengeId: c1.id,
        gymId,
        trainerId: userA,
        leaderId: leaderA,
        trainerTeam: [casualSet("pikachu")] as never,
        leaderTeam: [casualSet("charizard")] as never,
        status: "ACTIVE",
      },
    });
    // Attempting a second simultaneous ACTIVE battle for leaderA MUST be rejected by PostgreSQL partial unique index
    await expect(
      db.battle.create({
        data: {
          challengeId: c2.id,
          gymId,
          trainerId: userB,
          leaderId: leaderA,
          trainerTeam: [casualSet("pikachu")] as never,
          leaderTeam: [casualSet("charizard")] as never,
          status: "QUEUED",
        },
      }),
    ).rejects.toThrow();

    // Clean up b1 to FINISHED so leaderA can accept the next battle
    await db.battle.update({
      where: { id: b1.id },
      data: { status: "FINISHED" },
    });
    const b2 = await db.battle.create({
      data: {
        challengeId: c2.id,
        gymId,
        trainerId: userB,
        leaderId: leaderA,
        trainerTeam: [casualSet("pikachu")] as never,
        leaderTeam: [casualSet("charizard")] as never,
        status: "QUEUED",
      },
    });
    expect(b2.status).toBe("QUEUED");
    await db.battle.update({
      where: { id: b2.id },
      data: { status: "CANCELLED" },
    });
  });

  it("enforces BattleAction uniqueness per (battleId, slot, rqid)", async () => {
    const c = await db.challenge.create({
      data: { trainerId: userA, gymId, status: "ACCEPTED" },
    });
    const b = await db.battle.create({
      data: {
        challengeId: c.id,
        gymId,
        trainerId: userA,
        leaderId: leaderA,
        trainerTeam: [casualSet("pikachu")] as never,
        leaderTeam: [casualSet("charizard")] as never,
        status: "FINISHED",
      },
    });
    await db.battleAction.create({
      data: {
        battleId: b.id,
        slot: "p1",
        rqid: 1,
        choice: "team 1",
        userId: userA,
      },
    });
    await expect(
      db.battleAction.create({
        data: {
          battleId: b.id,
          slot: "p1",
          rqid: 1,
          choice: "team 1",
          userId: userA,
        },
      }),
    ).rejects.toThrow();
  });

  it("deterministically restores BattleStream mid-battle state via prngSeed and inputLog", async () => {
    const seed: [number, number, number, number] = [101, 202, 303, 404];
    const p1 = [casualSet("snorlax")];
    const p2 = [casualSet("blastoise")];
    const init =
      `>start ${JSON.stringify({ formatid: "gen9ou", seed })}\n` +
      `>player p1 ${JSON.stringify({ name: "Trainer", team: Teams.pack(p1) })}\n` +
      `>player p2 ${JSON.stringify({ name: "Leader", team: Teams.pack(p2) })}`;

    const stream1 = new BattleStream();
    const s1 = getPlayerStreams(stream1);
    for (const k of ["p1", "p2", "omniscient", "spectator", "p3", "p4"] as const) {
      void (async () => {
        for await (const _ of s1[k]) void _;
      })();
    }
    const inputLog = [">p1 team 1", ">p2 team 1", ">p1 move 1", ">p2 move 1"];
    await stream1.write([init, ...inputLog].join("\n"));
    await new Promise((r) => setTimeout(r, 30));

    const snap1 = {
      turn: stream1.battle!.turn,
      p1Hp: stream1.battle!.p1.active[0]?.hp,
      p2Hp: stream1.battle!.p2.active[0]?.hp,
      p1Pp: stream1.battle!.p1.active[0]?.moveSlots[0]?.pp,
      p2Pp: stream1.battle!.p2.active[0]?.moveSlots[0]?.pp,
    };
    try { await stream1.destroy(); } catch {}

    // Simulate worker crash and deterministic recovery in a brand new BattleStream
    const stream2 = new BattleStream();
    const s2 = getPlayerStreams(stream2);
    for (const k of ["p1", "p2", "omniscient", "spectator", "p3", "p4"] as const) {
      void (async () => {
        for await (const _ of s2[k]) void _;
      })();
    }
    await stream2.write([init, ...inputLog].join("\n"));
    await new Promise((r) => setTimeout(r, 30));

    const snap2 = {
      turn: stream2.battle!.turn,
      p1Hp: stream2.battle!.p1.active[0]?.hp,
      p2Hp: stream2.battle!.p2.active[0]?.hp,
      p1Pp: stream2.battle!.p1.active[0]?.moveSlots[0]?.pp,
      p2Pp: stream2.battle!.p2.active[0]?.moveSlots[0]?.pp,
    };
    try { await stream2.destroy(); } catch {}

    expect(snap2).toEqual(snap1);
    expect(snap2.turn).toBeGreaterThanOrEqual(1);
  });

  it("handles a 40-trainer simultaneous QR capture burst on one encounter without global lock contention", async () => {
    const token = newToken();
    const enc = await db.encounter.create({
      data: {
        speciesId: "pikachu",
        tokenHash: hashToken(token),
        location: "Burst plaza",
        createdBy: userA,
        maxClaims: 40,
      },
    });
    const trainers = await Promise.all(
      Array.from({ length: 40 }, (_, i) =>
        db.user.create({
          data: {
            googleSub: `${prefix}-burst-${i}`,
            email: `${prefix}-burst-${i}@vitstudent.ac.in`,
            name: `Burst Trainer ${i}`,
          },
        }),
      ),
    );
    const results = await Promise.all(trainers.map((t) => claim(t.id, token)));
    expect(results.filter((r) => !r.alreadyCaught)).toHaveLength(40);
    const refreshed = await db.encounter.findUniqueOrThrow({
      where: { id: enc.id },
    });
    expect(refreshed.claims).toBe(40);
    // 41st trainer must be rejected
    await expect(claim(userB, token)).rejects.toThrow(/claimed/i);
  });

  it("coalesces concurrent cache reads via singleflight and invalidates cleanly", async () => {
    const cache = new CoalescingCache(50);
    let loads = 0;
    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        cache.getOrLoad("shared:key", 5000, async () => {
          loads++;
          await new Promise((r) => setTimeout(r, 20));
          return { ok: true, loads };
        }),
      ),
    );
    expect(loads).toBe(1);
    expect(results.every((r) => r.loads === 1)).toBe(true);
    cache.invalidate("shared:");
    const after = await cache.getOrLoad("shared:key", 5000, async () => {
      loads++;
      return { ok: true, loads };
    });
    expect(loads).toBe(2);
    expect(after.loads).toBe(2);
  });

  it("enforces fast in-memory rate limits with Retry-After headers and reports DB pool health", async () => {
    const rlKey = `test-rl-${randomUUID()}`;
    for (let i = 0; i < 5; i++) memoryRateLimit(rlKey, 5, 10000);
    let err: unknown;
    try {
      memoryRateLimit(rlKey, 5, 10000);
    } catch (e) {
      err = e;
    }
    expect(err).toBeDefined();
    expect((err as { status?: number }).status).toBe(429);
    expect((err as { headers?: Record<string, string> }).headers?.["Retry-After"]).toBeTruthy();

    const pool = await getDbPoolHealth();
    expect(pool.total).toBeGreaterThanOrEqual(1);
  });
});
