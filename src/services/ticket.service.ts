import mongoose from "mongoose";
import { Concert } from "../models/concert.model.js";
import { Order } from "../models/order.model.js";
import { AppError } from "../common/app-error.js";
import {
  acquireConcertLock,
  releaseConcertLock,
} from "./lock.service.js";

import { purchaseQueue } from "../config/queue.config.js";

const WORKER_LOCK_SPIN_MS = 50;
const WORKER_LOCK_SPIN_MAX = 100;

export type PurchaseConfirmed = {
  status: "confirmed";
  orderId: string;
  remainingTickets: number;
};

export type PurchaseQueued = {
  status: "queued";
  orderId: string;
  jobId: string;
};

export type PurchaseResult = PurchaseConfirmed | PurchaseQueued;

export type PurchaseJobData = {
  orderId: string;
  concertId: string;
  userId: string;
};

/**
 * Critical section — same steps as Phase 1.
 * Only safe when caller already holds concert lock.
 */
async function executePurchase(
  concertId: string,
  userId: string,
): Promise<PurchaseConfirmed> {
  const concert = await Concert.findById(concertId);
  if (!concert) {
    throw new AppError(404, "NOT_FOUND", "Concert not found");
  }

  if (concert.remainingTickets <= 0) {
    throw new AppError(409, "SOLD_OUT", "No tickets remaining");
  }

  concert.remainingTickets -= 1;
  await concert.save();

  const order = await Order.create({
    concertId: concert._id,
    userId,
    status: "confirmed",
  });

  return {
    status: "confirmed",
    orderId: String(order._id),
    remainingTickets: concert.remainingTickets,
  };
}

async function completeQueuedPurchase(
  concertId: string,
  userId: string,
  orderId: string,
): Promise<void> {
  const order = await Order.findById(orderId);
  if (!order) {
    throw new AppError(404, "NOT_FOUND", "Order not found");
  }

  if (order.status === "confirmed" || order.status === "failed") {
    return;
  }

  const concert = await Concert.findById(concertId);
  if (!concert) {
    order.status = "failed";
    await order.save();
    throw new AppError(404, "NOT_FOUND", "Concert not found");
  }

  if (concert.remainingTickets <= 0) {
    order.status = "failed";
    await order.save();
    return;
  }

  concert.remainingTickets -= 1;
  await concert.save();

  order.status = "confirmed";
  await order.save();
}

async function enqueuePurchase(
  concertId: string,
  userId: string,
): Promise<PurchaseQueued> {
  const order = await Order.create({
    concertId,
    userId,
    status: "queued",
  });

  const job = await purchaseQueue.add(
    "purchase",
    {
      orderId: String(order._id),
      concertId,
      userId,
    } satisfies PurchaseJobData,
    {
      attempts: 3,
      backoff: { type: "fixed", delay: 100 },
      removeOnComplete: true,
      removeOnFail: 100,
    },
  );

  return {
    status: "queued",
    orderId: String(order._id),
    jobId: String(job.id),
  };
}

/**
 * Phase 4 — lock first; on LOCK_BUSY enqueue for worker.
 */
export async function purchaseTicket(
  concertId: string,
  userId: string,
): Promise<PurchaseResult> {
  if (!mongoose.isValidObjectId(concertId)) {
    throw new AppError(400, "INVALID_ID", "Invalid concertId");
  }

  try {
    const lock = await acquireConcertLock(concertId);

    try {
      return await executePurchase(concertId, userId);
    } finally {
      await releaseConcertLock(lock);
    }
  } catch (err) {
    if (err instanceof AppError && err.code === "LOCK_BUSY") {
      return enqueuePurchase(concertId, userId);
    }
    throw err;
  }
}

/** Worker entry — spin on LOCK_BUSY, then finish queued order under lock. */
export async function processPurchaseJob(data: PurchaseJobData): Promise<void> {
  for (let attempt = 0; attempt < WORKER_LOCK_SPIN_MAX; attempt++) {
    try {
      const lock = await acquireConcertLock(data.concertId);

      try {
        await completeQueuedPurchase(data.concertId, data.userId, data.orderId);
        return;
      } finally {
        await releaseConcertLock(lock);
      }
    } catch (err) {
      if (err instanceof AppError && err.code === "LOCK_BUSY") {
        await new Promise((resolve) => setTimeout(resolve, WORKER_LOCK_SPIN_MS));
        continue;
      }
      throw err;
    }
  }

  throw new AppError(
    409,
    "LOCK_BUSY",
    "Worker could not acquire lock in time",
  );
}

export async function markOrderFailedIfQueued(orderId: string): Promise<void> {
  const order = await Order.findById(orderId);
  if (!order || order.status !== "queued") {
    return;
  }

  order.status = "failed";
  await order.save();
}

