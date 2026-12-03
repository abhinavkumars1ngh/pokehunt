import { db } from "../src/lib/db";
import { casualSet } from "../src/lib/game";
import { SignJWT } from "jose";
import { WebSocket } from "ws";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
async function main() {
  if (!process.env.DATABASE_URL?.includes("pokehunt_codex_test"))
    throw new Error("Test database required");
  const count = Number(process.env.LOAD_BATTLES || 150);
  const run = randomUUID();
  const gym = await db.gym.create({
    data: {
      name: "Load arena",
      description: "Isolated benchmark",
      type: "Water",
      badgeName: "Load badge",
      team: [],
      roster: [],
    },
  });
  const battles = [];
  for (let i = 0; i < count; i++) {
    const users = await Promise.all(
      ["a", "b"].map((x) =>
        db.user.create({
          data: {
            googleSub: `ws-${run}-${i}-${x}`,
            email: `ws-${run}-${i}-${x}@vitstudent.ac.in`,
            name: "Load player",
          },
        }),
      ),
    );
    const c = await db.challenge.create({
      data: { trainerId: users[0].id, gymId: gym.id, status: "ACCEPTED" },
    });
    battles.push(
      await db.battle.create({
        data: {
          challengeId: c.id,
          gymId: gym.id,
          trainerId: users[0].id,
          leaderId: users[1].id,
          trainerTeam: [casualSet("pikachu")] as never,
          leaderTeam: [casualSet("squirtle")] as never,
        },
      }),
    );
  }
  const sockets: WebSocket[] = [];
  let ready = 0,
    errors = 0,
    play = false;
  const pending = new Map<WebSocket, { rqid: number; choice: string }>();
  function decide(socket: WebSocket, data: string) {
    for (const line of data.split("\n")) {
      if (!line.startsWith("|request|")) continue;
      const r = JSON.parse(line.slice(9));
      if (r.wait) continue;
      const choice = r.teamPreview
        ? "team 1"
        : r.forceSwitch
          ? "switch " +
            (r.side.pokemon.findIndex(
              (p: { condition: string; active: boolean }) =>
                !p.condition.includes("fnt") && !p.active,
            ) +
              1)
          : "move " +
            (r.active[0].moves.findIndex(
              (m: { disabled: boolean; pp: number }) => !m.disabled && m.pp > 0,
            ) +
              1);
      if (play)
        socket.send(JSON.stringify({ type: "choice", rqid: r.rqid, choice }));
      else pending.set(socket, { rqid: r.rqid, choice });
    }
  }
  const started = performance.now();
  for (const b of battles) {
    for (const slot of ["p1", "p2"]) {
      const token = await new SignJWT({ battleId: b.id, slot })
        .setProtectedHeader({ alg: "HS256" })
        .setSubject(slot === "p1" ? b.trainerId : b.leaderId)
        .setAudience("pokehunt-battle")
        .setIssuer("pokehunt")
        .setIssuedAt()
        .setExpirationTime("2m")
        .sign(new TextEncoder().encode(process.env.BATTLE_SERVICE_SECRET));
      const socket = new WebSocket(process.env.BATTLE_SERVICE_URL!, {
        origin: process.env.APP_URL,
      });
      sockets.push(socket);
      await new Promise<void>((resolve, reject) => {
        socket.once("open", () => {
          socket.send(JSON.stringify({ type: "auth", token }));
          resolve();
        });
        socket.once("error", reject);
      });
      socket.on("message", (raw) => {
        const m = JSON.parse(raw.toString());
        if (m.type === "replay") {
          ready++;
          for (const event of m.events) decide(socket, event.data);
        }
        if (m.type === "event") decide(socket, m.data);
        if (m.type === "error") errors++;
      });
    }
  }
  const connectedAt = performance.now();
  for (let i = 0; i < 100 && ready < count * 2; i++)
    await new Promise((r) => setTimeout(r, 100));
  const simultaneous = sockets.filter(
    (s) => s.readyState === WebSocket.OPEN,
  ).length;
  play = true;
  for (const [socket, choice] of pending)
    socket.send(JSON.stringify({ type: "choice", ...choice }));
  let completed = 0;
  for (let i = 0; i < 150; i++) {
    completed = await db.battle.count({
      where: { id: { in: battles.map((b) => b.id) }, status: "FINISHED" },
    });
    if (completed === count) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  const result = {
    timestamp: new Date().toISOString(),
    battles: count,
    simultaneousConnections: simultaneous,
    authenticatedPlayers: ready,
    connectionMs: Math.round(connectedAt - started),
    totalMs: Math.round(performance.now() - started),
    completed,
    protocolErrors: errors,
    environment:
      "Local single worker; sequential socket establishment, simultaneous play; not a deployment guarantee",
  };
  for (const s of sockets) s.close();
  await writeFile(
    "docs/battle-load-results.json",
    JSON.stringify(result, null, 2) + "\n",
  );
  console.log(result);
}
main().finally(() => db.$disconnect());
