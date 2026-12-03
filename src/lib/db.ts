import { PrismaClient, Prisma } from "@prisma/client";
const globalDb = globalThis as unknown as { db?: PrismaClient };
export const db = globalDb.db ?? new PrismaClient();
if (process.env.NODE_ENV !== "production") globalDb.db = db;
export async function transaction<T>(
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await db.$transaction(fn, {
        isolationLevel: "Serializable",
        maxWait: 10000,
        timeout: 15000,
      });
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === "P2034" &&
        i < 6
      ) {
        await new Promise((r) =>
          setTimeout(r, 20 * (i + 1) + Math.random() * 40),
        );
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
  ) {
    super(message);
  }
}
export function ensure(
  condition: unknown,
  message: string,
  status = 400,
): asserts condition {
  if (!condition) throw new AppError(status, message);
}
export function log(action: string, details: Record<string, unknown> = {}) {
  console.log(
    JSON.stringify({ time: new Date().toISOString(), action, ...details }),
  );
}
