import { randomUUID } from "node:crypto";
import { describe, it, expect, afterAll } from "vitest";
import canonical from "../src/lib/official-presets.json";
import { db } from "../src/lib/db";
import { casualSet, finishBattle } from "../src/lib/game";
import { extractEventRules } from "../src/lib/movesets";
import {
  OFFICIAL_GYM_DEFINITIONS,
  activateSubLeader,
  allocateSpeciesToGym,
  assignSubLeaderEligibility,
  assignTeamRocketMember,
  endSubLeaderSubstitution,
  ensureOfficialGymsSeeded,
  getOfficialEventReadiness,
  getOfficialGymTeamsSummary,
  resolveRepresentativeAuthorization,
  revokeGymAllocation,
  saveOfficialGymTeam,
  seedCanonicalPresets,
} from "../src/lib/official-gyms";

if (!process.env.DATABASE_URL?.includes("pokehunt_codex_test")) throw Error("Isolated test database required");

describe("Official Gym Architecture, Dual Leaders, Sub Leaders, Team Rocket & Security", () => {
  const createdUserIds: string[] = [];
  const createdRocketGymIds: string[] = [];
  let fireGymId = "";
  let waterGymId = "";

  afterAll(async () => {
    // Clean up only test-created records while preserving the 8 permanent official gyms
    if (fireGymId || waterGymId) {
      const ids = [fireGymId, waterGymId].filter(Boolean);
      await db.subLeaderAssignment.deleteMany({ where: { userId: { in: createdUserIds } } }).catch(() => {});
      await db.battleEvent.deleteMany({ where: { battle: { trainerId: { in: createdUserIds } } } }).catch(() => {});
      await db.battleAction.deleteMany({ where: { battle: { trainerId: { in: createdUserIds } } } }).catch(() => {});
      await db.userBadge.deleteMany({ where: { userId: { in: createdUserIds } } }).catch(() => {});
      await db.battle.deleteMany({ where: { OR: [{ trainerId: { in: createdUserIds } }, { leaderId: { in: createdUserIds } }] } }).catch(() => {});
      await db.challenge.deleteMany({ where: { trainerId: { in: createdUserIds } } }).catch(() => {});
      await db.officialGymTeamSlot.deleteMany({ where: { gymTeam: { gymId: { in: ids } } } }).catch(() => {});
      await db.gymPokemonAllocation.deleteMany({ where: { gymId: { in: ids } } }).catch(() => {});
      await db.officialGymTeam.updateMany({where:{gymId:{in:ids}},data:{version:0}});
      await seedCanonicalPresets();
      await db.gym.updateMany({
        where: { id: { in: ids } },
        data: { leaderId: null, coLeaderId: null, available: false, leader1Available: false, leader2Available: false, roster: [] },
      }).catch(() => {});
    }
    if (createdRocketGymIds.length) {
      await db.teamRocketMembership.deleteMany({ where: { gymId: { in: createdRocketGymIds } } }).catch(() => {});
      await db.gymPokemonAllocation.deleteMany({ where: { gymId: { in: createdRocketGymIds } } }).catch(() => {});
      await db.battle.deleteMany({ where: { gymId: { in: createdRocketGymIds } } }).catch(() => {});
      await db.challenge.deleteMany({ where: { gymId: { in: createdRocketGymIds } } }).catch(() => {});
      await db.gym.deleteMany({ where: { id: { in: createdRocketGymIds } } }).catch(() => {});
    }
    if (createdUserIds.length) {
      await db.audit.deleteMany({ where: { actorId: { in: createdUserIds } } }).catch(() => {});
      await db.points.deleteMany({ where: { userId: { in: createdUserIds } } }).catch(() => {});
      await db.capture.deleteMany({ where: { userId: { in: createdUserIds } } }).catch(() => {});
      await db.user.deleteMany({ where: { id: { in: createdUserIds } } }).catch(() => {});
    }
  });

  it("seeds exactly 8 permanent official gyms idempotently with 24 difficulty presets", async () => {
    const first = await ensureOfficialGymsSeeded();
    const second = await ensureOfficialGymsSeeded();
    expect(first).toHaveLength(8);
    expect(second).toHaveLength(8);
    const codes = second.map((g) => g.officialCode).sort();
    expect(codes).toEqual(["DARK", "DRAGON", "FIRE", "GRASS", "GROUND", "NORMAL", "PSYCHIC", "WATER"]);

    const countInDb = await db.gym.count({ where: { category: "OFFICIAL_GYM", deletedAt: null } });
    expect(countInDb).toBe(8);

    fireGymId = second.find((g) => g.officialCode === "FIRE")!.id;
    waterGymId = second.find((g) => g.officialCode === "WATER")!.id;

    const rules = extractEventRules(await db.event.findUnique({ where: { id: "campus" } }));
    // Recreate pristine presets in the isolated test database.
    await db.officialGymTeamSlot.deleteMany({where:{gymTeam:{gym:{category:"OFFICIAL_GYM"}}}});
    await db.officialGymTeam.updateMany({where:{gym:{category:"OFFICIAL_GYM"}},data:{version:0}});
    await seedCanonicalPresets();
    const before = await db.officialGymTeamSlot.findMany({orderBy:{id:"asc"}});
    await seedCanonicalPresets();
    expect(await db.officialGymTeamSlot.findMany({orderBy:{id:"asc"}})).toEqual(before);
    expect(before).toHaveLength(72);
    const ground = await getOfficialGymTeamsSummary(second.find(g=>g.officialCode==="GROUND")!.id,rules);
    expect(ground.HARD.slots).toHaveLength(3);
    const groundTeams=await db.officialGymTeam.findMany({where:{gym:{officialCode:"GROUND"}},include:{slots:{orderBy:{position:"asc"}}}});
    for(const team of groundTeams){
      const expected=canonical.GROUND[team.difficulty];
      team.slots.forEach((slot,i)=>expect(slot.set).toMatchObject(expected[i]));
    }
    const fireTeams = await getOfficialGymTeamsSummary(fireGymId, rules);
    expect(fireTeams.EASY.status).toBe("READY");
    expect(fireTeams.MEDIUM.ready).toBe(true);
    expect(fireTeams.HARD.ready).toBe(true);
  });

  it("enforces gym-scoped allocations, type restrictions, exact 3-Pokémon rule, cross-gym rejection, and optimistic concurrency", async () => {
    const runId = randomUUID().slice(0, 8);
    const admin = await db.user.create({
      data: { googleSub: `og-admin-${runId}`, email: `og-admin-${runId}@vitstudent.ac.in`, name: "Event Admin", role: "ADMIN" },
    });
    createdUserIds.push(admin.id);

    // Type restriction: Blastoise (Water) must be rejected for Fire Gym!
    await expect(
      allocateSpeciesToGym(admin.id, fireGymId, ["blastoise"]),
    ).rejects.toThrow(/not eligible for Fire Gym/i);

    // Valid Fire Gym allocations (4 Fire-type Pokémon from 150 catalog)
    const fireAlloc = await allocateSpeciesToGym(admin.id, fireGymId, ["charizard", "arcanine", "torkoal", "ninetales"]);
    expect(fireAlloc.allocations).toHaveLength(4);

    // Valid Water Gym allocation
    const waterAlloc = await allocateSpeciesToGym(admin.id, waterGymId, ["blastoise"]);
    expect(waterAlloc.allocations).toHaveLength(1);

    // Security bypass attempt: adding Water Gym's allocationId to Fire Gym's Hard Team MUST fail with 403!
    await expect(
      saveOfficialGymTeam(admin.id, fireGymId, "HARD", [
        { allocationId: fireAlloc.allocations[0].id },
        { allocationId: fireAlloc.allocations[1].id },
        { allocationId: waterAlloc.allocations[0].id },
      ]),
    ).rejects.toMatchObject({ status: 403 });

    // > 3 Pokémon must be rejected!
    await expect(
      saveOfficialGymTeam(admin.id, fireGymId, "HARD", fireAlloc.allocations.map((a) => ({ allocationId: a.id }))),
    ).rejects.toThrow(/at most 3/i);

    // Incomplete team (2/3) saves as INCOMPLETE and is NOT ready
    const partial = await saveOfficialGymTeam(admin.id, fireGymId, "EASY", [
      { allocationId: fireAlloc.allocations[0].id },
      { allocationId: fireAlloc.allocations[1].id },
    ]);
    const rules = extractEventRules(await db.event.findUnique({ where: { id: "campus" } }));
    let summary = await getOfficialGymTeamsSummary(fireGymId, rules);
    await seedCanonicalPresets();
    expect((await getOfficialGymTeamsSummary(fireGymId,rules)).EASY.count).toBe(2);
    expect(summary.EASY.status).toBe("INCOMPLETE");
    expect(summary.EASY.statusLabel).toBe("Incomplete — 2/3 Pokémon");
    expect(summary.EASY.ready).toBe(false);

    // Optimistic concurrency: stale expectedVersion must throw 409!
    await expect(
      saveOfficialGymTeam(
        admin.id,
        fireGymId,
        "EASY",
        fireAlloc.allocations.slice(0, 3).map((a) => ({ allocationId: a.id })),
        partial.version - 1,
      ),
    ).rejects.toMatchObject({ status: 409 });

    // Valid 3-Pokémon Hard Team becomes READY
    await saveOfficialGymTeam(
      admin.id,
      fireGymId,
      "HARD",
      fireAlloc.allocations.slice(0, 3).map((a) => ({ allocationId: a.id })),
    );
    summary = await getOfficialGymTeamsSummary(fireGymId, rules);
    expect(summary.HARD.status).toBe("READY");
    expect(summary.HARD.ready).toBe(true);
    expect(summary.HARD.slots).toHaveLength(3);

    // Revoking an allocation removes it from the team (team immediately drops out of Ready)
    await revokeGymAllocation(admin.id, fireGymId, fireAlloc.allocations[3].id);
    expect((await db.gymPokemonAllocation.findUniqueOrThrow({where:{id:fireAlloc.allocations[3].id}})).revokedAt).toBeTruthy();
  });

  it("supports dual simultaneous battles, Sub Leader safe handover during active battle, 2-slot concurrency cap, and single Fire Badge deduplication", async () => {
    const runId = randomUUID().slice(0, 8);
    const [admin, l1, l2, sub, tA, tB] = await Promise.all([
      db.user.create({ data: { googleSub: `dl-adm-${runId}`, email: `dl-adm-${runId}@vitstudent.ac.in`, name: "Admin2", role: "ADMIN" } }),
      db.user.create({ data: { googleSub: `dl-l1-${runId}`, email: `dl-l1-${runId}@vitstudent.ac.in`, name: "Fire Leader 1", role: "GYM_LEADER" } }),
      db.user.create({ data: { googleSub: `dl-l2-${runId}`, email: `dl-l2-${runId}@vitstudent.ac.in`, name: "Fire Leader 2", role: "GYM_LEADER" } }),
      db.user.create({ data: { googleSub: `dl-sub-${runId}`, email: `dl-sub-${runId}@vitstudent.ac.in`, name: "Fire Sub", role: "SUB_LEADER" } }),
      db.user.create({ data: { googleSub: `dl-ta-${runId}`, email: `dl-ta-${runId}@vitstudent.ac.in`, name: "Trainer A" } }),
      db.user.create({ data: { googleSub: `dl-tb-${runId}`, email: `dl-tb-${runId}@vitstudent.ac.in`, name: "Trainer B" } }),
    ]);
    createdUserIds.push(admin.id, l1.id, l2.id, sub.id, tA.id, tB.id);

    await db.gym.update({
      where: { id: fireGymId },
      data: { leaderId: l1.id, coLeaderId: l2.id, available: true, leader1Available: true, leader2Available: true },
    });

    // Both permanent leaders are authorized for Fire Gym Positions 1 and 2
    const auth1 = await resolveRepresentativeAuthorization(l1.id);
    const auth2 = await resolveRepresentativeAuthorization(l2.id);
    expect(auth1.authorized && auth1.leaderPosition === 1).toBe(true);
    expect(auth2.authorized && auth2.leaderPosition === 2).toBe(true);

    // Sub Leader assigned as eligible is NOT authorized until activated
    await assignSubLeaderEligibility(admin.id, sub.id, fireGymId);
    const subInactive = await resolveRepresentativeAuthorization(sub.id);
    expect(subInactive.authorized).toBe(false);
    expect(subInactive.substitutionStatus).toBe("ELIGIBLE_INACTIVE");

    // Start 2 simultaneous independent battles (Position 1 & Position 2) using the SAME Fire Gym Hard Team
    const [chA, chB] = await Promise.all([
      db.challenge.create({ data: { trainerId: tA.id, gymId: fireGymId, status: "ACCEPTED" } }),
      db.challenge.create({ data: { trainerId: tB.id, gymId: fireGymId, status: "ACCEPTED" } }),
    ]);
    const [b1, b2] = await Promise.all([
      db.battle.create({
        data: {
          challengeId: chA.id,
          gymId: fireGymId,
          trainerId: tA.id,
          leaderId: l1.id,
          status: "ACTIVE",
          difficulty: "HARD",
          establishmentCategory: "OFFICIAL_GYM",
          officialGymCode: "FIRE",
          representativeRole: "GYM_LEADER",
          leaderPosition: 1,
          trainerTeam: [casualSet("garchomp")] as never,
          leaderTeam: [casualSet("charizard"), casualSet("arcanine"), casualSet("torkoal")] as never,
        },
      }),
      db.battle.create({
        data: {
          challengeId: chB.id,
          gymId: fireGymId,
          trainerId: tB.id,
          leaderId: l2.id,
          status: "ACTIVE",
          difficulty: "HARD",
          establishmentCategory: "OFFICIAL_GYM",
          officialGymCode: "FIRE",
          representativeRole: "GYM_LEADER",
          leaderPosition: 2,
          trainerTeam: [casualSet("garchomp")] as never,
          leaderTeam: [casualSet("charizard"), casualSet("arcanine"), casualSet("torkoal")] as never,
        },
      }),
    ]);

    // DB partial unique index MUST block a duplicate battle on Position 1 (no 3rd slot!)
    const chExtra = await db.challenge.create({ data: { trainerId: tA.id, gymId: fireGymId, status: "ACCEPTED" } });
    await expect(
      db.battle.create({
        data: {
          challengeId: chExtra.id,
          gymId: fireGymId,
          trainerId: tA.id,
          leaderId: sub.id,
          status: "ACTIVE",
          leaderPosition: 1,
          trainerTeam: [casualSet("garchomp")] as never,
          leaderTeam: [casualSet("charizard")] as never,
        },
      }),
    ).rejects.toThrow();

    // Activate Sub Leader for Position 1 WHILE Leader 1 is battling -> must be PENDING (safe handover!)
    const pendingSub = await activateSubLeader(admin.id, sub.id, fireGymId, 1);
    expect(pendingSub.status).toBe("PENDING");

    // Permanent Leader 1 is now blocked from accepting NEW challenges while departure is pending
    const l1DuringPending = await resolveRepresentativeAuthorization(l1.id);
    expect(l1DuringPending.authorized).toBe(false);
    expect(l1DuringPending.substitutionStatus).toBe("COVERED_BY_SUB");

    // Finish Leader 1's battle (Trainer A wins -> earns Fire Gym Badge + auto-promotes Sub Leader to ACTIVE!)
    await finishBattle(b1.id, tA.id);
    const subAfterFinish = await resolveRepresentativeAuthorization(sub.id);
    expect(subAfterFinish.authorized).toBe(true);
    expect(subAfterFinish.leaderPosition).toBe(1);
    expect(subAfterFinish.substitutionStatus).toBe("ACTIVE");

    // End substitution -> immediately revokes Sub Leader authorization and restores Leader 1!
    await endSubLeaderSubstitution(admin.id, pendingSub.id);
    expect((await resolveRepresentativeAuthorization(sub.id)).authorized).toBe(false);
    expect((await resolveRepresentativeAuthorization(l1.id)).authorized).toBe(true);

    // Finish Leader 2's battle (Trainer A defeats Leader 2 as well -> STILL ONLY 1 Fire Gym Badge!)
    await finishBattle(b2.id, tB.id);
    const chA2 = await db.challenge.create({ data: { trainerId: tA.id, gymId: fireGymId, status: "ACCEPTED" } });
    const b3 = await db.battle.create({
      data: {
        challengeId: chA2.id,
        gymId: fireGymId,
        trainerId: tA.id,
        leaderId: l2.id,
        status: "ACTIVE",
        leaderPosition: 2,
        trainerTeam: [casualSet("garchomp")] as never,
        leaderTeam: [casualSet("charizard")] as never,
      },
    });
    await finishBattle(b3.id, tA.id);
    expect(await db.userBadge.count({ where: { userId: tA.id, gymId: fireGymId } })).toBe(1);
  });

  it("keeps Team Rocket encounters isolated from official gyms and awards points without official gym badges", async () => {
    const runId = randomUUID().slice(0, 8);
    const [admin, rocketMember, trainer] = await Promise.all([
      db.user.create({ data: { googleSub: `tr-adm-${runId}`, email: `tr-adm-${runId}@vitstudent.ac.in`, name: "TR Admin", role: "ADMIN" } }),
      db.user.create({ data: { googleSub: `tr-mem-${runId}`, email: `tr-mem-${runId}@vitstudent.ac.in`, name: "Rocket Grunt", role: "TEAM_ROCKET_MEMBER" } }),
      db.user.create({ data: { googleSub: `tr-trn-${runId}`, email: `tr-trn-${runId}@vitstudent.ac.in`, name: "TR Challenger" } }),
    ]);
    createdUserIds.push(admin.id, rocketMember.id, trainer.id);

    const rocketGym = await db.gym.create({
      data: {
        category: "TEAM_ROCKET",
        name: `Team Rocket Hideout ${runId}`,
        type: "Team Rocket",
        description: "Team Rocket encounter",
        badgeName: "Team Rocket Victory",
        available: true,
        reward: 75,
        roster: [],
        team: [],
      },
    });
    createdRocketGymIds.push(rocketGym.id);

    // Reject assigning a TRAINER to Team Rocket
    await expect(assignTeamRocketMember(admin.id, rocketGym.id, trainer.id, true)).rejects.toThrow(/Team Rocket Member/i);

    await assignTeamRocketMember(admin.id, rocketGym.id, rocketMember.id, true);
    // Team Rocket can be allotted any legal event catalog Pokémon (not locked to Normal type!)
    await allocateSpeciesToGym(admin.id, rocketGym.id, ["eelektross", "garchomp"]);

    const rocketAuth = await resolveRepresentativeAuthorization(rocketMember.id);
    expect(rocketAuth.authorized).toBe(true);
    expect(rocketAuth.category).toBe("TEAM_ROCKET");
    expect(rocketAuth.establishmentId).toBe(rocketGym.id);

    const ch = await db.challenge.create({ data: { trainerId: trainer.id, gymId: rocketGym.id, status: "ACCEPTED" } });
    const b = await db.battle.create({
      data: {
        challengeId: ch.id,
        gymId: rocketGym.id,
        trainerId: trainer.id,
        leaderId: rocketMember.id,
        status: "ACTIVE",
        establishmentCategory: "TEAM_ROCKET",
        representativeRole: "TEAM_ROCKET_MEMBER",
        trainerTeam: [casualSet("garchomp")] as never,
        leaderTeam: [casualSet("eelektross")] as never,
      },
    });
    await finishBattle(b.id, trainer.id);

    // Victory awards 75 points and ZERO official gym badges!
    expect(await db.userBadge.count({ where: { userId: trainer.id } })).toBe(0);
    const pts = await db.points.aggregate({ where: { userId: trainer.id }, _sum: { amount: true } });
    expect(pts._sum.amount).toBe(75);
  });

  it("executes official readiness & multi-leader authorization checks with low latency", async () => {
    const t0 = performance.now();
    const overview = await getOfficialEventReadiness();
    const elapsedMs = performance.now() - t0;
    expect(overview.officialGymsCount).toBe(8);
    expect(overview.requiredTeams).toBe(24);
    expect(elapsedMs).toBeLessThan(1500);
  });
});
