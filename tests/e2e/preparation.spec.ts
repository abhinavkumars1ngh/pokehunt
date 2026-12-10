import { test, expect, type Browser } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { encode } from "next-auth/jwt";
import type { Role } from "@prisma/client";
import { db } from "../../src/lib/db";
import { seedCanonicalPresets } from "../../src/lib/official-gyms";

async function session(browser: Browser, role: Role) {
  const key = randomUUID();
  const user = await db.user.create({
    data: {
      name: role,
      email: key + "@vitstudent.ac.in",
      googleSub: key,
      role,
    },
  });
  const context = await browser.newContext();
  const value = await encode({
    token: { googleSub: key },
    secret: process.env.NEXTAUTH_SECRET!,
  });
  await context.addCookies([
    { name: "next-auth.session-token", value, domain: "localhost", path: "/" },
  ]);
  return { user, context, page: await context.newPage() };
}
const out = "docs/preparation-screenshots";
test.beforeAll(async () => {
  if (!process.env.DATABASE_URL?.includes("pokehunt_codex_test"))
    throw Error("Isolated test database required");
  await mkdir(out, { recursive: true });
  await seedCanonicalPresets();
  await db.event.update({
    where: { id: "campus" },
    data: { phase: "HUNTING", paused: false, minTeam: 1 },
  });
});
for (const role of [
  "GYM_LEADER",
  "SUB_LEADER",
  "TEAM_ROCKET_MEMBER",
] as const) {
  test(
    role + " prepares privately with trainer and enters a real battle",
    async ({ browser }) => {
      const trainer = await session(browser, "TRAINER"),
        leader = await session(browser, role);
      const gym =
        role === "TEAM_ROCKET_MEMBER"
          ? await db.gym.create({
              data: {
                category: "TEAM_ROCKET",
                name: "Rocket preparation test",
                type: "Dark",
                description: "Test",
                badgeName: "Rocket",
                team: [],
                roster: ["sableye"],
              },
            })
          : await db.gym.update({
              where: { officialCode: "GROUND" },
              data:
                role === "GYM_LEADER"
                  ? { leaderId: leader.user.id }
                  : { coLeaderId: leader.user.id },
            });
      if (role === "TEAM_ROCKET_MEMBER") {
        await db.teamRocketMembership.create({
          data: { gymId: gym.id, userId: leader.user.id, assignedBy: "test" },
        });
        await db.gymPokemonAllocation.create({
          data: { gymId: gym.id, speciesId: "sableye", allocatedBy: "test" },
        });
      }
      const capture = await db.capture.create({
        data: { userId: trainer.user.id, speciesId: "pikachu" },
      });
      const challenge = await db.challenge.create({
        data: { gymId: gym.id, trainerId: trainer.user.id, status: "ACCEPTED" },
      });
      const battle = await db.battle.create({
        data: {
          gymId: gym.id,
          trainerId: trainer.user.id,
          leaderId: leader.user.id,
          challengeId: challenge.id,
          status: "PREPARING",
          trainerTeam: [],
          leaderTeam: [],
          difficulty: "EASY",
        },
      });
      const path = "/battle/" + battle.id;
      await Promise.all([trainer.page.goto(path), leader.page.goto(path)]);
      await trainer.page.getByRole("button", { name: /Pikachu/ }).click();
      await expect(trainer.page.getByText("Lead · Pikachu")).toBeVisible();
      await trainer.page.reload();
      await expect(trainer.page.getByText("Lead · Pikachu")).toBeVisible();
      await expect(
        trainer.page.getByRole("button", { name: /HARD/ }),
      ).toHaveCount(0);
      const spoof = await leader.context.request.post(
        "http://localhost:3100/api/battles/" + battle.id + "/prepare",
        {
          headers: { Origin: "http://localhost:3100" },
          data: { ids: [capture.id], difficulty: "HARD", confirm: true },
        },
      );
      expect(spoof.status()).toBe(403);
      await leader.page
        .getByRole("button", {
          name: role === "TEAM_ROCKET_MEMBER" ? /Sableye/ : /HARD/,
        })
        .click();
      await expect(leader.page.getByText(/^Lead ·/)).toBeVisible();
      if(role==="SUB_LEADER")await leader.page.setViewportSize({width:390,height:844});
      await expect.poll(()=>leader.page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
      await leader.page.screenshot({ path: out + "/" + role + ".png",fullPage:true });
      await trainer.page.screenshot({ path: out + "/trainer.png" });
      await Promise.all(
        [trainer.page, leader.page].map((p) =>
          p.getByRole("button", { name: "Confirm team and ready" }).click(),
        ),
      );
      await expect
        .poll(
          async () =>
            (await db.battle.findUniqueOrThrow({ where: { id: battle.id } }))
              .status,
        )
        .toBe("ACTIVE");
      await expect(
        trainer.page.getByRole("button", { name: "Forfeit battle" }),
      ).toBeVisible({ timeout: 15000 });
      trainer.page.once("dialog",dialog=>dialog.accept());
      await trainer.page.getByRole("button",{name:"Forfeit battle"}).click();
      await expect.poll(async()=>(await db.battle.findUniqueOrThrow({where:{id:battle.id}})).status).toBe("FINISHED");
      await trainer.context.close();
      await leader.context.close();
    },
  );
}
test("administrator can open leadership and Rocket controls", async ({
  browser,
}) => {
  const admin = await session(browser, "ADMIN");
  await admin.page.goto("/admin");
  for (const name of ["Official Gyms", "Team Rocket"]) {
    await admin.page.getByRole("button", { name, exact: true }).click();
    await expect(
      admin.page
        .getByText(
          name === "Official Gyms" ? "Ground Gym" : "Rocket preparation test",
          { exact: true },
        )
        .first(),
    ).toBeVisible();
    await admin.page.screenshot({
      path: out + "/" + name.replace(" ", "-") + ".png",
    });
  }
  await admin.context.close();
});
