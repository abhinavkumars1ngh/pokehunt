import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { WebSocketServer, WebSocket } from "ws";
import { jwtVerify } from "jose";
import { BattleStream, getPlayerStreams, Teams } from "pokemon-showdown";
import type { PokemonSet } from "pokemon-showdown/dist/sim/teams";
import { db, log, transaction } from "../src/lib/db";
import { finishBattle, FORMAT } from "../src/lib/game";
import { extractEventRules, validateTeamWithRules } from "../src/lib/movesets";
const secret = process.env.BATTLE_SERVICE_SECRET;
if (!secret || secret.length < 32)
  throw new Error("BATTLE_SERVICE_SECRET requires 32+ characters");
const workerId = randomUUID();
const turnMs = Number(process.env.BATTLE_TURN_MS || 120000);
if (!Number.isInteger(turnMs) || turnMs < 1000 || turnMs > 600000)
  throw new Error("BATTLE_TURN_MS must be 1000–600000");
type Slot = "p1" | "p2";
type Room = {
  history: Record<Slot, { id: number; data: string }[]>;
  startedAt: number;
  stream: BattleStream;
  streams: ReturnType<typeof getPlayerStreams>;
  sockets: Record<Slot, Set<WebSocket>>;
  request: Record<
    Slot,
    { rqid: number; deadline: number; waiting: boolean; phase: string }
  >;
  ended: boolean;
  trainerId: string;
  leaderId: string;
};
const rooms = new Map<string, Room>();
const server = createServer(async (req, res) => {
  if (req.url !== "/health") {
    res.writeHead(404).end();
    return;
  }
  try {
    await db.$queryRaw`SELECT 1`;
    res
      .writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify({ ok: true, active: rooms.size }));
  } catch {
    res.writeHead(503).end();
  }
});
const wss = new WebSocketServer({ server, maxPayload: 4096 });
function send(socket: WebSocket, data: unknown) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(data));
}
async function cancel(id: string) {
  const changed = await transaction(async (tx) => {
    const b = await tx.battle.findUniqueOrThrow({ where: { id } });
    if (!["ACTIVE", "QUEUED"].includes(b.status)) return false;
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
        send(socket, { type: "ended", status: "CANCELLED" });
    try {
      await room.stream.destroy();
    } catch {
      log("battle.stream.closed", { battleId: id });
    }
    rooms.delete(id);
  }
  log("battle.cancelled", { battleId: id });
}
const starting = new Map<string, Promise<void>>();
async function startRoom(id: string) {
  const existing = starting.get(id);
  if (existing) return existing;
  const pending = initializeRoom(id);
  starting.set(id, pending);
  try {
    await pending;
  } finally {
    starting.delete(id);
  }
}
async function initializeRoom(id: string) {
  if (rooms.has(id)) return;
  const claimed = await db.battle.updateMany({
    where: { id, status: "QUEUED" },
    data: { status: "ACTIVE", workerId, heartbeat: new Date() },
  });
  if (!claimed.count) return;
  const battle = await db.battle.findUniqueOrThrow({ where: { id } });
  try {
    const p1 = battle.trainerTeam as unknown as PokemonSet[],
      p2 = battle.leaderTeam as unknown as PokemonSet[];
    const snapshotRules = extractEventRules(
      (battle.rulesSnapshot as Record<string, unknown> | null) ?? {
        battleFormat: battle.battleFormat || FORMAT,
      },
    );
    const battleFormat = battle.battleFormat || snapshotRules.battleFormat || FORMAT;
    validateTeamWithRules(p1, snapshotRules);
    validateTeamWithRules(p2, snapshotRules);
    const stream = new BattleStream();
    const streams = getPlayerStreams(stream);
    const room: Room = {
      history: { p1: [], p2: [] },
      startedAt: Date.now(),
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
      ended: false,
      trainerId: battle.trainerId,
      leaderId: battle.leaderId,
    };
    rooms.set(id, room);
    for (const slot of ["p1", "p2"] as Slot[]) {
      void (async () => {
        for await (const chunk of streams[slot]) {
          let data = chunk;
          for (const line of data.split("\n"))
            if (line.startsWith("|request|")) {
              const req = JSON.parse(line.slice(9));
              req.rqid = room.request[slot].rqid + 1;
              const phase = `${stream.battle?.turn}:${req.teamPreview ? "preview" : req.forceSwitch ? "switch" : req.wait ? "wait" : "move"}`;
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
          const event = await db.battleEvent.create({
            data: { battleId: id, slot, data },
          });
          room.history[slot].push({ id: event.id, data });
          for (const socket of room.sockets[slot])
            send(socket, {
              type: "event",
              id: event.id,
              data,
              deadline: room.request[slot].deadline,
            });
        }
      })().catch(() => cancel(id));
    }
    for (const name of ["omniscient", "p3", "p4"] as const)
      void (async () => {
        for await (const _ of streams[name]) {
          void _;
        }
      })().catch(() => {});
    void (async () => {
      for await (const data of streams.spectator) {
        const line = data
          .split("\n")
          .find((l) => l.startsWith("|win|") || l === "|tie" || l === "|tie|");
        if (line && !room.ended) {
          room.ended = true;
          const winner =
            line === "|tie" || line === "|tie|"
              ? null
              : line.slice(5) === "Trainer"
                ? battle.trainerId
                : battle.leaderId;
          await finishBattle(id, winner);
          for (const sockets of Object.values(room.sockets))
            for (const socket of sockets)
              send(socket, {
                type: "ended",
                status: "FINISHED",
                winnerId: winner,
              });
          setTimeout(() => {
            for (const sockets of Object.values(room.sockets))
              for (const socket of sockets)
                socket.close(1000, "Battle complete");
            rooms.delete(id);
          }, 10000);
        }
      }
    })().catch(() => cancel(id));
    await stream.write(
      `>start ${JSON.stringify({ formatid: battleFormat })}\n>player p1 ${JSON.stringify({ name: "Trainer", team: Teams.pack(p1) })}\n>player p2 ${JSON.stringify({ name: "Gym Leader", team: Teams.pack(p2) })}`,
    );
    log("battle.started", { battleId: id });
  } catch {
    await cancel(id);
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
        const u = await db.user.findUnique({ where: { id: payload.sub } });
        if (
          !b ||
          !u ||
          u.disabled ||
          !["p1", "p2"].includes(slot) ||
          (slot === "p1" ? b.trainerId : b.leaderId) !== u.id
        )
          throw new Error("Access denied");
        if (b.status === "QUEUED" || starting.has(b.id)) await startRoom(b.id);
        const room = rooms.get(b.id);
        if (!room || room.ended) throw new Error("Battle unavailable or ended");
        binding = { battleId, slot, userId: u.id };
        clearTimeout(authTimeout);
        // Register before replay; sequence IDs let the client discard duplicates.
        if (room.sockets[slot].size >= 3)
          throw new Error("Too many connections for this player");
        room.sockets[slot].add(socket);
        send(socket, {
          type: "replay",
          events: room.history[slot],
          slot,
          deadline: room.request[slot].deadline,
          waiting: room.request[slot].waiting,
        });
        return;
      }
      const room = rooms.get(binding.battleId);
      if (!room || room.ended) throw new Error("Battle ended");
      const u = await db.user.findUnique({
        where: { id: binding.userId },
        select: { disabled: true },
      });
      if (!u || u.disabled) throw new Error("Account unavailable");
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
      const request = room.request[binding.slot];
      if (msg.rqid !== request.rqid)
        throw new Error("Stale turn. Reconnect to refresh.");
      await room.streams[binding.slot].write(msg.choice);
      const side = room.stream.battle?.sides[binding.slot === "p1" ? 0 : 1];
      if (side?.isChoiceDone()) {
        request.waiting = true;
        send(socket, { type: "accepted", rqid: request.rqid });
      }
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
    if (binding)
      rooms.get(binding.battleId)?.sockets[binding.slot].delete(socket);
  });
  socket.on("error", () => {});
});
let ticking = false;
setInterval(async () => {
  if (ticking) return;
  ticking = true;
  try {
    await db.battle.updateMany({
      where: { workerId, status: "ACTIVE" },
      data: { heartbeat: new Date() },
    });
    const stale = await db.battle.findMany({
      where: {
        status: "ACTIVE",
        heartbeat: { lt: new Date(Date.now() - 45000) },
      },
    });
    for (const b of stale) await cancel(b.id);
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
      if (Date.now() - room.startedAt > 5400000) await cancel(id);
    }
    await db.rateBucket.deleteMany({
      where: { expiresAt: { lt: new Date() } },
    });
  } catch {
    log("worker.poll.failed");
  } finally {
    ticking = false;
  }
}, 2000);
server.listen(
  Number(process.env.BATTLE_PORT || 3001),
  process.env.BATTLE_HOST || "127.0.0.1",
  () => log("worker.ready", { port: Number(process.env.BATTLE_PORT || 3001) }),
);
async function shutdown() {
  for (const id of rooms.keys()) await cancel(id);
  await db.$disconnect();
  server.close();
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
