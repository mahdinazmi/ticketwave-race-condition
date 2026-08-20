import { Queue } from "bullmq";
import { env } from "./env.config.js";

export const PURCHASE_QUEUE_NAME = "ticket-purchase";

const queueConnection = {
  url: env.redisUrl,
  maxRetriesPerRequest: null,
} as const;

export const purchaseQueue = new Queue(PURCHASE_QUEUE_NAME, {
  connection: queueConnection,
});

export async function getQueueDepth(): Promise<number> {
  const [waiting, active, delayed] = await Promise.all([
    purchaseQueue.getWaitingCount(),
    purchaseQueue.getActiveCount(),
    purchaseQueue.getDelayedCount(),
  ]);
  return waiting + active + delayed;
}


export async function waitForQueueDrain(maxMs = 60_000): Promise<void> {
  const start = Date.now();

  while (Date.now() - start < maxMs) {
    if ((await getQueueDepth()) === 0) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  console.warn("[queue] did not drain within", maxMs, "ms");
}

export { queueConnection };