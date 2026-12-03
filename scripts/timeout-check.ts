import { db } from "../src/lib/db";
import { casualSet } from "../src/lib/game";
import { SignJWT } from "jose";
import { WebSocket } from "ws";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
async function main() {
  if (!process.env.DATABASE_URL?.includes("pokehunt_codex_test"))
    throw new Error("Test database required");
  async function match(onePlayerChooses: boolean) {
    const run = randomUUID();
    const users = await Promise.all(
      ["a", "b"].map((x) =>
        db.user.create({
          data: {
            googleSub: `timeout-${run}-${x}`,
            email: `timeout-${run}-${x}@vitstudent.ac.in`,
            name: "Timeout fixture",
          },
        }),
      ),
    );
    const gym = await db.gym.create({
      data: {
        name: "Timeout gym",
        type: "Water",
        description: "Test",
        badgeName: "Test",
        team: [],
        roster: [],
      },
    });
    const c = await db.challenge.create({
      data: { trainerId: users[0].id, gymId: gym.id },
    });
    const b = await db.battle.create({
      data: {
        challengeId: c.id,
        gymId: gym.id,
        trainerId: users[0].id,
        leaderId: users[1].id,
        trainerTeam: [casualSet("pikachu")] as never,
        leaderTeam: [casualSet("squirtle")] as never,
      },
    });
    let socket: WebSocket | undefined;
    if (onePlayerChooses) {
      const token = await new SignJWT({ battleId: b.id, slot: "p1" })
        .setProtectedHeader({ alg: "HS256" })
        .setSubject(users[0].id)
        .setAudience("pokehunt-battle")
        .setIssuer("pokehunt")
        .setIssuedAt()
        .setExpirationTime("2m")
        .sign(new TextEncoder().encode(process.env.BATTLE_SERVICE_SECRET));
      socket = new WebSocket(process.env.BATTLE_SERVICE_URL!, {
        origin: process.env.APP_URL,
      });
      socket.on("open", () =>
        socket!.send(JSON.stringify({ type: "auth", token })),
      );
      let chosen = false;
      socket.on("message", (raw) => {
        const m = JSON.parse(raw.toString());
        const chunks =
          m.type === "replay"
            ? m.events.map((e: { data: string }) => e.data)
            : m.type === "event"
              ? [m.data]
              : [];
        for (const chunk of chunks)
          for (const line of chunk.split("\n"))
            if (line.startsWith("|request|") && !chosen) {
              const r = JSON.parse(line.slice(9));
              if (r.teamPreview) {
                chosen = true;
                socket!.send(
                  JSON.stringify({
                    type: "choice",
                    rqid: r.rqid,
                    choice: "team 1",
                  }),
                );
              }
            }
      });
    }
    let result = b;
    for (let i = 0; i < 60; i++) {
      result = await db.battle.findUniqueOrThrow({ where: { id: b.id } });
      if (result.status === "FINISHED") break;
      await new Promise((r) => setTimeout(r, 200));
    }
    socket?.close();
    assert.equal(result.status, "FINISHED");
    assert.equal(result.winnerId, onePlayerChooses ? users[0].id : null);
    assert.equal(
      await db.userBadge.count({ where: { gymId: gym.id } }),
      onePlayerChooses ? 1 : 0,
    );
    return onePlayerChooses
      ? "Waiting player wins when opponent times out"
      : "Both inactive players tie without rewards";
  }
  console.log(await match(true));
  console.log(await match(false));
}
main().finally(() => db.$disconnect());
