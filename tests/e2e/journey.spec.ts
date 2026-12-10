import { test, expect, BrowserContext } from "@playwright/test";
import { encode } from "next-auth/jwt";
import { randomUUID } from "node:crypto";
import { db } from "../../src/lib/db";
import { casualSet } from "../../src/lib/game";
import { WebSocket } from "ws";
const base = "http://localhost:3100";
async function account(
  context: BrowserContext,
  role: "TRAINER" | "ADMIN" | "GYM_LEADER",
) {
  const sub = `e2e-${randomUUID()}`;
  const user = await db.user.create({
    data: {
      googleSub: sub,
      email: `${sub}@vitstudent.ac.in`,
      name: `Test ${role}`,
      role,
    },
  });
  const cookie = await encode({
    token: { googleSub: sub },
    secret: process.env.NEXTAUTH_SECRET!,
    maxAge: 3600,
  });
  await context.addCookies([
    {
      name: "next-auth.session-token",
      value: cookie,
      domain: "localhost",
      path: "/",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  return user;
}
async function post(
  context: BrowserContext,
  path: string,
  data: unknown,
  method = "POST",
) {
  return context.request.fetch(`${base}/api/${path}`, {
    method,
    data,
    headers: { Origin: base, "Content-Type": "application/json" },
  });
}
test.afterAll(() => db.$disconnect());
test("complete admin → QR → capture → team → gym → real battle → badge journey", async ({
  browser,
}) => {
  const admin = await browser.newContext(),
    trainer = await browser.newContext(),
    leader = await browser.newContext();
  const a = await account(admin, "ADMIN"),
    t = await account(trainer, "TRAINER"),
    l = await account(leader, "GYM_LEADER");
  await post(
    admin,
    "admin/event",
    {
      phase: "HUNTING",
      paused: false,
      huntingOverlap: true,
      announcement: "Integration test",
      minTeam: 1,
      maxTeam: 6,
      reason: "Automated isolated event test",
    },
    "PATCH",
  );
  const ap = await admin.newPage();
  await ap.goto("/admin");
  await ap.getByLabel("Private location").fill("Test courtyard");
  await ap.getByLabel("Public hint").fill("Look near the old tree.");
  await ap.getByRole("button", { name: "Generate random station code" }).click();
  await expect(ap.getByText("Encounter code 1")).toBeVisible();
  await ap.getByText("Encounter code 1").click();
  const link = await ap.locator(".secret").innerText();
  const token = link.split("/").pop()!;
  const downloadPromise = ap.waitForEvent("download");
  await ap.getByRole("button", { name: "Download PDF" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toContain(".pdf");
  expect(await download.failure()).toBeNull();
  const tp = await trainer.newPage();
  await tp.goto("/scan");
  await tp
    .getByLabel("Or paste the QR text / encounter link")
    .fill(`POKEHUNT:${token}`);
  await tp.getByRole("button", { name: "Find encounter" }).click();
  await expect(tp.getByRole("button", { name: "Catch Pokémon" })).toBeVisible();
  expect(await db.capture.count({ where: { userId: t.id } })).toBe(0);
  await tp.getByRole("button", { name: "Catch Pokémon" }).click();
  await expect(
    tp.getByRole("heading", { name: /, caught!$/ }),
  ).toBeVisible();
  await tp.reload();
  await tp.getByRole("button", { name: "Catch Pokémon" }).click();
  await expect(tp.getByText(/already in your collection/)).toBeVisible();
  expect(await db.capture.count({ where: { userId: t.id } })).toBe(1);
  await tp.goto("/team");
  const capture = await db.capture.findFirstOrThrow({where:{userId:t.id},include:{species:true}});
  await tp.locator(".capture-card").filter({hasText:capture.species.name}).getByRole("button",{name:"Add to team"}).click();
  await tp.getByRole("button", { name: "Save team", exact: true }).click();
  await expect(tp.getByText("Team saved and validated")).toBeVisible();
  const gym=await db.gym.findUniqueOrThrow({where:{officialCode:"WATER"}});
  const assign=await post(admin,"admin/official-gyms/"+gym.id+"/leaders",{leaderId:l.id,available:true,leader1Available:true});
  expect(assign.status()).toBe(200);
  const lp=await leader.newPage();
  await lp.goto("/leader");
  const code=await lp.getByRole("heading",{name:/^\d{6}$/}).innerText();
  await tp.goto("/gyms");
  const card=tp.locator(".gym-card").filter({has:tp.getByRole("heading",{name:gym.name,exact:true})});
  await card.getByLabel("Gym representative’s code").fill(code);
  await card.getByRole("button",{name:"Challenge gym"}).click();
  await expect(tp.getByText(/Challenge queued/)).toBeVisible();
  await lp.getByRole("button",{name:/^Accept \(/}).first().click();
  const battleLink=lp.getByRole("link",{name:/Enter Battle/i}).first();
  await expect(battleLink).toBeVisible();
  const href=(await battleLink.getAttribute("href"))!;
  const battleId=href.split("/").pop()!;
  await Promise.all([tp.goto(href),lp.goto(href)]);
  await lp.getByRole("button",{name:/HARD/}).click();
  await Promise.all([lp,tp].map(page=>page.getByRole("button",{name:"Confirm team and ready"}).click()));
  lp.once("dialog",dialog=>dialog.accept());
  await lp.getByRole("button",{name:"Forfeit battle"}).click();
  await expect.poll(async()=>(await db.battle.findUniqueOrThrow({where:{id:battleId}})).status).toBe("FINISHED");
  const battle = await db.battle.findUniqueOrThrow({ where: { id: battleId } });
  expect(battle.winnerId).toBe(t.id);
  expect(
    await db.userBadge.count({ where: { userId: t.id, gymId: gym.id } }),
  ).toBe(1);
  await tp.goto("/badges");
  await expect(tp.getByText(gym.name+" · Earned",{exact:true})).toBeVisible();
  await tp.goto("/leaderboard");
  expect(await db.points.count({where:{userId:t.id}})).toBeGreaterThan(0);
  await tp.reload();
  expect(
    (await (await trainer.request.get(`${base}/api/collection`)).json()).length,
  ).toBe(1);
  await Promise.all([admin.close(), trainer.close(), leader.close()]);
});
test("authorization, origin checks, ownership and hidden data", async ({
  browser,
}) => {
  const trainer = await browser.newContext();
  const t = await account(trainer, "TRAINER");
  expect(
    (await trainer.request.get(`${base}/api/admin/overview`)).status(),
  ).toBe(403);
  expect(
    (
      await post(trainer, "me", { name: "Changed", role: "ADMIN" }, "PATCH")
    ).status(),
  ).toBe(400);
  expect(
    (
      await trainer.request.patch(`${base}/api/me`, { data: { name: "CSRF" } })
    ).status(),
  ).toBe(403);
  expect(
    (
      await post(trainer, "teams", {
        name: "Injected",
        captureIds: ["not-owned"],
      })
    ).status(),
  ).toBe(403);
  const queue = await db.battle.findFirst();
  if (queue)
    expect((await post(trainer, `battles/${queue.id}/join`, {})).status()).toBe(
      404,
    );
  expect(
    (
      await post(trainer, "internal/battle-result", { winnerId: t.id })
    ).status(),
  ).toBe(404);
  const encounters = await trainer.request.get(`${base}/api/encounters`);
  expect(encounters.status()).not.toBe(200);
  await trainer.close();
});
test("deep link stays pending at login, mobile layout, scanner rejects foreign codes", async ({
  browser,
}) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  await page.goto(`/catch/${"a".repeat(43)}`);
  await expect(
    page.getByRole("heading", { name: /Adventure starts/ }),
  ).toBeVisible();
  expect(decodeURIComponent(page.url())).toContain("/catch/");
  await page.goto("/");
  await page.screenshot({ path: "../../work/mobile.png", fullPage: true });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await account(context, "TRAINER");
  await page.goto("/scan");
  await page
    .getByLabel("Or paste the QR text / encounter link")
    .fill(`https://attacker.test/catch/${"a".repeat(43)}`);
  await page.getByRole("button", { name: "Find encounter" }).click();
  await expect(page.locator("p[role=alert]")).toContainText("not a PokéHunt");
  expect(page.url()).toContain("/scan");
  await context.close();
});
test("WebSocket rejects forged credentials and injected commands; reconnect restores private state", async ({
  browser,
}) => {
  const trainer = await browser.newContext(),
    leader = await browser.newContext(),
    outsider = await browser.newContext();
  const t = await account(trainer, "TRAINER"),
    l = await account(leader, "GYM_LEADER");
  await account(outsider, "TRAINER");
  const gym = await db.gym.create({
    data: {
      name: "Reconnect gym",
      type: "Water",
      description: "Test",
      badgeName: "Reconnect badge",
      leaderId: l.id,
      roster: ["squirtle"],
      team: [casualSet("squirtle")] as never,
    },
  });
  const c = await db.challenge.create({
    data: { trainerId: t.id, gymId: gym.id, status: "ACCEPTED" },
  });
  const battle = await db.battle.create({
    data: {
      challengeId: c.id,
      gymId: gym.id,
      trainerId: t.id,
      leaderId: l.id,
      trainerTeam: [casualSet("pikachu")] as never,
      leaderTeam: [casualSet("squirtle")] as never,
    },
  });
  expect((await post(outsider, `battles/${battle.id}/join`, {})).status()).toBe(
    404,
  );
  async function connect(token: string) {
    const socket = new WebSocket("ws://localhost:3101", { origin: base });
    await new Promise<void>((resolve) => socket.once("open", () => resolve()));
    const messages: Record<string, unknown>[] = [];
    socket.on("message", (data) => messages.push(JSON.parse(data.toString())));
    socket.send(JSON.stringify({ type: "auth", token }));
    return { socket, messages };
  }
  const bad = await connect("forged");
  await expect
    .poll(() => bad.messages.some((m) => m.type === "error"))
    .toBe(true);
  bad.socket.close();
  const auth = await (
    await post(trainer, `battles/${battle.id}/join`, {})
  ).json();
  const first = await connect(auth.token);
  await expect
    .poll(() => first.messages.some((m) => m.type === "replay"))
    .toBe(true);
  const received = () =>
    first.messages.flatMap((m) =>
      m.type === "replay"
        ? (m.events as { id: number; data: string }[])
        : m.type === "event"
          ? [m as unknown as { id: number; data: string }]
          : [],
    );
  await expect
    .poll(() => received().some((e) => e.data.includes("|request|")))
    .toBe(true);
  const replay = { events: received() };
  const requestLine = replay.events
    .flatMap((e) => e.data.split("\n"))
    .find((x) => x.startsWith("|request|"));
  expect(requestLine).toBeTruthy();
  const request = JSON.parse(requestLine!.slice(9));
  expect(request.side.id).toBe("p1");
  expect(JSON.stringify(replay.events)).not.toContain(
    '"baseAbility":"torrent"',
  );
  first.socket.send(
    JSON.stringify({
      type: "choice",
      rqid: request.rqid,
      choice: "team 1\n>forcewin p1",
    }),
  );
  await expect
    .poll(() =>
      first.messages.some(
        (m) => m.type === "error" && m.message === "Invalid action",
      ),
    )
    .toBe(true);
  first.socket.close();
  const next = await connect(auth.token);
  await expect
    .poll(() => next.messages.some((m) => m.type === "replay"))
    .toBe(true);
  const restored = next.messages.find((m) => m.type === "replay") as {
    events: { id: number; data: string }[];
  };
  expect(restored.events.map((e) => e.id)).toEqual(
    replay.events.map((e) => e.id),
  );
  next.socket.send(JSON.stringify({ type: "forfeit" }));
  await expect
    .poll(
      async () =>
        (await db.battle.findUniqueOrThrow({ where: { id: battle.id } }))
          .status,
    )
    .toBe("FINISHED");
  expect(
    (await db.battle.findUniqueOrThrow({ where: { id: battle.id } })).winnerId,
  ).toBe(l.id);
  expect(
    await db.userBadge.count({ where: { userId: t.id, gymId: gym.id } }),
  ).toBe(0);
  next.socket.close();
  await Promise.all([trainer.close(), leader.close(), outsider.close()]);
});
