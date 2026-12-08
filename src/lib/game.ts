import { randomInt } from "node:crypto";
import { Prisma } from "@prisma/client";
import { Dex, Teams } from "pokemon-showdown";
import { db, ensure, transaction, log } from "./db";
import { hashToken } from "./security";
import type { PokemonSet } from "pokemon-showdown/dist/sim/teams";
import {
  DEFAULT_EVENT_RULES,
  EventRules,
  Playstyle,
  buildPokemonSet,
  extractEventRules,
  recommendMoveset,
  toId,
  validatePokemonMoveset,
  validateTeamWithRules,
} from "./movesets";
import { promotePendingSubstitutionIfReady } from "./official-gyms";

export function gymBattlesOpen(event: { phase: string; paused: boolean }) {
  return !event.paused && (event.phase === "HUNTING" || event.phase === "BATTLING");
}

export const FORMAT = "gen9ou";

export function casualSet(
  speciesId: string,
  rules: EventRules = DEFAULT_EVENT_RULES,
): PokemonSet {
  const rec = recommendMoveset(speciesId, "balanced", rules);
  return buildPokemonSet(speciesId, rec.moves, rules, rec.ability);
}

export function captureToSet(
  capture: { speciesId: string; moves?: string[] | null; ability?: string | null },
  rules: EventRules = DEFAULT_EVENT_RULES,
): PokemonSet {
  if (capture.moves && capture.moves.length > 0) {
    const { set } = validatePokemonMoveset(
      capture.speciesId,
      capture.moves,
      rules,
      capture.ability ?? null,
    );
    return set;
  }
  return casualSet(capture.speciesId, rules);
}

export function validateSets(
  sets: PokemonSet[],
  min = 1,
  max = 6,
  rules: EventRules = DEFAULT_EVENT_RULES,
) {
  validateTeamWithRules(sets, { ...rules, minTeam: min, maxTeam: max });
}

export async function ownedSets(
  userId: string,
  captureIds: string[],
  tx: Pick<typeof db, "capture" | "event"> = db,
) {
  ensure(
    new Set(captureIds).size === captureIds.length,
    "A capture cannot occupy two team slots.",
  );
  const captures = await tx.capture.findMany({
    where: { id: { in: captureIds }, userId, revokedAt: null },
  });
  ensure(
    captures.length === captureIds.length,
    "Every Pokémon must belong to you.",
    403,
  );
  const event = await tx.event.findUniqueOrThrow({ where: { id: "campus" } });
  const rules = extractEventRules(event);
  const sets = captureIds.map((id) =>
    captureToSet(captures.find((c) => c.id === id)!, rules),
  );
  validateTeamWithRules(sets, rules);
  return sets;
}

export async function updateCaptureMoveset(
  userId: string,
  captureId: string,
  moves: string[],
  options: { ability?: string | null; expectedVersion?: number } = {},
) {
  return db.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Capture" WHERE id=${captureId} FOR UPDATE`;
      const event = await tx.event.findUniqueOrThrow({ where: { id: "campus" } });
      const rules = extractEventRules(event);
      ensure(
        rules.movesetCustomizationEnabled,
        "Moveset customization is currently disabled by event rules.",
        403,
      );
      const capture = await tx.capture.findUnique({
        where: { id: captureId },
        include: { species: true },
      });
      ensure(capture && !capture.revokedAt, "Pokémon not found.", 404);
      ensure(
        capture.userId === userId,
        "You cannot modify another trainer's Pokémon.",
        403,
      );
      if (
        options.expectedVersion !== undefined &&
        capture.movesetVersion !== options.expectedVersion
      ) {
        ensure(
          false,
          "This Pokémon's moveset was modified concurrently. Please refresh and try again.",
          409,
        );
      }

      const abilityToUse =
        options.ability !== undefined ? options.ability : capture.ability;
      const { normalizedMoves, set } = validatePokemonMoveset(
        capture.speciesId,
        moves,
        rules,
        abilityToUse,
      );

      const updated = await tx.capture.update({
        where: { id: captureId },
        data: {
          moves: normalizedMoves,
          ability: set.ability || null,
          movesetVersion: { increment: 1 },
          movesetUpdatedAt: new Date(),
        },
        include: { species: true },
      });

      // Sync saved team templates for FUTURE battles only; never touches active Battle snapshots.
      await tx.teamMember.updateMany({
        where: { captureId },
        data: { set: set as unknown as Prisma.InputJsonValue },
      });

      log("moveset.capture.updated", {
        userId,
        captureId,
        speciesId: capture.speciesId,
        moves: normalizedMoves,
        version: updated.movesetVersion,
      });

      return { capture: updated, set, rules };
    },
    { isolationLevel: "ReadCommitted", maxWait: 15000, timeout: 20000 },
  );
}

export async function resetCaptureMoveset(
  userId: string,
  captureId: string,
  playstyle: Playstyle = "balanced",
) {
  const [event, capture] = await Promise.all([
    db.event.findUniqueOrThrow({ where: { id: "campus" } }),
    db.capture.findUnique({ where: { id: captureId } }),
  ]);
  ensure(capture, "Pokémon not found.", 404);
  ensure(
    capture.userId === userId,
    "You cannot modify another trainer's Pokémon.",
    403,
  );
  const rules = extractEventRules(event);
  const rec = recommendMoveset(capture.speciesId, playstyle, rules);
  const result = await updateCaptureMoveset(userId, captureId, rec.moves, {
    ability: rec.ability || null,
  });
  return { ...result, recommendation: rec };
}

export type GymCustomMovesetMap = Record<
  string,
  { moves: string[]; ability?: string | null; updatedAt?: string }
>;

export function parseGymCustomMovesets(raw: unknown): GymCustomMovesetMap {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const result: GymCustomMovesetMap = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (v && typeof v === "object" && Array.isArray((v as { moves?: unknown }).moves)) {
      const entry = v as { moves: unknown[]; ability?: unknown; updatedAt?: unknown };
      result[toId(k)] = {
        moves: entry.moves.map(String),
        ability: typeof entry.ability === "string" ? entry.ability : null,
        updatedAt: typeof entry.updatedAt === "string" ? entry.updatedAt : undefined,
      };
    }
  }
  return result;
}

export function resolveGymPokemonSet(
  speciesId: string,
  customMap: GymCustomMovesetMap,
  rules: EventRules,
): PokemonSet {
  const id = toId(speciesId);
  const custom = customMap[id];
  if (custom && custom.moves.length > 0) {
    const { set } = validatePokemonMoveset(id, custom.moves, rules, custom.ability ?? null);
    return set;
  }
  return casualSet(id, rules);
}

export async function updateGymPokemonMoveset(
  leaderId: string,
  speciesId: string,
  moves: string[],
  options: { ability?: string | null; expectedVersion?: number } = {},
) {
  return db.$transaction(
    async (tx) => {
      const gymLookup = await tx.gym.findUnique({ where: { leaderId } });
      ensure(gymLookup && !gymLookup.deletedAt, "No gym is assigned to your account.", 404);
      await tx.$queryRaw`SELECT id FROM "Gym" WHERE id=${gymLookup.id} FOR UPDATE`;
      const gym = await tx.gym.findUniqueOrThrow({ where: { id: gymLookup.id } });
      ensure(gym.leaderId === leaderId, "Unauthorized gym access.", 403);

      const event = await tx.event.findUniqueOrThrow({ where: { id: "campus" } });
      const rules = extractEventRules(event);
      ensure(
        rules.movesetCustomizationEnabled,
        "Moveset customization is currently disabled by event rules.",
        403,
      );

      if (
        options.expectedVersion !== undefined &&
        gym.teamVersion !== options.expectedVersion
      ) {
        ensure(
          false,
          "Gym team was modified concurrently. Please refresh and try again.",
          409,
        );
      }

      const normalizedSpecies = toId(speciesId);
      ensure(
        gym.roster.map(toId).includes(normalizedSpecies),
        "Choose a Pokémon from your approved gym roster.",
        403,
      );

      const customMap = parseGymCustomMovesets(gym.customMovesets);
      const prevAbility = customMap[normalizedSpecies]?.ability ?? null;
      const abilityToUse =
        options.ability !== undefined ? options.ability : prevAbility;

      const { normalizedMoves, set } = validatePokemonMoveset(
        normalizedSpecies,
        moves,
        rules,
        abilityToUse,
      );

      customMap[normalizedSpecies] = {
        moves: normalizedMoves,
        ability: set.ability || null,
        updatedAt: new Date().toISOString(),
      };

      // Update current gym team template if this species is on it (for FUTURE battles only)
      const currentTeam = Array.isArray(gym.team)
        ? (gym.team as unknown as PokemonSet[])
        : [];
      const nextTeam = currentTeam.map((member) =>
        toId(member.species) === normalizedSpecies ? set : member,
      );

      const updatedGym = await tx.gym.update({
        where: { id: gym.id },
        data: {
          customMovesets: customMap as unknown as Prisma.InputJsonValue,
          team: nextTeam as unknown as Prisma.InputJsonValue,
          teamVersion: { increment: 1 },
        },
      });

      log("moveset.gym.updated", {
        leaderId,
        gymId: gym.id,
        speciesId: normalizedSpecies,
        moves: normalizedMoves,
        version: updatedGym.teamVersion,
      });

      return { gym: updatedGym, set, moves: normalizedMoves, rules };
    },
    { isolationLevel: "ReadCommitted", maxWait: 15000, timeout: 20000 },
  );
}

export async function resetGymPokemonMoveset(
  leaderId: string,
  speciesId: string,
  playstyle: Playstyle = "balanced",
) {
  const [event, gym] = await Promise.all([
    db.event.findUniqueOrThrow({ where: { id: "campus" } }),
    db.gym.findUnique({ where: { leaderId } }),
  ]);
  ensure(gym && !gym.deletedAt, "No gym is assigned to your account.", 404);
  const normalizedSpecies = toId(speciesId);
  ensure(
    gym.roster.map(toId).includes(normalizedSpecies),
    "Choose a Pokémon from your approved gym roster.",
    403,
  );
  const rules = extractEventRules(event);
  const rec = recommendMoveset(normalizedSpecies, playstyle, rules);
  const result = await updateGymPokemonMoveset(leaderId, normalizedSpecies, rec.moves, {
    ability: rec.ability || null,
  });
  return { ...result, recommendation: rec };
}

export async function updateGymTeam(
  leaderId: string,
  speciesIds: string[],
  expectedVersion?: number,
) {
  return db.$transaction(
    async (tx) => {
      const gymLookup = await tx.gym.findUnique({ where: { leaderId } });
      ensure(gymLookup && !gymLookup.deletedAt, "No gym is assigned to your account.", 404);
      await tx.$queryRaw`SELECT id FROM "Gym" WHERE id=${gymLookup.id} FOR UPDATE`;
      const gym = await tx.gym.findUniqueOrThrow({ where: { id: gymLookup.id } });
      ensure(gym.leaderId === leaderId, "Unauthorized gym access.", 403);

      if (expectedVersion !== undefined && gym.teamVersion !== expectedVersion) {
        ensure(
          false,
          "Gym team was modified concurrently. Please refresh and try again.",
          409,
        );
      }

      const event = await tx.event.findUniqueOrThrow({ where: { id: "campus" } });
      const rules = extractEventRules(event);
      const normalizedIds = speciesIds.map(toId);
      ensure(
        new Set(normalizedIds).size === normalizedIds.length,
        "Each gym team slot must be a distinct Pokémon.",
      );
      const rosterSet = new Set(gym.roster.map(toId));
      ensure(
        normalizedIds.every((s) => rosterSet.has(s)),
        "Choose Pokémon from your approved roster.",
      );

      const customMap = parseGymCustomMovesets(gym.customMovesets);
      const sets = normalizedIds.map((s) => resolveGymPokemonSet(s, customMap, rules));
      validateTeamWithRules(sets, rules);

      const updated = await tx.gym.update({
        where: { id: gym.id },
        data: {
          team: sets as unknown as Prisma.InputJsonValue,
          teamVersion: { increment: 1 },
        },
      });
      return updated;
    },
    { isolationLevel: "ReadCommitted", maxWait: 15000, timeout: 20000 },
  );
}

export async function claim(userId: string, token: string) {
  const hash = hashToken(token);
  return db.$transaction(
    async (tx) => {
      // Lock only the individual trainer's row so different trainers scanning the same QR do not block each other
      await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId} FOR UPDATE`;
      const user = await tx.user.findUniqueOrThrow({ where: { id: userId } });
      ensure(
        !user.disabled && user.registered,
        "You are not eligible for this event.",
        403,
      );
      const encounter = await tx.encounter.findUnique({
        where: { tokenHash: hash },
        include: { event: true, species: true },
      });
      ensure(encounter, "Invalid or replaced encounter code.", 404);
      const prior = await tx.capture.findUnique({
        where: { userId_encounterId: { userId, encounterId: encounter.id } },
        include: { species: true },
      });
      if (prior) return { capture: prior, alreadyCaught: true, points: 0 };
      const event = encounter.event;
      const now = new Date();
      ensure(!event.paused, "The event is temporarily paused.");
      ensure(
        event.phase === "HUNTING" ||
          (event.phase === "BATTLING" && event.huntingOverlap),
        "Hunting is not open right now.",
      );
      ensure(
        !event.startsAt || event.startsAt <= now,
        "The event has not started.",
      );
      ensure(!event.endsAt || event.endsAt > now, "The event has ended.");
      ensure(encounter.active, "This encounter is inactive.");
      ensure(encounter.startsAt <= now, "This encounter is not open yet.");
      ensure(
        !encounter.expiresAt || encounter.expiresAt > now,
        "This encounter has expired.",
      );
      ensure(
        encounter.maxClaims === null || encounter.claims < encounter.maxClaims,
        "All captures for this encounter have been claimed.",
      );
      let speciesId = encounter.speciesId;
      if (encounter.randomPool) {
        const owned = await tx.capture.findMany({ where: { userId }, select: { speciesId: true } });
        const pool = await tx.eventPokemon.findMany({
          where: { eventId: event.id, speciesId: { notIn: owned.map((c) => c.speciesId) } },
          select: { speciesId: true },
        });
        ensure(pool.length > 0, "You have collected the whole event pool.");
        speciesId = pool[randomInt(pool.length)].speciesId;
      } else
        ensure(
          await tx.eventPokemon.findUnique({
            where: {
              eventId_speciesId: {
                eventId: event.id,
                speciesId: encounter.speciesId,
              },
            },
          }),
          "This Pokémon is not in the event pool.",
        );
      // Atomic conditional increment enforces maxClaims without a global Event lock
      const incremented = await tx.$executeRaw`
        UPDATE "Encounter"
        SET "claims" = "claims" + 1
        WHERE "id" = ${encounter.id}
          AND "active" = true
          AND ("maxClaims" IS NULL OR "claims" < "maxClaims")
      `;
      ensure(
        incremented === 1,
        "All captures for this encounter have been claimed.",
      );
      const rules = extractEventRules(event);
      let defaultMoves: string[] = [];
      let defaultAbility: string | null = null;
      try {
        const rec = recommendMoveset(speciesId, "balanced", rules);
        defaultMoves = rec.moves;
        defaultAbility = rec.ability || null;
      } catch {
        // Fallback if species has no moves under temporary custom rules
      }
      const capture = await tx.capture.create({
        data: {
          userId,
          encounterId: encounter.id,
          speciesId,
          moves: defaultMoves,
          ability: defaultAbility,
        },
        include: { species: true },
      });
      await tx.points.create({
        data: {
          userId,
          source: `capture:${capture.id}`,
          amount: event.capturePoints,
        },
      });
      log("capture.confirmed", { userId, encounterId: encounter.id });
      return { capture, alreadyCaught: false, points: event.capturePoints };
    },
    { isolationLevel: "ReadCommitted", maxWait: 15000, timeout: 20000 },
  );
}

export async function finishBattle(battleId: string, winnerId: string | null) {
  const outcome = await transaction(async (tx) => {
    const battle = await tx.battle.findUniqueOrThrow({
      where: { id: battleId },
      include: { gym: true },
    });
    if (battle.status !== "ACTIVE") return null;
    ensure(
      winnerId === null ||
        [battle.trainerId, battle.leaderId].includes(winnerId),
      "Invalid winner.",
    );
    await tx.battle.update({
      where: { id: battleId },
      data: { status: "FINISHED", winnerId, endedAt: new Date() },
    });
    await tx.challenge.update({
      where: { id: battle.challengeId },
      data: { status: "FINISHED" },
    });
    if (winnerId === battle.trainerId) {
      if (battle.gym.category === "TEAM_ROCKET") {
        // Team Rocket victories award encounter points only — NEVER an official gym badge
        const rocketSource = `rocket:${battleId}:${winnerId}`;
        const priorPts = await tx.points.findUnique({ where: { source: rocketSource } });
        if (!priorPts && battle.gym.reward > 0) {
          await tx.points.create({
            data: {
              userId: winnerId,
              source: rocketSource,
              amount: battle.gym.reward,
            },
          });
        }
      } else {
        const prior = await tx.userBadge.findUnique({
          where: { userId_gymId: { userId: winnerId, gymId: battle.gymId } },
        });
        if (!prior) {
          await tx.userBadge.create({
            data: { userId: winnerId, gymId: battle.gymId, battleId },
          });
          await tx.points.create({
            data: {
              userId: winnerId,
              source: `badge:${battle.gymId}:${winnerId}`,
              amount: battle.gym.reward,
            },
          });
        }
      }
    }
    log("battle.finished", {
      battleId,
      winnerId,
      category: battle.gym.category,
      officialCode: battle.gym.officialCode,
    });
    return { gymId: battle.gymId, leaderPosition: battle.leaderPosition };
  });
  if (outcome) {
    await promotePendingSubstitutionIfReady(outcome.gymId, outcome.leaderPosition).catch(
      () => {},
    );
  }
}

export { Teams, Dex };
