import Redlock, {
  ExecutionError,
  ResourceLockedError,
  type Lock,
} from "redlock";
import { redis } from "../config/redis.config.js";
import { env } from "../config/env.config.js";
import { AppError } from "../common/app-error.js";

/** Lock resource: concert:{concertId} */
export function concertLockKey(concertId: string): string {
  return `concert:${concertId}`;
}

export const redlock = new Redlock([redis], {
  driftFactor: 0.01,
  retryCount: env.lockRetryCount,
  retryDelay: 200,
  retryJitter: 200,
  automaticExtensionThreshold: 500,
});

redlock.on("error", (err: Error) => {
  if (err.name === "ResourceLockedError") return;
  console.error("[redlock]", err.message);
});


export async function acquireConcertLock(concertId: string): Promise<Lock> {
  try {
    return await redlock.acquire(
      [concertLockKey(concertId)],
      env.lockTtlMs,
    );
  } catch (err) {
    if (err instanceof ResourceLockedError || err instanceof ExecutionError) {
      throw new AppError(
        409,
        "LOCK_BUSY",
        "Could not acquire lock — another purchase is in progress",
      );
    }
    throw err;
  }
}

export async function releaseConcertLock(lock: Lock): Promise<void> {
  try {
    await lock.release();
  } catch (err) {
    console.error("[redlock] release failed", err);
  }
}