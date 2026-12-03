import { db } from "../src/lib/db";
async function main() {
  const email = process.argv[2]?.toLowerCase();
  if (!email?.endsWith("@vitstudent.ac.in") || email.split("@").length !== 2)
    throw new Error(
      "Pass an exact university email of an existing verified account.",
    );
  const user = await db.user.findUniqueOrThrow({ where: { email } });
  await db.$transaction([
    db.user.update({ where: { id: user.id }, data: { role: "ADMIN" } }),
    db.audit.create({
      data: {
        actorId: "server-bootstrap",
        action: "admin.bootstrap",
        targetId: user.id,
        reason: "Explicit server operator bootstrap",
      },
    }),
  ]);
  console.log("Administrator assigned.");
}
main().finally(() => db.$disconnect());
