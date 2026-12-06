import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { PNG } from "pngjs";
import { BattleStream, Dex, getPlayerStreams, Teams } from "pokemon-showdown";
import pool from "../src/lib/event-species.json";
import gymCategories from "../src/lib/gym-categories.json";
import gymEligible from "../src/lib/gym-eligible-species.json";
import { db } from "../src/lib/db";
import { claim, updateCaptureMoveset, ownedSets } from "../src/lib/game";
import { allocatePokemonToLeader, saveGymDifficultyTeam } from "../src/lib/gym-teams";
import { newToken, hashToken } from "../src/lib/security";
import {
  DEFAULT_EVENT_RULES,
  buildPokemonSet,
  getLegalLearnset,
  recommendMoveset,
  validatePokemonMoveset,
  validateTeamWithRules,
} from "../src/lib/movesets";

const ORIGINAL_62 = [
  "altaria", "arcanine", "blastoise", "blaziken", "breloom", "bulbasaur",
  "charizard", "charmander", "chikorita", "clefable", "cloyster", "cyndaquil",
  "dragonite", "dratini", "eevee", "empoleon", "espeon", "flareon", "flygon",
  "gallade", "garchomp", "gardevoir", "gastly", "gengar", "gible", "glaceon",
  "heracross", "hippowdon", "hypno", "infernape", "jolteon", "lapras",
  "leafeon", "lucario", "luxray", "magnezone", "mamoswine", "mareep",
  "metagross", "milotic", "ninetales", "pikachu", "poliwrath", "raichu",
  "ralts", "riolu", "salamence", "sceptile", "slowbro", "snorlax", "squirtle",
  "swampert", "tentacruel", "torterra", "totodile", "toxicroak", "tyranitar",
  "umbreon", "vaporeon", "venusaur", "vileplume", "weavile",
];

const NEW_18 = [
  "scizor", "kleavor", "ribombee", "lokix", "frosmoth",
  "sableye", "mimikyu", "drifblim", "gholdengo",
  "carbink", "minior", "glimmora", "rhyperior",
  "staraptor", "wigglytuff", "farigiraf", "ursaluna", "kingambit",
];

const ALL_18_TYPES = [
  "Normal", "Fire", "Water", "Electric", "Grass", "Ice",
  "Fighting", "Poison", "Ground", "Flying", "Psychic", "Bug",
  "Rock", "Ghost", "Dragon", "Dark", "Steel", "Fairy",
];

let trainerId: string;

beforeAll(async () => {
  if (!process.env.DATABASE_URL?.includes("pokehunt_codex_test")) {
    throw new Error("Tests require isolated test database");
  }
  const prefix = "catalog-" + randomUUID();
  trainerId = (
    await db.user.create({
      data: {
        googleSub: prefix,
        email: `${prefix}@vitstudent.ac.in`,
        name: "Catalog Tester",
      },
    })
  ).id;
  await db.event.update({
    where: { id: "campus" },
    data: { phase: "HUNTING", paused: false },
  });
});

afterAll(async () => {
  await db.$disconnect();
});

describe("Pokémon catalog expansion, sprite integrity, and 18-type coverage", () => {
  it("preserves all 62 original Pokémon and expands to exactly 150 unique species with exact 12x8 + 6x9 exclusive gym categories", async () => {
    expect(pool.length).toBe(150);
    expect(new Set(pool).size).toBe(150);
    for (const id of ORIGINAL_62) expect(pool).toContain(id);
    for (const id of NEW_18) expect(pool).toContain(id);

    const catMap = gymCategories as Record<string, string>;
    expect(Object.keys(catMap).length).toBe(150);
    const catCounts: Record<string, number> = {};
    for (const id of pool) {
      const cat = catMap[id];
      expect(ALL_18_TYPES).toContain(cat);
      // Official battle typing must include the assigned exclusive category (never artificially stripped)
      const sp = Dex.forGen(9).species.get(id);
      expect(sp.types).toContain(cat);
      catCounts[cat] = (catCounts[cat] || 0) + 1;
    }
    const vals = Object.values(catCounts);
    expect(vals.filter((v) => v === 8).length).toBe(12);
    expect(vals.filter((v) => v === 9).length).toBe(6);

    const dbPool = await db.eventPokemon.findMany({
      where: { eventId: "campus" },
      select: { speciesId: true, gymCategory: true },
    });
    const dbIds = new Set(dbPool.map((p) => p.speciesId));
    expect(dbPool.length).toBeGreaterThanOrEqual(150);
    for (const id of pool) expect(dbIds.has(id)).toBe(true);
  });

  it("gives every single one of the 18 official types >= 6 distinct eligible Pokémon and a legal 6-Pokémon gym team", () => {
    const gymSet = new Set(gymEligible);
    for (const id of pool) {
      expect(gymSet.has(id)).toBe(true);
    }

    for (const type of ALL_18_TYPES) {
      const members = pool.filter((id) =>
        Dex.forGen(9).species.get(id).types.includes(type),
      );
      expect(members.length, `Type ${type} must have >= 6 Pokémon`).toBeGreaterThanOrEqual(6);

      const sixSets = members.slice(0, 6).map((id) => {
        const rec = recommendMoveset(id, "balanced", DEFAULT_EVENT_RULES);
        return buildPokemonSet(id, rec.moves, DEFAULT_EVENT_RULES, rec.ability);
      });
      expect(() => validateTeamWithRules(sixSets, DEFAULT_EVENT_RULES)).not.toThrow();
    }
  });

  it("verifies every single one of the 80 Pokémon has a valid 96x96 transparent Gen 5 PNG sprite locally", () => {
    for (const id of pool) {
      const spritePath = path.join(process.cwd(), "public", "sprites", `${id}.png`);
      expect(fs.existsSync(spritePath), `Missing sprite: ${spritePath}`).toBe(true);
      const buf = fs.readFileSync(spritePath);
      expect(buf.length).toBeGreaterThan(200);
      const png = PNG.sync.read(buf);
      expect(png.width, `${id} width`).toBe(96);
      expect(png.height, `${id} height`).toBe(96);
      expect(png.data[3], `${id} transparent corner`).toBe(0);
    }
  });

  it("validates legal learnsets, default movesets, and custom moveset support for all 18 newly added Pokémon", () => {
    for (const id of NEW_18) {
      const learnset = getLegalLearnset(id, DEFAULT_EVENT_RULES);
      expect(learnset.length).toBeGreaterThan(10);
      const rec = recommendMoveset(id, "balanced", DEFAULT_EVENT_RULES);
      expect(rec.moves.length).toBeGreaterThanOrEqual(1);
      expect(rec.moves.length).toBeLessThanOrEqual(4);
      expect(() =>
        validatePokemonMoveset(id, rec.moves, DEFAULT_EVENT_RULES, rec.ability),
      ).not.toThrow();
    }
  });

  it("supports QR capture, custom movesets, and actual BattleStream multiplayer battles for newly added Pokémon", async () => {
    const token = newToken();
    await db.encounter.create({
      data: {
        speciesId: "scizor",
        tokenHash: hashToken(token),
        location: "Catalog Expansion Test Plaza",
        createdBy: trainerId,
      },
    });
    const claimed = await claim(trainerId, token);
    expect(claimed.alreadyCaught).toBe(false);
    expect(claimed.capture.speciesId).toBe("scizor");

    const customScizorMoves = ["Bullet Punch", "U-turn", "Close Combat", "Swords Dance"];
    await updateCaptureMoveset(trainerId, claimed.capture.id, customScizorMoves);
    const p1Sets = await ownedSets(trainerId, [claimed.capture.id]);
    expect(p1Sets[0].moves).toEqual(customScizorMoves);

    const gholdengoRec = recommendMoveset("gholdengo", "special", DEFAULT_EVENT_RULES);
    const p2Sets = [buildPokemonSet("gholdengo", gholdengoRec.moves, DEFAULT_EVENT_RULES, gholdengoRec.ability)];

    const stream = new BattleStream();
    const streams = getPlayerStreams(stream);
    let winner = "";
    const players = (["p1", "p2"] as const).map((slot) =>
      (async () => {
        for await (const chunk of streams[slot]) {
          for (const line of chunk.split("\n")) {
            if (line.startsWith("|request|")) {
              const r = JSON.parse(line.slice(9));
              if (r.wait) continue;
              if (r.teamPreview) await streams[slot].write("team 1");
              else if (r.active?.[0]?.moves) {
                const idx = r.active[0].moves.findIndex(
                  (m: { disabled: boolean; pp: number }) => !m.disabled && m.pp > 0,
                );
                await streams[slot].write(`move ${Math.max(1, idx + 1)}`);
              }
            }
            if (line.startsWith("|win|")) winner = line.slice(5);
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
      `>start ${JSON.stringify({ formatid: "gen9ou", seed: [7, 8, 9, 10] })}\n` +
        `>player p1 ${JSON.stringify({ name: "Trainer", team: Teams.pack(p1Sets) })}\n` +
        `>player p2 ${JSON.stringify({ name: "Leader", team: Teams.pack(p2Sets) })}`,
    );
    await Promise.all(players);
    expect(winner).toBeTruthy();
  });

  it("ensures repeated catalog upserts are idempotent without creating duplicates", async () => {
    const beforeCount = await db.eventPokemon.count({ where: { eventId: "campus" } });
    for (const speciesId of NEW_18) {
      await db.eventPokemon.upsert({
        where: { eventId_speciesId: { eventId: "campus", speciesId } },
        create: { eventId: "campus", speciesId },
        update: {},
      });
    }
    const afterCount = await db.eventPokemon.count({ where: { eventId: "campus" } });
    expect(afterCount).toBe(beforeCount);
  });

  it("verifies Eelektross (#604) canonical stats, Levitate mechanics (Ground immunity + Mold Breaker exception), movesets, QR capture, and Electric gym allocation", async () => {
    // 1. Canonical Bulbapedia / Showdown data
    const sp = Dex.forGen(9).species.get("eelektross");
    expect(sp.num).toBe(604);
    expect(sp.types).toEqual(["Electric"]);
    expect(sp.gen).toBe(5);
    expect(Object.values(sp.abilities)).toEqual(["Levitate"]);
    expect(sp.baseStats).toEqual({ hp: 85, atk: 115, def: 80, spa: 105, spd: 80, spe: 50 });
    expect((Object.values(sp.baseStats) as number[]).reduce((a, b) => a + b, 0)).toBe(515);
    expect((gymCategories as Record<string, string>)["eelektross"]).toBe("Electric");

    // 2. Physical, special, and mixed recommendations
    for (const style of ["physical", "special", "mixed"] as const) {
      const rec = recommendMoveset("eelektross", style, DEFAULT_EVENT_RULES);
      expect(rec.ability).toBe("Levitate");
      expect(() => validatePokemonMoveset("eelektross", rec.moves, DEFAULT_EVENT_RULES, rec.ability)).not.toThrow();
    }

    // 3. Authoritative BattleStream: Levitate grants Ground immunity, while Mold Breaker bypasses Levitate
    const runGroundTest = async (attackerSpecies: string, attackerAbility: string) => {
      const eelSet = buildPokemonSet("eelektross", ["Thunderbolt", "Flamethrower", "Drain Punch", "Coil"], DEFAULT_EVENT_RULES, "Levitate");
      const atkSet = buildPokemonSet(attackerSpecies, ["Earthquake"], DEFAULT_EVENT_RULES, attackerAbility);
      const stream = new BattleStream();
      const streams = getPlayerStreams(stream);
      let logText = "";
      const spectatorDone = (async () => {
        for await (const chunk of streams.spectator) logText += chunk + "\n";
      })();
      for (const k of ["omniscient", "p1", "p2", "p3", "p4"] as const) {
        void (async () => { for await (const _ of streams[k]) void _; })();
      }
      await stream.write(
        `>start ${JSON.stringify({ formatid: "gen9ou", seed: [11, 12, 13, 14] })}\n` +
        `>player p1 ${JSON.stringify({ name: "Trainer", team: Teams.pack([eelSet]) })}\n` +
        `>player p2 ${JSON.stringify({ name: "Leader", team: Teams.pack([atkSet]) })}\n` +
        `>p1 team 1\n>p2 team 1\n>p1 move 1\n>p2 move 1\n>forcetie`,
      );
      await spectatorDone;
      return logText;
    };

    const immuneLog = await runGroundTest("garchomp", "Rough Skin");
    expect(immuneLog).toContain("|-immune|p1a: Eelektross|[from] ability: Levitate");

    const moldBreakerLog = await runGroundTest("haxorus", "Mold Breaker");
    expect(moldBreakerLog).toContain("|-supereffective|p1a: Eelektross");

    // 4. QR capture + Admin allocation to Electric gym leader + Easy/Medium/Hard team
    const qrToken = newToken();
    await db.encounter.create({
      data: { speciesId: "eelektross", tokenHash: hashToken(qrToken), location: "Power Plant", createdBy: trainerId },
    });
    const qrRes = await claim(trainerId, qrToken);
    expect(qrRes.capture.speciesId).toBe("eelektross");

    const suffix = randomUUID().slice(-6);
    const admin = await db.user.create({
      data: { googleSub: `eel-a-${suffix}`, email: `eel-a-${suffix}@vitstudent.ac.in`, name: "Eel Admin", role: "ADMIN" },
    });
    const leader = await db.user.create({
      data: { googleSub: `eel-l-${suffix}`, email: `eel-l-${suffix}@vitstudent.ac.in`, name: "Volt Leader", role: "GYM_LEADER" },
    });
    await db.gym.create({
      data: {
        name: `Volt Gym ${suffix}`, type: "Electric", description: "Electric gym", badgeName: "Volt Badge",
        leaderId: leader.id, available: true, roster: ["eelektross"], team: [buildPokemonSet("eelektross", ["Thunderbolt"], DEFAULT_EVENT_RULES, "Levitate")] as never,
      },
    });
    const alloc = await allocatePokemonToLeader(admin.id, leader.id, ["eelektross"], {
      operationId: `eel-op-${suffix}`, reason: "Allocate mandatory Eelektross",
    });
    expect(alloc.createdCount).toBe(1);
    const eelCapId = alloc.captures[0].id;
    const hardTeam = await saveGymDifficultyTeam(leader.id, "HARD", [
      { captureId: eelCapId, moves: ["Thunderbolt", "Flamethrower", "Drain Punch", "Coil"], ability: "Levitate" },
    ]);
    expect(hardTeam.members[0].capture.speciesId).toBe("eelektross");
  });
});
