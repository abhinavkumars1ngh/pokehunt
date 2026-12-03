import { randomInt } from "node:crypto";
import { Dex, Teams, TeamValidator } from "pokemon-showdown";
import { db, ensure, transaction, log } from "./db";
import { hashToken } from "./security";
import type { PokemonSet } from "pokemon-showdown/dist/sim/teams";
export function gymBattlesOpen(event: { phase: string; paused: boolean }) {
  return !event.paused && (event.phase === "HUNTING" || event.phase === "BATTLING");
}
export const FORMAT = "gen9ou";
export function casualSet(speciesId: string): PokemonSet {
  const species = Dex.species.get(speciesId);
  ensure(species.exists, "Unknown Pokémon.");
  const learnset = Dex.species.getLearnsetData(species.id).learnset ?? {};
  const moves = Object.entries(learnset)
    .filter(([, sources]) => sources.some((s) => s.startsWith("9")))
    .map(([id]) => Dex.moves.get(id))
    .filter(
      (m) =>
        m.exists &&
        m.category !== "Status" &&
        m.basePower > 0 &&
        m.basePower <= 100 &&
        m.accuracy === 100,
    )
    .sort(
      (a, b) =>
        (species.types.includes(b.type) ? 100 : 0) +
        b.basePower -
        ((species.types.includes(a.type) ? 100 : 0) + a.basePower),
    );
  const selected: string[] = [];
  const types = new Set<string>();
  for (const move of moves) {
    if (types.has(move.type)) continue;
    selected.push(move.name);
    types.add(move.type);
    if (selected.length === 4) break;
  }
  ensure(selected.length > 0, "No supported casual moveset for this Pokémon.");
  return {
    name: species.name,
    species: species.name,
    item: "",
    ability:
      Object.values(species.abilities).find(
        (a) => !["Sand Veil", "Snow Cloak", "Moody"].includes(a),
      ) || species.abilities["0"],
    moves: selected,
    nature: "Hardy",
    gender: "",
    evs: { hp: 85, atk: 85, def: 85, spa: 85, spd: 85, spe: 85 },
    ivs: { hp: 31, atk: 31, def: 31, spa: 31, spd: 31, spe: 31 },
    level: 50,
    shiny: false,
  };
}
export function validateSets(sets: PokemonSet[], min = 1, max = 6) {
  ensure(
    sets.length >= min && sets.length <= max,
    `Choose ${min}–${max} Pokémon.`,
  );
  const errors = new TeamValidator(FORMAT).validateTeam(structuredClone(sets));
  ensure(!errors, errors?.join(" ") ?? "Invalid team.");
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
    where: { id: { in: captureIds }, userId },
  });
  ensure(
    captures.length === captureIds.length,
    "Every Pokémon must belong to you.",
    403,
  );
  const event = await tx.event.findUniqueOrThrow({ where: { id: "campus" } });
  const sets = captureIds.map((id) =>
    casualSet(captures.find((c) => c.id === id)!.speciesId),
  );
  validateSets(sets, event.minTeam, event.maxTeam);
  return sets;
}
export async function claim(userId: string, token: string) {
  const hash = hashToken(token);
  return db.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Event" WHERE id='campus' FOR SHARE`;
      await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "Encounter" WHERE "tokenHash"=${hash} FOR UPDATE`;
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
        const owned = await tx.capture.findMany({where:{userId},select:{speciesId:true}});
        const pool = await tx.eventPokemon.findMany({where:{eventId:event.id,speciesId:{notIn:owned.map(c=>c.speciesId)}},select:{speciesId:true}});
        ensure(pool.length > 0, "You have collected the whole event pool.");
        speciesId = pool[randomInt(pool.length)].speciesId;
      } else ensure(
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
      await tx.encounter.update({
        where: { id: encounter.id },
        data: { claims: { increment: 1 } },
      });
      const capture = await tx.capture.create({
        data: {
          userId,
          encounterId: encounter.id,
          speciesId,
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
  return transaction(async (tx) => {
    const battle = await tx.battle.findUniqueOrThrow({
      where: { id: battleId },
      include: { gym: true },
    });
    if (battle.status !== "ACTIVE") return;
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
    log("battle.finished", { battleId, winnerId });
  });
}
export { Teams };
