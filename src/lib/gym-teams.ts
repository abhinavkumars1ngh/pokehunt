import { randomUUID } from "node:crypto";
import { GymDifficulty, Prisma } from "@prisma/client";
import type { PokemonSet } from "pokemon-showdown/dist/sim/teams";
import { db, ensure, log } from "./db";
import { captureToSet, casualSet } from "./game";
import {
  Playstyle,
  analyzePokemonMatchup,
  extractEventRules,
  recommendMoveset,
  toId,
  validatePokemonMoveset,
  validateTeamWithRules,
} from "./movesets";

export const GYM_DIFFICULTIES: readonly GymDifficulty[] = [
  "EASY",
  "MEDIUM",
  "HARD",
] as const;

export async function allocatePokemonToLeader(
  adminId: string,
  leaderId: string,
  speciesIds: string[],
  options: { operationId?: string; reason?: string } = {},
) {
  const normalizedIds = Array.from(
    new Set(speciesIds.map(toId).filter(Boolean)),
  );
  ensure(
    normalizedIds.length >= 1 && normalizedIds.length <= 50,
    "Select between 1 and 50 Pokémon to allocate.",
  );
  const operationId = options.operationId?.trim() || randomUUID();
  const reason = options.reason?.trim() || "Administrative gym leader allocation";

  return db.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM "User" WHERE id=${leaderId} FOR UPDATE`;
      const leader = await tx.user.findUnique({ where: { id: leaderId } });
      ensure(
        leader && !leader.disabled && ["GYM_LEADER", "ADMIN"].includes(leader.role),
        "Target user must be an active Gym Leader.",
        400,
      );
      const event = await tx.event.findUniqueOrThrow({ where: { id: "campus" } });
      const rules = extractEventRules(event);

      const poolEntries = await tx.eventPokemon.findMany({
        where: { eventId: "campus", speciesId: { in: normalizedIds } },
        select: { speciesId: true },
      });
      const validPool = new Set(poolEntries.map((p) => p.speciesId));
      for (const spId of normalizedIds) {
        ensure(
          validPool.has(spId),
          `Pokémon "${spId}" is not in the event catalog.`,
          400,
        );
        ensure(
          !rules.bannedPokemon.includes(spId),
          `Pokémon "${spId}" is banned under current event rules.`,
          400,
        );
      }

      const allocated = [];
      let createdCount = 0;
      let replayedCount = 0;

      for (const spId of normalizedIds) {
        // Idempotent check by (userId, speciesId, allocationId)
        const existing = await tx.capture.findUnique({
          where: {
            userId_speciesId_allocationId: {
              userId: leaderId,
              speciesId: spId,
              allocationId: operationId,
            },
          },
          include: { species: true },
        });
        if (existing) {
          allocated.push(existing);
          replayedCount++;
          continue;
        }

        const set = casualSet(spId, rules);
        const capture = await tx.capture.create({
          data: {
            userId: leaderId,
            speciesId: spId,
            source: "ADMIN_ALLOCATION",
            allocatedBy: adminId,
            allocationId: operationId,
            moves: set.moves,
            ability: set.ability || null,
          },
          include: { species: true },
        });

        await tx.pokemonAllocation.upsert({
          where: {
            operationId_leaderId_speciesId_action: {
              operationId,
              leaderId,
              speciesId: spId,
              action: "GRANT",
            },
          },
          create: {
            operationId,
            adminId,
            leaderId,
            speciesId: spId,
            captureId: capture.id,
            action: "GRANT",
            reason,
          },
          update: {},
        });

        allocated.push(capture);
        createdCount++;
      }

      if (createdCount > 0) {
        await tx.audit.create({
          data: {
            actorId: adminId,
            action: "leader.pokemon.allocate",
            targetId: leaderId,
            reason: `${reason} (${createdCount} Pokémon, op=${operationId})`,
          },
        });
      }

      log("leader.pokemon.allocated", {
        adminId,
        leaderId,
        operationId,
        createdCount,
        replayedCount,
      });

      return { operationId, createdCount, replayedCount, captures: allocated };
    },
    { isolationLevel: "ReadCommitted", maxWait: 15000, timeout: 20000 },
  );
}

export async function revokeAdminAllocation(
  adminId: string,
  captureId: string,
  reason = "Administrative allocation revoked",
) {
  return db.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Capture" WHERE id=${captureId} FOR UPDATE`;
      const capture = await tx.capture.findUnique({ where: { id: captureId } });
      ensure(capture, "Allocated Pokémon not found.", 404);
      ensure(
        capture.source === "ADMIN_ALLOCATION",
        "Only administratively allocated Pokémon can be revoked here.",
        400,
      );
      if (capture.revokedAt) {
        return { capture, alreadyRevoked: true };
      }

      const activeBattle = await tx.battle.findFirst({
        where: {
          status: { in: ["QUEUED", "ACTIVE"] },
          OR: [{ leaderId: capture.userId }, { trainerId: capture.userId }],
        },
      });
      ensure(
        !activeBattle,
        "Finish the gym leader's active battle before revoking allocated Pokémon.",
        409,
      );

      // Remove from saved difficulty team templates (never touches finished/active Battle snapshots)
      await tx.gymTeamMember.deleteMany({ where: { captureId } });
      await tx.teamMember.deleteMany({ where: { captureId } });

      const updated = await tx.capture.update({
        where: { id: captureId },
        data: { revokedAt: new Date() },
      });

      const opId = `revoke:${captureId}`;
      await tx.pokemonAllocation.upsert({
        where: {
          operationId_leaderId_speciesId_action: {
            operationId: opId,
            leaderId: capture.userId,
            speciesId: capture.speciesId,
            action: "REVOKE",
          },
        },
        create: {
          operationId: opId,
          adminId,
          leaderId: capture.userId,
          speciesId: capture.speciesId,
          captureId: capture.id,
          action: "REVOKE",
          reason,
        },
        update: {},
      });

      await tx.audit.create({
        data: {
          actorId: adminId,
          action: "leader.pokemon.revoke",
          targetId: captureId,
          reason,
        },
      });

      return { capture: updated, alreadyRevoked: false };
    },
    { isolationLevel: "ReadCommitted", maxWait: 15000, timeout: 20000 },
  );
}

export async function ensureGymDifficultyTeams(
  gymId: string,
  leaderId: string,
  tx: Pick<typeof db, "gymTeam"> = db,
) {
  for (const difficulty of GYM_DIFFICULTIES) {
    await tx.gymTeam.upsert({
      where: { gymId_leaderId_difficulty: { gymId, leaderId, difficulty } },
      create: { gymId, leaderId, difficulty },
      update: {},
    });
  }
}

export type DifficultyTeamMemberInput = {
  captureId: string;
  moves?: string[];
  ability?: string | null;
};

export async function saveGymDifficultyTeam(
  leaderId: string,
  difficulty: GymDifficulty,
  members: DifficultyTeamMemberInput[],
  expectedVersion?: number,
) {
  return db.$transaction(
    async (tx) => {
      const gym = await tx.gym.findFirst({
        where: {
          deletedAt: null,
          OR: [{ leaderId }, { coLeaderId: leaderId }],
        },
      });
      ensure(gym && !gym.deletedAt, "No gym is assigned to your account.", 404);
      await ensureGymDifficultyTeams(gym.id, leaderId, tx);

      const teamLookup = await tx.gymTeam.findUniqueOrThrow({
        where: {
          gymId_leaderId_difficulty: { gymId: gym.id, leaderId, difficulty },
        },
      });
      await tx.$queryRaw`SELECT id FROM "GymTeam" WHERE id=${teamLookup.id} FOR UPDATE`;
      const team = await tx.gymTeam.findUniqueOrThrow({
        where: { id: teamLookup.id },
      });

      if (expectedVersion !== undefined && team.version !== expectedVersion) {
        ensure(
          false,
          `Your ${difficulty} team was updated concurrently. Please refresh and try again.`,
          409,
        );
      }

      const event = await tx.event.findUniqueOrThrow({ where: { id: "campus" } });
      const rules = extractEventRules(event);

      const captureIds = members.map((m) => m.captureId);
      ensure(
        new Set(captureIds).size === captureIds.length,
        "The same Pokémon instance cannot occupy multiple slots in one team.",
        400,
      );
      ensure(
        members.length <= rules.maxTeam,
        `A team cannot exceed ${rules.maxTeam} Pokémon.`,
        400,
      );

      // Allow saving an empty team (clearing draft) OR a complete valid team
      const builtMembers: {
        captureId: string;
        position: number;
        moves: string[];
        ability: string | null;
        set: PokemonSet;
      }[] = [];

      if (members.length > 0) {
        const owned = await tx.capture.findMany({
          where: { id: { in: captureIds }, userId: leaderId, revokedAt: null },
        });
        ensure(
          owned.length === captureIds.length,
          "You can only include Pokémon you legitimately own.",
          403,
        );
        const byId = new Map(owned.map((c) => [c.id, c]));

        for (let i = 0; i < members.length; i++) {
          const item = members[i];
          const cap = byId.get(item.captureId)!;
          let set: PokemonSet;
          if (item.moves && item.moves.length > 0) {
            const validated = validatePokemonMoveset(
              cap.speciesId,
              item.moves,
              rules,
              item.ability !== undefined ? item.ability : cap.ability,
            );
            set = validated.set;
          } else {
            set = captureToSet(
              {
                speciesId: cap.speciesId,
                moves: cap.moves,
                ability: item.ability !== undefined ? item.ability : cap.ability,
              },
              rules,
            );
          }
          builtMembers.push({
            captureId: cap.id,
            position: i,
            moves: set.moves,
            ability: set.ability || null,
            set,
          });
        }

        validateTeamWithRules(
          builtMembers.map((m) => m.set),
          rules,
        );
      }

      await tx.gymTeamMember.deleteMany({ where: { gymTeamId: team.id } });
      const updated = await tx.gymTeam.update({
        where: { id: team.id },
        data: {
          version: { increment: 1 },
          members: {
            create: builtMembers.map((m) => ({
              captureId: m.captureId,
              position: m.position,
              moves: m.moves,
              ability: m.ability,
              set: m.set as unknown as Prisma.InputJsonValue,
            })),
          },
        },
        include: {
          members: {
            orderBy: { position: "asc" },
            include: { capture: { include: { species: true } } },
          },
        },
      });

      log("gym.difficulty_team.saved", {
        leaderId,
        gymId: gym.id,
        difficulty,
        size: builtMembers.length,
        version: updated.version,
      });

      return updated;
    },
    { isolationLevel: "ReadCommitted", maxWait: 15000, timeout: 20000 },
  );
}

export async function updateGymDifficultyMemberMoveset(
  leaderId: string,
  difficulty: GymDifficulty,
  captureId: string,
  moves: string[],
  options: { ability?: string | null; expectedVersion?: number } = {},
) {
  return db.$transaction(
    async (tx) => {
      const gym = await tx.gym.findFirst({
        where: {
          deletedAt: null,
          OR: [{ leaderId }, { coLeaderId: leaderId }],
        },
      });
      ensure(gym && !gym.deletedAt, "No gym is assigned to your account.", 404);
      const teamLookup = await tx.gymTeam.findUnique({
        where: {
          gymId_leaderId_difficulty: { gymId: gym.id, leaderId, difficulty },
        },
      });
      ensure(teamLookup, `${difficulty} team not found.`, 404);
      await tx.$queryRaw`SELECT id FROM "GymTeam" WHERE id=${teamLookup.id} FOR UPDATE`;
      const team = await tx.gymTeam.findUniqueOrThrow({
        where: { id: teamLookup.id },
        include: {
          members: {
            orderBy: { position: "asc" },
            include: { capture: true },
          },
        },
      });
      if (
        options.expectedVersion !== undefined &&
        team.version !== options.expectedVersion
      ) {
        ensure(
          false,
          `Your ${difficulty} team was updated concurrently. Please refresh and try again.`,
          409,
        );
      }

      const event = await tx.event.findUniqueOrThrow({ where: { id: "campus" } });
      const rules = extractEventRules(event);
      ensure(
        rules.movesetCustomizationEnabled,
        "Moveset customization is currently disabled by event rules.",
        403,
      );

      const member = team.members.find((m) => m.captureId === captureId);
      ensure(member, "Pokémon is not in this difficulty team.", 404);
      ensure(
        member.capture.userId === leaderId && member.capture.revokedAt === null,
        "You do not own this Pokémon.",
        403,
      );

      const abilityToUse =
        options.ability !== undefined ? options.ability : member.ability;
      const { normalizedMoves, set } = validatePokemonMoveset(
        member.capture.speciesId,
        moves,
        rules,
        abilityToUse,
      );

      await tx.gymTeamMember.update({
        where: { id: member.id },
        data: {
          moves: normalizedMoves,
          ability: set.ability || null,
          set: set as unknown as Prisma.InputJsonValue,
        },
      });

      const updatedTeam = await tx.gymTeam.update({
        where: { id: team.id },
        data: { version: { increment: 1 } },
      });

      log("gym.difficulty_member.moveset_updated", {
        leaderId,
        gymId: gym.id,
        difficulty,
        captureId,
        moves: normalizedMoves,
        version: updatedTeam.version,
      });

      return {
        difficulty,
        captureId,
        moves: normalizedMoves,
        ability: set.ability || null,
        set,
        teamVersion: updatedTeam.version,
      };
    },
    { isolationLevel: "ReadCommitted", maxWait: 15000, timeout: 20000 },
  );
}

export async function resetGymDifficultyTeamMovesets(
  leaderId: string,
  difficulty: GymDifficulty,
) {
  const playstyleByDifficulty: Record<GymDifficulty, Playstyle> = {
    EASY: "balanced",
    MEDIUM: "balanced",
    HARD: "mixed",
  };
  return db.$transaction(
    async (tx) => {
      const gym = await tx.gym.findFirst({
        where: {
          deletedAt: null,
          OR: [{ leaderId }, { coLeaderId: leaderId }],
        },
      });
      ensure(gym && !gym.deletedAt, "No gym is assigned to your account.", 404);
      const team = await tx.gymTeam.findUnique({
        where: {
          gymId_leaderId_difficulty: { gymId: gym.id, leaderId, difficulty },
        },
        include: { members: { orderBy: { position: "asc" }, include: { capture: true } } },
      });
      ensure(team && team.members.length > 0, "Configure Pokémon in this team first.", 400);
      const event = await tx.event.findUniqueOrThrow({ where: { id: "campus" } });
      const rules = extractEventRules(event);
      const style = playstyleByDifficulty[difficulty];

      for (const m of team.members) {
        const rec = recommendMoveset(m.capture.speciesId, style, rules);
        const { set } = validatePokemonMoveset(
          m.capture.speciesId,
          rec.moves,
          rules,
          rec.ability,
        );
        await tx.gymTeamMember.update({
          where: { id: m.id },
          data: {
            moves: set.moves,
            ability: set.ability || null,
            set: set as unknown as Prisma.InputJsonValue,
          },
        });
      }
      return tx.gymTeam.update({
        where: { id: team.id },
        data: { version: { increment: 1 } },
        include: {
          members: {
            orderBy: { position: "asc" },
            include: { capture: { include: { species: true } } },
          },
        },
      });
    },
    { isolationLevel: "ReadCommitted", maxWait: 15000, timeout: 20000 },
  );
}

export async function getLeaderDifficultyTeamsSummary(
  gymId: string,
  leaderId: string,
  rules: ReturnType<typeof extractEventRules>,
) {
  await ensureGymDifficultyTeams(gymId, leaderId);
  const teams = await db.gymTeam.findMany({
    where: { gymId, leaderId },
    include: {
      members: {
        orderBy: { position: "asc" },
        include: { capture: { include: { species: true } } },
      },
    },
  });

  const result: Record<
    GymDifficulty,
    {
      id: string;
      difficulty: GymDifficulty;
      version: number;
      valid: boolean;
      validationError: string | null;
      members: {
        captureId: string;
        position: number;
        speciesId: string;
        speciesName: string;
        types: string[];
        moves: string[];
        ability: string | null;
        matchup: ReturnType<typeof analyzePokemonMatchup>;
      }[];
      sharedWeaknesses: { type: string; count: number }[];
    }
  > = {} as never;

  for (const diff of GYM_DIFFICULTIES) {
    const team = teams.find((t) => t.difficulty === diff)!;
    const activeMembers = team.members.filter((m) => m.capture.revokedAt === null);
    const sets: PokemonSet[] = [];
    let valid = false;
    let validationError: string | null = null;
    if (activeMembers.length < rules.minTeam) {
      validationError = `Add at least ${rules.minTeam} Pokémon to make ${diff} ready for battle.`;
    } else {
      try {
        for (const m of activeMembers) {
          const { set } = validatePokemonMoveset(
            m.capture.speciesId,
            m.moves.length ? m.moves : m.capture.moves,
            rules,
            m.ability ?? m.capture.ability,
          );
          sets.push(set);
        }
        validateTeamWithRules(sets, rules);
        valid = true;
      } catch (e) {
        validationError = e instanceof Error ? e.message : "Invalid team configuration.";
      }
    }

    const mapped = activeMembers.map((m) => ({
      captureId: m.captureId,
      position: m.position,
      speciesId: m.capture.speciesId,
      speciesName: m.capture.species.name,
      types: m.capture.species.types,
      moves: m.moves.length ? m.moves : m.capture.moves,
      ability: m.ability ?? m.capture.ability,
      matchup: analyzePokemonMatchup(m.capture.speciesId, rules.generation),
    }));

    const weakCounts: Record<string, number> = {};
    for (const m of mapped) {
      for (const w of m.matchup.weaknesses) {
        weakCounts[w.type] = (weakCounts[w.type] || 0) + 1;
      }
    }
    const sharedWeaknesses = Object.entries(weakCounts)
      .filter(([, count]) => count >= 2)
      .sort((a, b) => b[1] - a[1])
      .map(([type, count]) => ({ type, count }));

    result[diff] = {
      id: team.id,
      difficulty: diff,
      version: team.version,
      valid,
      validationError,
      members: mapped,
      sharedWeaknesses,
    };
  }

  return result;
}

export async function getGymReadinessOverview() {
  const [event, gyms, leaderUsers] = await Promise.all([
    db.event.findUnique({ where: { id: "campus" } }),
    db.gym.findMany({
      where: { deletedAt: null },
      orderBy: { name: "asc" },
      select: {
        id: true,
        name: true,
        type: true,
        badgeName: true,
        available: true,
        leaderId: true,
        coLeaderId: true,
        roster: true,
      },
    }),
    db.user.findMany({
      where: { role: { in: ["GYM_LEADER", "ADMIN"] }, disabled: false },
      select: { id: true, name: true, email: true, role: true },
    }),
  ]);
  const rules = extractEventRules(event);
  const userMap = new Map(leaderUsers.map((u) => [u.id, u]));

  const assignedIds = Array.from(
    new Set(
      gyms.flatMap((g) => [g.leaderId, g.coLeaderId].filter(Boolean) as string[]),
    ),
  );
  const [captureCounts, allGymTeams] = assignedIds.length
    ? await Promise.all([
        db.capture.groupBy({
          by: ["userId"],
          where: { userId: { in: assignedIds }, revokedAt: null },
          _count: { _all: true },
        }),
        db.gymTeam.findMany({
          where: { leaderId: { in: assignedIds } },
          include: {
            members: {
              orderBy: { position: "asc" },
              include: { capture: true },
            },
          },
        }),
      ])
    : [[], []];

  const capCountMap = new Map(captureCounts.map((c) => [c.userId, c._count._all]));
  const teamsByLeader = new Map<string, typeof allGymTeams>();
  for (const t of allGymTeams) {
    const list = teamsByLeader.get(t.leaderId) ?? [];
    list.push(t);
    teamsByLeader.set(t.leaderId, list);
  }

  const summarizeLeader = (gymId: string, uid: string | null) => {
    if (!uid) return null;
    const u = userMap.get(uid);
    const teams = (teamsByLeader.get(uid) ?? []).filter((t) => t.gymId === gymId);
    const difficulties: Record<
      GymDifficulty,
      { configured: boolean; count: number; valid: boolean }
    > = {
      EASY: { configured: false, count: 0, valid: false },
      MEDIUM: { configured: false, count: 0, valid: false },
      HARD: { configured: false, count: 0, valid: false },
    };
    for (const diff of GYM_DIFFICULTIES) {
      const t = teams.find((x) => x.difficulty === diff);
      const activeMembers = (t?.members ?? []).filter(
        (m) => m.capture.userId === uid && m.capture.revokedAt === null,
      );
      let valid = false;
      if (activeMembers.length >= rules.minTeam && activeMembers.length <= rules.maxTeam) {
        try {
          validateTeamWithRules(
            activeMembers.map((m) => m.set as unknown as PokemonSet),
            rules,
          );
          valid = true;
        } catch {
          valid = false;
        }
      }
      difficulties[diff] = {
        configured: activeMembers.length > 0,
        count: activeMembers.length,
        valid,
      };
    }
    const ready =
      difficulties.EASY.valid &&
      difficulties.MEDIUM.valid &&
      difficulties.HARD.valid;
    return {
      id: uid,
      name: u?.name ?? "Unknown",
      email: u?.email ?? "",
      collectionSize: capCountMap.get(uid) ?? 0,
      difficulties,
      ready,
    };
  };

  const gymReports = gyms.map((g) => {
    const primary = summarizeLeader(g.id, g.leaderId);
    const secondary = summarizeLeader(g.id, g.coLeaderId);
    const issues: string[] = [];
    if (!primary) issues.push("Missing primary gym leader");
    else if (!primary.ready) issues.push(`Primary leader (${primary.name}) needs valid Easy/Medium/Hard teams`);
    if (!secondary) issues.push("Missing co-leader (2nd leader slot)");
    else if (!secondary.ready) issues.push(`Co-leader (${secondary.name}) needs valid Easy/Medium/Hard teams`);
    return {
      id: g.id,
      name: g.name,
      type: g.type,
      badgeName: g.badgeName,
      available: g.available,
      primaryLeader: primary,
      coLeader: secondary,
      ready: issues.length === 0,
      issues,
    };
  });

  const outstanding: string[] = [];
  if (gyms.length < 8) {
    outstanding.push(`Only ${gyms.length} active gym(s) configured (expected 8 regular gyms + 6–7 duo gyms = 14–15 total).`);
  }
  const totalAssignedLeaders = gymReports.reduce(
    (sum, g) => sum + (g.primaryLeader ? 1 : 0) + (g.coLeader ? 1 : 0),
    0,
  );
  const readyLeaders = gymReports.reduce(
    (sum, g) => sum + (g.primaryLeader?.ready ? 1 : 0) + (g.coLeader?.ready ? 1 : 0),
    0,
  );
  if (totalAssignedLeaders < 16) {
    outstanding.push(`Only ${totalAssignedLeaders} leader slots assigned (16 needed for 8 regular gyms, 28–30 with additional duos).`);
  }
  if (readyLeaders < totalAssignedLeaders) {
    outstanding.push(`${totalAssignedLeaders - readyLeaders} assigned leader(s) still need valid Easy/Medium/Hard teams.`);
  }

  return {
    totalGyms: gyms.length,
    totalAssignedLeaders,
    readyLeaders,
    availableLeaderAccounts: leaderUsers.filter((u) => u.role === "GYM_LEADER").length,
    gyms: gymReports,
    outstanding,
    eventReady: gyms.length >= 8 && totalAssignedLeaders >= 16 && readyLeaders === totalAssignedLeaders && outstanding.length === 0,
  };
}
