import { db } from "../src/lib/db";
import { encode } from "next-auth/jwt";
import { randomUUID } from "node:crypto";
import { newToken, hashToken } from "../src/lib/security";
import { writeFile } from "node:fs/promises";
const base = process.env.APP_URL!;
async function main() {
  if (
    !process.env.DATABASE_URL?.includes("pokehunt_codex_test") ||
    !base.startsWith("http://localhost:")
  )
    throw new Error("Load tests require isolated localhost test environment");
  const count = Number(process.env.LOAD_PARTICIPANTS || 300);
  const run = randomUUID();
  const users = await Promise.all(
    Array.from({ length: count }, (_, i) =>
      db.user.create({
        data: {
          googleSub: `load-${run}-${i}`,
          email: `load-${run}-${i}@vitstudent.ac.in`,
          name: `Load trainer ${i}`,
        },
      }),
    ),
  );
  const cookies = await Promise.all(
    users.map(
      async (u) =>
        `next-auth.session-token=${await encode({ token: { googleSub: u.googleSub }, secret: process.env.NEXTAUTH_SECRET!, maxAge: 3600 })}`,
    ),
  );
  await db.event.update({
    where: { id: "campus" },
    data: { phase: "HUNTING", paused: false },
  });
  const token = newToken();
  const encounter = await db.encounter.create({
    data: {
      speciesId: "pikachu",
      tokenHash: hashToken(token),
      location: "Load test only",
      createdBy: "load-script",
      maxClaims: count,
    },
  });
  async function wave(path: string, method = "GET") {
    const started = performance.now();
    const results = await Promise.all(
      cookies.map(async (cookie) => {
        const start = performance.now();
        try {
          const res = await fetch(base + path, {
            method,
            headers: {
              Cookie: cookie,
              Origin: base,
              "Content-Type": "application/json",
            },
            ...(method === "POST" ? { body: JSON.stringify({ token }) } : {}),
          });
          await res.text();
          return { status: res.status, ms: performance.now() - start };
        } catch {
          return { status: 0, ms: performance.now() - start };
        }
      }),
    );
    const times = results.map((r) => r.ms).sort((a, b) => a - b);
    return {
      requests: count,
      wallMs: Math.round(performance.now() - started),
      p50Ms: Math.round(times[Math.floor(count * 0.5)]),
      p95Ms: Math.round(times[Math.floor(count * 0.95)]),
      maxMs: Math.round(times.at(-1)!),
      statusCounts: results.reduce(
        (o, r) => ({ ...o, [r.status]: (o[r.status] || 0) + 1 }),
        {} as Record<number, number>,
      ),
    };
  }
  const profile = await wave("/api/me");
  const captures = await wave("/api/captures/claim", "POST");
  const actual = await db.capture.count({
    where: { encounterId: encounter.id },
  });
  const connections =
    await db.$queryRaw`SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname=current_database()`;
  const result = {
    timestamp: new Date().toISOString(),
    environment:
      "Local PostgreSQL + Next.js production build, single host; not a hosting capacity guarantee",
    participants: count,
    profile,
    captures,
    actualCaptures: actual,
    connections,
  };
  await writeFile(
    process.argv.includes("--major-gyms") ? "docs/major-gym-http-results.json" : "docs/load-results.json",
    JSON.stringify(result, null, 2) + "\n",
  );
  console.log(JSON.stringify(result, null, 2));
}
main().finally(() => db.$disconnect());
