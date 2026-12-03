import { beforeAll, afterAll, beforeEach, describe, it, expect } from "vitest";
import { BattleStream, getPlayerStreams, Teams } from "pokemon-showdown";
import { db } from "../src/lib/db";
import { validIdentity, newToken, hashToken } from "../src/lib/security";
import { parseEncounter } from "../src/lib/qr";
import {
  claim,
  gymBattlesOpen,
  casualSet,
  validateSets,
  ownedSets,
  finishBattle,
  FORMAT,
} from "../src/lib/game";
import { randomUUID } from "node:crypto";
const prefix = "unit-" + randomUUID();
let userId: string;
let otherId: string;
beforeAll(async () => {
  if (!process.env.DATABASE_URL?.includes("pokehunt_codex_test"))
    throw new Error("Tests require isolated test database");
  userId = (
    await db.user.create({
      data: {
        googleSub: prefix,
        email: `${prefix}@vitstudent.ac.in`,
        name: "Unit trainer",
      },
    })
  ).id;
  otherId = (
    await db.user.create({
      data: {
        googleSub: prefix + "2",
        email: `${prefix}2@vitstudent.ac.in`,
        name: "Unit trainer 2",
      },
    })
  ).id;
});
beforeEach(async () => {
  await db.event.update({
    where: { id: "campus" },
    data: { phase: "HUNTING", paused: false, huntingOverlap: false },
  });
});
afterAll(async () => {
  await db.$disconnect();
});
async function encounter(overrides: Record<string, unknown> = {}) {
  const token = newToken();
  const e = await db.encounter.create({
    data: {
      speciesId: "pikachu",
      location: "Test only",
      createdBy: userId,
      tokenHash: hashToken(token),
      ...overrides,
    },
  });
  return { token, ...e };
}
describe("identity verification", () => {
  const good = {
    sub: "123",
    email: "student@vitstudent.ac.in",
    email_verified: true,
    hd: "vitstudent.ac.in",
  };
  it("accepts exact verified Workspace identity", () =>
    expect(validIdentity(good)).toBe(true));
  it.each([
    "a@gmail.com",
    "a@vit.ac.in",
    "a@vitstudent.ac.in.attacker.com",
    "a@@vitstudent.ac.in",
  ])("rejects %s", (email) =>
    expect(validIdentity({ ...good, email })).toBe(false),
  );
  it("rejects unverified email, absent hd and absent sub", () => {
    expect(validIdentity({ ...good, email_verified: false })).toBe(false);
    expect(validIdentity({ ...good, hd: undefined })).toBe(false);
    expect(validIdentity({ ...good, sub: "" })).toBe(false);
  });
});
describe("QR contents", () => {
  it("accepts official URLs, raw secrets and text payloads", () => {
    const t = newToken();
    for (const input of [t, `POKEHUNT:${t}`, `https://hunt.test/catch/${t}`])
      expect(parseEncounter(input, "https://hunt.test")).toBe(t);
  });
  it("rejects malicious and arbitrary destinations", () => {
    const t = newToken();
    for (const input of [
      `https://evil.test/catch/${t}`,
      `https://hunt.test.evil.test/catch/${t}`,
      `https://hunt.test/catch/${t}?x=1`,
      "javascript:alert(1)",
      "POKEHUNT:25",
      `https://u:p@hunt.test/catch/${t}`,
    ])
      expect(parseEncounter(input, "https://hunt.test")).toBeNull();
  });
  it("hashes without persisting raw secrets", () => {
    const t = newToken();
    expect(hashToken(t)).not.toContain(t);
    expect(hashToken(t)).toHaveLength(64);
  });
});
describe("transactional captures", () => {
  it("captures and persists exactly one award", async () => {
    const e = await encounter();
    const r = await claim(userId, e.token);
    expect(r.alreadyCaught).toBe(false);
    expect(
      await db.points.count({ where: { source: `capture:${r.capture.id}` } }),
    ).toBe(1);
  });
  it("is idempotent under simultaneous requests", async () => {
    const e = await encounter();
    const r = await Promise.all(
      Array.from({ length: 8 }, () => claim(userId, e.token)),
    );
    expect(r.filter((x) => !x.alreadyCaught)).toHaveLength(1);
    expect(await db.capture.count({ where: { encounterId: e.id } })).toBe(1);
    expect(
      (await db.encounter.findUniqueOrThrow({ where: { id: e.id } })).claims,
    ).toBe(1);
  });
  it("does not exceed global capacity", async () => {
    const e = await encounter({ maxClaims: 1 });
    const results = await Promise.allSettled([
      claim(userId, e.token),
      claim(otherId, e.token),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await db.capture.count({ where: { encounterId: e.id } })).toBe(1);
  });
  it.each([
    { active: false },
    { expiresAt: new Date(0) },
    { startsAt: new Date(Date.now() + 60000) },
    { maxClaims: 1, claims: 1 },
  ])("rejects unavailable encounter %j", async (config) => {
    const e = await encounter(config);
    await expect(claim(userId, e.token)).rejects.toThrow();
  });
  it("rejects wrong phase and emergency pause", async () => {
    const e = await encounter();
    await db.event.update({
      where: { id: "campus" },
      data: { phase: "REGISTRATION" },
    });
    await expect(claim(userId, e.token)).rejects.toThrow("not open");
    await db.event.update({
      where: { id: "campus" },
      data: { phase: "HUNTING", paused: true },
    });
    await expect(claim(userId, e.token)).rejects.toThrow("paused");
  });
  it("rejects invalid, rotated and revoked secrets", async () => {
    await expect(claim(userId, newToken())).rejects.toThrow("Invalid");
    const e = await encounter();
    await db.encounter.update({
      where: { id: e.id },
      data: { tokenHash: hashToken(newToken()) },
    });
    await expect(claim(userId, e.token)).rejects.toThrow("Invalid");
  });
  it("checks account eligibility", async () => {
    const e = await encounter();
    await db.user.update({
      where: { id: otherId },
      data: { registered: false },
    });
    await expect(claim(otherId, e.token)).rejects.toThrow("eligible");
    await db.user.update({
      where: { id: otherId },
      data: { registered: true },
    });
  });
});
describe("Showdown legal teams", () => {
  it("validates all seeded casual sets", async () => {
    for (const p of await db.eventPokemon.findMany()) {
      expect(() => validateSets([casualSet(p.speciesId)])).not.toThrow();
    }
  });
  it("rejects illegal moves, abilities, EVs and size", () => {
    const set = casualSet("pikachu");
    expect(() => validateSets([{ ...set, moves: ["Roar of Time"] }])).toThrow();
    expect(() => validateSets([{ ...set, ability: "Wonder Guard" }])).toThrow();
    expect(() =>
      validateSets([
        {
          ...set,
          evs: { hp: 252, atk: 252, def: 252, spa: 252, spd: 252, spe: 252 },
        },
      ]),
    ).toThrow();
    expect(() => validateSets(Array(7).fill(set))).toThrow();
  });
  it("rejects unowned captures", async () => {
    const e = await encounter();
    const result = await claim(userId, e.token);
    await expect(ownedSets(otherId, [result.capture.id])).rejects.toThrow(
      "belong",
    );
    expect(await ownedSets(userId, [result.capture.id])).toHaveLength(1);
  });
  it("completes an actual simulator battle using private player requests", async () => {
    const stream = new BattleStream();
    const streams = getPlayerStreams(stream);
    let winner = "";
    let requests = 0;
    const players = (["p1", "p2"] as const).map((slot) =>
      (async () => {
        for await (const chunk of streams[slot])
          for (const line of chunk.split("\n")) {
            if (line.startsWith("|request|")) {
              const r = JSON.parse(line.slice(9));
              requests++;
              if (r.wait) continue;
              if (r.teamPreview) await streams[slot].write("team 1");
              else if (r.forceSwitch)
                await streams[slot].write(
                  `switch ${r.side.pokemon.findIndex((p: { condition: string; active: boolean }) => !p.condition.includes("fnt") && !p.active) + 1}`,
                );
              else
                await streams[slot].write(
                  `move ${r.active[0].moves.findIndex((m: { disabled: boolean; pp: number }) => !m.disabled && m.pp > 0) + 1}`,
                );
            }
            if (line.startsWith("|win|")) winner = line.slice(5);
          }
      })(),
    );
    for (const key of ["omniscient", "spectator", "p3", "p4"] as const)
      void (async () => {
        for await (const _ of streams[key]) void _;
      })();
    await stream.write(
      `>start ${JSON.stringify({ formatid: FORMAT, seed: [1, 2, 3, 4] })}\n>player p1 ${JSON.stringify({ name: "Trainer", team: Teams.pack([casualSet("pikachu")]) })}\n>player p2 ${JSON.stringify({ name: "Leader", team: Teams.pack([casualSet("squirtle")]) })}`,
    );
    await Promise.all(players);
    expect(winner).toBeTruthy();
    expect(requests).toBeGreaterThan(2);
  });
});
describe("authoritative rewards", () => {
  it("awards a badge once despite concurrent result delivery", async () => {
    const gym = await db.gym.create({
      data: {
        name: "Test gym",
        type: "Water",
        description: "Test",
        badgeName: "Test badge",
        roster: ["squirtle"],
        team: [casualSet("squirtle")] as never,
      },
    });
    const c = await db.challenge.create({
      data: { trainerId: userId, gymId: gym.id, status: "ACCEPTED" },
    });
    const battle = await db.battle.create({
      data: {
        challengeId: c.id,
        gymId: gym.id,
        trainerId: userId,
        leaderId: otherId,
        trainerTeam: [casualSet("pikachu")] as never,
        leaderTeam: [casualSet("squirtle")] as never,
        status: "ACTIVE",
      },
    });
    await Promise.all([
      finishBattle(battle.id, userId),
      finishBattle(battle.id, userId),
    ]);
    expect(await db.userBadge.count({ where: { userId, gymId: gym.id } })).toBe(
      1,
    );
    expect(
      await db.points.count({ where: { source: `badge:${gym.id}:${userId}` } }),
    ).toBe(1);
    const snapshot = await db.battle.findUniqueOrThrow({
      where: { id: battle.id },
    });
    expect(snapshot.trainerTeam).toEqual([casualSet("pikachu")]);
  });
  it("rejects forged winners", async () => {
    const gym = await db.gym.findFirstOrThrow();
    const c = await db.challenge.create({
      data: { trainerId: userId, gymId: gym.id },
    });
    const b = await db.battle.create({
      data: {
        challengeId: c.id,
        gymId: gym.id,
        trainerId: userId,
        leaderId: otherId,
        trainerTeam: [],
        leaderTeam: [],
        status: "ACTIVE",
      },
    });
    await expect(finishBattle(b.id, "attacker")).rejects.toThrow(
      "Invalid winner",
    );
    expect(
      (await db.battle.findUniqueOrThrow({ where: { id: b.id } })).status,
    ).toBe("ACTIVE");
  });
});

it("allocates six distinct station catches under concurrent scans and never rerolls on a repeat", async () => {
  const stations = await Promise.all(Array.from({length:6},()=>encounter({randomPool:true})));
  const draws = await Promise.all(stations.map(s=>claim(otherId,s.token)));
  expect(new Set(draws.map(d=>d.capture.speciesId)).size).toBe(6);
  const repeat = await claim(otherId,stations[0].token);
  expect(repeat.capture.id).toBe(draws[0].capture.id);
  expect(repeat.points).toBe(0);
});

it("opens gyms during hunting and battling and honors the event pause", () => {
  for (const phase of ["REGISTRATION", "HUNTING", "BATTLING", "FINALS", "COMPLETED"]) {
    expect(gymBattlesOpen({phase, paused:false})).toBe(["HUNTING","BATTLING"].includes(phase));
    expect(gymBattlesOpen({phase, paused:true})).toBe(false);
  }
});
