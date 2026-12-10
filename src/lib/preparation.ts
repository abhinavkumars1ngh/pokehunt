import { Prisma } from "@prisma/client";
import { Dex } from "pokemon-showdown";
import type { PokemonSet } from "pokemon-showdown/dist/sim/teams";
import { z } from "zod";
import { ensure, transaction } from "./db";
import {
  captureToSet,
  gymBattlesOpen,
  parseGymCustomMovesets,
  resolveGymPokemonSet,
} from "./game";
import { extractEventRules, validateTeamWithRules } from "./movesets";
import { resolveRepresentativeAuthorization } from "./official-gyms";

const edit = z
  .object({
    ids: z.array(z.string().min(1).max(100)).max(6),
    difficulty: z.enum(["EASY", "MEDIUM", "HARD"]),
    confirm: z.boolean(),
  })
  .strict();
function option(id: string, set: PokemonSet) {
  const species = Dex.species.get(set.species);
  return {
    id,
    species: species.id,
    name: species.name,
    types: species.types,
    stats: species.baseStats,
    moves: set.moves,
    ability: set.ability,
    nature: set.nature,
    evs: set.evs,
  };
}
export async function prepareBattle(id: string, userId: string, body: unknown) {
  return transaction(async (tx) => {
    if (body !== null)
      await tx.$queryRaw`SELECT id FROM "Battle" WHERE id=${id} FOR UPDATE`;
    let b = await tx.battle.findUniqueOrThrow({ where: { id } });
    const trainer = b.trainerId === userId;
    ensure(trainer || b.leaderId === userId, "Not your battle.", 403);
    if (b.status !== "PREPARING") return { status: b.status };
    if (
      body &&
      typeof body === "object" &&
      "cancel" in body &&
      body.cancel === true
    ) {
      await tx.battle.update({
        where: { id },
        data: { status: "CANCELLED", endedAt: new Date() },
      });
      await tx.challenge.update({
        where: { id: b.challengeId },
        data: { status: "CANCELLED" },
      });
      return { status: "CANCELLED" };
    }
    const gym = await tx.gym.findUniqueOrThrow({ where: { id: b.gymId } });
    const event = await tx.event.findUniqueOrThrow({ where: { id: "campus" } });
    const rules = extractEventRules(event);
    const auth = await resolveRepresentativeAuthorization(b.leaderId, tx);
    ensure(
      !gym.deletedAt && auth.authorized && auth.establishmentId === gym.id,
      "Representative assignment has changed.",
      403,
    );
    const input = body === null ? null : edit.parse(body);
    const official = !trainer && gym.category === "OFFICIAL_GYM";
    const difficulty =
      official && input ? input.difficulty : (b.difficulty ?? "MEDIUM");
    const sets = new Map<string, PokemonSet>();
    const presets: { difficulty: string; ids: string[] }[] = [];
    let version = b.teamVersion;
    if (trainer) {
      const captures = await tx.capture.findMany({
        where: { userId, revokedAt: null },
      });
      for (const c of captures) {
        try {
          sets.set(c.id, captureToSet(c, rules));
        } catch {
          /* Ineligible under current rules. */
        }
      }
    } else if (official) {
      const teams = await tx.officialGymTeam.findMany({
        where: { gymId: gym.id },
        include: {
          slots: {
            include: { allocation: true },
            orderBy: { position: "asc" },
          },
        },
      });
      for (const team of teams) {
        if (
          team.slots.length !== 3 ||
          team.slots.some(
            (s) => s.allocation.revokedAt || s.allocation.gymId !== gym.id,
          )
        )
          continue;
        const ids = team.slots.map(
          (s) => team.difficulty + ":" + s.allocation.speciesId,
        );
        presets.push({ difficulty: team.difficulty, ids });
        team.slots.forEach((s, i) =>
          sets.set(ids[i], s.set as unknown as PokemonSet),
        );
        if (team.difficulty === difficulty) version = team.version;
      }
    } else {
      const allocations = await tx.gymPokemonAllocation.findMany({
        where: { gymId: gym.id, revokedAt: null },
      });
      const custom = parseGymCustomMovesets(gym.customMovesets);
      for (const a of allocations)
        sets.set(a.speciesId, resolveGymPokemonSet(a.speciesId, custom, rules));
    }
    const permitted = official
      ? (presets.find((p) => p.difficulty === difficulty)?.ids ?? [])
      : [...sets.keys()];
    let ids = trainer ? b.trainerDraft : b.leaderDraft;
    if (official && ids.some((k) => !k.includes(":"))) ids = permitted;
    if (input) {
      ensure(gymBattlesOpen(event), "Battling is paused.");
      ensure(
        !(trainer ? b.trainerReady : b.leaderReady),
        "Selection already locked.",
        409,
      );
      ids = input.ids;
      ensure(
        new Set(ids).size === ids.length &&
          ids.every((k) => permitted.includes(k)),
        "Choose eligible Pokémon for this battle.",
        403,
      );
      const snapshot = ids.map((k) => sets.get(k)!);
      if (input.confirm) {
        if (official)
          ensure(ids.length === 3, "Choose the complete difficulty preset.");
        validateTeamWithRules(
          snapshot,
          official ? { ...rules, minTeam: 3, maxTeam: 3 } : rules,
        );
      }
      const json = snapshot as unknown as Prisma.InputJsonValue;
      const both = input.confirm && (trainer ? b.leaderReady : b.trainerReady);
      if (both) {
        const trainerIds = trainer ? ids : b.trainerDraft;
        const count = await tx.capture.count({
          where: {
            id: { in: trainerIds },
            userId: b.trainerId,
            revokedAt: null,
          },
        });
        ensure(
          count === trainerIds.length,
          "A selected capture was revoked. Cancel and prepare again.",
          409,
        );
        const leaderIds = trainer ? b.leaderDraft : ids;
        const speciesIds = leaderIds.map((k) => k.split(":").pop()!);
        const allotted = await tx.gymPokemonAllocation.count({
          where: {
            gymId: gym.id,
            speciesId: { in: speciesIds },
            revokedAt: null,
          },
        });
        ensure(
          allotted === speciesIds.length,
          "A selected gym allocation was revoked. Cancel and prepare again.",
          409,
        );
        if (gym.category === "OFFICIAL_GYM") {
          const current = await tx.officialGymTeam.findUniqueOrThrow({
            where: { gymId_difficulty: { gymId: gym.id, difficulty } },
          });
          ensure(
            current.version === version,
            "The selected preset changed. Cancel and prepare again.",
            409,
          );
        }
      }
      b = await tx.battle.update({
        where: { id },
        data: {
          ...(trainer
            ? {
                trainerDraft: ids,
                trainerReady: input.confirm,
                ...(input.confirm ? { trainerTeam: json } : {}),
              }
            : {
                leaderDraft: ids,
                leaderReady: input.confirm,
                difficulty,
                teamVersion: version,
                ...(input.confirm ? { leaderTeam: json } : {}),
              }),
          ...(both ? { status: "QUEUED" } : {}),
        },
      });
    }
    return {
      status: b.status,
      official,
      difficulty,
      ids,
      presets,
      options: [...sets].map(([key, set]) => option(key, set)),
      ready: trainer ? b.trainerReady : b.leaderReady,
      opponentReady: trainer ? b.leaderReady : b.trainerReady,
      max: official ? 3 : rules.maxTeam,
    };
  });
}
