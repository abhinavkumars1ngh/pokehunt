import { createHmac, randomBytes } from "node:crypto";
import { z } from "zod";
export const tokenSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{43}$/, "This is not a valid PokéHunt code.");
// Codes rotate every ten minutes and are scoped to the assigned leader and gym.
export function gymEntryCode(gymId: string, leaderId: string, now = Date.now()) {
  const secret = process.env.QR_TOKEN_PEPPER;
  if (!secret) throw new Error("Missing gym code secret");
  const window = Math.floor(now / 600000);
  const digest = createHmac("sha256", secret).update(JSON.stringify(["gym-entry", gymId, leaderId, window])).digest();
  return String(digest.readUInt32BE(0) % 1000000).padStart(6, "0");
}
export function newToken() {
  return randomBytes(32).toString("base64url");
}
export function hashToken(token: string) {
  const pepper = process.env.QR_TOKEN_PEPPER;
  if (!pepper || pepper.length < 32)
    throw new Error("QR_TOKEN_PEPPER must contain at least 32 characters");
  return createHmac("sha256", pepper)
    .update(tokenSchema.parse(token))
    .digest("hex");
}
export function validIdentity(profile: Record<string, unknown>) {
  return (
    typeof profile.sub === "string" &&
    profile.sub.length > 0 &&
    profile.email_verified === true &&
    profile.hd === "vitstudent.ac.in" &&
    typeof profile.email === "string" &&
    profile.email.toLowerCase().split("@").length === 2 &&
    profile.email.toLowerCase().split("@")[1] === "vitstudent.ac.in"
  );
}
