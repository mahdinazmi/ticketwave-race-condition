import { Worker } from "bullmq";
import {
  PURCHASE_QUEUE_NAME,
  queueConnection,
} from "../config/queue.config.js";
import {
  markOrderFailedIfQueued,
  processPurchaseJob,
} from "../services/ticket.service.js";

export function startPurchaseWorker(): Worker {
  const worker = new Worker(
    PURCHASE_QUEUE_NAME,
    async (job) => {
      await processPurchaseJob(job.data);
    },
    {
      connection: queueConnection,
      concurrency: 1,
    },
  );

   worker.on("completed", (job) => {
    console.log("[worker] completed job", job.id);
  });

  worker.on("failed", async (job) => {
    if (!job) {
      return;
    }

    const maxAttempts = job.opts.attempts ?? 1;
    if (job.attemptsMade < maxAttempts) {
      return;
    }

    await markOrderFailedIfQueued(job.data.orderId);
    console.error("[worker] job exhausted retries", job.id);
  });

  console.log("[worker] purchase queue listening");
  return worker;
}