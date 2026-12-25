import { randomUUID } from "node:crypto";
import db from "../db.server";

/** A lock older than this came from a request that died and may be taken over. */
const STALE_MS = 60_000;

/**
 * Run `work` while holding a short lock for `key`, so a Lenden webhook and a buyer's request
 * can't update the same order at once. Resolves to `{ ok: false }` when another request holds it.
 */
export async function withLock<T>(key: string, work: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false }> {
  const token = randomUUID();
  const now = new Date();
  try {
    await db.orderLock.create({ data: { key, token, lockedAt: now } });
  } catch {
    // Taken: take it over only if it is stale (one conditional update, so only one request wins).
    await db.orderLock.updateMany({
      where: { key, lockedAt: { lt: new Date(now.getTime() - STALE_MS) } },
      data: { token, lockedAt: now },
    });
  }
  const holder = await db.orderLock.findUnique({ where: { key } });
  if (holder?.token !== token) return { ok: false };
  try {
    return { ok: true, value: await work() };
  } finally {
    // Release only our own lock, never one a later request took over.
    await db.orderLock.deleteMany({ where: { key, token } });
  }
}

/** Like withLock, but waits up to `waitMs` for the lock (for requests a buyer is waiting on). */
export async function withLockWait<T>(key: string, work: () => Promise<T>, waitMs = 4_000) {
  const until = Date.now() + waitMs;
  for (;;) {
    const result = await withLock(key, work);
    if (result.ok || Date.now() >= until) return result;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}
