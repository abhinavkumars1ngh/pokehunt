import { db } from "../src/lib/db";
import { encode } from "next-auth/jwt";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
async function main() {
  if (!process.env.DATABASE_URL?.includes("pokehunt_codex_test"))
    throw new Error("Test database required");
  const base = "http://localhost:3400";
  const id = randomUUID();
  const user = await db.user.create({
    data: {
      googleSub: `proxy-${id}`,
      email: `proxy-${id}@vitstudent.ac.in`,
      name: "Proxy fixture",
    },
  });
  const token = await encode({
    token: { googleSub: user.googleSub },
    secret: process.env.NEXTAUTH_SECRET!,
    maxAge: 300,
  });
  const cookie = `next-auth.session-token=${token}`;
  assert.equal((await fetch(base + "/api/health")).status, 200);
  const csrf = await fetch(base + "/api/auth/csrf");
  assert.equal(csrf.status, 200);
  assert.ok(csrf.headers.getSetCookie().some((c) => c.includes("csrf-token")));
  const me = await fetch(base + "/api/me", { headers: { cookie } });
  assert.equal(me.status, 200);
  assert.equal((await me.json()).user.id, user.id);
  const protectedPage = await fetch(base + "/team", {
    headers: { cookie },
    redirect: "manual",
  });
  assert.equal(protectedPage.status, 200);
  const denied = await fetch(base + "/admin", { headers: { cookie } });
  assert.ok((await denied.text()).includes("Access restricted"));
  const update = await fetch(base + "/api/me", {
    method: "PATCH",
    headers: { cookie, Origin: base, "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Proxy verified" }),
  });
  assert.equal(update.status, 200);
  const csrfRejected = await fetch(base + "/api/me", {
    method: "PATCH",
    headers: {
      cookie,
      Origin: "https://attacker.invalid",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ name: "CSRF" }),
  });
  assert.equal(csrfRejected.status, 403);
  const unauth = await fetch(base + "/catch/" + "a".repeat(43), {
    redirect: "manual",
  });
  assert.equal(unauth.status, 307);
  assert.ok(unauth.headers.get("location")?.includes("callbackUrl="));
  await db.user.delete({ where: { id: user.id } });
  console.log(
    "8 hybrid proxy checks passed: API, cookie forwarding, CSRF cookies, protected pages, roles, writes, origin rejection and pending QR redirects. Frontend had no usable database/session secret.",
  );
}
main().finally(() => db.$disconnect());
