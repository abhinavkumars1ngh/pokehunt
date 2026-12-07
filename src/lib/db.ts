import { createHash } from "node:crypto";
import { PrismaClient, Prisma } from "@prisma/client";

function buildBoundedDatabaseUrl(): string | undefined {
  const raw = process.env.DATABASE_URL;
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    if (!url.searchParams.has("connection_limit")) {
      const limit = Number(process.env.DB_POOL_LIMIT || 20);
      if (Number.isInteger(limit) && limit >= 2 && limit <= 100) {
        url.searchParams.set("connection_limit", String(limit));
      }
    }
    if (!url.searchParams.has("pool_timeout")) {
      const timeout = Number(process.env.DB_POOL_TIMEOUT_S || 10);
      if (Number.isInteger(timeout) && timeout >= 1 && timeout <= 60) {
        url.searchParams.set("pool_timeout", String(timeout));
      }
    }
    if (!url.searchParams.has("connect_timeout")) {
      url.searchParams.set("connect_timeout", "10");
    }
    if (!url.searchParams.has("application_name")) {
      const appName =
        process.env.PG_APP_NAME ||
        (process.env.BATTLE_PORT && process.argv.some((a) => a.includes("battle"))
          ? "pokehunt-battle"
          : "pokehunt-api");
      url.searchParams.set("application_name", appName);
    }
    return url.toString();
  } catch {
    return raw;
  }
}

const globalDb = globalThis as unknown as { db?: PrismaClient };
const boundedUrl = buildBoundedDatabaseUrl();
export const db =
  globalDb.db ??
  new PrismaClient(
    boundedUrl ? { datasources: { db: { url: boundedUrl } } } : undefined,
  );
if (process.env.NODE_ENV !== "production") globalDb.db = db;

function isRetryableTxError(e: unknown): boolean {
  if (!(e instanceof Prisma.PrismaClientKnownRequestError)) return false;
  if (e.code === "P2034") return true;
  // PostgreSQL serialization_failure (40001) or deadlock_detected (40P01) via raw queries
  if (
    e.code === "P2010" &&
    (e.message.includes("40001") || e.message.includes("40P01"))
  ) {
    return true;
  }
  return false;
}

export async function transaction<T>(
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
  options: {
    isolationLevel?: Prisma.TransactionIsolationLevel;
    maxRetries?: number;
  } = {},
): Promise<T> {
  const maxRetries = options.maxRetries ?? 6;
  const isolationLevel = options.isolationLevel ?? "Serializable";
  for (let i = 0; ; i++) {
    try {
      return await db.$transaction(fn, {
        isolationLevel,
        maxWait: 10000,
        timeout: 15000,
      });
    } catch (e) {
      if (isRetryableTxError(e) && i < maxRetries) {
        const base = Math.min(400, 25 * Math.pow(2, i));
        await new Promise((r) => setTimeout(r, base + Math.random() * base));
        continue;
      }
      throw e;
    }
  }
}

export class AppError extends Error {
  constructor(
    public status: number,
    message: string,
    public headers?: Record<string, string>,
  ) {
    super(message);
  }
}

export function ensure(
  condition: unknown,
  message: string,
  status = 400,
  headers?: Record<string, string>,
): asserts condition {
  if (!condition) throw new AppError(status, message, headers);
}

export function log(action: string, details: Record<string, unknown> = {}) {
  process.stdout.write(
    JSON.stringify({ time: new Date().toISOString(), action, ...details }) + "\n",
  );
}

function canonicalize(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(canonicalize);
  const obj = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(obj).sort()) {
    if (obj[key] !== undefined) sorted[key] = canonicalize(obj[key]);
  }
  return sorted;
}

function stableHash(payload: unknown): string {
  const json = JSON.stringify(canonicalize(payload ?? null));
  return createHash("sha256").update(json).digest("hex");
}

const IDEMPOTENCY_IN_PROGRESS = 102;
const IDEMPOTENCY_LOCK_TTL_MS = 30_000;

export async function withIdempotency<T>(
  userId: string,
  operation: string,
  key: string | null | undefined,
  payload: unknown,
  fn: () => Promise<T>,
  ttlMs = 24 * 60 * 60 * 1000,
): Promise<{ data: T; replayed: boolean }> {
  const trimmedKey = key?.trim();
  if (!trimmedKey) {
    return { data: await fn(), replayed: false };
  }
  ensure(
    trimmedKey.length >= 8 && trimmedKey.length <= 128,
    "Idempotency-Key must be 8–128 characters.",
    400,
  );
  const requestHash = stableHash(payload);
  const uniqueWhere = {
    userId_operation_key: { userId, operation, key: trimmedKey },
  };

  for (let attempt = 0; attempt < 3; attempt++) {
    const now = new Date();
    let reservationId: string | null = null;
    try {
      const created = await db.idempotencyRecord.create({
        data: {
          userId,
          operation,
          key: trimmedKey,
          requestHash,
          statusCode: IDEMPOTENCY_IN_PROGRESS,
          response: {} as Prisma.InputJsonValue,
          expiresAt: new Date(Date.now() + IDEMPOTENCY_LOCK_TTL_MS),
        },
        select: { id: true },
      });
      reservationId = created.id;
    } catch (e) {
      if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")) {
        throw e;
      }
      // Record already exists (completed, in-flight, or expired)
      const existing = await db.idempotencyRecord.findUnique({ where: uniqueWhere });
      if (!existing) continue;
      if (existing.expiresAt <= now) {
        await db.idempotencyRecord
          .deleteMany({ where: { id: existing.id, expiresAt: { lte: now } } })
          .catch(() => {});
        continue;
      }
      ensure(
        existing.requestHash === requestHash,
        "Idempotency-Key was already used with a different request payload.",
        409,
      );
      if (existing.statusCode !== IDEMPOTENCY_IN_PROGRESS) {
        return { data: existing.response as T, replayed: true };
      }

      // Another identical concurrent request is currently executing: wait with bounded jittered backoff
      const deadline = Date.now() + 5_000;
      let delayMs = 50;
      let polls = 0;
      while (Date.now() < deadline && polls < 15) {
        polls++;
        const jitter = Math.floor(Math.random() * 25);
        await new Promise((r) => setTimeout(r, delayMs + jitter));
        delayMs = Math.min(500, Math.round(delayMs * 1.6));
        const current = await db.idempotencyRecord.findUnique({ where: uniqueWhere });
        if (!current) break; // Winner failed and released lock -> retry claiming
        ensure(
          current.requestHash === requestHash,
          "Idempotency-Key was already used with a different request payload.",
          409,
        );
        if (current.statusCode !== IDEMPOTENCY_IN_PROGRESS) {
          return { data: current.response as T, replayed: true };
        }
      }
      const afterWait = await db.idempotencyRecord.findUnique({ where: uniqueWhere });
      if (!afterWait) continue;
      if (afterWait.statusCode !== IDEMPOTENCY_IN_PROGRESS) {
        return { data: afterWait.response as T, replayed: true };
      }
      throw new AppError(
        409,
        "An identical request with this Idempotency-Key is still in progress. Please retry shortly.",
      );
    }

    // We hold the exclusive atomic reservation for (userId, operation, key)
    try {
      const data = await fn();
      await db.idempotencyRecord.update({
        where: { id: reservationId },
        data: {
          statusCode: 200,
          response: data as unknown as Prisma.InputJsonValue,
          expiresAt: new Date(Date.now() + ttlMs),
        },
      });
      return { data, replayed: false };
    } catch (err) {
      await db.idempotencyRecord
        .deleteMany({ where: { id: reservationId, statusCode: IDEMPOTENCY_IN_PROGRESS } })
        .catch(() => {});
      throw err;
    }
  }
  throw new AppError(409, "Could not acquire idempotency lock. Please retry.");
}

export async function getDbPoolHealth() {
  const [activityRows, settingRows, byAppRows] = await Promise.all([
    db.$queryRaw<
      {
        total: number;
        instanceTotal: number;
        active: number;
        idle: number;
        waiting: number;
      }[]
    >`
      SELECT
        count(*) FILTER (WHERE datname = current_database())::int AS total,
        count(*)::int AS "instanceTotal",
        count(*) FILTER (WHERE datname = current_database() AND state = 'active')::int AS active,
        count(*) FILTER (WHERE datname = current_database() AND state = 'idle')::int AS idle,
        count(*) FILTER (WHERE datname = current_database() AND wait_event_type IS NOT NULL AND state = 'active')::int AS waiting
      FROM pg_stat_activity
      WHERE backend_type = 'client backend'
    `,
    db.$queryRaw<{ maxConnections: number }[]>`
      SELECT current_setting('max_connections')::int AS "maxConnections"
    `,
    db.$queryRaw<{ app: string; db: string; state: string; count: number }[]>`
      SELECT
        COALESCE(NULLIF(application_name, ''), 'unnamed') AS app,
        COALESCE(datname, 'system') AS db,
        COALESCE(state, 'unknown') AS state,
        count(*)::int AS count
      FROM pg_stat_activity
      WHERE backend_type = 'client backend'
      GROUP BY 1, 2, 3
      ORDER BY 4 DESC
      LIMIT 15
    `,
  ]);
  const a = activityRows[0] ?? {
    total: 0,
    instanceTotal: 0,
    active: 0,
    idle: 0,
    waiting: 0,
  };
  const maxConnections = settingRows[0]?.maxConnections ?? 100;
  return {
    ...a,
    maxConnections,
    utilizationPct:
      maxConnections > 0
        ? Math.round((a.instanceTotal / maxConnections) * 1000) / 10
        : 0,
    byApp: byAppRows,
  };
}
