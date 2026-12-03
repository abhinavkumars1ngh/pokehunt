import { z } from "zod";
const config = z
  .object({
    DATABASE_URL: z.string().startsWith("postgresql://"),
    APP_URL: z.url(),
    NEXTAUTH_URL: z.url(),
    NEXTAUTH_SECRET: z.string().min(32),
    QR_TOKEN_PEPPER: z.string().min(32),
    BATTLE_SERVICE_SECRET: z.string().min(32),
    BATTLE_SERVICE_URL: z.string().regex(/^wss?:\/\//),
    GOOGLE_CLIENT_ID: z.string().min(1),
    GOOGLE_CLIENT_SECRET: z.string().min(1),
  })
  .safeParse(process.env);
if (!config.success) {
  console.error(
    "Missing or invalid environment keys:",
    config.error.issues.map((i) => i.path.join(".")).join(", "),
  );
  process.exitCode = 1;
} else {
  if (config.data.APP_URL !== config.data.NEXTAUTH_URL)
    throw new Error("APP_URL and NEXTAUTH_URL must match");
  if (
    process.env.NODE_ENV === "production" &&
    (!config.data.APP_URL.startsWith("https://") ||
      !config.data.BATTLE_SERVICE_URL.startsWith("wss://"))
  )
    throw new Error("Production requires HTTPS and WSS");
  console.log("Environment configuration is valid.");
}
