import { randomUUID } from "node:crypto";
import { beforeAll, afterAll, beforeEach, describe, it, expect } from "vitest";
import { BattleStream, getPlayerStreams, Teams } from "pokemon-showdown";
import type { PokemonSet } from "pokemon-showdown/dist/sim/teams";
import { db } from "../src/lib/db";
import {
  casualSet,
  ownedSets,
  updateCaptureMoveset,
  resetCaptureMoveset,
  updateGymPokemonMoveset,
  updateGymTeam,
} from "../src/lib/game";
import {
  ALL_LEARN_METHODS,
  DEFAULT_EVENT_RULES,
  PLAYSTYLES,
  analyzePokemonMatchup,
  clearLearnsetCache,
  getLearnsetCacheSize,
  getLegalLearnset,
  precomputeEventLearnsets,
  recommendMoveset,
  validatePokemonMoveset,
} from "../src/lib/movesets";

const prefix = "moveset-test-" + randomUUID();
let trainerAId: string;
let trainerBId: string;
let leaderId: string;
let gymId: string;

beforeAll(async () => {
  if (!process.env.DATABASE_URL?.includes("pokehunt_codex_test")) {
    throw new Error("Tests require isolated test database");
  }
  trainerAId = (
    await db.user.create({
      data: {
        googleSub: prefix + "-a",
        email: `${prefix}-a@vitstudent.ac.in`,
        name: "Trainer Alpha",
        role: "TRAINER",
      },
    })
  ).id;
  trainerBId = (
    await db.user.create({
      data: {
        googleSub: prefix + "-b",
        email: `${prefix}-b@vitstudent.ac.in`,
        name: "Trainer Beta",
        role: "TRAINER",
      },
    })
  ).id;
  leaderId = (
    await db.user.create({
      data: {
        googleSub: prefix + "-leader",
        email: `${prefix}-leader@vitstudent.ac.in`,
        name: "Gym Leader Blaze",
        role: "GYM_LEADER",
      },
    })
  ).id;
  gymId = (
    await db.gym.create({
      data: {
        name: "Moveset Test Gym " + prefix.slice(-6),
        type: "Fire",
        description: "Test gym for moveset customization",
        badgeName: "Blaze Test Badge",
        leaderId,
        available: true,
        roster: ["charizard", "arcanine", "pikachu"],
        team: [casualSet("charizard"), casualSet("arcanine")] as never,
      },
    })
  ).id;
});

beforeEach(async () => {
  await db.event.update({
    where: { id: "campus" },
    data: {
      phase: "BATTLING",
      paused: false,
      minTeam: 1,
      maxTeam: 6,
      generation: 9,
      battleFormat: "gen9ou",
      levelCap: 50,
      bannedPokemon: [],
      bannedMoves: [],
      restrictedAbilities: [],
      restrictedItems: [],
      permittedMethods: [...ALL_LEARN_METHODS],
      movesetCustomizationEnabled: true,
      enforceOfficialLearnsets: true,
      campusFreeLearnset: true,
      customRulesNote: "",
    },
  });
});

afterAll(async () => {
  await db.event.update({
    where: { id: "campus" },
    data: {
      generation: 9,
      battleFormat: "gen9ou",
      levelCap: 50,
      bannedPokemon: [],
      bannedMoves: [],
      restrictedAbilities: [],
      restrictedItems: [],
      permittedMethods: [...ALL_LEARN_METHODS],
      movesetCustomizationEnabled: true,
      enforceOfficialLearnsets: true,
      campusFreeLearnset: true,
    },
  });
  await db.$disconnect();
});

async function createCapture(userId: string, speciesId: string) {
  return db.capture.create({
    data: { userId, speciesId },
  });
}

describe("4A. Custom Moveset Management — Mandatory Verification Suite", () => {
  it("1. Trainers can customize their Pokémon movesets", async () => {
    const cap = await createCapture(trainerAId, "charizard");
    const customMoves = ["Flamethrower", "Air Slash", "Dragon Pulse", "Will-O-Wisp"];
    const res = await updateCaptureMoveset(trainerAId, cap.id, customMoves);
    expect(res.capture.moves).toEqual(customMoves);
    expect(res.set.moves).toEqual(customMoves);
    expect(res.capture.movesetVersion).toBe(1);
  });

  it("2. Gym leaders can customize their Pokémon movesets and reorder their team", async () => {
    const customMoves = ["Fire Blast", "Solar Beam", "Focus Blast", "Dragon Dance"];
    const res = await updateGymPokemonMoveset(leaderId, "charizard", customMoves);
    expect(res.moves).toEqual(customMoves);

    // Reorder team to put arcanine first, charizard second, preserving custom moveset
    const updatedGym = await updateGymTeam(leaderId, ["arcanine", "charizard"]);
    const teamSets = updatedGym.team as unknown as PokemonSet[];
    expect(teamSets.map((s) => s.species)).toEqual(["Arcanine", "Charizard"]);
    expect(teamSets[1].moves).toEqual(customMoves);
  });

  it("3. Two users owning the same species maintain independent movesets", async () => {
    const capA = await createCapture(trainerAId, "charizard");
    const capB = await createCapture(trainerBId, "charizard");

    const movesA = ["Flamethrower", "Air Slash", "Solar Beam", "Focus Blast"];
    const movesB = ["Flare Blitz", "Dragon Claw", "Earthquake", "Dragon Dance"];

    await updateCaptureMoveset(trainerAId, capA.id, movesA);
    await updateCaptureMoveset(trainerBId, capB.id, movesB);

    const [setsA, setsB] = await Promise.all([
      ownedSets(trainerAId, [capA.id]),
      ownedSets(trainerBId, [capB.id]),
    ]);

    expect(setsA[0].moves).toEqual(movesA);
    expect(setsB[0].moves).toEqual(movesB);
    expect(setsA[0].moves).not.toEqual(setsB[0].moves);
  });

  it("4. Illegal moves are rejected by the backend", async () => {
    const cap = await createCapture(trainerAId, "pikachu");
    await expect(
      updateCaptureMoveset(trainerAId, cap.id, ["Roar of Time", "Thunderbolt"]),
    ).rejects.toThrow(/cannot legally learn/i);
    await expect(
      updateGymPokemonMoveset(leaderId, "charizard", ["Spore", "Flamethrower"]),
    ).rejects.toThrow(/cannot legally learn/i);
  });

  it("5. Duplicate moves are rejected", async () => {
    const cap = await createCapture(trainerAId, "pikachu");
    await expect(
      updateCaptureMoveset(trainerAId, cap.id, ["Thunderbolt", "thunderbolt"]),
    ).rejects.toThrow(/Duplicate move/i);
    await expect(
      updateGymPokemonMoveset(leaderId, "charizard", ["Flamethrower", "Flamethrower"]),
    ).rejects.toThrow(/Duplicate move/i);
  });

  it("6. More than four moves (or zero moves) cannot be assigned", async () => {
    const cap = await createCapture(trainerAId, "charizard");
    await expect(
      updateCaptureMoveset(trainerAId, cap.id, [
        "Flamethrower",
        "Air Slash",
        "Dragon Pulse",
        "Focus Blast",
        "Earthquake",
      ]),
    ).rejects.toThrow(/more than four/i);
    await expect(
      updateCaptureMoveset(trainerAId, cap.id, []),
    ).rejects.toThrow(/at least one legal move/i);
  });

  it("7. Customized movesets persist in database across refreshes and logouts", async () => {
    const cap = await createCapture(trainerAId, "pikachu");
    const moves = ["Volt Switch", "Surf", "Grass Knot", "Encore"];
    await updateCaptureMoveset(trainerAId, cap.id, moves);

    // Simulate a fresh session/refresh reading straight from PostgreSQL
    const reloaded = await db.capture.findUniqueOrThrow({ where: { id: cap.id } });
    expect(reloaded.moves).toEqual(moves);
    expect(reloaded.movesetUpdatedAt).toBeInstanceOf(Date);

    // And ownedSets reloads the exact persisted moveset
    const sets = await ownedSets(trainerAId, [cap.id]);
    expect(sets[0].moves).toEqual(moves);
  });

  it("8, 9 & 10. Customized movesets appear in battles, ongoing battles are immutable snapshots, and opponent moves never appear as local attacks", async () => {
    const trainerCap = await createCapture(trainerAId, "pikachu");
    const trainerMoves = ["Thunderbolt", "Surf", "Grass Knot", "Quick Attack"];
    const leaderMoves = ["Flamethrower", "Air Slash", "Dragon Pulse", "Will-O-Wisp"];

    await updateCaptureMoveset(trainerAId, trainerCap.id, trainerMoves);
    await updateGymPokemonMoveset(leaderId, "charizard", leaderMoves);
    await updateGymTeam(leaderId, ["charizard"]);

    // Capture immutable battle snapshots as done when a gym challenge is accepted
    const trainerSnapshot = structuredClone(await ownedSets(trainerAId, [trainerCap.id]));
    const gym = await db.gym.findUniqueOrThrow({ where: { id: gymId } });
    const leaderSnapshot = structuredClone(gym.team as unknown as PokemonSet[]);

    const challenge = await db.challenge.create({
      data: { trainerId: trainerAId, gymId, status: "ACCEPTED" },
    });
    const battle = await db.battle.create({
      data: {
        challengeId: challenge.id,
        gymId,
        trainerId: trainerAId,
        leaderId,
        trainerTeam: trainerSnapshot as never,
        leaderTeam: leaderSnapshot as never,
        battleFormat: "gen9ou",
        status: "ACTIVE",
      },
    });

    // Mutate BOTH trainer and gym leader movesets AFTER battle starts!
    await updateCaptureMoveset(trainerAId, trainerCap.id, [
      "Volt Tackle",
      "Iron Tail",
      "Brick Break",
      "Play Rough",
    ]);
    await updateGymPokemonMoveset(leaderId, "charizard", [
      "Flare Blitz",
      "Earthquake",
      "Dragon Claw",
      "Dragon Dance",
    ]);

    // Verify DB battle snapshot is untouched (Requirement 9)
    const persistedBattle = await db.battle.findUniqueOrThrow({
      where: { id: battle.id },
    });
    expect((persistedBattle.trainerTeam as unknown as PokemonSet[])[0].moves).toEqual(
      trainerMoves,
    );
    expect((persistedBattle.leaderTeam as unknown as PokemonSet[])[0].moves).toEqual(
      leaderMoves,
    );

    // Run actual BattleStream with the battle snapshots and inspect p1 & p2 private requests
    const stream = new BattleStream();
    const streams = getPlayerStreams(stream);
    const seenMoves: Record<"p1" | "p2", string[]> = { p1: [], p2: [] };

    const players = (["p1", "p2"] as const).map((slot) =>
      (async () => {
        for await (const chunk of streams[slot]) {
          for (const line of chunk.split("\n")) {
            if (line.startsWith("|request|")) {
              const req = JSON.parse(line.slice(9));
              if (req.wait) continue;
              if (req.teamPreview) {
                await streams[slot].write("team 1");
              } else if (req.active?.[0]?.moves) {
                if (seenMoves[slot].length === 0) {
                  seenMoves[slot] = req.active[0].moves.map(
                    (m: { move: string }) => m.move,
                  );
                }
                const idx = req.active[0].moves.findIndex(
                  (m: { disabled: boolean; pp: number }) => !m.disabled && m.pp > 0,
                );
                await streams[slot].write(`move ${Math.max(1, idx + 1)}`);
              }
            }
          }
        }
      })(),
    );
    for (const key of ["omniscient", "spectator", "p3", "p4"] as const) {
      void (async () => {
        for await (const _ of streams[key]) void _;
      })();
    }

    await stream.write(
      `>start ${JSON.stringify({ formatid: "gen9ou", seed: [1, 2, 3, 4] })}\n` +
        `>player p1 ${JSON.stringify({ name: "Trainer", team: Teams.pack(persistedBattle.trainerTeam as unknown as PokemonSet[]) })}\n` +
        `>player p2 ${JSON.stringify({ name: "Gym Leader", team: Teams.pack(persistedBattle.leaderTeam as unknown as PokemonSet[]) })}`,
    );
    await Promise.all(players);

    // Requirement 8: exact customized moves appeared in battle
    expect(seenMoves.p1).toEqual(trainerMoves);
    expect(seenMoves.p2).toEqual(leaderMoves);

    // Requirement 10: opponent's moves never appear as the local player's available attacks
    for (const move of leaderMoves) {
      expect(seenMoves.p1).not.toContain(move);
    }
    for (const move of trainerMoves) {
      expect(seenMoves.p2).not.toContain(move);
    }
  });

  it("11. Unauthorized users cannot modify another user's Pokémon", async () => {
    const capA = await createCapture(trainerAId, "pikachu");
    await expect(
      updateCaptureMoveset(trainerBId, capA.id, ["Thunderbolt"]),
    ).rejects.toThrow(/another trainer/i);
    await expect(
      resetCaptureMoveset(trainerBId, capA.id, "special"),
    ).rejects.toThrow(/another trainer/i);
    await expect(
      updateGymPokemonMoveset(trainerBId, "charizard", ["Flamethrower"]),
    ).rejects.toThrow(/No gym/i);
  });

  it("12. Generation-specific move restrictions are enforced", () => {
    const gen1Rules = {
      ...DEFAULT_EVENT_RULES,
      generation: 1,
      battleFormat: "gen1ou",
    };
    // Gen 1 Pikachu can learn Thunderbolt, but NOT Gen 9's Trailblaze or Gen 5's Volt Switch
    expect(() =>
      validatePokemonMoveset("pikachu", ["Thunderbolt", "Surf"], gen1Rules),
    ).not.toThrow();
    expect(() =>
      validatePokemonMoveset("pikachu", ["Volt Switch"], gen1Rules),
    ).toThrow(/not a valid move in Generation 1/i);

    // Gen 9 Charizard in standard gen9ou cannot learn Gen 7-only Toxic (HOME moveset reset)
    expect(() =>
      validatePokemonMoveset("charizard", ["Toxic"], DEFAULT_EVENT_RULES),
    ).toThrow(/cannot legally learn/i);
  });

  it("13. Form-specific move restrictions are enforced", () => {
    // Rotom-Wash gets Hydro Pump (form-exclusive 9R), Rotom-Heat gets Overheat (9R), not vice versa
    expect(() =>
      validatePokemonMoveset("rotomwash", ["Hydro Pump", "Volt Switch"], DEFAULT_EVENT_RULES),
    ).not.toThrow();
    expect(() =>
      validatePokemonMoveset("rotomheat", ["Hydro Pump", "Volt Switch"], DEFAULT_EVENT_RULES),
    ).toThrow(/cannot legally learn/i);

    // Alolan Raichu gets Psychic; Kantonian Raichu does not
    expect(() =>
      validatePokemonMoveset("raichualola", ["Psychic", "Thunderbolt"], DEFAULT_EVENT_RULES),
    ).not.toThrow();
    expect(() =>
      validatePokemonMoveset("raichu", ["Psychic", "Thunderbolt"], DEFAULT_EVENT_RULES),
    ).toThrow(/cannot legally learn/i);

    // Alolan Ninetales gets Moonblast/Blizzard; Kantonian Ninetales does not
    expect(() =>
      validatePokemonMoveset("ninetalesalola", ["Blizzard", "Moonblast"], DEFAULT_EVENT_RULES),
    ).not.toThrow();
    expect(() =>
      validatePokemonMoveset("ninetales", ["Moonblast", "Flamethrower"], DEFAULT_EVENT_RULES),
    ).toThrow(/cannot legally learn/i);
  });

  it("14. Admin restrictions apply consistently to both trainers and gym leaders", async () => {
    const cap = await createCapture(trainerAId, "charizard");

    // 14a. Banning a move blocks BOTH trainer and gym leader
    await db.event.update({
      where: { id: "campus" },
      data: { bannedMoves: ["flamethrower"] },
    });
    await expect(
      updateCaptureMoveset(trainerAId, cap.id, ["Flamethrower"]),
    ).rejects.toThrow(/banned/i);
    await expect(
      updateGymPokemonMoveset(leaderId, "charizard", ["Flamethrower"]),
    ).rejects.toThrow(/banned/i);

    // 14b. Disabling moveset customization blocks BOTH trainer and gym leader
    await db.event.update({
      where: { id: "campus" },
      data: { bannedMoves: [], movesetCustomizationEnabled: false },
    });
    await expect(
      updateCaptureMoveset(trainerAId, cap.id, ["Air Slash"]),
    ).rejects.toThrow(/disabled/i);
    await expect(
      updateGymPokemonMoveset(leaderId, "charizard", ["Air Slash"]),
    ).rejects.toThrow(/disabled/i);

    // 14c. Restricting learn methods (e.g., level-up only) blocks TM-only moves for BOTH
    await db.event.update({
      where: { id: "campus" },
      data: {
        movesetCustomizationEnabled: true,
        permittedMethods: ["level-up"],
      },
    });
    await expect(
      updateCaptureMoveset(trainerAId, cap.id, ["Earthquake"]),
    ).rejects.toThrow(/cannot legally learn/i);
    await expect(
      updateGymPokemonMoveset(leaderId, "charizard", ["Earthquake"]),
    ).rejects.toThrow(/cannot legally learn/i);
  });

  it("15. Concurrent moveset updates cannot corrupt Pokémon data", async () => {
    const cap = await createCapture(trainerAId, "charizard");
    const candidateSets = [
      ["Flamethrower", "Air Slash", "Dragon Pulse", "Focus Blast"],
      ["Flare Blitz", "Earthquake", "Dragon Claw", "Dragon Dance"],
      ["Fire Blast", "Hurricane", "Scorching Sands", "Will-O-Wisp"],
      ["Heat Wave", "Solar Beam", "Dragon Pulse", "Protect"],
      ["Flamethrower", "Dragon Dance", "Earthquake", "Rock Slide"],
    ];

    // Fire 10 simultaneous updates against the same Capture row
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        updateCaptureMoveset(trainerAId, cap.id, candidateSets[i % candidateSets.length]),
      ),
    );
    expect(results).toHaveLength(10);

    const finalCap = await db.capture.findUniqueOrThrow({ where: { id: cap.id } });
    expect(finalCap.movesetVersion).toBe(10);
    expect(finalCap.moves.length).toBeGreaterThanOrEqual(1);
    expect(finalCap.moves.length).toBeLessThanOrEqual(4);
    expect(new Set(finalCap.moves).size).toBe(finalCap.moves.length);
    // Final moves must match one of the exact valid candidate sets (no interleaved corruption)
    expect(candidateSets).toContainEqual(finalCap.moves);

    // Optimistic concurrency check rejects stale expectedVersion
    await expect(
      updateCaptureMoveset(trainerAId, cap.id, candidateSets[0], {
        expectedVersion: 1,
      }),
    ).rejects.toThrow(/concurrently/i);
  });

  it("Precomputed learnset cache, deterministic playstyle recommendations, and matchup analyzer work offline", () => {
    clearLearnsetCache();
    expect(getLearnsetCacheSize()).toBe(0);
    precomputeEventLearnsets(["pikachu", "charizard", "garchomp"], DEFAULT_EVENT_RULES);
    expect(getLearnsetCacheSize()).toBe(3);

    const pikachuMoves = getLegalLearnset("pikachu", DEFAULT_EVENT_RULES);
    expect(pikachuMoves.length).toBeGreaterThan(20);
    expect(pikachuMoves.some((m) => m.name === "Thunderbolt" && m.isStab)).toBe(true);

    for (const style of PLAYSTYLES) {
      const rec = recommendMoveset("charizard", style, DEFAULT_EVENT_RULES);
      expect(rec.moves.length).toBeGreaterThanOrEqual(1);
      expect(rec.moves.length).toBeLessThanOrEqual(4);
      expect(() =>
        validatePokemonMoveset("charizard", rec.moves, DEFAULT_EVENT_RULES, rec.ability),
      ).not.toThrow();
    }

    const matchup = analyzePokemonMatchup("charizard", 9);
    expect(matchup.weaknesses.some((w) => w.type === "Rock" && w.multiplier === 4)).toBe(
      true,
    );
    expect(matchup.immunities).toContain("Ground");
  });
});
