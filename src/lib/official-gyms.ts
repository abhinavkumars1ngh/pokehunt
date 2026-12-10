import presetCatalog from "./official-presets.json";
import {
  EstablishmentCategory,
  GymDifficulty,
  OfficialGymCode,
  Prisma,
  Role,
} from "@prisma/client";
import type { PokemonSet } from "pokemon-showdown/dist/sim/teams";
import { db, ensure, log } from "./db";
import { invalidateUserCache } from "./auth";
import {
  analyzePokemonMatchup,
  extractEventRules,
  recommendMoveset,
  validatePokemonMoveset,
  validateTeamWithRules,
} from "./movesets";

export const OFFICIAL_GYM_DEFINITIONS: ReadonlyArray<{
  code: OfficialGymCode;
  name: string;
  type: string;
  badgeName: string;
  description: string;
  color: string;
  secondaryColor: string;
  icon: "flame" | "droplets" | "mountain" | "leaf" | "eye" | "crown" | "moon" | "star";
}> = [
  {
    code: "FIRE",
    name: "Fire Gym",
    type: "Fire",
    badgeName: "Fire Gym Badge",
    description: "Official Fire-type campus gym. Defeat either Fire Gym representative to earn the Fire Gym Badge.",
    color: "#ef4444",
    secondaryColor: "#f97316",
    icon: "flame",
  },
  {
    code: "WATER",
    name: "Water Gym",
    type: "Water",
    badgeName: "Water Gym Badge",
    description: "Official Water-type campus gym. Defeat either Water Gym representative to earn the Water Gym Badge.",
    color: "#3b82f6",
    secondaryColor: "#06b6d4",
    icon: "droplets",
  },
  {
    code: "GROUND",
    name: "Ground Gym",
    type: "Ground",
    badgeName: "Ground Gym Badge",
    description: "Official Ground-type campus gym. Defeat either Ground Gym representative to earn the Ground Gym Badge.",
    color: "#d97706",
    secondaryColor: "#a16207",
    icon: "mountain",
  },
  {
    code: "GRASS",
    name: "Grass Gym",
    type: "Grass",
    badgeName: "Grass Gym Badge",
    description: "Official Grass-type campus gym. Defeat either Grass Gym representative to earn the Grass Gym Badge.",
    color: "#22c55e",
    secondaryColor: "#15803d",
    icon: "leaf",
  },
  {
    code: "PSYCHIC",
    name: "Psychic Gym",
    type: "Psychic",
    badgeName: "Psychic Gym Badge",
    description: "Official Psychic-type campus gym. Defeat either Psychic Gym representative to earn the Psychic Gym Badge.",
    color: "#ec4899",
    secondaryColor: "#a855f7",
    icon: "eye",
  },
  {
    code: "DRAGON",
    name: "Dragon Gym",
    type: "Dragon",
    badgeName: "Dragon Gym Badge",
    description: "Official Dragon-type campus gym. Defeat either Dragon Gym representative to earn the Dragon Gym Badge.",
    color: "#6366f1",
    secondaryColor: "#4f46e5",
    icon: "crown",
  },
  {
    code: "DARK",
    name: "Dark Gym",
    type: "Dark",
    badgeName: "Dark Gym Badge",
    description: "Official Dark-type campus gym. Defeat either Dark Gym representative to earn the Dark Gym Badge.",
    color: "#475569",
    secondaryColor: "#1e293b",
    icon: "moon",
  },
  {
    code: "NORMAL",
    name: "Normal Gym",
    type: "Normal",
    badgeName: "Normal Gym Badge",
    description: "Official Normal-type campus gym. Defeat either Normal Gym representative to earn the Normal Gym Badge.",
    color: "#a8a29e",
    secondaryColor: "#78716c",
    icon: "star",
  },
];

export const OFFICIAL_DIFFICULTIES: readonly GymDifficulty[] = [
  "EASY",
  "MEDIUM",
  "HARD",
];

export const OFFICIAL_TEAM_SIZE = 3;

export function getOfficialGymMeta(code: OfficialGymCode | null | undefined) {
  if (!code) return null;
  return OFFICIAL_GYM_DEFINITIONS.find((d) => d.code === code) ?? null;
}

/**
 * Idempotently ensures all 8 permanent official gyms and their 24 empty
 * (EASY, MEDIUM, HARD) shared team slots exist without overwriting any
 * existing leader assignments, allocations, or configured teams.
 */
export async function ensureOfficialGymsSeeded() {
  const gyms = [];
  for (const def of OFFICIAL_GYM_DEFINITIONS) {
    const gym = await db.gym.upsert({
      where: { officialCode: def.code },
      create: {
        category: "OFFICIAL_GYM",
        officialCode: def.code,
        name: def.name,
        type: def.type,
        description: def.description,
        badgeName: def.badgeName,
        available: false,
        leader1Available: false,
        leader2Available: false,
        roster: [],
        team: [],
      },
      update: {
        // Preserve existing leaderId, coLeaderId, availability, allocations, and teams!
        deletedAt: null,
        category: "OFFICIAL_GYM",
      },
    });
    for (const difficulty of OFFICIAL_DIFFICULTIES) {
      await db.officialGymTeam.upsert({
        where: { gymId_difficulty: { gymId: gym.id, difficulty } },
        create: { gymId: gym.id, difficulty },
        update: {},
      });
    }
    gyms.push(gym);
  }
  return gyms;
}

/** Fill pristine presets only. A versioned empty team is an intentional admin edit. */
export async function seedCanonicalPresets() {
  await ensureOfficialGymsSeeded();
  const rules = extractEventRules(await db.event.findUniqueOrThrow({where:{id:"campus"}}));
  for (const def of OFFICIAL_GYM_DEFINITIONS) {
    const gym = await db.gym.findUniqueOrThrow({where:{officialCode:def.code}});
    for (const difficulty of OFFICIAL_DIFFICULTIES) {
      await db.$transaction(async tx => {
        const team = await tx.officialGymTeam.findUniqueOrThrow({where:{gymId_difficulty:{gymId:gym.id,difficulty}}});
        await tx.$queryRaw`SELECT id FROM "OfficialGymTeam" WHERE id=${team.id} FOR UPDATE`;
        const existing = await tx.officialGymTeam.findUniqueOrThrow({where:{id:team.id},include:{slots:true}});
        if (existing.version || existing.slots.length) return;
        const sets: PokemonSet[] = [];
        for (const [i,slot] of presetCatalog[def.code][difficulty].entries()) {
          const speciesId = slot.species.toLowerCase().replace(/[^a-z0-9]/g,"");
          const spec: {species:string;moves?:string[];ability?:string;nature?:string;evs?:Partial<PokemonSet["evs"]>} = slot;
          const selected = spec.moves ? {moves:spec.moves,ability:spec.ability} : recommendMoveset(speciesId,difficulty==="HARD"?"mixed":"balanced",rules);
          const {set} = validatePokemonMoveset(speciesId,selected.moves,rules,selected.ability);
          if (spec.nature) {
            Object.assign(set,{nature:spec.nature,evs:{hp:0,atk:0,def:0,spa:0,spd:0,spe:0,...spec.evs}});
          }
          sets.push(set);
          const allocation = await tx.gymPokemonAllocation.upsert({where:{gymId_speciesId:{gymId:gym.id,speciesId}},create:{gymId:gym.id,speciesId,allocatedBy:"official-seed",reason:"Canonical preset"},update:{}});
          ensure(!allocation.revokedAt,"Canonical allocation has been revoked: "+speciesId);
          await tx.officialGymTeamSlot.create({data:{gymTeamId:team.id,allocationId:allocation.id,position:i+1,moves:set.moves,ability:set.ability,set:set as unknown as Prisma.InputJsonValue}});
        }
        validateTeamWithRules(sets,{...rules,minTeam:3,maxTeam:3});
        await tx.officialGymTeam.update({where:{id:team.id},data:{version:{increment:1}}});
      });
    }
  }
}

/**
 * Allocates Pokémon species directly to a Gym (Official Gym or Team Rocket).
 * Enforces 150-Pokémon event catalog membership and official gym type rules.
 */
export async function allocateSpeciesToGym(
  adminId: string,
  gymId: string,
  speciesIds: string[],
  options: { reason?: string; allowTypeException?: boolean } = {},
) {
  const uniqueIds = Array.from(new Set(speciesIds.map((s) => s.trim().toLowerCase()).filter(Boolean)));
  ensure(uniqueIds.length > 0 && uniqueIds.length <= 50, "Choose 1–50 Pokémon to allocate.");
  const reason = (options.reason ?? "").trim() || "Admin gym roster allocation";

  return db.$transaction(async (tx) => {
    const gym = await tx.gym.findFirst({ where: { id: gymId, deletedAt: null } });
    ensure(gym, "Establishment not found.", 404);

    const poolEntries = await tx.eventPokemon.findMany({
      where: { eventId: "campus", speciesId: { in: uniqueIds } },
      include: { species: true },
    });
    const poolMap = new Map(poolEntries.map((p) => [p.speciesId, p]));

    const allocated = [];
    for (const sid of uniqueIds) {
      const entry = poolMap.get(sid);
      ensure(entry, `Pokémon "${sid}" is not in the 150-Pokémon event catalog.`, 400);

      if (gym.category === "OFFICIAL_GYM" && !options.allowTypeException) {
        const gymTypeLower = gym.type.toLowerCase();
        const matchesBattleType = entry.species.types.some(
          (t) => t.toLowerCase() === gymTypeLower,
        );
        const matchesEventCategory =
          entry.gymCategory.toLowerCase() === gymTypeLower;
        ensure(
          matchesBattleType || matchesEventCategory,
          `${entry.species.name} (${entry.species.types.join("/")}, category: ${entry.gymCategory || "none"}) is not eligible for ${gym.name} (${gym.type}-type).`,
          400,
        );
      }

      const row = await tx.gymPokemonAllocation.upsert({
        where: { gymId_speciesId: { gymId: gym.id, speciesId: sid } },
        create: {
          gymId: gym.id,
          speciesId: sid,
          allocatedBy: adminId,
          reason,
          revokedAt: null,
        },
        update: {
          revokedAt: null,
          allocatedBy: adminId,
          reason,
        },
        include: { species: true },
      });
      allocated.push(row);
    }

    // Keep legacy gym.roster synced with active allocations for display compatibility
    const activeAllocs = await tx.gymPokemonAllocation.findMany({
      where: { gymId: gym.id, revokedAt: null },
      select: { speciesId: true },
      orderBy: { createdAt: "asc" },
    });
    await tx.gym.update({
      where: { id: gym.id },
      data: { roster: activeAllocs.map((a) => a.speciesId) },
    });

    await tx.audit.create({
      data: {
        actorId: adminId,
        action: "gym.pokemon.allocated",
        targetId: gym.id,
        reason: `${reason} (${uniqueIds.join(", ")})`,
      },
    });
    log("gym.pokemon.allocated", {
      adminId,
      gymId: gym.id,
      category: gym.category,
      count: allocated.length,
    });
    return { gymId: gym.id, allocations: allocated };
  });
}

/**
 * Safely revokes a gym Pokémon allocation, preventing removal if it is used
 * inside a currently configured official difficulty team unless forced,
 * and never affecting active battles (which use immutable snapshots).
 */
export async function revokeGymAllocation(
  adminId: string,
  gymId: string,
  allocationId: string,
  reason = "Admin removed gym allocation",
) {
  return db.$transaction(async (tx) => {
    const alloc = await tx.gymPokemonAllocation.findFirst({
      where: { id: allocationId, gymId, revokedAt: null },
      include: { species: true },
    });
    ensure(alloc, "Gym Pokémon allocation not found.", 404);

    // Remove from any official team slots so incomplete teams immediately drop out of Ready status
    await tx.officialGymTeamSlot.deleteMany({ where: { allocationId: alloc.id } });
    await tx.gymPokemonAllocation.update({
      where: { id: alloc.id },
      data: { revokedAt: new Date() },
    });

    const remaining = await tx.gymPokemonAllocation.findMany({
      where: { gymId, revokedAt: null },
      select: { speciesId: true },
      orderBy: { createdAt: "asc" },
    });
    await tx.gym.update({
      where: { id: gymId },
      data: { roster: remaining.map((r) => r.speciesId) },
    });

    await tx.audit.create({
      data: {
        actorId: adminId,
        action: "gym.pokemon.revoked",
        targetId: gymId,
        reason: `${reason} (${alloc.species.name})`,
      },
    });
    return { revoked: true, allocationId: alloc.id, speciesId: alloc.speciesId };
  });
}

export type OfficialSlotInput = {
  allocationId: string;
  moves?: string[];
  ability?: string | null;
};

/**
 * Administrator-only: saves one of the 3 shared predefined difficulty teams
 * (EASY, MEDIUM, HARD) for an official gym.
 * - Rejects > 3 Pokémon.
 * - Rejects any Pokémon not actively allotted to THIS exact gym.
 * - Rejects duplicate allocations/species in the same team.
 * - Uses optimistic concurrency via expectedVersion.
 */
export async function saveOfficialGymTeam(
  adminId: string,
  gymId: string,
  difficulty: GymDifficulty,
  slots: OfficialSlotInput[],
  expectedVersion?: number,
) {
  ensure(
    slots.length <= OFFICIAL_TEAM_SIZE,
    `Official difficulty teams may contain at most ${OFFICIAL_TEAM_SIZE} Pokémon.`,
    400,
  );
  const allocIds = slots.map((s) => s.allocationId);
  ensure(
    new Set(allocIds).size === allocIds.length,
    "Each Pokémon in a difficulty team must be distinct.",
    400,
  );

  return db.$transaction(async (tx) => {
    const gym = await tx.gym.findFirst({
      where: { id: gymId, deletedAt: null, category: "OFFICIAL_GYM" },
    });
    ensure(gym, "Official gym not found.", 404);

    const teamRow = await tx.officialGymTeam.upsert({
      where: { gymId_difficulty: { gymId: gym.id, difficulty } },
      create: { gymId: gym.id, difficulty },
      update: {},
    });
    await tx.$queryRaw`SELECT id FROM "OfficialGymTeam" WHERE id=${teamRow.id} FOR UPDATE`;
    const locked = await tx.officialGymTeam.findUniqueOrThrow({
      where: { id: teamRow.id },
    });
    if (expectedVersion !== undefined && locked.version !== expectedVersion) {
      ensure(
        false,
        `${gym.name} ${difficulty} Team was modified concurrently. Please refresh and try again.`,
        409,
      );
    }

    const event = await tx.event.findUnique({ where: { id: "campus" } });
    const rules = extractEventRules(event);

    const allocations = allocIds.length
      ? await tx.gymPokemonAllocation.findMany({
          where: { id: { in: allocIds }, gymId: gym.id, revokedAt: null },
          include: { species: true },
        })
      : [];
    ensure(
      allocations.length === allocIds.length,
      `Every Pokémon must be actively allotted to ${gym.name}. Cross-gym or unallocated Pokémon are rejected.`,
      403,
    );
    const allocMap = new Map(allocations.map((a) => [a.id, a]));

    const builtSlots: {
      allocationId: string;
      position: number;
      moves: string[];
      ability: string | null;
      set: PokemonSet;
    }[] = [];

    for (let i = 0; i < slots.length; i++) {
      const input = slots[i];
      const alloc = allocMap.get(input.allocationId)!;
      const previous = await tx.officialGymTeamSlot.findFirst({where:{gymTeamId:locked.id,allocationId:alloc.id}});
      const playstyle = difficulty === "HARD" ? "mixed" : "balanced";
      const moves =
        input.moves && input.moves.length > 0
          ? input.moves
          : previous?.moves ?? recommendMoveset(alloc.speciesId, playstyle, rules).moves;
      const { set } = validatePokemonMoveset(
        alloc.speciesId,
        moves,
        rules,
        input.ability ?? previous?.ability ?? undefined,
      );
      if (previous) {
        const saved = previous.set as unknown as PokemonSet;
        Object.assign(set,{evs:saved.evs,nature:saved.nature,item:saved.item});
      }
      builtSlots.push({
        allocationId: alloc.id,
        position: i + 1,
        moves: set.moves,
        ability: set.ability || null,
        set,
      });
    }

    if (builtSlots.length > 0) {
      validateTeamWithRules(
        builtSlots.map((s) => s.set),
        { ...rules, minTeam: 1, maxTeam: OFFICIAL_TEAM_SIZE },
      );
    }

    await tx.officialGymTeamSlot.deleteMany({ where: { gymTeamId: locked.id } });
    for (const s of builtSlots) {
      await tx.officialGymTeamSlot.create({
        data: {
          gymTeamId: locked.id,
          allocationId: s.allocationId,
          position: s.position,
          moves: s.moves,
          ability: s.ability,
          set: s.set as unknown as Prisma.InputJsonValue,
        },
      });
    }

    const updated = await tx.officialGymTeam.update({
      where: { id: locked.id },
      data: { version: { increment: 1 } },
      include: {
        slots: {
          orderBy: { position: "asc" },
          include: { allocation: { include: { species: true } } },
        },
      },
    });

    await tx.audit.create({
      data: {
        actorId: adminId,
        action: "official_gym.team.saved",
        targetId: gym.id,
        reason: `${difficulty} team saved (${builtSlots.length}/${OFFICIAL_TEAM_SIZE} Pokémon, v${updated.version})`,
      },
    });
    log("official_gym.team.saved", {
      adminId,
      gymId: gym.id,
      difficulty,
      count: builtSlots.length,
      version: updated.version,
    });
    return updated;
  });
}

export type OfficialDifficultyTeamSummary = {
  id: string;
  difficulty: GymDifficulty;
  label: string;
  version: number;
  count: number;
  requiredCount: number;
  status: "NOT_CONFIGURED" | "INCOMPLETE" | "INVALID" | "READY";
  statusLabel: string;
  ready: boolean;
  validationError: string | null;
  slots: {
    allocationId: string;
    position: number;
    speciesId: string;
    speciesName: string;
    types: string[];
    moves: string[];
    ability: string | null;
    matchup: ReturnType<typeof analyzePokemonMatchup>;
  }[];
};

export async function getOfficialGymTeamsSummary(
  gymId: string,
  rules: ReturnType<typeof extractEventRules>,
): Promise<Record<GymDifficulty, OfficialDifficultyTeamSummary>> {
  const teams = await db.officialGymTeam.findMany({
    where: { gymId },
    include: {
      slots: {
        orderBy: { position: "asc" },
        include: { allocation: { include: { species: true } } },
      },
    },
  });

  const labels: Record<GymDifficulty, string> = {
    EASY: "Easy Team",
    MEDIUM: "Medium Team",
    HARD: "Hard Team",
  };

  const out = {} as Record<GymDifficulty, OfficialDifficultyTeamSummary>;
  for (const diff of OFFICIAL_DIFFICULTIES) {
    const team = teams.find((t) => t.difficulty === diff);
    const activeSlots = (team?.slots ?? []).filter(
      (s) => s.allocation.revokedAt === null && s.allocation.gymId === gymId,
    );
    const count = activeSlots.length;
    let status: OfficialDifficultyTeamSummary["status"] = "NOT_CONFIGURED";
    let statusLabel = `Not Configured — 0/${OFFICIAL_TEAM_SIZE} Pokémon`;
    let validationError: string | null = null;
    let ready = false;

    if (count === 0) {
      status = "NOT_CONFIGURED";
      statusLabel = `Not Configured — 0/${OFFICIAL_TEAM_SIZE} Pokémon`;
    } else if (count < OFFICIAL_TEAM_SIZE) {
      status = "INCOMPLETE";
      statusLabel = `Incomplete — ${count}/${OFFICIAL_TEAM_SIZE} Pokémon`;
      validationError = `Requires exactly ${OFFICIAL_TEAM_SIZE} Pokémon (currently ${count}).`;
    } else if (count === OFFICIAL_TEAM_SIZE) {
      try {
        validateTeamWithRules(
          activeSlots.map((s) => s.set as unknown as PokemonSet),
          { ...rules, minTeam: OFFICIAL_TEAM_SIZE, maxTeam: OFFICIAL_TEAM_SIZE },
        );
        status = "READY";
        statusLabel = `Ready — ${OFFICIAL_TEAM_SIZE}/${OFFICIAL_TEAM_SIZE} Pokémon`;
        ready = true;
      } catch (e) {
        status = "INVALID";
        validationError = e instanceof Error ? e.message : "Team fails event legality rules.";
        statusLabel = `Invalid — ${validationError}`;
      }
    }

    out[diff] = {
      id: team?.id ?? "",
      difficulty: diff,
      label: labels[diff],
      version: team?.version ?? 0,
      count,
      requiredCount: OFFICIAL_TEAM_SIZE,
      status,
      statusLabel,
      ready,
      validationError,
      slots: activeSlots.map((s) => ({
        allocationId: s.allocationId,
        position: s.position,
        speciesId: s.allocation.speciesId,
        speciesName: s.allocation.species.name,
        types: s.allocation.species.types,
        moves: s.moves,
        ability: s.ability,
        matchup: analyzePokemonMatchup(s.allocation.speciesId, rules.generation),
      })),
    };
  }
  return out;
}

/**
 * UNIFIED AUTHORITATIVE REPRESENTATIVE ELIGIBILITY RESOLVER (Section 15)
 * Determines which establishment a user is currently authorized to represent,
 * their active role, their occupied leader position (1 or 2 for Official Gyms),
 * and whether they are currently blocked by an active/pending substitution.
 */
export type RepresentativeAuth = {
  authorized: boolean;
  reason?: string;
  userId: string;
  userRole: Role;
  establishmentId: string | null;
  establishmentName: string | null;
  category: EstablishmentCategory | null;
  officialCode: OfficialGymCode | null;
  leaderPosition: 1 | 2 | null;
  isSubstitute: boolean;
  substitutionId: string | null;
  substitutionStatus: "NONE" | "ELIGIBLE_INACTIVE" | "PENDING" | "ACTIVE" | "COVERED_BY_SUB";
  eligibleGyms?: { id: string; name: string; officialCode: OfficialGymCode | null }[];
};

export async function resolveRepresentativeAuthorization(
  userId: string,
  tx: Prisma.TransactionClient | typeof db = db,
): Promise<RepresentativeAuth> {
  const user = await tx.user.findUnique({
    where: { id: userId },
    select: { id: true, role: true, disabled: true },
  });
  if (!user || user.disabled) {
    return {
      authorized: false,
      reason: "Account unavailable.",
      userId,
      userRole: "TRAINER",
      establishmentId: null,
      establishmentName: null,
      category: null,
      officialCode: null,
      leaderPosition: null,
      isSubstitute: false,
      substitutionId: null,
      substitutionStatus: "NONE",
    };
  }

  // 1. Check active Sub Leader substitution first (a SUB_LEADER is strictly scoped to their active substitution)
  const permanentSub = user.role === "SUB_LEADER" && await tx.gym.findFirst({where:{coLeaderId:userId,deletedAt:null,category:"OFFICIAL_GYM"},select:{id:true}});
  if (user.role === "SUB_LEADER" && !permanentSub) {
    const assignments = await tx.subLeaderAssignment.findMany({
      where: { userId, status: { in: ["ELIGIBLE", "PENDING", "ACTIVE"] } },
      include: {
        gym: { select: { id: true, name: true, category: true, officialCode: true, deletedAt: true } },
      },
      orderBy: { createdAt: "desc" },
    });
    const active = assignments.find(
      (a) => a.status === "ACTIVE" && a.position !== null && !a.gym.deletedAt,
    );
    if (active) {
      return {
        authorized: true,
        userId,
        userRole: user.role,
        establishmentId: active.gym.id,
        establishmentName: active.gym.name,
        category: active.gym.category,
        officialCode: active.gym.officialCode,
        leaderPosition: active.position as 1 | 2,
        isSubstitute: true,
        substitutionId: active.id,
        substitutionStatus: "ACTIVE",
      };
    }
    const pending = assignments.find(
      (a) => a.status === "PENDING" && a.position !== null && !a.gym.deletedAt,
    );
    const eligibleGyms = assignments
      .filter((a) => !a.gym.deletedAt)
      .map((a) => ({ id: a.gym.id, name: a.gym.name, officialCode: a.gym.officialCode }));
    return {
      authorized: false,
      reason: pending
        ? `Your substitution for ${pending.gym.name} — Leader ${pending.position} is pending until the current battle finishes.`
        : eligibleGyms.length
          ? `You are assigned to ${eligibleGyms[0].name} but are not currently activated as a substitute.`
          : "You have no active gym substitution assignment.",
      userId,
      userRole: user.role,
      establishmentId: pending?.gym.id ?? eligibleGyms[0]?.id ?? null,
      establishmentName: pending?.gym.name ?? eligibleGyms[0]?.name ?? null,
      category: pending?.gym.category ?? (eligibleGyms.length ? "OFFICIAL_GYM" : null),
      officialCode: pending?.gym.officialCode ?? eligibleGyms[0]?.officialCode ?? null,
      leaderPosition: (pending?.position as 1 | 2 | null) ?? null,
      isSubstitute: true,
      substitutionId: pending?.id ?? null,
      substitutionStatus: pending ? "PENDING" : "ELIGIBLE_INACTIVE",
      eligibleGyms,
    };
  }

  // 2. Check Team Rocket Member scoped encounter membership
  if (user.role === "TEAM_ROCKET_MEMBER") {
    const membership = await tx.teamRocketMembership.findFirst({
      where: { userId, active: true, gym: { deletedAt: null, category: "TEAM_ROCKET" } },
      include: { gym: { select: { id: true, name: true, category: true, officialCode: true } } },
    });
    if (!membership) {
      return {
        authorized: false,
        reason: "No active Team Rocket encounter is assigned to your account.",
        userId,
        userRole: user.role,
        establishmentId: null,
        establishmentName: null,
        category: null,
        officialCode: null,
        leaderPosition: null,
        isSubstitute: false,
        substitutionId: null,
        substitutionStatus: "NONE",
      };
    }
    return {
      authorized: true,
      userId,
      userRole: user.role,
      establishmentId: membership.gym.id,
      establishmentName: membership.gym.name,
      category: membership.gym.category,
      officialCode: null,
      leaderPosition: null,
      isSubstitute: false,
      substitutionId: null,
      substitutionStatus: "NONE",
    };
  }

  // 3. Permanent Gym Leader (or Admin assigned to a gym)
  if (user.role === "GYM_LEADER" || user.role === "ADMIN" || permanentSub) {
    const gym = await tx.gym.findFirst({
      where: {
        deletedAt: null,
        OR: [{ leaderId: userId }, { coLeaderId: userId }],
      },
      select: {
        id: true,
        name: true,
        category: true,
        officialCode: true,
        leaderId: true,
        coLeaderId: true,
      },
    });
    if (!gym) {
      return {
        authorized: false,
        reason: "No gym is assigned to your account.",
        userId,
        userRole: user.role,
        establishmentId: null,
        establishmentName: null,
        category: null,
        officialCode: null,
        leaderPosition: null,
        isSubstitute: false,
        substitutionId: null,
        substitutionStatus: "NONE",
      };
    }
    const position: 1 | 2 = gym.leaderId === userId ? 1 : 2;

    // Check if an ACTIVE or PENDING substitution currently covers this leader's position!
    const activeOrPendingSub = await tx.subLeaderAssignment.findFirst({
      where: {
        gymId: gym.id,
        position,
        status: { in: ["ACTIVE", "PENDING"] },
      },
      include: { user: { select: { name: true } } },
    });
    if (activeOrPendingSub) {
      return {
        authorized: false,
        reason:
          activeOrPendingSub.status === "ACTIVE"
            ? `Your position (${gym.name} — Leader ${position}) is currently covered by Sub Leader ${activeOrPendingSub.user.name}.`
            : `A substitution by ${activeOrPendingSub.user.name} is pending for your position; you cannot accept new challenges.`,
        userId,
        userRole: user.role,
        establishmentId: gym.id,
        establishmentName: gym.name,
        category: gym.category,
        officialCode: gym.officialCode,
        leaderPosition: position,
        isSubstitute: false,
        substitutionId: activeOrPendingSub.id,
        substitutionStatus: "COVERED_BY_SUB",
      };
    }

    return {
      authorized: true,
      userId,
      userRole: user.role,
      establishmentId: gym.id,
      establishmentName: gym.name,
      category: gym.category,
      officialCode: gym.officialCode,
      leaderPosition: position,
      isSubstitute: false,
      substitutionId: null,
      substitutionStatus: "NONE",
    };
  }

  return {
    authorized: false,
    reason: "You do not have representative permissions.",
    userId,
    userRole: user.role,
    establishmentId: null,
    establishmentName: null,
    category: null,
    officialCode: null,
    leaderPosition: null,
    isSubstitute: false,
    substitutionId: null,
    substitutionStatus: "NONE",
  };
}

/**
 * Admin: Assign a Sub Leader as eligible for an official gym.
 */
export async function assignSubLeaderEligibility(
  adminId: string,
  userId: string,
  gymId: string,
  reason = "Admin assigned Sub Leader eligibility",
) {
  return db.$transaction(async (tx) => {
    const [target, gym] = await Promise.all([
      tx.user.findUnique({ where: { id: userId } }),
      tx.gym.findFirst({ where: { id: gymId, deletedAt: null, category: "OFFICIAL_GYM" } }),
    ]);
    ensure(target && !target.disabled, "User not found or disabled.", 404);
    ensure(target.role === "SUB_LEADER", "User must have the Sub Leader role first.", 400);
    ensure(gym, "Official gym not found.", 404);

    const existing = await tx.subLeaderAssignment.findFirst({
      where: { userId, gymId, status: { in: ["ELIGIBLE", "PENDING", "ACTIVE"] } },
    });
    if (existing) return existing;

    const created = await tx.subLeaderAssignment.create({
      data: { userId, gymId, status: "ELIGIBLE", reason },
    });
    await tx.audit.create({
      data: {
        actorId: adminId,
        action: "sub_leader.assigned",
        targetId: created.id,
        reason: `${target.name} eligible for ${gym.name}: ${reason}`,
      },
    });
    return created;
  });
}

/**
 * Admin: Activate a Sub Leader to cover Leader Position 1 or 2 of an Official Gym.
 * Safe handover: if the permanent leader currently has an ACTIVE/QUEUED battle on
 * that position, marks the substitution PENDING until the battle finishes (and
 * blocks the original leader from accepting new challenges!).
 */
export async function activateSubLeader(
  adminId: string,
  userId: string,
  gymId: string,
  position: 1 | 2,
  reason = "Admin activated Sub Leader substitution",
) {
  ensure(position === 1 || position === 2, "Leader position must be 1 or 2.");

  const result = await db.$transaction(async (tx) => {
    // Lock gym row to serialize concurrent activations & challenge acceptances
    await tx.$queryRaw`SELECT id FROM "Gym" WHERE id=${gymId} FOR UPDATE`;
    const [subUser, gym] = await Promise.all([
      tx.user.findUnique({ where: { id: userId } }),
      tx.gym.findFirst({ where: { id: gymId, deletedAt: null, category: "OFFICIAL_GYM" } }),
    ]);
    ensure(subUser && !subUser.disabled && subUser.role === "SUB_LEADER", "Active Sub Leader user required.", 400);
    ensure(gym, "Official gym not found.", 404);

    ensure(!await tx.gym.count({where:{deletedAt:null,coLeaderId:userId}}),"Release the permanent Sub-Leader assignment before activating a substitution.",409);
    // Sub Leader cannot already be actively covering another position or in an active battle
    const [subBusyBattle, existingSubActive, posOccupiedSub] = await Promise.all([
      tx.battle.findFirst({
        where: {
          status: { in: ["PREPARING", "QUEUED", "ACTIVE"] },
          OR: [{ leaderId: userId }, { trainerId: userId }],
        },
      }),
      tx.subLeaderAssignment.findFirst({
        where: { userId, status: "ACTIVE" },
      }),
      tx.subLeaderAssignment.findFirst({
        where: { gymId, position, status: { in: ["ACTIVE", "PENDING"] } },
      }),
    ]);
    ensure(!subBusyBattle, "This Sub Leader is currently in an active battle.", 409);
    ensure(!existingSubActive, "This Sub Leader is already covering another gym position. End that substitution first.", 409);
    ensure(!posOccupiedSub, `${gym.name} — Leader ${position} already has an active or pending substitution.`, 409);

    // Check if the permanent leader in this position currently has an active battle
    const permLeaderId = position === 1 ? gym.leaderId : gym.coLeaderId;
    const permBattle = permLeaderId
      ? await tx.battle.findFirst({
          where: {
            gymId,
            status: { in: ["PREPARING", "QUEUED", "ACTIVE"] },
            OR: [{ leaderId: permLeaderId }, { leaderPosition: position }],
          },
        })
      : null;

    const status = permBattle ? "PENDING" : "ACTIVE";
    const existingEligible = await tx.subLeaderAssignment.findFirst({
      where: { userId, gymId, status: "ELIGIBLE" },
    });

    const record = existingEligible
      ? await tx.subLeaderAssignment.update({
          where: { id: existingEligible.id },
          data: {
            position,
            status,
            activatedBy: adminId,
            activatedAt: status === "ACTIVE" ? new Date() : null,
            reason,
          },
        })
      : await tx.subLeaderAssignment.create({
          data: {
            userId,
            gymId,
            position,
            status,
            activatedBy: adminId,
            activatedAt: status === "ACTIVE" ? new Date() : null,
            reason,
          },
        });

    await tx.audit.create({
      data: {
        actorId: adminId,
        action: status === "ACTIVE" ? "sub_leader.activated" : "sub_leader.pending",
        targetId: record.id,
        reason: `${subUser.name} -> ${gym.name} Leader ${position} (${status}): ${reason}`,
      },
    });
    return { record, subGoogleSub: subUser.googleSub, permLeaderId };
  });

  // Immediately invalidate auth cache for both substitute and permanent leader
  invalidateUserCache(result.subGoogleSub);
  if (result.permLeaderId) {
    const perm = await db.user.findUnique({
      where: { id: result.permLeaderId },
      select: { googleSub: true },
    });
    if (perm) invalidateUserCache(perm.googleSub);
  }
  return result.record;
}

/**
 * Admin: End an active or pending Sub Leader substitution and immediately revoke authorization.
 */
export async function endSubLeaderSubstitution(
  adminId: string,
  assignmentId: string,
  reason = "Admin ended Sub Leader substitution",
) {
  const result = await db.$transaction(async (tx) => {
    const sub = await tx.subLeaderAssignment.findUnique({
      where: { id: assignmentId },
      include: { user: { select: { id: true, name: true, googleSub: true } }, gym: true },
    });
    ensure(sub, "Substitution record not found.", 404);
    ensure(["ACTIVE", "PENDING"].includes(sub.status), "Substitution is not active or pending.", 400);

    const ended = await tx.subLeaderAssignment.update({
      where: { id: sub.id },
      data: { status: "ENDED", endedAt: new Date(), reason },
    });
    await tx.audit.create({
      data: {
        actorId: adminId,
        action: "sub_leader.ended",
        targetId: sub.id,
        reason: `${sub.user.name} ended covering ${sub.gym.name} Leader ${sub.position}: ${reason}`,
      },
    });
    return { ended, subGoogleSub: sub.user.googleSub, gym: sub.gym, position: sub.position };
  });

  invalidateUserCache(result.subGoogleSub);
  const permId = result.position === 1 ? result.gym.leaderId : result.gym.coLeaderId;
  if (permId) {
    const perm = await db.user.findUnique({ where: { id: permId }, select: { googleSub: true } });
    if (perm) invalidateUserCache(perm.googleSub);
  }
  return result.ended;
}

/**
 * Automatically promotes a PENDING substitution to ACTIVE once the permanent leader's
 * ongoing battle finishes (called from finishBattle).
 */
export async function promotePendingSubstitutionIfReady(
  gymId: string,
  leaderPosition: number | null | undefined,
) {
  if (leaderPosition !== 1 && leaderPosition !== 2) return;
  const pending = await db.subLeaderAssignment.findFirst({
    where: { gymId, position: leaderPosition, status: "PENDING" },
    include: { user: { select: { googleSub: true } } },
  });
  if (!pending) return;
  await db.subLeaderAssignment.update({
    where: { id: pending.id },
    data: { status: "ACTIVE", activatedAt: new Date() },
  });
  invalidateUserCache(pending.user.googleSub);
  log("sub_leader.auto_promoted", { assignmentId: pending.id, gymId, leaderPosition });
}

/**
 * Admin: Assign or remove a Team Rocket Member for a specific Team Rocket encounter.
 */
export async function assignTeamRocketMember(
  adminId: string,
  gymId: string,
  userId: string,
  active = true,
) {
  const result = await db.$transaction(async (tx) => {
    const [gym, member] = await Promise.all([
      tx.gym.findFirst({ where: { id: gymId, deletedAt: null, category: "TEAM_ROCKET" } }),
      tx.user.findUnique({ where: { id: userId } }),
    ]);
    ensure(gym, "Team Rocket encounter not found.", 404);
    ensure(member && !member.disabled, "User not found or disabled.", 404);
    ensure(
      !active || member.role === "TEAM_ROCKET_MEMBER",
      "User must have the Team Rocket Member role.",
      400,
    );

    if(active)ensure(!await tx.teamRocketMembership.count({where:{userId,active:true,gymId:{not:gymId},gym:{deletedAt:null}}}),"Remove the member from their other encounter first.",409);
    const row = await tx.teamRocketMembership.upsert({
      where: { gymId_userId: { gymId, userId } },
      create: { gymId, userId, assignedBy: adminId, active },
      update: { active, assignedBy: adminId },
    });
    await tx.audit.create({
      data: {
        actorId: adminId,
        action: active ? "team_rocket.member.assigned" : "team_rocket.member.removed",
        targetId: gymId,
        reason: `${member.name} ${active ? "assigned to" : "removed from"} ${gym.name}`,
      },
    });
    return { row, googleSub: member.googleSub };
  });
  invalidateUserCache(result.googleSub);
  return result.row;
}

/**
 * Full Official Event Readiness Overview for the Admin Dashboard.
 */
export async function getOfficialEventReadiness() {
  await ensureOfficialGymsSeeded();
  const [event, officialGyms, teamRocketGyms, activeBattles, pendingChallenges, subAssignments, rocketMembers, allUsers] =
    await Promise.all([
      db.event.findUnique({ where: { id: "campus" } }),
      db.gym.findMany({
        where: { category: "OFFICIAL_GYM", deletedAt: null },
        include: {
          allocations: { where: { revokedAt: null }, include: { species: true }, orderBy: { createdAt: "asc" } },
          officialTeams: {
            include: {
              slots: {
                orderBy: { position: "asc" },
                include: { allocation: { include: { species: true } } },
              },
            },
          },
        },
      }),
      db.gym.findMany({
        where: { category: "TEAM_ROCKET", deletedAt: null },
        include: {
          allocations: { where: { revokedAt: null }, include: { species: true }, orderBy: { createdAt: "asc" } },
        },
        orderBy: { name: "asc" },
      }),
      db.battle.findMany({
        where: { status: { in: ["PREPARING", "QUEUED", "ACTIVE"] } },
        select: { id: true, gymId: true, leaderId: true, leaderPosition: true, status: true },
      }),
      db.challenge.groupBy({
        by: ["gymId"],
        where: { status: "PENDING" },
        _count: { _all: true },
      }),
      db.subLeaderAssignment.findMany({
        where: { status: { in: ["ELIGIBLE", "PENDING", "ACTIVE"] } },
        include: { user: { select: { id: true, name: true, email: true } } },
        orderBy: { createdAt: "desc" },
      }),
      db.teamRocketMembership.findMany({
        where: { active: true },
        include: { user: { select: { id: true, name: true, email: true } } },
      }),
      db.user.findMany({
        where: { disabled: false },
        select: { id: true, name: true, email: true, role: true },
      }),
    ]);

  const rules = extractEventRules(event);
  const userMap = new Map(allUsers.map((u) => [u.id, u]));
  const challengeCountMap = new Map(pendingChallenges.map((c) => [c.gymId, c._count._all]));

  const orderIdx = new Map(OFFICIAL_GYM_DEFINITIONS.map((d, i) => [d.code, i]));
  officialGyms.sort(
    (a, b) =>
      (orderIdx.get(a.officialCode!) ?? 99) - (orderIdx.get(b.officialCode!) ?? 99),
  );

  const gymReports = await Promise.all(
    officialGyms.map(async (g) => {
      const meta = getOfficialGymMeta(g.officialCode);
      const teams = await getOfficialGymTeamsSummary(g.id, rules);
      const gymSubs = subAssignments.filter((s) => s.gymId === g.id);
      const activeSubs = gymSubs.filter((s) => s.status === "ACTIVE" || s.status === "PENDING");
      const gymBattles = activeBattles.filter((b) => b.gymId === g.id);
      const l1 = g.leaderId ? userMap.get(g.leaderId) ?? null : null;
      const l2 = g.coLeaderId ? userMap.get(g.coLeaderId) ?? null : null;

      const issues: string[] = [];
      if (!l1) issues.push("Leader 1 unassigned");
      if (!l2) issues.push("Leader 2 unassigned");
      if (g.allocations.length < OFFICIAL_TEAM_SIZE) {
        issues.push(`Only ${g.allocations.length} Pokémon allotted (need ≥${OFFICIAL_TEAM_SIZE})`);
      }
      if (!teams.EASY.ready) issues.push(`Easy Team: ${teams.EASY.statusLabel}`);
      if (!teams.MEDIUM.ready) issues.push(`Medium Team: ${teams.MEDIUM.statusLabel}`);
      if (!teams.HARD.ready) issues.push(`Hard Team: ${teams.HARD.statusLabel}`);

      return {
        id: g.id,
        officialCode: g.officialCode,
        name: g.name,
        type: g.type,
        badgeName: g.badgeName,
        badgeMeta: meta,
        available: g.available,
        leader1: l1 ? { ...l1, available: g.leader1Available } : null,
        leader2: l2 ? { ...l2, available: g.leader2Available } : null,
        subLeaders: gymSubs.map((s) => ({
          id: s.id,
          userId: s.userId,
          name: s.user.name,
          email: s.user.email,
          position: s.position,
          status: s.status,
        })),
        activeSubstitutions: activeSubs.length,
        allocatedPokemonCount: g.allocations.length,
        allocations: g.allocations.map((a) => ({
          id: a.id,
          speciesId: a.speciesId,
          name: a.species.name,
          types: a.species.types,
          num: a.species.num,
        })),
        teams,
        activeBattles: gymBattles.length,
        pendingChallenges: challengeCountMap.get(g.id) ?? 0,
        ready: issues.length === 0,
        issues,
      };
    }),
  );

  const teamRocketReports = teamRocketGyms.map((g) => ({
    id: g.id,
    name: g.name,
    type: g.type,
    description: g.description,
    available: g.available,
    reward: g.reward,
    allocatedPokemonCount: g.allocations.length,
    allocations: g.allocations.map((a) => ({
      id: a.id,
      speciesId: a.speciesId,
      name: a.species.name,
      types: a.species.types,
      num: a.species.num,
    })),
    members: rocketMembers
      .filter((m) => m.gymId === g.id)
      .map((m) => ({ id: m.id, userId: m.userId, name: m.user.name, email: m.user.email,availability:activeBattles.some(b=>b.leaderId===m.userId)?"Battling":m.available?"Available":"Away" })),
    activeBattles: activeBattles.filter((b) => b.gymId === g.id).length,
    pendingChallenges: challengeCountMap.get(g.id) ?? 0,
  }));

  const readyGymsCount = gymReports.filter((g) => g.ready).length;
  const totalConfiguredTeams = gymReports.reduce(
    (sum, g) =>
      sum +
      (g.teams.EASY.ready ? 1 : 0) +
      (g.teams.MEDIUM.ready ? 1 : 0) +
      (g.teams.HARD.ready ? 1 : 0),
    0,
  );
  const outstanding = gymReports.flatMap((g) =>
    g.issues.map((i) => `${g.name}: ${i}`),
  );

  return {
    officialGymsCount: gymReports.length,
    readyGymsCount,
    totalConfiguredTeams,
    requiredTeams: OFFICIAL_GYM_DEFINITIONS.length * OFFICIAL_DIFFICULTIES.length,
    eventReady: readyGymsCount === OFFICIAL_GYM_DEFINITIONS.length,
    outstanding,
    officialGyms: gymReports,
    teamRocketEncounters: teamRocketReports,
    roleCounts: {
      ADMIN: allUsers.filter((u) => u.role === "ADMIN").length,
      GYM_LEADER: allUsers.filter((u) => u.role === "GYM_LEADER").length,
      SUB_LEADER: allUsers.filter((u) => u.role === "SUB_LEADER").length,
      TEAM_ROCKET_MEMBER: allUsers.filter((u) => u.role === "TEAM_ROCKET_MEMBER").length,
      TRAINER: allUsers.filter((u) => u.role === "TRAINER").length,
    },
  };
}
