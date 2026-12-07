import { NextRequest, NextResponse } from "next/server";
import { readdir, readFile, stat } from "node:fs/promises";
import os from "node:os";
import pathMod from "node:path";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { SignJWT } from "jose";
import QRCode from "qrcode";
import { PDFDocument, StandardFonts } from "pdf-lib";
import {
  db,
  ensure,
  AppError,
  transaction,
  log,
  withIdempotency,
  getDbPoolHealth,
} from "@/lib/db";
import {
  currentUser,
  invalidateUserCache,
  requireRole,
  sameOrigin,
  rateLimit,
  memoryRateLimit,
} from "@/lib/auth";
import { metrics, sharedCache } from "@/lib/metrics";
import { gymEntryCode, newToken, hashToken, tokenSchema } from "@/lib/security";
import {
  gymBattlesOpen,
  casualSet,
  captureToSet,
  claim,
  ownedSets,
  Teams,
  updateCaptureMoveset,
  resetCaptureMoveset,
  updateGymPokemonMoveset,
  resetGymPokemonMoveset,
  updateGymTeam,
  parseGymCustomMovesets,
  resolveGymPokemonSet,
} from "@/lib/game";
import {
  ALL_LEARN_METHODS,
  PLAYSTYLES,
  SUPPORTED_FORMATS,
  analyzePokemonMatchup,
  extractEventRules,
  getLearnsetCacheSize,
  getLegalLearnset,
  precomputeEventLearnsets,
  recommendMoveset,
  toId,
  validatePokemonMoveset,
  validateTeamWithRules,
} from "@/lib/movesets";
import {
  allocatePokemonToLeader,
  getLeaderDifficultyTeamsSummary,
  getGymReadinessOverview,
  resetGymDifficultyTeamMovesets,
  revokeAdminAllocation,
  saveGymDifficultyTeam,
  updateGymDifficultyMemberMoveset,
} from "@/lib/gym-teams";
import { Dex } from "pokemon-showdown";
import type { PokemonSet } from "pokemon-showdown/dist/sim/teams";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const id = z.string().min(1).max(100);
const asJson = (data: unknown) => data as Prisma.InputJsonValue;
async function handle(req: NextRequest) {
  const startedAt = performance.now();
  const requestId = req.headers.get("x-request-id") || crypto.randomUUID();
  const idempotencyKey = req.headers.get("idempotency-key");
  const path = req.nextUrl.pathname.replace(/^\/api\//, "").split("/");
  const route = path.join("/");
  const method = req.method;
  const json = (
    data: unknown,
    status = 200,
    extraHeaders?: Record<string, string>,
  ) => {
    metrics.recordRequest(
      `${method} /${path[0] || ""}`,
      status,
      performance.now() - startedAt,
    );
    return NextResponse.json(data, {
      status,
      headers: {
        "Cache-Control": "no-store",
        "X-Request-Id": requestId,
        ...extraHeaders,
      },
    });
  };
  try {
    if (route === "health") {
      await db.$queryRaw`SELECT 1`;
      return json({ ok: true });
    }
    if (route === "public") {
      const event = await sharedCache.getOrLoad("event:public", 5000, () =>
        db.event.findUnique({ where: { id: "campus" } }),
      );
      return json({ event, googleConfigured: !!process.env.GOOGLE_CLIENT_ID });
    }
    const user = await currentUser(req, route.startsWith("admin/"));
    if (method === "GET") {
      memoryRateLimit(`get:${user.id}`, 240);
    } else {
      await rateLimit(user.id, 120);
    }
    if (method !== "GET") {
      sameOrigin(req);
      ensure(
        Number(req.headers.get("content-length") || 0) < 32768,
        "Request too large.",
        413,
      );
    }
    const rawBody = method === "GET" ? "" : await req.text();
    ensure(
      new TextEncoder().encode(rawBody).length <= 32768,
      "Request too large.",
      413,
    );
    let body;
    try {
      body = rawBody ? JSON.parse(rawBody) : {};
    } catch {
      throw new AppError(400, "Invalid JSON body.");
    }
    if (route === "me" && method === "PATCH") {
      const input = z
        .object({ name: z.string().trim().min(2).max(32) })
        .strict()
        .parse(body);
      return json(
        await db.user.update({
          where: { id: user.id },
          data: input,
          select: { id: true, name: true },
        }),
      );
    }
    if (route === "me") {
      const [event, captureCount, pointsAgg, badges] = await Promise.all([
        sharedCache.getOrLoad("event:public", 5000, () =>
          db.event.findUnique({ where: { id: "campus" } }),
        ),
        db.capture.count({ where: { userId: user.id } }),
        db.points.aggregate({
          where: { userId: user.id },
          _sum: { amount: true },
        }),
        db.userBadge.findMany({
          where: { userId: user.id },
          include: {
            gym: { select: { name: true, badgeName: true, type: true } },
          },
        }),
      ]);
      return json({
        user: {
          id: user.id,
          name: user.name,
          role: user.role,
          email: user.email,
        },
        event,
        captureCount,
        points: pointsAgg._sum.amount ?? 0,
        badges,
      });
    }
    if (route === "pokedex")
      return json(
        await sharedCache.getOrLoad("pokedex:campus", 30000, () =>
          db.eventPokemon.findMany({
            where: { eventId: "campus" },
            include: { species: true },
            orderBy: { species: { num: "asc" } },
          }),
        ),
        200,
        { "Cache-Control": "private, max-age=30" },
      );
    if (route === "collection") {
      const [event, captures] = await Promise.all([
        sharedCache.getOrLoad("event:public", 5000, () =>
          db.event.findUnique({ where: { id: "campus" } }),
        ),
        db.capture.findMany({
          where: { userId: user.id, revokedAt: null },
          include: { species: true },
          orderBy: { createdAt: "desc" },
        }),
      ]);
      const rules = extractEventRules(event);
      precomputeEventLearnsets(
        Array.from(new Set(captures.map((c) => c.speciesId))),
        rules,
      );
      return json(
        captures.map((c) => {
          let effectiveMoves = c.moves;
          if (!effectiveMoves.length) {
            try {
              effectiveMoves = recommendMoveset(c.speciesId, "balanced", rules).moves;
            } catch {
              effectiveMoves = [];
            }
          }
          return {
            ...c,
            effectiveMoves,
            matchup: analyzePokemonMatchup(c.speciesId, rules.generation),
          };
        }),
      );
    }
    if (route === "rules" && method === "GET") {
      const event = await sharedCache.getOrLoad("event:public", 5000, () =>
        db.event.findUnique({ where: { id: "campus" } }),
      );
      return json({
        rules: extractEventRules(event),
        supportedFormats: SUPPORTED_FORMATS,
        playstyles: PLAYSTYLES,
        learnMethods: ALL_LEARN_METHODS,
      });
    }
    if (path[0] === "learnsets" && path[1] && method === "GET") {
      const speciesId = toId(path[1]);
      const payload = await sharedCache.getOrLoad(
        `learnset-resp:${speciesId}`,
        30000,
        async () => {
          const event = await sharedCache.getOrLoad("event:public", 5000, () =>
            db.event.findUnique({ where: { id: "campus" } }),
          );
          const rules = extractEventRules(event);
          const dex = Dex.forGen(rules.generation);
          const sp = dex.species.get(speciesId);
          ensure(sp.exists, "Unknown Pokémon.", 404);
          const moves = getLegalLearnset(speciesId, rules);
          return {
            species: {
              id: sp.id,
              num: sp.num,
              name: sp.name,
              types: sp.types,
              baseStats: sp.baseStats,
              abilities: Object.values(sp.abilities).filter(Boolean),
            },
            moves,
            matchup: analyzePokemonMatchup(speciesId, rules.generation),
            rules,
          };
        },
      );
      return json(payload, 200, { "Cache-Control": "private, max-age=30" });
    }
    if (
      path[0] === "learnsets" &&
      path[1] &&
      path[2] === "recommend" &&
      method === "POST"
    ) {
      const event = await sharedCache.getOrLoad("event:public", 5000, () =>
        db.event.findUnique({ where: { id: "campus" } }),
      );
      const rules = extractEventRules(event);
      const input = z
        .object({
          playstyle: z.enum(PLAYSTYLES).default("balanced"),
          ability: z.string().max(40).nullable().optional(),
        })
        .parse(body);
      return json(
        recommendMoveset(path[1], input.playstyle, rules, input.ability ?? null),
      );
    }
    if (path[0] === "captures" && path[1] && path[2] === "moveset") {
      const captureId = id.parse(path[1]);
      if (method === "GET" && path.length === 3) {
        const [event, capture] = await Promise.all([
          sharedCache.getOrLoad("event:public", 5000, () =>
            db.event.findUnique({ where: { id: "campus" } }),
          ),
          db.capture.findUnique({
            where: { id: captureId },
            include: { species: true },
          }),
        ]);
        ensure(capture, "Pokémon not found.", 404);
        ensure(
          capture.userId === user.id,
          "You cannot inspect or modify another trainer's Pokémon.",
          403,
        );
        const rules = extractEventRules(event);
        const learnset = getLegalLearnset(capture.speciesId, rules);
        let currentSet: PokemonSet;
        try {
          currentSet = captureToSet(capture, rules);
        } catch {
          currentSet = casualSet(capture.speciesId, rules);
        }
        return json({
          capture,
          currentMoves: currentSet.moves,
          ability: currentSet.ability,
          movesetVersion: capture.movesetVersion,
          learnset,
          matchup: analyzePokemonMatchup(capture.speciesId, rules.generation),
          rules,
        });
      }
      if (method === "PATCH" && path.length === 3) {
        const input = z
          .object({
            moves: z.array(z.string().trim().min(1).max(60)).min(1).max(4),
            ability: z.string().trim().max(40).nullable().optional(),
            expectedVersion: z.number().int().min(0).optional(),
          })
          .strict()
          .parse(body);
        const { data, replayed } = await withIdempotency(
          user.id,
          `capture.moveset:${captureId}`,
          idempotencyKey,
          input,
          () =>
            updateCaptureMoveset(user.id, captureId, input.moves, {
              ability: input.ability,
              expectedVersion: input.expectedVersion,
            }),
        );
        if (replayed) metrics.recordIdempotentReplay();
        return json(
          data,
          200,
          replayed ? { "X-Idempotent-Replay": "true" } : undefined,
        );
      }
      if (method === "POST" && path[3] === "reset") {
        const input = z
          .object({
            playstyle: z.enum(PLAYSTYLES).default("balanced"),
          })
          .parse(body);
        return json(
          await resetCaptureMoveset(user.id, captureId, input.playstyle),
        );
      }
    }
    if (path[0] === "pokemon" && method === "GET")
      return json(await db.species.findUnique({ where: { id: path[1] } }));
    if (path[0] === "encounters" && method === "GET") {
      memoryRateLimit(`qr:${user.id}`, 30);
      const encounter = await db.encounter.findUnique({
        where: { tokenHash: hashToken(path[1]) },
        select: {
          id: true,
          randomPool: true,
          hint: true,
          active: true,
          startsAt: true,
          expiresAt: true,
          species: true,
          maxClaims: true,
          claims: true,
        },
      });
      ensure(encounter, "Invalid or replaced code.", 404);
      return json({...encounter,species:encounter.randomPool ? null : encounter.species});
    }
    if (route === "captures/claim" && method === "POST") {
      memoryRateLimit(`claim:${user.id}`, 20);
      const token = tokenSchema.parse(body.token);
      const { data, replayed } = await withIdempotency(
        user.id,
        "captures.claim",
        idempotencyKey,
        { token },
        () => claim(user.id, token),
      );
      if (replayed) metrics.recordIdempotentReplay();
      sharedCache.invalidate("leaderboard:");
      return json(
        data,
        200,
        replayed ? { "X-Idempotent-Replay": "true" } : undefined,
      );
    }
    if (route === "teams" && method === "GET")
      return json(
        await db.team.findMany({
          where: { userId: user.id },
          include: {
            members: {
              orderBy: { position: "asc" },
              include: { capture: { include: { species: true } } },
            },
          },
          orderBy: { createdAt: "desc" },
        }),
      );
    if (path[0] === "teams" && ["POST", "PATCH", "DELETE"].includes(method)) {
      const teamId = path[1];
      if (teamId) {
        const team = await db.team.findUnique({ where: { id: teamId } });
        ensure(team?.userId === user.id, "Team not found.", 404);
      }
      if (method === "DELETE") {
        await db.team.delete({ where: { id: teamId } });
        return json({ ok: true });
      }
      if (path[2] === "activate") {
        return json(
          await transaction(async (tx) => {
            const team = await tx.team.findUniqueOrThrow({
              where: { id: teamId },
              include: { members: { orderBy: { position: "asc" } } },
            });
            await ownedSets(
              user.id,
              team.members.map((m) => m.captureId),
              tx,
            );
            await tx.team.updateMany({
              where: { userId: user.id },
              data: { active: false },
            });
            return tx.team.update({
              where: { id: teamId },
              data: { active: true },
            });
          }),
        );
      }
      const input = z
        .object({
          name: z.string().trim().min(1).max(32),
          captureIds: z.array(id).min(1).max(6),
        })
        .strict()
        .parse(body);
      const { data: savedTeam, replayed } = await withIdempotency(
        user.id,
        `teams.${teamId ? "update:" + teamId : "create"}`,
        idempotencyKey,
        input,
        () =>
          transaction(async (tx) => {
            const sets = await ownedSets(user.id, input.captureIds, tx);
            const data = {
              name: input.name,
              members: {
                create: input.captureIds.map((captureId, position) => ({
                  captureId,
                  position,
                  set: asJson(sets[position]),
                })),
              },
            };
            if (teamId) {
              await tx.teamMember.deleteMany({ where: { teamId } });
              return tx.team.update({ where: { id: teamId }, data });
            }
            const first =
              (await tx.team.count({ where: { userId: user.id } })) === 0;
            return tx.team.create({
              data: { ...data, userId: user.id, active: first },
            });
          }),
      );
      if (replayed) metrics.recordIdempotentReplay();
      return json(
        savedTeam,
        200,
        replayed ? { "X-Idempotent-Replay": "true" } : undefined,
      );
    }
    if (path[0] === "teams" && path[2] === "export") {
      const team = await db.team.findUnique({
        where: { id: path[1] },
        include: { members: { orderBy: { position: "asc" } } },
      });
      ensure(team?.userId === user.id, "Team not found.", 404);
      return new NextResponse(
        Teams.export(team.members.map((m) => m.set as unknown as PokemonSet)),
        {
          headers: {
            "Content-Type": "text/plain",
            "Cache-Control": "no-store",
          },
        },
      );
    }
    if (route === "gyms")
      return json(
        await sharedCache.getOrLoad("gyms:list", 5000, () =>
          db.gym.findMany({
            where: { deletedAt: null },
            select: {
              id: true,
              name: true,
              type: true,
              description: true,
              badgeName: true,
              available: true,
              reward: true,
              cooldownMinutes: true,
            },
          }),
        ),
      );
    if (path[0] === "gyms" && path[2] === "challenge" && method === "POST") {
      await rateLimit(`gym-code:${user.id}`, 8);
      const { data: createdChallenge, replayed } = await withIdempotency(
        user.id,
        `gyms.challenge:${path[1]}`,
        idempotencyKey,
        { gymId: path[1], code: body.code },
        () =>
          transaction(async (tx) => {
            ensure(user.registered, "Register for the event first.", 403);
            const event = await tx.event.findUniqueOrThrow({
              where: { id: "campus" },
            });
            ensure(
              gymBattlesOpen(event),
              "Gym challenges are not open.",
            );
            const gym = await tx.gym.findUniqueOrThrow({
              where: { id: path[1] },
            });
            ensure(
              gym.available && (gym.leaderId || gym.coLeaderId),
              "This Gym Leader is unavailable.",
            );
            const validCodes = [gym.leaderId, gym.coLeaderId]
              .filter(Boolean)
              .map((lid) => gymEntryCode(gym.id, lid!));
            ensure(
              validCodes.includes(String(body.code ?? "")),
              "Ask the gym leader for the current six-digit code.",
              403,
            );
            ensure(
              gym.leaderId !== user.id && gym.coLeaderId !== user.id,
              "You cannot challenge yourself.",
            );
            const team = await tx.team.findFirst({
              where: { userId: user.id, active: true },
              include: { members: true },
            });
            ensure(team, "Select an active team first.");
            await ownedSets(
              user.id,
              team.members.map((m) => m.captureId),
              tx,
            );
            const pending = await tx.challenge.findFirst({
              where: {
                trainerId: user.id,
                status: { in: ["PENDING", "ACCEPTED"] },
              },
            });
            ensure(!pending, "You already have a pending or active challenge.");
            const recent = await tx.challenge.findFirst({
              where: {
                trainerId: user.id,
                gymId: gym.id,
                createdAt: {
                  gt: new Date(Date.now() - gym.cooldownMinutes * 60000),
                },
              },
            });
            ensure(!recent, "Please wait before challenging this gym again.");
            return tx.challenge.create({
              data: { trainerId: user.id, gymId: gym.id },
            });
          }),
      );
      if (replayed) metrics.recordIdempotentReplay();
      return json(
        createdChallenge,
        200,
        replayed ? { "X-Idempotent-Replay": "true" } : undefined,
      );
    }
    if (route === "challenges")
      return json(
        await db.challenge.findMany({
          where: { trainerId: user.id },
          include: {
            gym: { select: { name: true } },
            battle: { select: { id: true, status: true } },
          },
          orderBy: { createdAt: "desc" },
          take: 50,
        }),
      );
    if (path[0] === "gym-leader") {
      requireRole(user, "GYM_LEADER", "ADMIN");
      const gym = await db.gym.findFirst({
        where: {
          deletedAt: null,
          OR: [{ leaderId: user.id }, { coLeaderId: user.id }],
        },
      });
      ensure(gym, "No gym is assigned to your account.", 404);
      if (route === "gym-leader/dashboard") {
        const [event, captures, poolEntries, battleHistory] = await Promise.all([
          db.event.findUnique({ where: { id: "campus" } }),
          db.capture.findMany({
            where: { userId: user.id, revokedAt: null },
            include: { species: true },
            orderBy: { createdAt: "desc" },
          }),
          db.eventPokemon.findMany({
            where: { eventId: "campus" },
            select: { speciesId: true, gymCategory: true, rarity: true },
          }),
          db.battle.findMany({
            where: { leaderId: user.id },
            select: {
              id: true,
              status: true,
              winnerId: true,
              difficulty: true,
              trainerId: true,
              createdAt: true,
              endedAt: true,
            },
            orderBy: { createdAt: "desc" },
            take: 50,
          }),
        ]);
        const rules = extractEventRules(event);
        const categoryBySpecies = new Map(
          poolEntries.map((p) => [p.speciesId, p.gymCategory]),
        );
        precomputeEventLearnsets(
          Array.from(new Set([...gym.roster, ...captures.map((c) => c.speciesId)])),
          rules,
        );
        const difficultyTeams = await getLeaderDifficultyTeamsSummary(
          gym.id,
          user.id,
          rules,
        );
        const collection = captures.map((c) => {
          let effectiveMoves = c.moves;
          if (!effectiveMoves.length) {
            try {
              effectiveMoves = recommendMoveset(c.speciesId, "balanced", rules).moves;
            } catch {
              effectiveMoves = [];
            }
          }
          return {
            ...c,
            effectiveMoves,
            gymCategory: categoryBySpecies.get(c.speciesId) || c.species.types[0] || "",
            matchup: analyzePokemonMatchup(c.speciesId, rules.generation),
          };
        });
        const customMap = parseGymCustomMovesets(gym.customMovesets);
        const dex = Dex.forGen(rules.generation);
        const rosterDetails = gym.roster.map((spId) => {
          const idNorm = toId(spId);
          const sp = dex.species.get(idNorm);
          let set: PokemonSet;
          try {
            set = resolveGymPokemonSet(idNorm, customMap, rules);
          } catch {
            set = casualSet(idNorm, rules);
          }
          return {
            speciesId: idNorm,
            name: sp.exists ? sp.name : spId,
            num: sp.exists ? sp.num : 0,
            types: sp.exists ? sp.types : [],
            baseStats: sp.exists ? sp.baseStats : {},
            abilities: sp.exists ? Object.values(sp.abilities).filter(Boolean) : [],
            moves: set.moves,
            ability: set.ability,
            customized: Boolean(customMap[idNorm]?.moves?.length),
            matchup: analyzePokemonMatchup(idNorm, rules.generation),
          };
        });
        return json({
          entryCode: gymEntryCode(gym.id, user.id),
          gym,
          rules,
          collection,
          difficultyTeams,
          rosterDetails,
          battleHistory,
          challenges: await db.challenge.findMany({
            where: { gymId: gym.id },
            include: { battle: { select: { id: true, status: true, difficulty: true } } },
            orderBy: { createdAt: "asc" },
            take: 100,
          }),
        });
      }
      if (route === "gym-leader/preferences" && method === "PATCH") {
        const input = z
          .object({ defaultDifficulty: z.enum(["EASY", "MEDIUM", "HARD"]) })
          .strict()
          .parse(body);
        return json(
          await db.gym.update({
            where: { id: gym.id },
            data: { defaultDifficulty: input.defaultDifficulty },
            select: { id: true, defaultDifficulty: true },
          }),
        );
      }
      if (path[1] === "difficulty-teams" && path[2]) {
        const difficulty = z
          .enum(["EASY", "MEDIUM", "HARD"])
          .parse(path[2].toUpperCase());
        if (method === "PATCH" && path.length === 3) {
          const input = z
            .object({
              members: z
                .array(
                  z.object({
                    captureId: id,
                    moves: z
                      .array(z.string().trim().min(1).max(60))
                      .min(1)
                      .max(4)
                      .optional(),
                    ability: z.string().trim().max(40).nullable().optional(),
                  }),
                )
                .max(6),
              expectedVersion: z.number().int().min(0).optional(),
            })
            .strict()
            .parse(body);
          const { data: savedDiffTeam, replayed } = await withIdempotency(
            user.id,
            `gym.difficulty_team:${difficulty}`,
            idempotencyKey,
            input,
            () =>
              saveGymDifficultyTeam(
                user.id,
                difficulty,
                input.members,
                input.expectedVersion,
              ),
          );
          if (replayed) metrics.recordIdempotentReplay();
          return json(
            savedDiffTeam,
            200,
            replayed ? { "X-Idempotent-Replay": "true" } : undefined,
          );
        }
        if (
          method === "PATCH" &&
          path[3] === "members" &&
          path[4] &&
          path[5] === "moveset"
        ) {
          const captureId = id.parse(path[4]);
          const input = z
            .object({
              moves: z.array(z.string().trim().min(1).max(60)).min(1).max(4),
              ability: z.string().trim().max(40).nullable().optional(),
              expectedVersion: z.number().int().min(0).optional(),
            })
            .strict()
            .parse(body);
          return json(
            await updateGymDifficultyMemberMoveset(
              user.id,
              difficulty,
              captureId,
              input.moves,
              {
                ability: input.ability,
                expectedVersion: input.expectedVersion,
              },
            ),
          );
        }
        if (method === "POST" && path[3] === "reset") {
          return json(await resetGymDifficultyTeamMovesets(user.id, difficulty));
        }
      }
      if (route === "gym-leader/availability" && method === "PATCH") {
        const updated = await db.gym.update({
          where: { id: gym.id },
          data: { available: z.boolean().parse(body.available) },
        });
        sharedCache.invalidate("gyms:");
        return json(updated);
      }
      if (route === "gym-leader/team" && method === "PATCH") {
        const input = z
          .object({
            speciesIds: z.array(id).min(1).max(6),
            expectedVersion: z.number().int().min(0).optional(),
          })
          .parse(body);
        return json(
          await updateGymTeam(user.id, input.speciesIds, input.expectedVersion),
        );
      }
      if (
        path[1] === "pokemon" &&
        path[2] &&
        path[3] === "moveset"
      ) {
        const speciesId = id.parse(path[2]);
        if (method === "PATCH" && path.length === 4) {
          const input = z
            .object({
              moves: z.array(z.string().trim().min(1).max(60)).min(1).max(4),
              ability: z.string().trim().max(40).nullable().optional(),
              expectedVersion: z.number().int().min(0).optional(),
            })
            .strict()
            .parse(body);
          return json(
            await updateGymPokemonMoveset(user.id, speciesId, input.moves, {
              ability: input.ability,
              expectedVersion: input.expectedVersion,
            }),
          );
        }
        if (method === "POST" && path[4] === "reset") {
          const input = z
            .object({
              playstyle: z.enum(PLAYSTYLES).default("balanced"),
            })
            .parse(body);
          return json(
            await resetGymPokemonMoveset(user.id, speciesId, input.playstyle),
          );
        }
      }
      if (path[1] === "challenges" && method === "POST") {
        const { data: challengeOutcome, replayed } = await withIdempotency(
          user.id,
          `gym.challenge.${path[3]}:${path[2]}`,
          idempotencyKey,
          { challengeId: path[2], action: path[3], difficulty: body?.difficulty ?? null },
          () =>
            transaction(async (tx) => {
            const challenge = await tx.challenge.findUniqueOrThrow({
              where: { id: path[2] },
            });
            ensure(
              challenge.gymId === gym.id && challenge.status === "PENDING",
              "Challenge is no longer available.",
            );
            if (path[3] === "decline")
              return tx.challenge.update({
                where: { id: challenge.id },
                data: { status: "DECLINED" },
              });
            ensure(path[3] === "accept", "Unknown action.");
            const event = await tx.event.findUniqueOrThrow({
              where: { id: "campus" },
            });
            ensure(
              gymBattlesOpen(event),
              "Battles are not open.",
            );
            const freshGym = await tx.gym.findUniqueOrThrow({
              where: { id: gym.id },
            });
            ensure(
              (freshGym.leaderId === user.id || freshGym.coLeaderId === user.id) &&
                freshGym.available,
              "Gym is unavailable.",
            );
            const trainer = await tx.user.findUniqueOrThrow({
              where: { id: challenge.trainerId },
            });
            ensure(
              !trainer.disabled && trainer.registered,
              "Trainer is not eligible.",
            );
            const active = await tx.battle.findFirst({
              where: {
                status: { in: ["QUEUED", "ACTIVE"] },
                OR: [{ leaderId: user.id }, { trainerId: challenge.trainerId }],
              },
            });
            ensure(!active, "One of the players is already battling.");
            const team = await tx.team.findFirst({
              where: { userId: challenge.trainerId, active: true },
              include: { members: { orderBy: { position: "asc" } } },
            });
            ensure(team, "Trainer needs an active team.");
            const sets = await ownedSets(
              challenge.trainerId,
              team.members.map((m) => m.captureId),
              tx,
            );
            const rules = extractEventRules(event);
            const requestedDifficulty = body?.difficulty
              ? z.enum(["EASY", "MEDIUM", "HARD"]).parse(body.difficulty)
              : null;
            const chosenDifficulty =
              requestedDifficulty ?? freshGym.defaultDifficulty ?? "MEDIUM";

            const savedDifficultyTeam = await tx.gymTeam.findUnique({
              where: {
                gymId_leaderId_difficulty: {
                  gymId: freshGym.id,
                  leaderId: user.id,
                  difficulty: chosenDifficulty,
                },
              },
              include: {
                members: {
                  orderBy: { position: "asc" },
                  include: { capture: true },
                },
              },
            });

            let leaderSets: PokemonSet[];
            if (savedDifficultyTeam && savedDifficultyTeam.members.length > 0) {
              ensure(
                savedDifficultyTeam.members.every(
                  (m) => m.capture.userId === user.id && m.capture.revokedAt === null,
                ),
                `Your ${chosenDifficulty} team contains unavailable or revoked Pokémon.`,
                400,
              );
              leaderSets = savedDifficultyTeam.members.map((m) => {
                const validated = validatePokemonMoveset(
                  m.capture.speciesId,
                  m.moves.length ? m.moves : m.capture.moves,
                  rules,
                  m.ability ?? m.capture.ability,
                );
                return validated.set;
              });
              validateTeamWithRules(leaderSets, rules);
            } else {
              // If the leader explicitly selected an unconfigured difficulty, block with a clear message
              if (requestedDifficulty) {
                ensure(
                  false,
                  `Your ${requestedDifficulty} team is not configured yet. Add at least ${rules.minTeam} Pokémon first.`,
                  400,
                );
              }
              leaderSets = freshGym.team as unknown as PokemonSet[];
              validateTeamWithRules(leaderSets, rules);
              ensure(
                leaderSets.every((s) =>
                  freshGym.roster.map(toId).includes(toId(s.species)),
                ),
                "Gym team is outside its approved roster.",
              );
            }
            await tx.challenge.update({
              where: { id: challenge.id },
              data: { status: "ACCEPTED" },
            });
              return tx.battle.create({
                data: {
                  challengeId: challenge.id,
                  gymId: gym.id,
                  trainerId: challenge.trainerId,
                  leaderId: user.id,
                  trainerTeam: asJson(structuredClone(sets)),
                  leaderTeam: asJson(structuredClone(leaderSets)),
                  difficulty: chosenDifficulty,
                  battleFormat: rules.battleFormat,
                  rulesSnapshot: asJson(rules),
                },
              });
            }),
        );
        if (replayed) metrics.recordIdempotentReplay();
        return json(
          challengeOutcome,
          200,
          replayed ? { "X-Idempotent-Replay": "true" } : undefined,
        );
      }
    }
    if (route === "battles")
      return json(
        await db.battle.findMany({
          where: { OR: [{ trainerId: user.id }, { leaderId: user.id }] },
          select: {
            id: true,
            status: true,
            winnerId: true,
            difficulty: true,
            createdAt: true,
            gym: { select: { name: true } },
          },
          orderBy: { createdAt: "desc" },
          take: 100,
        }),
      );
    if (path[0] === "battles" && path[1]) {
      const battle = await db.battle.findUnique({ where: { id: path[1] }, include: {gym: {select: {type: true}}} });
      ensure(
        battle && [battle.trainerId, battle.leaderId].includes(user.id),
        "Battle not found.",
        404,
      );
      if (path[2] === "events" && method === "GET")
        return json(
          await db.battleEvent.findMany({
            where: {
              battleId: battle.id,
              slot: battle.trainerId === user.id ? "p1" : "p2",
            },
            select: { id: true, data: true },
            orderBy: { id: "asc" },
          }),
        );
      if (path[2] === "join" && method === "POST") {
        ensure(
          ["QUEUED", "ACTIVE"].includes(battle.status),
          "This battle has ended.",
        );
        const secret = process.env.BATTLE_SERVICE_SECRET;
        ensure(
          secret && secret.length >= 32,
          "Battle service is not configured.",
          503,
        );
        const slot = battle.trainerId === user.id ? "p1" : "p2";
        const token = await new SignJWT({ battleId: battle.id, slot })
          .setProtectedHeader({ alg: "HS256" })
          .setSubject(user.id)
          .setAudience("pokehunt-battle")
          .setIssuer("pokehunt")
          .setIssuedAt()
          .setExpirationTime("2m")
          .sign(new TextEncoder().encode(secret));
        return json({
          token,
          gymType: battle.gym.type,
          difficulty: battle.difficulty,
          url: process.env.BATTLE_SERVICE_URL || "ws://localhost:3001",
          slot,
        });
      }
      return json({
        id: battle.id,
        gymType: battle.gym.type,
        difficulty: battle.difficulty,
        status: battle.status,
        winnerId: battle.winnerId,
        createdAt: battle.createdAt,
      });
    }
    if (route === "leaderboard") {
      return json(
        await sharedCache.getOrLoad("leaderboard:top100", 10000, async () => {
          const rows = await db.points.groupBy({
            by: ["userId"],
            _sum: { amount: true },
            orderBy: { _sum: { amount: "desc" } },
            take: 100,
          });
          const users = await db.user.findMany({
            where: { id: { in: rows.map((r) => r.userId) }, disabled: false },
            select: { id: true, name: true },
          });
          return rows
            .filter((r) => users.some((u) => u.id === r.userId))
            .map((r) => ({
              id: r.userId,
              name: users.find((u) => u.id === r.userId)!.name,
              points: r._sum.amount,
            }))
            .sort(
              (a, b) =>
                (b.points ?? 0) - (a.points ?? 0) || a.id.localeCompare(b.id),
            );
        }),
      );
    }
    if (path[0] === "admin") {
      requireRole(user, "ADMIN");
      if (path[1] === "allocations" && path[2] && method === "GET") {
        const leaderId = id.parse(path[2]);
        const [catalog, captures, history] = await Promise.all([
          db.eventPokemon.findMany({
            where: { eventId: "campus" },
            include: { species: true },
            orderBy: { species: { num: "asc" } },
          }),
          db.capture.findMany({
            where: { userId: leaderId },
            include: { species: true },
            orderBy: { createdAt: "desc" },
          }),
          db.pokemonAllocation.findMany({
            where: { leaderId },
            orderBy: { createdAt: "desc" },
            take: 100,
          }),
        ]);
        return json({ catalog, captures, history });
      }
      if (route === "admin/allocations" && method === "POST") {
        const input = z
          .object({
            leaderId: id,
            speciesIds: z.array(id).min(1).max(50),
            operationId: z.string().trim().min(4).max(128).optional(),
            reason: z.string().trim().min(5).max(300),
          })
          .parse(body);
        const opId = input.operationId || idempotencyKey || undefined;
        const { data: allocResult, replayed } = await withIdempotency(
          user.id,
          "admin:allocations",
          opId && opId.length >= 8 ? opId : undefined,
          { leaderId: input.leaderId, speciesIds: input.speciesIds, reason: input.reason },
          () =>
            allocatePokemonToLeader(user.id, input.leaderId, input.speciesIds, {
              operationId: opId,
              reason: input.reason,
            }),
        );
        if (replayed) metrics.recordIdempotentReplay();
        return json(allocResult);
      }
      if (path[1] === "allocations" && path[2] && method === "DELETE") {
        const captureId = id.parse(path[2]);
        const reason = z.string().trim().min(5).max(300).parse(body.reason);
        return json(await revokeAdminAllocation(user.id, captureId, reason));
      }
      if (route === "admin/gym-readiness" && method === "GET") {
        return json(await getGymReadinessOverview());
      }
      if (route === "admin/metrics" && method === "GET") {
        const payload = await sharedCache.getOrLoad("admin:metrics", 3000, async () => {
          const battleHealthBase =
            process.env.BATTLE_HEALTH_URL ||
            `http://127.0.0.1:${process.env.BATTLE_PORT || 3301}`;

          const fetchWorker = async () => {
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 1500);
            try {
              const [hRes, rRes] = await Promise.all([
                fetch(`${battleHealthBase}/health`, { signal: ctrl.signal }),
                fetch(`${battleHealthBase}/ready`, { signal: ctrl.signal }),
              ]);
              const health = hRes.ok ? await hRes.json() : null;
              return {
                reachable: hRes.ok,
                ready: rRes.ok,
                recovering: !rRes.ok && hRes.ok,
                ...(health ?? {}),
              };
            } catch {
              return { reachable: false, ready: false, recovering: false };
            } finally {
              clearTimeout(timer);
            }
          };

          const readTunnelInfo = async () => {
            try {
              const raw = await readFile(
                pathMod.join(process.cwd(), ".hosting", "runtime.json"),
                "utf8",
              );
              return JSON.parse(raw) as {
                mode?: string;
                site?: string;
                api?: string;
                battle?: string;
                startedAt?: string;
              };
            } catch {
              return null;
            }
          };

          const readBackupInfo = async () => {
            const home = os.homedir();
            const backupDir =
              process.env.POKEHUNT_BACKUP_DIR ||
              pathMod.join(home, ".pokehunt", "backups");
            let lastBackup: { file: string; at: string; sizeBytes: number } | null =
              null;
            try {
              const files = (await readdir(/*turbopackIgnore: true*/ backupDir))
                .filter((f) => f.startsWith("pokehunt-") && f.endsWith(".dump"))
                .sort()
                .reverse();
              if (files[0]) {
                const st = await stat(
                  /*turbopackIgnore: true*/ pathMod.join(backupDir, files[0]),
                );
                lastBackup = {
                  file: files[0],
                  at: st.mtime.toISOString(),
                  sizeBytes: st.size,
                };
              }
            } catch {
              // backup directory not yet created
            }
            let lastRecoveryTest: { at: string; ok: boolean; details?: string } | null =
              null;
            try {
              const raw = await readFile(
                pathMod.join(home, ".pokehunt", "last-recovery-test.json"),
                "utf8",
              );
              lastRecoveryTest = JSON.parse(raw);
            } catch {
              // no recovery test recorded yet
            }
            return { lastBackup, lastRecoveryTest };
          };

          const [pool, activeBattles, queuedBattles, battleWorker, tunnel, backups] =
            await Promise.all([
              getDbPoolHealth(),
              db.battle.count({ where: { status: "ACTIVE" } }),
              db.battle.count({ where: { status: "QUEUED" } }),
              fetchWorker(),
              readTunnelInfo(),
              readBackupInfo(),
            ]);

          const runtime = metrics.snapshot();
          const errors5xx = Object.entries(runtime.statusCounts)
            .filter(([code]) => code.startsWith("5"))
            .reduce((sum, [, count]) => sum + count, 0);
          const errorRate5xx =
            runtime.totalRequests > 0
              ? Math.round((errors5xx / runtime.totalRequests) * 10000) / 100
              : 0;

          const warnings: string[] = [];
          if (!battleWorker.reachable) {
            warnings.push("Battle worker is unreachable on localhost.");
          } else if (!battleWorker.ready) {
            warnings.push("Battle worker is recovering active battles (not ready yet).");
          }
          if (pool.utilizationPct >= 80) {
            warnings.push(
              `PostgreSQL connection utilization is high (${pool.instanceTotal}/${pool.maxConnections} = ${pool.utilizationPct}%).`,
            );
          }
          if (errorRate5xx >= 1) {
            warnings.push(`API 5xx error rate is elevated (${errorRate5xx}%).`);
          }
          if (runtime.eventLoopLagMs.p95 > 100) {
            warnings.push(`API event-loop lag p95 is elevated (${runtime.eventLoopLagMs.p95} ms).`);
          }
          if (
            battleWorker.reachable &&
            typeof battleWorker.eventLoopLagP95Ms === "number" &&
            battleWorker.eventLoopLagP95Ms > 100
          ) {
            warnings.push(
              `Battle worker event-loop lag p95 is elevated (${battleWorker.eventLoopLagP95Ms} ms).`,
            );
          }
          if (!backups.lastBackup) {
            warnings.push("No local PostgreSQL backup found in ~/.pokehunt/backups.");
          } else {
            const ageHours =
              (Date.now() - new Date(backups.lastBackup.at).getTime()) / 3600000;
            if (ageHours > 24) {
              warnings.push(
                `Last PostgreSQL backup is ${Math.round(ageHours)}h old.`,
              );
            }
          }

          return {
            apiReady: true,
            runtime: { ...runtime, errors5xx, errorRate5xx },
            battleWorker,
            database: pool,
            battles: { active: activeBattles, queued: queuedBattles },
            caches: {
              learnsets: getLearnsetCacheSize(),
              sharedResponses: sharedCache.size(),
            },
            tunnel,
            backups,
            warnings,
          };
        });
        return json(payload);
      }
      if (path.length === 4 && path[1] === "users" && path[3] === "teams" && method === "GET") {
        const userId = id.parse(path[2]);
        const [pool, captures, teams] = await Promise.all([
          db.eventPokemon.findMany({where:{eventId:"campus"}, select:{species:{select:{id:true,name:true}}},orderBy:{species:{num:"asc"}}}),
          db.capture.findMany({where:{userId}, select:{id:true,species:{select:{name:true}}}, orderBy:{createdAt:"asc"}}),
          db.team.findMany({where:{userId}, select:{id:true,name:true,active:true,members:{select:{captureId:true},orderBy:{position:"asc"}}},orderBy:{createdAt:"asc"}})
        ]);
        return json({captures, teams, pokedex:pool.map(p=>p.species)});
      }
      if (route === "admin/overview")
        return json({
          event: await db.event.findUnique({ where: { id: "campus" } }),
          users: await db.user.findMany({
            select: {
              id: true,
              name: true,
              email: true,
              role: true,
              disabled: true,
            },
            orderBy: { createdAt: "desc" },
            take: 300,
          }),
          encounters: await db.encounter.findMany({
            select: {
              id: true,
              randomPool: true,
              location: true,
              hint: true,
              active: true,
              claims: true,
              maxClaims: true,
              expiresAt: true,
              species: { select: { name: true } },
            },
            orderBy: { createdAt: "desc" },
          }),
          gyms: await db.gym.findMany({where:{deletedAt:null}}),
          battles: await db.battle.findMany({
            select: {
              id: true,
              status: true,
              createdAt: true,
              heartbeat: true,
            },
            orderBy: { createdAt: "desc" },
            take: 30,
          }),
          audit: await db.audit.findMany({
            orderBy: { createdAt: "desc" },
            take: 50,
          }),
          species: await db.species.findMany({
            select: { id: true, name: true, num: true },
            orderBy: { num: "asc" },
          }),
        });
      const reason = z.string().trim().min(5).max(300).parse(body.reason);
      const audit = (
        tx: Prisma.TransactionClient,
        action: string,
        targetId: string,
      ) =>
        tx.audit.create({
          data: { actorId: user.id, action, targetId, reason },
        });
      if (route === "admin/event" && method === "PATCH") {
        const data = z
          .object({
            phase: z.enum([
              "REGISTRATION",
              "HUNTING",
              "BATTLING",
              "FINALS",
              "COMPLETED",
            ]),
            paused: z.boolean(),
            huntingOverlap: z.boolean(),
            announcement: z.string().max(300),
            minTeam: z.number().int().min(1).max(6),
            maxTeam: z.number().int().min(1).max(6),
            generation: z.number().int().min(1).max(9).optional(),
            battleFormat: z.string().trim().min(3).max(40).optional(),
            levelCap: z.number().int().min(1).max(100).optional(),
            bannedPokemon: z.array(z.string().trim().max(50)).max(200).optional(),
            bannedMoves: z.array(z.string().trim().max(60)).max(300).optional(),
            restrictedAbilities: z.array(z.string().trim().max(50)).max(200).optional(),
            restrictedItems: z.array(z.string().trim().max(50)).max(200).optional(),
            permittedMethods: z.array(z.enum(ALL_LEARN_METHODS)).min(1).optional(),
            movesetCustomizationEnabled: z.boolean().optional(),
            enforceOfficialLearnsets: z.boolean().optional(),
            campusFreeLearnset: z.boolean().optional(),
            customRulesNote: z.string().max(1000).optional(),
          })
          .parse(body);
        ensure(
          data.minTeam <= data.maxTeam,
          "Minimum team size exceeds maximum.",
        );
        if (data.battleFormat) {
          const normalizedFormat = toId(data.battleFormat);
          ensure(
            SUPPORTED_FORMATS.some((f) => f.id === normalizedFormat),
            "Unsupported battle format.",
          );
          data.battleFormat = normalizedFormat;
        }
        if (data.bannedPokemon) data.bannedPokemon = Array.from(new Set(data.bannedPokemon.map(toId).filter(Boolean)));
        if (data.bannedMoves) data.bannedMoves = Array.from(new Set(data.bannedMoves.map(toId).filter(Boolean)));
        if (data.restrictedAbilities) data.restrictedAbilities = Array.from(new Set(data.restrictedAbilities.map(toId).filter(Boolean)));
        if (data.restrictedItems) data.restrictedItems = Array.from(new Set(data.restrictedItems.map(toId).filter(Boolean)));
        return json(
          await transaction(async (tx) => {
            await audit(tx, "event.update", "campus");
            const updated = await tx.event.update({ where: { id: "campus" }, data });
            sharedCache.invalidate("event:");
            sharedCache.invalidate("learnset-resp:");
            return updated;
          }),
        );
      }
      if (path.length === 4 && path[1] === "users" && path[3] === "teams" && method === "POST") {
        const userId = id.parse(path[2]);
        const input = z.object({teamId:id.nullable(),name:z.string().trim().min(1).max(32),captureIds:z.array(id).min(1).max(6),activate:z.boolean()}).parse(body);
        return json(await transaction(async tx => {
          await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId} FOR UPDATE`;
          const current = input.teamId ? await tx.team.findFirst({where:{id:input.teamId,userId}}) : null;
          ensure(!input.teamId || current, "Team not found for this player.",404);
          const captureIds: string[] = [];
          for (const slot of input.captureIds) {
            if (!slot.startsWith("dex:")) { captureIds.push(slot); continue; }
            const speciesId = slot.slice(4);
            const entry = await tx.eventPokemon.findUnique({where:{eventId_speciesId:{eventId:"campus",speciesId}},include:{event:{select:{capturePoints:true}}}});
            ensure(entry,"Choose a Pokémon in the event Pokédex.");
            let capture = await tx.capture.findFirst({where:{userId,speciesId},orderBy:{createdAt:"asc"}});
            if (!capture) {
              capture = await tx.capture.create({data:{userId,speciesId}});
              await tx.points.create({data:{userId,source:"capture:"+capture.id,amount:entry.event.capturePoints}});
              await audit(tx,"player.capture.grant",capture.id);
            }
            captureIds.push(capture.id);
          }
          const sets = await ownedSets(userId,captureIds,tx);
          const active = input.activate || !!current?.active || await tx.team.count({where:{userId}}) === 0;
          if (active) await tx.team.updateMany({where:{userId,active:true},data:{active:false}});
          const data = {name:input.name,active,members:{create:captureIds.map((captureId,position)=>({captureId,position,set:asJson(sets[position])}))}};
          if(current) await tx.teamMember.deleteMany({where:{teamId:current.id}});
          const team = current ? await tx.team.update({where:{id:current.id},data}) : await tx.team.create({data:{...data,userId}});
          await audit(tx,"player.team.save",team.id);
          return {id:team.id};
        }));
      }
      if (path.length === 4 && path[1] === "users" && path[3] === "reset" && method === "POST") {
        const playerId = id.parse(path[2]);
        const scope = z.enum(["points", "teams", "collection", "badges", "all"]).parse(body.scope);
        return json(await transaction(async tx => {
          await tx.$queryRaw`SELECT id FROM "User" WHERE id=${playerId} FOR UPDATE`;
          await tx.user.findUniqueOrThrow({where:{id:playerId}});
          ensure(!await tx.battle.count({where:{OR:[{trainerId:playerId},{leaderId:playerId}],status:{in:["ACTIVE","QUEUED"]}}}), "Finish this player’s current battle before resetting progress.");
          const collection = scope === "collection" || scope === "all";
          if (scope === "teams" || collection) {
            await tx.challenge.updateMany({where:{trainerId:playerId,status:"PENDING"},data:{status:"DECLINED"}});
            await tx.team.deleteMany({where:{userId:playerId}});
          }
          if (collection) {
            const captures = await tx.capture.findMany({where:{userId:playerId},select:{encounterId:true}});
            for (const capture of captures) {
              if (!capture.encounterId) continue;
              await tx.encounter.updateMany({where:{id:capture.encounterId,claims:{gt:0}},data:{claims:{decrement:1}}});
            }
            await tx.capture.deleteMany({where:{userId:playerId}});
            await tx.points.deleteMany({where:{userId:playerId,source:{startsWith:"capture:"}}});
          }
          if (scope === "badges" || scope === "all") {
            await tx.userBadge.deleteMany({where:{userId:playerId}});
            await tx.points.deleteMany({where:{userId:playerId,source:{startsWith:"badge:"}}});
          }
          if (scope === "points" || scope === "all") await tx.points.deleteMany({where:{userId:playerId}});
          await audit(tx,"player.reset."+scope,playerId);
          return {ok:true};
        }));
      }
      if (route === "admin/users" && method === "PATCH") {
        const data = z
          .object({
            id,
            role: z.enum(["TRAINER", "GYM_LEADER", "ADMIN"]),
            disabled: z.boolean(),
          })
          .parse(body);
        ensure(
          data.id !== user.id,
          "You cannot change your own administrator access.",
        );
        const updatedUser = await transaction(async (tx) => {
          await audit(tx, "user.update", data.id);
          if (data.role !== "GYM_LEADER" || data.disabled) {
            await tx.gym.updateMany({
              where: { leaderId: data.id },
              data: { available: false, leaderId: null },
            });
            await tx.gym.updateMany({
              where: { coLeaderId: data.id },
              data: { coLeaderId: null },
            });
          }
          return tx.user.update({
            where: { id: data.id },
            data: { role: data.role, disabled: data.disabled },
            select: { id: true, googleSub: true, role: true, disabled: true },
          });
        });
        invalidateUserCache(updatedUser.googleSub);
        return json({
          id: updatedUser.id,
          role: updatedUser.role,
          disabled: updatedUser.disabled,
        });
      }
      if (route === "admin/encounters" && method === "POST") {
        const data = z
          .object({
            speciesId: id,
            location: z.string().min(1).max(200),
            hint: z.string().max(200).default(""),
            maxClaims: z.number().int().min(1).nullable().default(null),
            expiresAt: z.string().datetime().nullable().default(null),
          })
          .parse(body);
        const token = newToken();
        const encounter = await transaction(async (tx) => {
          const pool = await tx.eventPokemon.findUnique({
            where: {
              eventId_speciesId: {
                eventId: "campus",
                speciesId: data.speciesId,
              },
            },
          });
          ensure(pool, "Enable this Pokémon in the event pool first.");
          const e = await tx.encounter.create({
            data: {
              ...data,
              randomPool: true,
              expiresAt: data.expiresAt ? new Date(data.expiresAt) : null,
              createdBy: user.id,
              tokenHash: hashToken(token),
            },
          });
          await audit(tx, "encounter.create", e.id);
          return e;
        });
        return json({
          id: encounter.id,
          token,
          url: `${process.env.APP_URL}/catch/${token}`,
        });
      }
      if (path[1] === "encounters" && method === "PATCH") {
        const rotate = z.boolean().default(false).parse(body.rotate);
        const active = z.boolean().default(true).parse(body.active);
        const token = rotate ? newToken() : null;
        await transaction(async (tx) => {
          await tx.encounter.update({
            where: { id: path[2] },
            data: { active, ...(token ? { tokenHash: hashToken(token) } : {}) },
          });
          await audit(
            tx,
            rotate ? "encounter.rotate" : "encounter.status",
            path[2],
          );
        });
        return json({
          ok: true,
          ...(token
            ? { token, url: `${process.env.APP_URL}/catch/${token}` }
            : {}),
        });
      }
      if (route === "admin/pool" && method === "POST") {
        const speciesId = id.parse(body.speciesId);
        await transaction(async (tx) => {
          await tx.eventPokemon.upsert({
            where: { eventId_speciesId: { eventId: "campus", speciesId } },
            create: { eventId: "campus", speciesId },
            update: {},
          });
          await audit(tx, "pool.enable", speciesId);
        });
        return json({ ok: true });
      }
      if (path[1] === "gyms" && path.length === 3 && method === "DELETE") {
        return json(await transaction(async tx => {
          const gymId = path[2];
          ensure(!await tx.battle.count({where:{gymId,status:{in:["QUEUED","ACTIVE"]}}}), "Finish the current battle before deleting this gym.");
          await tx.gym.update({where:{id:gymId,deletedAt:null},data:{deletedAt:new Date(),available:false,leaderId:null,coLeaderId:null}});
          await tx.challenge.updateMany({where:{gymId,status:"PENDING"},data:{status:"DECLINED"}});
          await audit(tx,"gym.delete",gymId);
          return {ok:true};
        }));
      }
      if (path[1] === "gyms" && ["POST", "PATCH"].includes(method)) {
        const input = z
          .object({
            name: z.string().min(2).max(50),
            type: z.string().min(2).max(20),
            description: z.string().max(300),
            badgeName: z.string().min(2).max(50),
            leaderId: id.nullable(),
            coLeaderId: id.nullable().optional(),
            roster: z.array(id).min(1).max(12),
          })
          .parse(body);
        const coLeaderId = input.coLeaderId ?? null;
        ensure(
          !input.leaderId || !coLeaderId || input.leaderId !== coLeaderId,
          "Primary leader and co-leader must be two different accounts.",
        );
        for (const lid of [input.leaderId, coLeaderId]) {
          if (!lid) continue;
          const assignedLeader = await db.user.findUnique({
            where: { id: lid },
          });
          ensure(
            assignedLeader && ["GYM_LEADER","ADMIN"].includes(assignedLeader.role) && !assignedLeader.disabled,
            "Assign active Gym Leader accounts.",
          );
        }
        ensure(new Set(input.roster).size === input.roster.length, "Choose distinct Pokémon.");
        const event = await db.event.findUnique({ where: { id: "campus" } });
        const rules = extractEventRules(event);
        const allSets = input.roster.map((s) => casualSet(s, rules));
        for (const set of allSets) validateTeamWithRules([set], { ...rules, minTeam: 1, maxTeam: 6 });
        const sets = allSets.slice(0, Math.min(6, rules.maxTeam));
        validateTeamWithRules(sets, rules);
        const gymData = {
          name: input.name,
          type: input.type,
          description: input.description,
          badgeName: input.badgeName,
          leaderId: input.leaderId,
          coLeaderId,
          roster: input.roster,
        };
        return json(
          await transaction(async (tx) => {
            const previous = path[2] ? await tx.gym.findUniqueOrThrow({where:{id:path[2],deletedAt:null}}) : null;
            const rosterChanged = JSON.stringify(previous?.roster) !== JSON.stringify(input.roster);
            const gym = path[2]
              ? await tx.gym.update({
                  where: { id: path[2] },
                  data: { ...gymData, ...(rosterChanged ? {team: asJson(sets)} : {}), ...(previous?.leaderId !== input.leaderId ? {available:false} : {}) },
                })
              : await tx.gym.create({ data: { ...gymData, team: asJson(sets) } });
            await audit(tx, path[2] ? "gym.update" : "gym.create", gym.id);
            sharedCache.invalidate("gyms:");
            return gym;
          }),
        );
      }
      if (route === "admin/qr" && method === "POST") {
        const tokens = z.array(tokenSchema).min(1).max(24).parse(body.tokens);
        const mode = z.enum(["url", "text"]).default("url").parse(body.mode);
        const format = z.enum(["svg", "png", "pdf"]).parse(body.format);
        for (const token of tokens)
          ensure(
            await db.encounter.findUnique({
              where: { tokenHash: hashToken(token) },
            }),
            "Encounter not found.",
          );
        const contents = tokens.map((t) =>
          mode === "url"
            ? `${process.env.APP_URL}/catch/${t}`
            : `POKEHUNT:${t}`,
        );
        let bytes: Uint8Array | string;
        let mime: string;
        if (format === "pdf") {
          const doc = await PDFDocument.create();
          const font = await doc.embedFont(StandardFonts.Helvetica);
          for (let i = 0; i < contents.length; i += 6) {
            const page = doc.addPage([595, 842]);
            for (let j = 0; j < 6 && i + j < contents.length; j++) {
              const x = 40 + (j % 2) * 285;
              const y = 580 - Math.floor(j / 2) * 260;
              const png = await doc.embedPng(
                await QRCode.toBuffer(contents[i + j], {
                  width: 480,
                  margin: 4,
                  errorCorrectionLevel: "H",
                }),
              );
              page.drawImage(png, { x, y, width: 210, height: 210 });
              page.drawText("POKEHUNT - A wild encounter!", {
                x,
                y: y - 16,
                size: 12,
                font,
              });
              page.drawText(
                mode === "text"
                  ? "Scan inside PokeHunt to discover."
                  : "Scan. Sign in. Tap Catch.",
                { x, y: y - 34, size: 10, font },
              );
            }
          }
          bytes = await doc.save();
          mime = "application/pdf";
        } else if (format === "svg") {
          bytes = await QRCode.toString(contents[0], {
            type: "svg",
            margin: 4,
            errorCorrectionLevel: "H",
          });
          mime = "image/svg+xml";
        } else {
          bytes = await QRCode.toBuffer(contents[0], {
            width: 800,
            margin: 4,
            errorCorrectionLevel: "H",
          });
          mime = "image/png";
        }
        return new NextResponse(
          typeof bytes === "string"
            ? bytes
            : (new Uint8Array(bytes) as BodyInit),
          {
            headers: {
              "Content-Type": mime,
              "Content-Disposition": `attachment; filename="pokehunt-encounters.${format}"`,
              "Cache-Control": "no-store",
            },
          },
        );
      }
    }
    throw new AppError(404, "This action was not found.");
  } catch (error) {
    const status =
      error instanceof AppError
        ? error.status
        : error instanceof z.ZodError
          ? 400
          : 500;
    const message =
      error instanceof AppError
        ? error.message
        : error instanceof z.ZodError
          ? error.issues.map((i) => i.message).join(" ")
          : "Something went wrong. Please try again.";
    log("api.error", {
      route: path[0],
      status,
      requestId,
      ...(status === 500
        ? { errorType: error instanceof Error ? error.name : "unknown" }
        : {}),
    });
    return json(
      { error: message, requestId },
      status,
      error instanceof AppError ? error.headers : undefined,
    );
  }
}
export { handle as GET, handle as POST, handle as PATCH, handle as DELETE };
