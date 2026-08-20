import "dotenv/config";

function num(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (Number.isNaN(n)) throw new Error(`Env ${name} must be a number`);
  return n;
}

export const env = {
  nodeEnv: process.env.NODE_ENV ?? "development",
  port: num("PORT", 3000),
  redisUrl: process.env.REDIS_URL ?? "redis://127.0.0.1:6379",
  lockTtlMs: num("LOCK_TTL_MS", 5_000),
  /** 0 = fail immediately if lock held (Phase 3) */
  lockRetryCount: num("LOCK_RETRY_COUNT", 0),
  mongodbUri:
    process.env.MONGODB_URI ?? "mongodb://127.0.0.1:27017/ticketwave",
  isDev: (process.env.NODE_ENV ?? "development") !== "production",
};
