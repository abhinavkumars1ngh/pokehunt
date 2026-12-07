import type { NextAuthOptions } from "next-auth";
import GoogleProvider from "next-auth/providers/google";
import { getToken } from "next-auth/jwt";
import type { NextRequest } from "next/server";
import { db, ensure, log } from "./db";
import { validIdentity } from "./security";
export const authOptions: NextAuthOptions = {
  secret: process.env.NEXTAUTH_SECRET,
  session: { strategy: "jwt", maxAge: 60 * 60 * 12 },
  providers: [
    GoogleProvider({
      clientId: process.env.GOOGLE_CLIENT_ID ?? "",
      clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? "",
      authorization: {
        params: { scope: "openid email profile", hd: "vitstudent.ac.in" },
      },
      checks: ["pkce", "state", "nonce"],
    }),
  ],
  pages: { signIn: "/login", error: "/login" },
  callbacks: {
    async signIn({ profile }) {
      if (
        !profile ||
        !validIdentity(profile as unknown as Record<string, unknown>)
      ) {
        log("auth.rejected");
        return false;
      }
      const p = profile as unknown as {
        sub: string;
        email: string;
        name: string;
        picture?: string;
      };
      const user = await db.user.upsert({
        where: { googleSub: p.sub },
        create: {
          googleSub: p.sub,
          email: p.email.toLowerCase(),
          name: p.name || "Trainer",
          image: p.picture,
        },
        update: { email: p.email.toLowerCase(), lastLogin: new Date() },
      });
      return !user.disabled;
    },
    async jwt({ token, account }) {
      if (account) token.googleSub = account.providerAccountId;
      return token;
    },
    async redirect({ url, baseUrl }) {
      if (url.startsWith("/") && !url.startsWith("//")) return baseUrl + url;
      try {
        if (new URL(url).origin === baseUrl) return url;
      } catch {}
      return baseUrl;
    },
  },
};
type CachedUser = {
  user: NonNullable<Awaited<ReturnType<typeof db.user.findUnique>>>;
  expiresAt: number;
};
const userCache = new Map<string, CachedUser>();
const USER_CACHE_TTL_MS = 3000;
const USER_CACHE_MAX = 1500;

export function invalidateUserCache(googleSub?: string) {
  if (!googleSub) {
    userCache.clear();
    return;
  }
  userCache.delete(googleSub);
}

export async function currentUser(req: NextRequest, bypassCache = false) {
  const token = await getToken({ req, secret: process.env.NEXTAUTH_SECRET });
  ensure(
    typeof token?.googleSub === "string",
    "Sign in with your university account.",
    401,
  );
  const sub = token.googleSub;
  const now = Date.now();
  if (!bypassCache) {
    const cached = userCache.get(sub);
    if (cached && cached.expiresAt > now) {
      ensure(!cached.user.disabled, "Account unavailable.", 403);
      return cached.user;
    }
  }
  const user = await db.user.findUnique({
    where: { googleSub: sub },
  });
  ensure(user && !user.disabled, "Account unavailable.", 403);
  if (userCache.size >= USER_CACHE_MAX) {
    const oldest = userCache.keys().next().value;
    if (oldest !== undefined) userCache.delete(oldest);
  }
  userCache.set(sub, { user, expiresAt: now + USER_CACHE_TTL_MS });
  return user;
}
export function requireRole(user: { role: string }, ...roles: string[]) {
  ensure(
    roles.includes(user.role),
    "You do not have permission for this action.",
    403,
  );
}
export function sameOrigin(req: NextRequest) {
  const expected = new URL(process.env.APP_URL || "http://localhost:3000")
    .origin;
  ensure(
    req.headers.get("origin") === expected,
    "Invalid request origin.",
    403,
  );
  ensure(
    req.headers.get("content-type")?.includes("application/json"),
    "JSON request required.",
    415,
  );
}
const memoryBuckets = new Map<string, { count: number; resetAt: number }>();

/**
 * Fast per-instance sliding-window limiter for high-frequency read routes,
 * avoiding a PostgreSQL write transaction on every GET request.
 */
export function memoryRateLimit(key: string, max = 180, windowMs = 60000) {
  const now = Date.now();
  if (memoryBuckets.size > 5000) {
    for (const [k, v] of memoryBuckets) {
      if (v.resetAt <= now) memoryBuckets.delete(k);
    }
  }
  let bucket = memoryBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + windowMs };
    memoryBuckets.set(key, bucket);
  }
  bucket.count += 1;
  const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
  ensure(
    bucket.count <= max,
    "Too many requests. Try again shortly.",
    429,
    { "Retry-After": String(retryAfter) },
  );
}

export async function rateLimit(key: string, max = 60) {
  const now = new Date();
  const minute = Math.floor(now.getTime() / 60000);
  const bucket = await db.rateBucket.upsert({
    where: { key: `${key}:${minute}` },
    create: {
      key: `${key}:${minute}`,
      expiresAt: new Date(now.getTime() + 120000),
    },
    update: { count: { increment: 1 } },
  });
  const retryAfter = Math.max(1, 60 - Math.floor((now.getTime() % 60000) / 1000));
  ensure(
    bucket.count <= max,
    "Too many requests. Try again in a minute.",
    429,
    { "Retry-After": String(retryAfter) },
  );
}
