import { randomUUID } from "node:crypto";
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { db } from "../src/lib/db";
import { casualSet } from "../src/lib/game";
import {
  allocatePokemonToLeader,
  getLeaderDifficultyTeamsSummary,
  revokeAdminAllocation,
  saveGymDifficultyTeam,
  updateGymDifficultyMemberMoveset,
} from "../src/lib/gym-teams";
import { DEFAULT_EVENT_RULES } from "../src/lib/movesets";

const prefix = "gymdiff-" + randomUUID();
let adminId: string;
let leader1Id: string;
let leader2Id: string;
let trainerId: string;
let gym1Id: string;
let gym2Id: string;

beforeAll(async () => {
  if (!process.env.DATABASE_URL?.includes("pokehunt_codex_test")) {
    throw new Error("Tests require isolated test database");
  }
  adminId = (
    await db.user.create({
      data: {
        googleSub: prefix + "-admin",
        email: `${prefix}-admin@vitstudent.ac.in`,
        name: "Admin Allocator",
        role: "ADMIN",
      },
    })
  ).id;
  leader1Id = (
    await db.user.create({
      data: {
        googleSub: prefix + "-l1",
        email: `${prefix}-l1@vitstudent.ac.in`,
        name: "Leader Fire",
        role: "GYM_LEADER",
      },
    })
  ).id;
  leader2Id = (
    await db.user.create({
      data: {
        googleSub: prefix + "-l2",
        email: `${prefix}-l2@vitstudent.ac.in`,
        name: "Leader Steel",
        role: "GYM_LEADER",
      },
    })
  ).id;
  trainerId = (
    await db.user.create({
      data: {
        googleSub: prefix + "-tr",
        email: `${prefix}-tr@vitstudent.ac.in`,
        name: "Ordinary Trainer",
        role: "TRAINER",
      },
    })
  ).id;

  gym1Id = (
    await db.gym.create({
      data: {
        name: "Fire Gym " + prefix.slice(-5),
        type: "Fire",
        description: "Difficulty test gym 1",
        badgeName: "Flame Badge",
        leaderId: leader1Id,
        available: true,
        roster: ["charizard", "arcanine"],
        team: [casualSet("charizard")] as never,
      },
    })
  ).id;
  gym2Id = (
    await db.gym.create({
      data: {
        name: "Steel Gym " + prefix.slice(-5),
        type: "Steel",
        description: "Difficulty test gym 2",
        badgeName: "Iron Badge",
        leaderId: leader2Id,
        available: true,
        roster: ["charizard", "gholdengo"],
        team: [casualSet("gholdengo")] as never,
      },
    })
  ).id;
});

afterAll(async () => {
  await db.$disconnect();
});

describe("Gym Leader Allocations & Easy/Medium/Hard Team Management", () => {
  it("7, 8, 9 & 10. Admin allocates persistent owned Pokémon idempotently with independent instances per leader", async () => {
    const op1 = "op-" + randomUUID();
    const res1 = await allocatePokemonToLeader(
      adminId,
      leader1Id,
      ["charmander", "charizard", "arcanine", "torkoal"],
      { operationId: op1, reason: "Initial fire gym allocation" },
    );
    expect(res1.createdCount).toBe(4);
    expect(res1.captures.every((c) => c.source === "ADMIN_ALLOCATION")).toBe(true);
    expect(res1.captures.every((c) => c.allocatedBy === adminId)).toBe(true);
    expect(res1.captures.every((c) => c.encounterId === null)).toBe(true);

    // Retry with same operationId must NOT create duplicate Capture records
    const retry = await allocatePokemonToLeader(
      adminId,
      leader1Id,
      ["charmander", "charizard", "arcanine", "torkoal"],
      { operationId: op1, reason: "Initial fire gym allocation" },
    );
    expect(retry.createdCount).toBe(0);
    expect(retry.replayedCount).toBe(4);

    // Allocate same species to leader2 -> receives completely independent Capture instance
    const res2 = await allocatePokemonToLeader(
      adminId,
      leader2Id,
      ["charizard", "gholdengo"],
      { operationId: "op-" + randomUUID(), reason: "Leader 2 allocation" },
    );
    const l1Char = res1.captures.find((c) => c.speciesId === "charizard")!;
    const l2Char = res2.captures.find((c) => c.speciesId === "charizard")!;
    expect(l1Char.id).not.toBe(l2Char.id);
    expect(l1Char.userId).toBe(leader1Id);
    expect(l2Char.userId).toBe(leader2Id);
  });

  it("11, 12, 13, 14 & 15. Gym leader builds independent Easy/Medium/Hard teams, reuses Pokémon across difficulties, blocks duplicates in one team, and isolates team-specific movesets", async () => {
    const l1Captures = await db.capture.findMany({
      where: { userId: leader1Id, revokedAt: null },
    });
    const charmander = l1Captures.find((c) => c.speciesId === "charmander")!;
    const charizard = l1Captures.find((c) => c.speciesId === "charizard")!;
    const arcanine = l1Captures.find((c) => c.speciesId === "arcanine")!;
    const torkoal = l1Captures.find((c) => c.speciesId === "torkoal")!;

    // Easy team: Charmander + Charizard (straightforward moves)
    const easyMoves = ["Flamethrower", "Air Slash", "Dragon Pulse", "Scratch"];
    const easyTeam = await saveGymDifficultyTeam(leader1Id, "EASY", [
      { captureId: charmander.id },
      { captureId: charizard.id, moves: easyMoves },
    ]);
    expect(easyTeam.members).toHaveLength(2);

    // Medium team: Arcanine + Charizard
    const medTeam = await saveGymDifficultyTeam(leader1Id, "MEDIUM", [
      { captureId: arcanine.id },
      { captureId: charizard.id },
    ]);
    expect(medTeam.members).toHaveLength(2);

    // Hard team: Torkoal + Charizard + Arcanine (competitive moves)
    const hardMoves = ["Fire Blast", "Solar Beam", "Focus Blast", "Dragon Dance"];
    const hardTeam = await saveGymDifficultyTeam(leader1Id, "HARD", [
      { captureId: torkoal.id },
      { captureId: charizard.id, moves: hardMoves },
      { captureId: arcanine.id },
    ]);
    expect(hardTeam.members).toHaveLength(3);

    // Duplicate instance in one team must be rejected
    await expect(
      saveGymDifficultyTeam(leader1Id, "EASY", [
        { captureId: charizard.id },
        { captureId: charizard.id },
      ]),
    ).rejects.toThrow(/multiple slots/i);

    // Editing Hard Charizard's moveset must NOT alter Easy Charizard's moveset or permanent Capture
    const updatedHardMoves = ["Flamethrower", "Hurricane", "Scorching Sands", "Will-O-Wisp"];
    await updateGymDifficultyMemberMoveset(
      leader1Id,
      "HARD",
      charizard.id,
      updatedHardMoves,
    );

    const summary = await getLeaderDifficultyTeamsSummary(
      gym1Id,
      leader1Id,
      DEFAULT_EVENT_RULES,
    );
    expect(summary.EASY.valid).toBe(true);
    expect(summary.MEDIUM.valid).toBe(true);
    expect(summary.HARD.valid).toBe(true);

    const easyChar = summary.EASY.members.find((m) => m.captureId === charizard.id)!;
    const hardChar = summary.HARD.members.find((m) => m.captureId === charizard.id)!;
    expect(easyChar.moves).toEqual(easyMoves);
    expect(hardChar.moves).toEqual(updatedHardMoves);
    expect(easyChar.moves).not.toEqual(hardChar.moves);
  });

  it("16 & 17. Gym leaders cannot select unowned Pokémon, ordinary trainers cannot use gym leader team management, and admin revocation removes access cleanly", async () => {
    const l2Captures = await db.capture.findMany({
      where: { userId: leader2Id, revokedAt: null },
    });
    const l2Gholdengo = l2Captures.find((c) => c.speciesId === "gholdengo")!;

    // Leader 1 cannot put Leader 2's Gholdengo onto Leader 1's team
    await expect(
      saveGymDifficultyTeam(leader1Id, "HARD", [{ captureId: l2Gholdengo.id }]),
    ).rejects.toThrow(/legitimately own/i);

    // Ordinary trainer (no gym assigned) cannot save gym difficulty teams
    await expect(
      saveGymDifficultyTeam(trainerId, "EASY", []),
    ).rejects.toThrow(/No gym/i);

    // Admin revoking an allocated Pokémon soft-revokes it and prevents further team use
    const extra = await allocatePokemonToLeader(adminId, leader2Id, ["cufant"], {
      operationId: "op-revoke-" + randomUUID(),
      reason: "Temporary allocation",
    });
    const cufantId = extra.captures[0].id;
    await revokeAdminAllocation(adminId, cufantId, "No longer needed");
    await expect(
      saveGymDifficultyTeam(leader2Id, "EASY", [{ captureId: cufantId }]),
    ).rejects.toThrow(/legitimately own/i);
  });
});
