import { Dex } from "pokemon-showdown";
import { Prisma } from "@prisma/client";
import type { PokemonSet } from "pokemon-showdown/dist/sim/teams";
import { db } from "../src/lib/db";
import pool from "../src/lib/event-species.json";
import gymCategories from "../src/lib/gym-categories.json";
import { casualSet } from "../src/lib/game";
import { seedCanonicalPresets, ensureOfficialGymsSeeded } from "../src/lib/official-gyms";

const RARE_SPECIES = new Set([
  "dratini",
  "gible",
  "lucario",
  "gholdengo",
  "kingambit",
  "ursaluna",
  "dragonite",
  "garchomp",
  "metagross",
  "tyranitar",
  "salamence",
  "haxorus",
  "corviknight",
  "garganacl",
  "blissey",
  "sylveon",
]);

async function main() {
  await db.event.upsert({
    where: { id: "campus" },
    create: { id: "campus" },
    update: {},
  });

  let n = 0;
  for (const s of Dex.species.all()) {
    if (s.num < 1) continue;
    await db.species.upsert({
      where: { id: s.id },
      create: {
        id: s.id,
        num: s.num,
        name: s.name,
        types: s.types,
        gen: s.gen,
        stats: s.baseStats,
        abilities: Object.values(s.abilities),
        legendary:
          s.tags.includes("Restricted Legendary") ||
          s.tags.includes("Sub-Legendary"),
        mythical: s.tags.includes("Mythical"),
        evolution: { prevo: s.prevo, evos: s.evos },
        reference: `https://bulbapedia.bulbagarden.net/wiki/${encodeURIComponent(s.baseSpecies)}_(Pok%C3%A9mon)`,
      },
      update: {},
    });
    n++;
  }

  const categoryMap = gymCategories as Record<string, string>;
  for (const speciesId of pool) {
    const gymCategory =
      categoryMap[speciesId] || Dex.species.get(speciesId).types[0] || "Normal";
    await db.eventPokemon.upsert({
      where: { eventId_speciesId: { eventId: "campus", speciesId } },
      create: {
        eventId: "campus",
        speciesId,
        rarity: RARE_SPECIES.has(speciesId) ? "RARE" : "COMMON",
        gymCategory,
      },
      update: { gymCategory },
    });
  }

  // Backward-compatible migration: ensure existing gym leaders have persistent Capture records
  // for their assigned roster and a MEDIUM GymTeam preserving their existing team.
  const activeGyms = await db.gym.findMany({
    where: { category:"LEGACY", deletedAt: null, leaderId: { not: null } },
  });
  for (const gym of activeGyms) {
    if (!gym.leaderId) continue;
    const leaderId = gym.leaderId;
    const captureBySpecies = new Map<string, string>();
    for (const spId of gym.roster) {
      const existing = await db.capture.findFirst({
        where: { userId: leaderId, speciesId: spId, revokedAt: null },
        orderBy: { createdAt: "asc" },
      });
      if (existing) {
        captureBySpecies.set(spId, existing.id);
      } else {
        const set = casualSet(spId);
        const created = await db.capture.create({
          data: {
            userId: leaderId,
            speciesId: spId,
            source: "ADMIN_ALLOCATION",
            allocationId: `legacy-roster:${gym.id}`,
            moves: set.moves,
            ability: set.ability || null,
          },
        });
        captureBySpecies.set(spId, created.id);
      }
    }

    // Ensure EASY, MEDIUM, HARD GymTeam rows exist without overwriting existing configurations
    for (const difficulty of ["EASY", "MEDIUM", "HARD"] as const) {
      const existingTeam = await db.gymTeam.findUnique({
        where: {
          gymId_leaderId_difficulty: {
            gymId: gym.id,
            leaderId: gym.leaderId,
            difficulty,
          },
        },
        include: { members: true },
      });
      if (!existingTeam) {
        const legacySets =
          difficulty === "MEDIUM" && Array.isArray(gym.team)
            ? (gym.team as unknown as PokemonSet[])
            : [];
        const memberCreates: Prisma.GymTeamMemberCreateWithoutGymTeamInput[] = [];
        const seenCaptures = new Set<string>();
        for (const set of legacySets) {
          const spId = set.species.toLowerCase().replace(/[^a-z0-9]/g, "");
          const capId = captureBySpecies.get(spId);
          if (!capId || seenCaptures.has(capId)) continue;
          seenCaptures.add(capId);
          memberCreates.push({
            capture: { connect: { id: capId } },
            position: memberCreates.length,
            moves: set.moves,
            ability: set.ability || null,
            set: set as unknown as Prisma.InputJsonValue,
          });
        }
        await db.gymTeam.create({
          data: {
            gymId: gym.id,
            leaderId,
            difficulty,
            ...(memberCreates.length ? { members: { create: memberCreates } } : {}),
          },
        });
      }
    }
  }

  const officialGyms = await ensureOfficialGymsSeeded();
  await seedCanonicalPresets();
  process.stdout.write(
    `Imported ${n} reference forms; ${pool.length} event species with exclusive gym categories. Migrated ${activeGyms.length} active gyms; ensured ${officialGyms.length} permanent official gyms.\n`,
  );
}

main().finally(() => db.$disconnect());
