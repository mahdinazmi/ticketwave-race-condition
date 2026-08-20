import { createApp } from "./app.js";
import { connectMongo } from "./config/database.config.js";
import { env } from "./config/env.config.js";
import { pingRedis } from "./config/redis.config.js";
import { startPurchaseWorker } from "./workers/purchase.worker.js";

async function bootstrap() {
  await connectMongo();
  await pingRedis();
  startPurchaseWorker();

  const app = createApp();
  app.listen(env.port, () => {
    console.log(`[api] phase=4-queue env=${env.nodeEnv} :${env.port}`);
  });
}

bootstrap().catch((err) => {
  console.error("[fatal]", err);
  process.exit(1);
});
