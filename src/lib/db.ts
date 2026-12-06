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

function stableHash(payload: unknown): string {
  const json = JSON.stringify(payload ?? null);
  return createHash("sha256").update(json).digest("hex");
}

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
  const now = new Date();

  const existing = await db.idempotencyRecord.findUnique({
    where: { userId_operation_key: { userId, operation, key: trimmedKey } },
  });
  if (existing && existing.expiresAt > now) {
    ensure(
      existing.requestHash === requestHash,
      "Idempotency-Key was already used with a different request payload.",
      409,
    );
    return { data: existing.response as T, replayed: true };
  }
  if (existing && existing.expiresAt <= now) {
    await db.idempotencyRecord
      .delete({ where: { id: existing.id } })
      .catch(() => {});
  }

  const data = await fn();
  try {
    await db.idempotencyRecord.create({
      data: {
        userId,
        operation,
        key: trimmedKey,
        requestHash,
        statusCode: 200,
        response: data as unknown as Prisma.InputJsonValue,
        expiresAt: new Date(Date.now() + ttlMs),
      },
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      const winner = await db.idempotencyRecord.findUnique({
        where: { userId_operation_key: { userId, operation, key: trimmedKey } },
      });
      if (winner) {
        ensure(
          winner.requestHash === requestHash,
          "Idempotency-Key was already used with a different request payload.",
          409,
        );
        return { data: winner.response as T, replayed: true };
      }
    }
    throw e;
  }
  return { data, replayed: false };
}

export async function getDbPoolHealth() {
  const rows = await db.$queryRaw<
    { total: number; active: number; idle: number; waiting: number }[]
  >`
    SELECT
      count(*)::int AS total,
      count(*) FILTER (WHERE state = 'active')::int AS active,
      count(*) FILTER (WHERE state = 'idle')::int AS idle,
      count(*) FILTER (WHERE wait_event_type IS NOT NULL AND state = 'active')::int AS waiting
    FROM pg_stat_activity
    WHERE datname = current_database()
  `;
  return rows[0] ?? { total: 0, active: 0, idle: 0, waiting: 0 };
}
