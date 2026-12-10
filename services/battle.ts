import { createServer } from "node:http";
import { randomInt, randomUUID } from "node:crypto";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { WebSocketServer, WebSocket } from "ws";
import { jwtVerify } from "jose";
import { Prisma } from "@prisma/client";
import { BattleStream, getPlayerStreams, Teams } from "pokemon-showdown";
import type { PokemonSet } from "pokemon-showdown/dist/sim/teams";
import { db, log, transaction } from "../src/lib/db";
import { finishBattle, FORMAT } from "../src/lib/game";
import { extractEventRules, validateTeamWithRules } from "../src/lib/movesets";
import {
  ActiveHpSnapshot,
  CanonicalPokemonHp,
  computeHpPercentage,
  withExactHpMod,
} from "../src/lib/battle-hp";

const secret = process.env.BATTLE_SERVICE_SECRET;
if (!secret || secret.length < 32)
  throw new Error("BATTLE_SERVICE_SECRET requires 32+ characters");

const workerId = randomUUID();
const SIMULATOR_VERSION = "pokemon-showdown@0.11.11";
const turnMs = Number(process.env.BATTLE_TURN_MS || 120000);
if (!Number.isInteger(turnMs) || turnMs < 1000 || turnMs > 600000)
  throw new Error("BATTLE_TURN_MS must be 1000–600000");

const staleMs = Number(process.env.BATTLE_STALE_MS || 120000);
const MAX_SOCKET_BUFFER_BYTES = 262144; // 256 KB slow-client cap

const elMonitor = monitorEventLoopDelay({ resolution: 20 });
elMonitor.enable();

type Slot = "p1" | "p2";
type Room = {
  id: string;
  history: Record<Slot, { id: number; seq: number; data: string }[]>;
  seq: Record<Slot, number>;
  startedAt: number;
  stream: BattleStream;
  streams: ReturnType<typeof getPlayerStreams>;
  sockets: Record<Slot, Set<WebSocket>>;
  request: Record<
    Slot,
    { rqid: number; deadline: number; waiting: boolean; phase: string }
  >;
  fencingToken: number;
  stateRevision: number;
  recovering: boolean;
  ended: boolean;
  trainerId: string;
  leaderId: string;
  // Per-battle sequential action chain so unrelated battles never block each other
  actionChain: Promise<void>;
  cleanupTimer?: ReturnType<typeof setTimeout>;
};

const rooms = new Map<string, Room>();
const starting = new Map<string, Promise<void>>();
let shuttingDown = false;
let ready = false;
let recoveredBattlesCount = 0;
let processedActionsCount = 0;
let lastCleanupAt = 0;
const workerStartedAt = Date.now();

function generateSeed(): [number, number, number, number] {
  return [
    randomInt(1, 65535),
    randomInt(1, 65535),
    randomInt(1, 65535),
    randomInt(1, 65535),
  ];
}

function projectActiveHp(room: Room): ActiveHpSnapshot {
  const b = room.stream.battle;
  const projectSide = (sideKey: Slot): CanonicalPokemonHp | null => {
    const side = sideKey === "p1" ? b?.p1 : b?.p2;
    const active = side?.active?.[0];
    if (!active) return null;
    const currentHp = Math.max(0, active.hp);
    const maxHp = Math.max(1, active.maxhp);
    const speciesName = active.species?.name || active.name;
    return {
      pokemonInstanceId: `${sideKey}:${speciesName.toLowerCase().replace(/[^a-z0-9]/g, "")}`,
      side: sideKey,
      name: speciesName,
      currentHp,
      maxHp,
      hpPercentage: computeHpPercentage(currentHp, maxHp),
      fainted: Boolean(active.fainted || currentHp <= 0),
      status: active.fainted ? "fnt" : active.status || null,
      exact: true,
    };
  };
  return {
    revision: room.stateRevision,
    turn: b?.turn ?? 0,
    p1: projectSide("p1"),
    p2: projectSide("p2"),
  };
}

function send(socket: WebSocket, data: unknown) {
  if (socket.readyState !== WebSocket.OPEN) return;
  if (socket.bufferedAmount > MAX_SOCKET_BUFFER_BYTES) {
    socket.close(1008, "Slow consumer");
    return;
  }
  socket.send(JSON.stringify(data));
}

const server = createServer(async (req, res) => {
  if (req.url === "/health" || req.url === "/ready") {
    if (req.url === "/ready" && (shuttingDown || !ready)) {
      res.writeHead(503, { "Content-Type": "application/json" }).end(
        JSON.stringify({ ok: false, shuttingDown, recovering: !ready }),
      );
      return;
    }
    try {
      await db.$queryRaw`SELECT 1`;
      let totalSockets = 0;
      for (const room of rooms.values()) {
        totalSockets += room.sockets.p1.size + room.sockets.p2.size;
      }
      const mem = process.memoryUsage();
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          ok: true,
          ready,
          shuttingDown,
          workerId,
          simulatorVersion: SIMULATOR_VERSION,
          uptimeSeconds: Math.round((Date.now() - workerStartedAt) / 1000),
          active: rooms.size,
          sockets: totalSockets,
          recovered: recoveredBattlesCount,
          processedActions: processedActionsCount,
          eventLoopLagP95Ms:
            Math.round((elMonitor.percentile(95) / 1e6) * 100) / 100,
          rssMb: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
        }),
      );
    } catch {
      res.writeHead(503).end();
    }
    return;
  }
  res.writeHead(404).end();
});

const wss = new WebSocketServer({ server, maxPayload: 4096 });

async function cancel(id: string, reason = "Battle cancelled") {
  const changed = await transaction(async (tx) => {
    const b = await tx.battle.findUnique({ where: { id } });
    if (!b || !["ACTIVE", "QUEUED"].includes(b.status)) return false;
    await tx.battle.update({
      where: { id },
      data: { status: "CANCELLED", endedAt: new Date() },
    });
    await tx.challenge.update({
      where: { id: b.challengeId },
      data: { status: "CANCELLED" },
    });
    return true;
  });
  if (!changed) {
    rooms.delete(id);
    return;
  }
  const room = rooms.get(id);
  if (room) {
    room.ended = true;
    for (const sockets of Object.values(room.sockets))
      for (const socket of sockets)
        send(socket, { type: "ended", status: "CANCELLED", reason });
    try {
      await room.stream.destroy();
    } catch {
      log("battle.stream.closed", { battleId: id });
    }
    rooms.delete(id);
  }
  log("battle.cancelled", { battleId: id, reason });
}

function attachStreamListeners(id: string, room: Room) {
  const replaySeq: Record<Slot, number> = { p1: 0, p2: 0 };
  for (const slot of ["p1", "p2"] as Slot[]) {
    void (async () => {
      for await (const chunk of room.streams[slot]) {
        let data = chunk;
        for (const line of data.split("\n")) {
          if (line.startsWith("|request|")) {
            const req = JSON.parse(line.slice(9));
            req.rqid = room.request[slot].rqid + 1;
            const phase = `${room.stream.battle?.turn}:${req.teamPreview ? "preview" : req.forceSwitch ? "switch" : req.wait ? "wait" : "move"}`;
            const deadline =
              room.request[slot].phase === phase
                ? room.request[slot].deadline
                : Date.now() + turnMs;
            room.request[slot] = {
              rqid: req.rqid,
              waiting: !!req.wait,
              deadline,
              phase,
            };
            data = data.replace(line, "|request|" + JSON.stringify(req));
          }
        }
        // During deterministic crash-recovery replay:
        // Skip chunks already committed to DB (replaySeq <= room.seq),
        // but DO persist any trailing chunks that were lost between inputLog commit and battleEvent write!
        if (room.recovering) {
          replaySeq[slot] += 1;
          if (replaySeq[slot] <= room.seq[slot]) {
            continue;
          }
        }

        room.seq[slot] += 1;
        const seq = room.seq[slot];
        const event = await db.battleEvent.create({
          data: { battleId: id, slot, seq, data },
        });
        room.history[slot].push({ id: event.id, seq, data });
        const activeHp = projectActiveHp(room);
        for (const socket of room.sockets[slot]) {
          send(socket, {
            type: "event",
            id: event.id,
            seq,
            revision: room.stateRevision,
            activeHp,
            data,
            deadline: room.request[slot].deadline,
          });
        }
      }
    })().catch((err) => {
      log("battle.stream.error", {
        battleId: id,
        slot,
        error: err instanceof Error ? err.message : "unknown",
      });
      void cancel(id, "Stream error");
    });
  }

  for (const name of ["omniscient", "p3", "p4"] as const) {
    void (async () => {
      for await (const _ of room.streams[name]) {
        void _;
      }
    })().catch(() => {});
  }

  void (async () => {
    for await (const data of room.streams.spectator) {
      const line = data
        .split("\n")
        .find((l) => l.startsWith("|win|") || l === "|tie" || l === "|tie|");
      if (line && !room.ended) {
        room.ended = true;
        const winner =
          line === "|tie" || line === "|tie|"
            ? null
            : line.slice(5) === "Trainer"
              ? room.trainerId
              : room.leaderId;
        await finishBattle(id, winner);
        for (const sockets of Object.values(room.sockets)) {
          for (const socket of sockets) {
            send(socket, {
              type: "ended",
              status: "FINISHED",
              winnerId: winner,
            });
          }
        }
        room.cleanupTimer = setTimeout(async () => {
          for (const sockets of Object.values(room.sockets)) {
            for (const socket of sockets)
              socket.close(1000, "Battle complete");
            sockets.clear();
          }
          try {
            await room.stream.destroy();
          } catch {
            // already closed
          }
          room.history.p1.length = 0;
          room.history.p2.length = 0;
          rooms.delete(id);
        }, 5000);
      }
    }
  })().catch(() => void cancel(id, "Spectator stream error"));
}

async function startRoom(id: string) {
  if (rooms.has(id)) return;
  const existing = starting.get(id);
  if (existing) return existing;
  const pending = initializeOrRecoverRoom(id);
  starting.set(id, pending);
  try {
    await pending;
  } finally {
    starting.delete(id);
  }
}

async function initializeOrRecoverRoom(id: string) {
  if (rooms.has(id)) return;
  const current = await db.battle.findUnique({ where: { id } });
  if (!current || !["QUEUED", "ACTIVE"].includes(current.status)) return;

  if (current.status === "QUEUED") {
    const seed = generateSeed();
    const nextToken = current.fencingToken + 1;
    const claimed = await db.battle.updateMany({
      where: { id, status: "QUEUED", fencingToken: current.fencingToken },
      data: {
        status: "ACTIVE",
        workerId,
        heartbeat: new Date(),
        fencingToken: nextToken,
        prngSeed: seed,
        simulatorVersion: SIMULATOR_VERSION,
      },
    });
    if (!claimed.count) return;
    await bootRoom(id, nextToken, seed, false);
  } else if (current.status === "ACTIVE") {
    // Recover an ACTIVE battle after worker crash/restart
    if (!current.prngSeed || current.prngSeed.length !== 4) {
      // Legacy battle without deterministic seed cannot be safely restored
      await cancel(id, "Battle cannot be recovered without seed");
      return;
    }
    const nextToken = current.fencingToken + 1;
    const claimed = await db.battle.updateMany({
      where: {
        id,
        status: "ACTIVE",
        fencingToken: current.fencingToken,
      },
      data: {
        workerId,
        heartbeat: new Date(),
        fencingToken: nextToken,
      },
    });
    if (!claimed.count) return;
    await bootRoom(
      id,
      nextToken,
      current.prngSeed as [number, number, number, number],
      true,
    );
  }
}

async function bootRoom(
  id: string,
  fencingToken: number,
  seed: [number, number, number, number],
  isRecovery: boolean,
) {
  const battle = await db.battle.findUniqueOrThrow({ where: { id } });
  try {
    const p1 = battle.trainerTeam as unknown as PokemonSet[];
    const p2 = battle.leaderTeam as unknown as PokemonSet[];
    const snapshotRules = extractEventRules(
      (battle.rulesSnapshot as Record<string, unknown> | null) ?? {
        battleFormat: battle.battleFormat || FORMAT,
      },
    );
    const battleFormat =
      battle.battleFormat || snapshotRules.battleFormat || FORMAT;
    validateTeamWithRules(p1, snapshotRules);
    validateTeamWithRules(p2, snapshotRules);

    const existingEvents = isRecovery
      ? await db.battleEvent.findMany({
          where: { battleId: id },
          orderBy: { id: "asc" },
          select: { id: true, slot: true, seq: true, data: true },
        })
      : [];

    const history: Room["history"] = { p1: [], p2: [] };
    const seq: Room["seq"] = { p1: 0, p2: 0 };
    for (const ev of existingEvents) {
      if (ev.slot === "p1" || ev.slot === "p2") {
        history[ev.slot].push({ id: ev.id, seq: ev.seq, data: ev.data });
        if (ev.seq > seq[ev.slot]) seq[ev.slot] = ev.seq;
      }
    }

    const stream = new BattleStream();
    const streams = getPlayerStreams(stream);
    const room: Room = {
      id,
      history,
      seq,
      startedAt: battle.createdAt.getTime(),
      stream,
      streams,
      sockets: { p1: new Set(), p2: new Set() },
      request: {
        p1: {
          rqid: 0,
          deadline: Date.now() + turnMs,
          waiting: false,
          phase: "",
        },
        p2: {
          rqid: 0,
          deadline: Date.now() + turnMs,
          waiting: false,
          phase: "",
        },
      },
      fencingToken,
      stateRevision: battle.stateRevision,
      recovering: isRecovery,
      ended: false,
      trainerId: battle.trainerId,
      leaderId: battle.leaderId,
      actionChain: Promise.resolve(),
    };
    rooms.set(id, room);
    attachStreamListeners(id, room);

    const simFormat = withExactHpMod(battleFormat);
    const lockedOrder = battle.trainerReady && battle.leaderReady
      ? [p1, p2].map((team, i) => "\n>p" + (i+1) + " team " + team.map((_, index) => index+1).join("")).join("")
      : "";
    const initCmd =
      `>start ${JSON.stringify({ formatid: simFormat, seed })}\n` +
      `>player p1 ${JSON.stringify({ name: "Trainer", team: Teams.pack(p1) })}\n` +
      `>player p2 ${JSON.stringify({ name: "Gym Leader", team: Teams.pack(p2) })}` + lockedOrder;

    if (isRecovery) {
      const replayLines = [initCmd, ...battle.inputLog].join("\n");
      await stream.write(replayLines);
      // Allow stream microtasks & any missing trailing battleEvent DB writes to settle
      await new Promise((r) => setTimeout(r, 80));
      // Sync recovered rqid with the simulator's latest replayed request (and DB history floor)
      for (const slot of ["p1", "p2"] as Slot[]) {
        let maxRqid = room.request[slot].rqid;
        for (const ev of room.history[slot]) {
          for (const line of ev.data.split("\n")) {
            if (line.startsWith("|request|")) {
              try {
                const parsed = JSON.parse(line.slice(9)) as { rqid?: number };
                if (typeof parsed.rqid === "number" && parsed.rqid > maxRqid) {
                  maxRqid = parsed.rqid;
                }
              } catch {
                // ignore malformed request line
              }
            }
          }
        }
        room.request[slot].rqid = maxRqid;
      }
      room.recovering = false;
      recoveredBattlesCount++;
      log("battle.recovered", {
        battleId: id,
        fencingToken,
        replayedCommands: battle.inputLog.length,
        turn: stream.battle?.turn ?? 0,
      });
    } else {
      await stream.write(initCmd);
      log("battle.started", { battleId: id, fencingToken, format: battleFormat });
    }
  } catch (err) {
    log("battle.boot.failed", {
      battleId: id,
      isRecovery,
      error: err instanceof Error ? err.message : "unknown",
    });
    await cancel(id, "Failed to initialize battle");
  }
}

wss.on("connection", (socket, req) => {
  if (
    req.headers.origin !==
    new URL(process.env.APP_URL || "http://localhost:3000").origin
  ) {
    socket.close(1008, "Origin rejected");
    return;
  }
  let binding: { battleId: string; slot: Slot; userId: string } | undefined;
  let count = 0;
  let windowStart = Date.now();
  let processing = false;
  let isAlive = true;

  socket.on("pong", () => {
    isAlive = true;
  });

  const pingInterval = setInterval(() => {
    if (!isAlive) {
      socket.terminate();
      return;
    }
    isAlive = false;
    if (socket.readyState === WebSocket.OPEN) socket.ping();
  }, 25000);

  const authTimeout = setTimeout(
    () => socket.close(1008, "Authenticate first"),
    5000,
  );

  socket.on("message", async (raw) => {
    if (processing) return;
    processing = true;
    try {
      if (Date.now() - windowStart > 60000) {
        count = 0;
        windowStart = Date.now();
      }
      if (++count > 90) throw new Error("Too many messages");
      const msg = JSON.parse(raw.toString());

      if (!binding) {
        if (msg.type !== "auth" || typeof msg.token !== "string")
          throw new Error("Authentication required");
        const { payload } = await jwtVerify(
          msg.token,
          new TextEncoder().encode(secret),
          {
            algorithms: ["HS256"],
            issuer: "pokehunt",
            audience: "pokehunt-battle",
          },
        );
        const battleId = String(payload.battleId);
        const slot = payload.slot as Slot;
        const b = await db.battle.findUnique({ where: { id: battleId } });
        const u = await db.user.findUnique({
          where: { id: payload.sub },
          select: { id: true, disabled: true },
        });
        if (
          !b ||
          !u ||
          u.disabled ||
          !["p1", "p2"].includes(slot) ||
          (slot === "p1" ? b.trainerId : b.leaderId) !== u.id
        )
          throw new Error("Access denied");
        if (
          b.status === "QUEUED" ||
          (b.status === "ACTIVE" && !rooms.has(b.id)) ||
          starting.has(b.id)
        ) {
          await startRoom(b.id);
        }
        const room = rooms.get(b.id);
        if (!room || room.ended) throw new Error("Battle unavailable or ended");
        binding = { battleId, slot, userId: u.id };
        clearTimeout(authTimeout);
        if (room.sockets[slot].size >= 3)
          throw new Error("Too many connections for this player");
        room.sockets[slot].add(socket);

        const lastEventId =
          typeof msg.lastEventId === "number" && msg.lastEventId > 0
            ? msg.lastEventId
            : 0;
        const missed = lastEventId
          ? room.history[slot].filter((e) => e.id > lastEventId)
          : room.history[slot];

        send(socket, {
          type: "replay",
          events: missed,
          slot,
          revision: room.stateRevision,
          activeHp: projectActiveHp(room),
          deadline: room.request[slot].deadline,
          waiting: room.request[slot].waiting,
        });
        return;
      }

      const room = rooms.get(binding.battleId);
      if (!room || room.ended) throw new Error("Battle ended");

      if (msg.type === "forfeit") {
        await room.stream.write(`>forcelose ${binding.slot}`);
        return;
      }

      if (
        msg.type !== "choice" ||
        typeof msg.choice !== "string" ||
        !/^(move [1-4]( terastallize)?|switch [1-6]|team [1-6]{1,6})$/.test(
          msg.choice,
        )
      )
        throw new Error("Invalid action");

      const currentBinding = binding;
      const choice = msg.choice as string;
      const clientRqid = msg.rqid;

      // Serialize mutations per-battle only (never globally across unrelated battles)
      room.actionChain = room.actionChain
        .then(async () => {
          if (room.ended) return;
          const request = room.request[currentBinding.slot];
          if (clientRqid !== request.rqid) {
            send(socket, {
              type: "error",
              message: "Stale turn. Reconnect to refresh.",
            });
            return;
          }

          // Durable idempotent action recording with (battleId, slot, rqid) uniqueness + fencingToken check
          try {
            const command = `>${currentBinding.slot} ${choice}`;
            const updated = await db.$transaction(async (tx) => {
              await tx.battleAction.create({
                data: {
                  battleId: room.id,
                  slot: currentBinding.slot,
                  rqid: request.rqid,
                  choice,
                  userId: currentBinding.userId,
                },
              });
              const res = await tx.battle.updateMany({
                where: {
                  id: room.id,
                  status: "ACTIVE",
                  fencingToken: room.fencingToken,
                },
                data: {
                  inputLog: { push: command },
                  stateRevision: { increment: 1 },
                  turn: room.stream.battle?.turn ?? 0,
                  heartbeat: new Date(),
                },
              });
              return res.count;
            });
            if (!updated) {
              send(socket, {
                type: "error",
                message: "Battle ownership changed. Reconnecting…",
              });
              return;
            }
            room.stateRevision += 1;
            processedActionsCount += 1;
          } catch (e) {
            if (
              e instanceof Prisma.PrismaClientKnownRequestError &&
              e.code === "P2002"
            ) {
              // Duplicate submission for same (battleId, slot, rqid) -> idempotent ack
              send(socket, {
                type: "accepted",
                rqid: request.rqid,
                replayed: true,
              });
              return;
            }
            throw e;
          }

          await room.streams[currentBinding.slot].write(choice);
          const side =
            room.stream.battle?.sides[currentBinding.slot === "p1" ? 0 : 1];
          if (side?.isChoiceDone()) {
            request.waiting = true;
            send(socket, {
              type: "accepted",
              rqid: request.rqid,
              revision: room.stateRevision,
            });
          }
        })
        .catch((err) => {
          send(socket, {
            type: "error",
            message: err instanceof Error ? err.message : "Action failed",
          });
        });
      await room.actionChain;
    } catch (e) {
      send(socket, {
        type: "error",
        message: e instanceof Error ? e.message : "Invalid request",
      });
      if (!binding) socket.close(1008, "Authentication failed");
    } finally {
      processing = false;
    }
  });

  socket.on("close", () => {
    clearTimeout(authTimeout);
    clearInterval(pingInterval);
    if (binding)
      rooms.get(binding.battleId)?.sockets[binding.slot].delete(socket);
  });
  socket.on("error", () => {});
});

// Recover ALL active battles left in-flight from a prior worker process before marking /ready
async function recoverOrphanedBattles() {
  for (;;) {
    const orphans = await db.battle.findMany({
      where: {
        status: "ACTIVE",
        workerId: { not: workerId },
      },
      take: 100,
    });
    if (orphans.length === 0) break;
    for (const b of orphans) {
      if (b.prngSeed && b.prngSeed.length === 4) {
        await startRoom(b.id);
      } else if (
        b.heartbeat &&
        b.heartbeat.getTime() < Date.now() - staleMs
      ) {
        await cancel(b.id, "Stale unrecoverable battle");
      }
    }
    if (orphans.length < 100) break;
  }
}

let ticking = false;
setInterval(async () => {
  if (ticking || shuttingDown) return;
  ticking = true;
  try {
    if (rooms.size > 0) {
      await db.battle.updateMany({
        where: { workerId, status: "ACTIVE" },
        data: { heartbeat: new Date() },
      });
    }
    const stale = await db.battle.findMany({
      where: {
        status: "ACTIVE",
        heartbeat: { lt: new Date(Date.now() - staleMs) },
      },
      take: 25,
    });
    for (const b of stale) {
      if (b.prngSeed && b.prngSeed.length === 4 && !rooms.has(b.id)) {
        await startRoom(b.id);
      } else if (!rooms.has(b.id)) {
        await cancel(b.id, "Worker heartbeat expired");
      }
    }
    const queued = await db.battle.findMany({
      where: { status: "QUEUED" },
      take: 25,
    });
    for (const b of queued) await startRoom(b.id);
    for (const [id, room] of rooms) {
      if (room.ended) continue;
      const expired = (["p1", "p2"] as Slot[]).filter(
        (s) =>
          !room.request[s].waiting && room.request[s].deadline < Date.now(),
      );
      if (expired.length === 2) await room.stream.write(">forcetie");
      else if (expired.length === 1)
        await room.stream.write(`>forcelose ${expired[0]}`);
      if (Date.now() - room.startedAt > 5400000)
        await cancel(id, "Maximum battle duration exceeded");
    }
    if (Date.now() - lastCleanupAt > 60000) {
      lastCleanupAt = Date.now();
      await db.rateBucket.deleteMany({
        where: { expiresAt: { lt: new Date() } },
      });
      await db.idempotencyRecord.deleteMany({
        where: { expiresAt: { lt: new Date() } },
      });
    }
  } catch {
    log("worker.poll.failed");
  } finally {
    ticking = false;
  }
}, 2000);

server.listen(
  Number(process.env.BATTLE_PORT || 3001),
  process.env.BATTLE_HOST || "127.0.0.1",
  () => {
    log("worker.listening", {
      port: Number(process.env.BATTLE_PORT || 3001),
      workerId,
      simulatorVersion: SIMULATOR_VERSION,
    });
    void recoverOrphanedBattles()
      .catch(() => log("worker.recovery.failed"))
      .finally(() => {
        ready = true;
        log("worker.ready", {
          port: Number(process.env.BATTLE_PORT || 3001),
          workerId,
          recovered: recoveredBattlesCount,
        });
      });
  },
);

async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  log("worker.shutdown.start", { activeRooms: rooms.size, workerId });
  // Graceful detach: preserve ACTIVE battles in PostgreSQL for seamless recovery by next worker!
  for (const room of rooms.values()) {
    if (room.cleanupTimer) clearTimeout(room.cleanupTimer);
    for (const sockets of Object.values(room.sockets)) {
      for (const socket of sockets) {
        send(socket, {
          type: "reconnecting",
          message: "Battle server restarting. Reconnecting automatically…",
        });
        socket.close(1012, "Service restart");
      }
      sockets.clear();
    }
    try {
      await room.stream.destroy();
    } catch {
      // ignore stream cleanup error
    }
    room.history.p1.length = 0;
    room.history.p2.length = 0;
  }
  rooms.clear();
  await db.$disconnect();
  server.close();
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
