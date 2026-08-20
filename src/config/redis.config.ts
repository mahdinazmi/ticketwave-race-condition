import Redis from "ioredis";
import { env } from "./env.config.js";

export const redis = new Redis(env.redisUrl, {
  maxRetriesPerRequest: null,
  enableReadyCheck: true,
});

redis.on("error", (err: Error) => {
  console.error("[redis]", err.message);
});

export async function pingRedis(): Promise<void> {
  await redis.ping();
  console.log("[redis] ping ok");
}
