# Phase 4 — Queue Fallback (Voice-Over Source Doc)

> Use this document to write a friendly teaching voice-over.  
> Story arc: **Phase 3 lock works but rejects busy buyers with `LOCK_BUSY` → Phase 4 enqueues them.**  
> **Every file changed or added in Phase 4 is included below** — why it exists, and the full code.

---

## 0. Story setup (for the narrator)

### What the viewer already knows

1. **Phase 1** — Naive Buy Now: Find → Check → Decrease → Save → Create Order  
2. **Phase 2** — Autocannon pressure → race reproduced (oversell)  
3. **Phase 3** — Redis + Redlock lock around purchase → SAFE under pressure  
   - But: `LOCK_RETRY_COUNT=0` → second buyer gets **`409 LOCK_BUSY`** immediately

### What Phase 4 must do

When lock is busy, **don’t fail the user**. Instead:

```text
Create Order(status=queued)
Add job to BullMQ
Return 202 { status: "queued", orderId, jobId }
```

Background **worker** picks up job → **same Redis lock** → finishes purchase or marks order `failed` if sold out.

**Critical rule:** Lock still protects stock. Queue only handles **waiting**, not parallel writes.

### Tools we add

| Tool | Role |
|------|------|
| **BullMQ** | Redis-backed job queue |
| **Worker** | Processes queued purchases one lock at a time |

Phase 3 pieces **stay**: Redis, ioredis, Redlock, `lock.service.ts`.

---

## 1. Big picture — request path after Phase 4

```text
Client
  │  POST /tickets/purchase  { concertId, userId }
  ▼
ticket.controller.ts
  │  validate body
  ▼
ticket.service.ts  →  purchaseTicket()
  │
  ├─ validate ObjectId
  ├─ try acquireConcertLock(concertId)
  │     │
  │     ├─ SUCCESS
  │     │     executePurchase()  → 201 { status: "confirmed", ... }
  │     │     release lock
  │     │
  │     └─ LOCK_BUSY  ← Phase 3 used to throw here
  │           enqueuePurchase()
  │             1. Order.create({ status: "queued" })
  │             2. purchaseQueue.add({ orderId, concertId, userId })
  │           → 202 { status: "queued", orderId, jobId }
  │
  ▼
(BullMQ worker — same process in dev)
  │
  ├─ processPurchaseJob(job.data)
  ├─ spin until acquireConcertLock(concertId) succeeds
  ├─ completeQueuedPurchase()
  │     decrease stock OR mark order failed
  └─ release lock
```

**Narrator tip:** API path and worker path both go through the **same lock**. Queue = polite waiting room. Lock = single door into stock.

---

## 2. Complete file map

### New in Phase 4

| File | Role |
|------|------|
| `src/config/queue.config.ts` | BullMQ `Queue` + drain helpers |
| `src/workers/purchase.worker.ts` | Worker that runs `processPurchaseJob` |

### Changed in Phase 4

| File | Role |
|------|------|
| `package.json` | add `bullmq` |
| `src/models/order.model.ts` | add `queued` status |
| `src/services/ticket.service.ts` | enqueue on `LOCK_BUSY`, worker logic |
| `src/controllers/ticket.controller.ts` | `201` vs `202` |
| `src/main.ts` | start worker at boot |
| `src/app.ts` | health `phase: 4` |
| `src/scripts/pressure.ts` | wait for queue drain before race check |
| `README.md` | Phase 4 status |

### Unchanged from Phase 3 (still required)

| File | Role |
|------|------|
| `src/services/lock.service.ts` | Redis lock — API + worker both use this |
| `src/config/redis.config.ts` | ioredis for Redlock |
| `src/config/env.config.ts` | `REDIS_URL`, lock settings |
| `src/types/redlock.d.ts` | TypeScript shim |
| `docker-compose.yml` | Mongo + Redis |
| `.env.example` | Redis + lock env vars |
| All routes, controllers (except ticket), models (except order), common layer | Same as Phase 3 |

---

## 3. Project config — `package.json`

**Why:** BullMQ is the only new runtime dependency.

**Change:** add `"bullmq": "^5.34.8"`, update description.

```json
{
  "name": "ticketwave-backend",
  "version": "1.0.0",
  "private": true,
  "description": "TicketWave — Phase 4 queue fallback (BullMQ)",
  "scripts": {
    "dev": "tsx watch src/main.ts",
    "build": "tsc",
    "start": "node dist/main.js",
    "seed": "tsx src/scripts/seed.ts",
    "pressure": "tsx src/scripts/pressure.ts"
  },
  "dependencies": {
    "bullmq": "^5.34.8",
    "cors": "^2.8.5",
    "dotenv": "^16.4.7",
    "express": "^4.22.2",
    "ioredis": "^6.0.0",
    "mongoose": "^8.9.3",
    "redlock": "^5.0.0-beta.2"
  },
  "devDependencies": {
    "@types/autocannon": "^7.12.7",
    "@types/cors": "^2.8.17",
    "@types/express": "^5.0.0",
    "@types/node": "^22.10.5",
    "autocannon": "^8.0.0",
    "tsx": "^4.19.2",
    "typescript": "^5.9.3"
  }
}
```

**Install command for video:**

```bash
npm install bullmq
```

**Voice-over:** “BullMQ sits on top of Redis — same Redis we already use for locks. Different keys, same server.”

---

## 4. Model — `src/models/order.model.ts`

**Why:** Queued buyers need a DB row before the worker runs. New status: `queued`.

**Change:** extend enum from `["confirmed", "failed"]` to include `"queued"`.

```ts
import mongoose, { Schema } from "mongoose";

const orderSchema = new Schema(
  {
    concertId: {
      type: Schema.Types.ObjectId,
      ref: "Concert",
      required: true,
      index: true,
    },
    userId: { type: String, required: true, trim: true, index: true },
    status: {
      type: String,
      enum: ["confirmed", "failed", "queued"],
      default: "confirmed",
      required: true,
    },
  },
  { timestamps: true },
);

orderSchema.index({ concertId: 1, userId: 1 });

export const Order = mongoose.model("Order", orderSchema);
```

### Order status lifecycle (Phase 4)

| Status | Meaning |
|--------|---------|
| `queued` | API created order, job waiting or running |
| `confirmed` | Worker got lock + ticket available → purchase done |
| `failed` | Worker got lock but sold out (or concert gone) |

**Voice-over:** “User gets an `orderId` immediately — even while waiting. Status tells the truth.”

---

## 5. Queue config — `src/config/queue.config.ts` *(NEW)*

**Why:** One place for BullMQ queue name, Redis connection, and pressure-test drain helper.

```ts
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
```

### Line-by-line teaching notes

| Piece | Plain English |
|-------|----------------|
| `PURCHASE_QUEUE_NAME` | Queue name in Redis — worker listens on same name |
| `queueConnection.url` | Same `REDIS_URL` as Redlock |
| `maxRetriesPerRequest: null` | Required for BullMQ long-lived connections |
| `getQueueDepth()` | waiting + active + delayed jobs |
| `waitForQueueDrain()` | Pressure script waits up to **60s** for BullMQ jobs to finish |

**Voice-over:** “We pass connection as `{ url }` object — avoids ioredis version mismatch between our app and BullMQ’s bundled client.”

---

## 6. Worker — `src/workers/purchase.worker.ts` *(NEW)*

**Why:** API returns fast with `queued`. Worker does slow part: spin on lock → complete purchase → mark failed if job dies.

```ts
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
```

### Teaching notes

| Piece | Plain English |
|-------|----------------|
| `concurrency: 1` | One job at a time — avoids 5 workers fighting same concert lock |
| `failed` handler | After all BullMQ retries exhausted → mark Mongo order `failed` (no stuck `queued`) |
| `markOrderFailedIfQueued` | Safety net if worker never completes |
| `startPurchaseWorker()` | Called from `main.ts` — no separate process in dev |

**Voice-over:** “We use concurrency 1 for this demo — one hot concert, one lock. Production with many concerts could raise concurrency safely.”

---

## 7. Ticket service — `src/services/ticket.service.ts` *(core change)*

**Why:** Phase 3 threw on `LOCK_BUSY`. Phase 4 catches it and enqueues.

```ts
import mongoose from "mongoose";
import { Concert } from "../models/concert.model.js";
import { Order } from "../models/order.model.js";
import { AppError } from "../common/app-error.js";
import { acquireConcertLock, releaseConcertLock } from "./lock.service.js";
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
```

### Function-by-function (voice-over beats)

#### `executePurchase` — unchanged logic, new return shape

- Still: find → check → decrease → save → create order  
- Now returns `{ status: "confirmed", orderId, remainingTickets }`  
- Used when API **wins the lock** immediately

#### `enqueuePurchase` — the Phase 4 API fallback

1. `Order.create({ status: "queued" })` — user has orderId now  
2. `purchaseQueue.add(...)` — job payload: `{ orderId, concertId, userId }`  
3. Job options:
   - `attempts: 3` — BullMQ-level retry for rare crashes  
   - `backoff: fixed, 100ms` — short delay between BullMQ retries  
   - `removeOnComplete: true` — keep Redis clean  

#### `completeQueuedPurchase` — worker critical section

- Idempotent: if order already `confirmed` or `failed`, return  
- Sold out → set order `failed`, don’t throw (job succeeds)  
- Ticket available → decrease stock, set order `confirmed`  
- **Does not create a new order** — updates the queued one

#### `purchaseTicket` — API entry

```text
try lock → executePurchase
catch LOCK_BUSY → enqueuePurchase   ← only change from Phase 3
```

#### `processPurchaseJob` — worker entry

Loops up to `WORKER_LOCK_SPIN_MAX` (100) times:
- try acquire lock → `completeQueuedPurchase` → return  
- on `LOCK_BUSY` → sleep 50ms → retry  
- avoids piling delayed BullMQ jobs when many buyers queue for one concert

#### `markOrderFailedIfQueued` — cleanup safety net

Called when BullMQ job exhausts all retries. Ensures Mongo order is not stuck as `queued` forever.

**Voice-over:** “Phase 3 said ‘go away’ with LOCK_BUSY. Phase 4 says ‘you’re in line’ — worker spins politely on the lock, then still uses that same door before touching stock.”

---

## 8. Controller — `src/controllers/ticket.controller.ts`

**Why:** Confirmed = `201 Created`. Queued = `202 Accepted`.

```ts
import type { Request, Response } from "express";
import * as ticketService from "../services/ticket.service.js";
import { AppError } from "../common/app-error.js";

export async function purchase(req: Request, res: Response) {
  const { concertId, userId } = req.body ?? {};

  if (typeof concertId !== "string" || !concertId.trim()) {
    throw new AppError(400, "VALIDATION", "concertId is required");
  }
  if (typeof userId !== "string" || !userId.trim()) {
    throw new AppError(400, "VALIDATION", "userId is required");
  }

  const data = await ticketService.purchaseTicket(
    concertId.trim(),
    userId.trim(),
  );

  if (data.status === "queued") {
    res.status(202).json({ success: true, data });
    return;
  }

  res.status(201).json({ success: true, data });
}
```

### Response examples

**201 — lock acquired, bought immediately:**

```json
{
  "success": true,
  "data": {
    "status": "confirmed",
    "orderId": "674a1b2c3d4e5f6789012345",
    "remainingTickets": 0
  }
}
```

**202 — lock busy, queued:**

```json
{
  "success": true,
  "data": {
    "status": "queued",
    "orderId": "674a1b2c3d4e5f6789012346",
    "jobId": "674a1b2c3d4e5f6789012346"
  }
}
```

**Voice-over:** “202 means accepted for processing — not an error. Same `{ success, data }` envelope as always.”

---

## 9. Bootstrap — `src/main.ts`

**Why:** Worker must run or queued jobs never complete.

```ts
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
```

**Boot order:** Mongo → Redis ping → **worker** → HTTP listen.

**Expected console:**

```text
[mongo] connected
[redis] ping ok
[worker] purchase queue listening
[api] phase=4-queue env=development :3000
```

---

## 10. App — `src/app.ts`

**Why:** Health check shows phase for demo.

**Change:** `phase: 3` → `phase: 4`

```ts
import express from "express";
import cors from "cors";
import { ticketRoutes } from "./routes/ticket.routes.js";
import { concertRoutes } from "./routes/concert.routes.js";
import { errorHandler, notFound } from "./common/error-handler.js";

export function createApp() {
  const app = express();

  app.use(cors());
  app.use(express.json({ limit: "32kb" }));

  app.get("/health", (_req, res) => {
    res.json({ success: true, data: { ok: true, phase: 4 } });
  });

  app.use("/concerts", concertRoutes);
  app.use("/tickets", ticketRoutes);

  app.use(notFound);
  app.use(errorHandler);

  return app;
}
```

---

## 11. Pressure script — `src/scripts/pressure.ts`

**Why:** Phase 4 is async. Autocannon finishes before worker drains queue. Must wait for BullMQ **and** Mongo `queued` count, then count **confirmed** orders only.

```ts
import autocannon from "autocannon";
import { connectMongo, disconnectMongo } from "../config/database.config.js";
import { waitForQueueDrain } from "../config/queue.config.js";
import { Concert } from "../models/concert.model.js";
import { Order } from "../models/order.model.js";
import { env } from "../config/env.config.js";

async function resetStockToOne() {
  await connectMongo();
  await Order.deleteMany({});

  let concert = await Concert.findOne();
  if (!concert) {
    concert = await Concert.create({
      name: "Lumen — Live in Concert",
      venue: "Main Arena",
      capacity: 4000,
      remainingTickets: 1,
    });
  } else {
    concert.remainingTickets = 1;
    await concert.save();
  }

  return concert;
}

async function main() {
  const concert = await resetStockToOne();
  const concertId = String(concert._id);
  const url = `http://127.0.0.1:${env.port}/tickets/purchase`;

  console.log("[pressure] concertId =", concertId);
  console.log("[pressure] remainingTickets = 1");
  console.log("[pressure] target =", url);
  console.log("[pressure] 50 connections × 200 requests …\n");

  const result = await autocannon({
    url,
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      concertId,
      userId: "pressure_user",
    }),
    connections: 50,
    amount: 200,
    timeout: 20,
  });

  autocannon.printResult(result);

  console.log("\n[pressure] waiting for queue to drain …");
  await waitForQueueDrain();

  let queued = -1;
  const settleStart = Date.now();
  while (Date.now() - settleStart < 30_000) {
    queued = await Order.countDocuments({ concertId, status: "queued" });
    if (queued === 0) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  const fresh = await Concert.findById(concertId);
  const orders = await Order.countDocuments({ concertId, status: "confirmed" });
  queued = await Order.countDocuments({ concertId, status: "queued" });
  const failed = await Order.countDocuments({ concertId, status: "failed" });

  console.log("\n========== RACE CHECK ==========");
  console.log("remainingTickets =", fresh?.remainingTickets);
  console.log("confirmed orders =", orders);
  console.log("queued orders    =", queued);
  console.log("failed orders    =", failed);
  console.log("================================");

  if (orders > 1 || (fresh != null && fresh.remainingTickets < 0)) {
    console.log("\nOVERSELL — race still present.");
  } else if (orders === 1 && fresh?.remainingTickets === 0 && queued === 0) {
    console.log("\nSAFE — 1 confirmed order, stock 0 (Phase 4 lock + queue).");
  } else {
    console.log("\nCheck numbers. Expect 1 confirmed, rest failed/queued cleared.");
  }

  await disconnectMongo();
}

main().catch(async (err) => {
  console.error(err);
  await disconnectMongo().catch(() => undefined);
  process.exit(1);
});
```

### What changed from Phase 3 pressure

| Phase 3 | Phase 4 |
|---------|---------|
| Check immediately after autocannon | `waitForQueueDrain()` (60s) + Mongo settle loop (30s) |
| `order count` (all orders) | split: confirmed / queued / failed |
| SAFE message mentions lock | SAFE message mentions lock + queue |

**Voice-over:** “Two waits: BullMQ queue empty, then Mongo has zero `queued` orders. Without that, pressure looks broken even when stock is safe.”

---

## 12. README — `README.md`

```markdown
# TicketWave Backend

| Phase | Doc | Status |
|-------|-----|--------|
| 1 Naive purchase | [docs/phase-1.md](docs/phase-1.md) | done |
| 2 Put under pressure | [docs/phase-2.md](docs/phase-2.md) | done |
| 3 Distributed lock | [docs/phase-3.md](docs/phase-3.md) | done |
| 4 Queue fallback | [docs/phase-4.md](docs/phase-4.md) | **current** |

```bash
docker compose up -d
npm i
npm run seed
npm run dev          # API + purchase worker
npm run pressure     # expect SAFE (1 confirmed order) after queue drains
```
```

---

## 13. Phase 3 files still used (reference — not changed)

Worker and API still depend on these. Show briefly on screen when explaining “same lock”.

### `src/services/lock.service.ts`

```ts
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
```

**Phase 4 note:** `LOCK_BUSY` from this file is now **caught** in `purchaseTicket` — not returned to client as 409 (unless something else throws it).

---

## 14. Step-by-step recording order (Phase 3 → Phase 4)

Use when recording live paste:

| Step | Action |
|------|--------|
| 1 | `npm install bullmq` |
| 2 | `order.model.ts` — add `queued` to enum |
| 3 | Create `src/config/queue.config.ts` |
| 4 | Create `src/workers/purchase.worker.ts` |
| 5 | `ticket.service.ts` — types, enqueue, worker fn |
| 6 | `ticket.controller.ts` — 202 vs 201 |
| 7 | `main.ts` — `startPurchaseWorker()` |
| 8 | `app.ts` — `phase: 4` |
| 9 | `pressure.ts` — BullMQ drain + Mongo settle + status counts |
| 10 | `npm run dev` → verify worker log |
| 11 | `npm run seed` → `npm run pressure` → SAFE |

---

## 15. Full walkthrough for the video

### Setup

```bash
docker compose up -d
npm install
npm run seed
npm run dev
```

Confirm:

```bash
curl http://127.0.0.1:3000/health
# { "success": true, "data": { "ok": true, "phase": 4 } }
```

### Demo 1 — immediate buy

```bash
curl -X POST http://127.0.0.1:3000/tickets/purchase \
  -H "content-type: application/json" \
  -d "{\"concertId\":\"PASTE_ID\",\"userId\":\"alice\"}"
# 201 confirmed
```

### Demo 2 — show queue (optional)

Re-seed, send two rapid requests (or run pressure). Many responses = `202 queued`. Terminal shows `[worker] completed job`.

### Demo 3 — pressure payoff

```bash
npm run seed
npm run pressure
```

Expected (verified run):

```text
[pressure] waiting for queue to drain …

========== RACE CHECK ==========
remainingTickets = 0
confirmed orders = 1
queued orders    = 0
failed orders    = 194
================================

SAFE — 1 confirmed order, stock 0 (Phase 4 lock + queue).
```

| Number | Meaning |
|--------|---------|
| `confirmed = 1` | one winner — no oversell |
| `remainingTickets = 0` | stock correct |
| `queued = 0` | worker finished all jobs |
| `failed ≈ 194` | everyone else lost the race — expected |

200 requests ≠ exactly 199 losers (some paths differ), but **confirmed must be 1** and **stock must be 0**.

---

## 16. Mental model (draw this)

```text
                    ┌─────────────────┐
   Request 1 ──────►│  Acquire Lock   │──────► confirmed (201)
                    └────────┬────────┘
                             │
   Request 2..N ────────────►│ LOCK_BUSY
                             │
                             ▼
                    ┌─────────────────┐
                    │  Order: queued  │
                    │  BullMQ job     │──────► 202 to client
                    └────────┬────────┘
                             │
                             ▼
                    ┌─────────────────┐
                    │     Worker      │
                    │  Spin on lock   │
                    │  Complete/Fail  │
                    └─────────────────┘
```

**Lock** = who may change stock  
**Queue** = fair waiting line when door is shut

---

## 17. Phase 3 vs Phase 4 comparison (table for narrator)

| | Phase 3 | Phase 4 |
|---|---------|---------|
| Lock busy | `409 LOCK_BUSY` | `202 queued` |
| User experience | Rejected | Accepted, processing |
| Order row | Only on success | Created upfront as `queued` |
| Background work | None | BullMQ worker |
| Stock safety | Lock | Lock (unchanged) |
| Pressure test | Immediate check | Wait for BullMQ drain + Mongo settle |

---

## 18. Troubleshooting (for narrator / QA)

### Symptom: `confirmed=1`, `stock=0`, but many `queued` left

**Cause:** Worker `concurrency: 5` + BullMQ exponential backoff → lock fight, slow drain.

**Fix (in repo):**
- `concurrency: 1`
- `processPurchaseJob` spins on `LOCK_BUSY` internally (50ms × 100)
- `waitForQueueDrain` up to 60s + Mongo settle loop 30s

### Symptom: `queued` orders never become `failed`

**Cause:** BullMQ job dies but Mongo order stays `queued`.

**Fix:** `markOrderFailedIfQueued` in worker `failed` handler after retries exhausted.

### Symptom: pressure shows 0 orders, stock still 1

**Cause:** Wrong server on port (another app on `:3000`), or `npm run dev` not running.

**Fix:** `curl /health` must show `phase: 4`. Start Docker Redis. Run dev + worker.

---

## 19. File checklist (Phase 4 changes only)

- [ ] `package.json` — `bullmq`
- [ ] `src/models/order.model.ts` — `queued` status
- [ ] `src/config/queue.config.ts` — **NEW**
- [ ] `src/workers/purchase.worker.ts` — **NEW**
- [ ] `src/services/ticket.service.ts` — enqueue + worker
- [ ] `src/controllers/ticket.controller.ts` — 201/202
- [ ] `src/main.ts` — start worker
- [ ] `src/app.ts` — phase 4
- [ ] `src/scripts/pressure.ts` — drain + counts
- [ ] `README.md` — phase table

---

## 20. Series complete

| Phase | What we built | What we learned |
|-------|---------------|-----------------|
| 1 | Naive purchase | Works for one user |
| 2 | Autocannon | Race is real |
| 3 | Redis + Redlock | Lock fixes oversell |
| 4 | BullMQ + worker | Queue handles burst without rude errors |

TicketWave backend — all four phases done.
