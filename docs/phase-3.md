# Phase 3 — Distributed Lock (Voice-Over Source Doc)

> Use this document to write a friendly teaching voice-over.  
> Story arc: **Phase 1 built naive buy → Phase 2 proved the race → Phase 3 locks it.**  
> **Every source file in `backend/` is included below** — why it exists, and the full code.

---

## 0. Story setup (for the narrator)

### What the viewer already knows

1. **Phase 1** — We implemented Buy Now the naive way:
   - Find concert → check stock → decrease → save → create order  
   - No Redis, no lock. Looks correct for one user.

2. **Phase 2** — We put that same code under pressure with **autocannon**:
   - Many parallel `POST /tickets/purchase` requests  
   - Result: oversell / inconsistent stock → **race condition is real**

### What Phase 3 must do

Protect the purchase **without rewriting the business steps**.

We wrap the same logic in a **distributed lock**:

```text
Ask Redis: “Can I lock this concert?”
  → Yes: run Find → Check → Decrease → Save → Create, then release
  → No:  fail with LOCK_BUSY (another buyer is inside the critical section)
```

Lock name (per concert):

```text
concert:{concertId}
```

So two buyers for the **same** concert wait / fail behind one lock.  
Buyers for **different** concerts do not block each other.

### Tools we add

| Tool | Role |
|------|------|
| **Redis** | Shared place that stores “who holds the lock” |
| **ioredis** | Node client to talk to Redis |
| **redlock** | Safe distributed-lock algorithm on Redis |

---

## 1. Big picture — request path after Phase 3

```text
Client
  │  POST /tickets/purchase  { concertId, userId }
  ▼
ticket.routes.ts
  │  POST /purchase
  ▼
ticket.controller.ts
  │  validate body
  ▼
ticket.service.ts  →  purchaseTicket()
  │
  ├─ validate ObjectId
  ├─ acquireConcertLock(concertId)     ← NEW (Redis / Redlock)
  │     key = concert:{concertId}
  ├─ try
  │     executePurchase()              ← same Phase 1 steps
  │       Find → Check → Decrease → Save → Create Order
  └─ finally
        releaseConcertLock(lock)       ← NEW
  ▼
JSON response
  201 success  |  409 LOCK_BUSY  |  409 SOLD_OUT  |  …
```

**Narrator tip:** Controllers and routes barely change. The lock lives in the **service** layer — that’s where business rules meet infrastructure.

Errors travel like this:

```text
AppError thrown in service / lock
  → asyncHandler catches promise rejection → next(err)
  → errorHandler turns it into { success: false, error: { code, message } }
```

---

## 2. Complete file map (everything in `backend/src`)

### New / changed for Phase 3

| File | Role |
|------|------|
| `src/types/redlock.d.ts` | TypeScript shim for the `redlock` package |
| `src/config/env.config.ts` | Adds `REDIS_URL`, `LOCK_TTL_MS`, `LOCK_RETRY_COUNT` |
| `src/config/redis.config.ts` | ioredis client + ping |
| `src/services/lock.service.ts` | Redlock acquire / release + `LOCK_BUSY` |
| `src/services/ticket.service.ts` | Lock wraps `executePurchase` |
| `src/main.ts` | Boot Redis ping before listen |
| `src/app.ts` | Health reports `phase: 3` |
| `src/scripts/pressure.ts` | Expects **SAFE** under lock |
| `docker-compose.yml` | Adds Redis service |
| `.env.example` | Redis + lock settings |
| `package.json` | `ioredis`, `redlock` deps |

### Unchanged from Phase 1/2 (still part of the story)

| File | Role |
|------|------|
| `src/common/app-error.ts` | Typed HTTP errors (`LOCK_BUSY` uses this) |
| `src/common/async-handler.ts` | Wraps async route handlers |
| `src/common/error-handler.ts` | Uniform JSON error responses |
| `src/config/database.config.ts` | Mongo connect / disconnect |
| `src/models/concert.model.ts` | Concert stock document |
| `src/models/order.model.ts` | Confirmed / failed orders |
| `src/controllers/ticket.controller.ts` | Purchase body validation |
| `src/controllers/concert.controller.ts` | List concerts |
| `src/services/concert.service.ts` | Concert list query |
| `src/routes/ticket.routes.ts` | `POST /tickets/purchase` |
| `src/routes/concert.routes.ts` | `GET /concerts` |
| `src/scripts/seed.ts` | One concert, `remainingTickets: 1` |
| `tsconfig.json` | NodeNext / strict TS |

---

## 3. Project config files

### 3.1 `package.json`

**Why:** Declares runtime deps (`ioredis`, `redlock`) and scripts (`seed`, `pressure`).

```json
{
  "name": "ticketwave-backend",
  "version": "1.0.0",
  "private": true,
  "description": "TicketWave — Phase 3 distributed lock (Redis + Redlock)",
  "scripts": {
    "dev": "tsx watch src/main.ts",
    "build": "tsc",
    "start": "node dist/main.js",
    "seed": "tsx src/scripts/seed.ts",
    "pressure": "tsx src/scripts/pressure.ts"
  },
  "dependencies": {
    "cors": "^2.8.5",
    "dotenv": "^16.4.7",
    "express": "^4.21.2",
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

**Voice-over:** “Two new packages. `ioredis` talks to Redis. `redlock` turns that into a lock we can acquire and release.”

---

### 3.2 `tsconfig.json`

**Why:** `moduleResolution: NodeNext` means TypeScript is strict about packages that ship weak typings — that’s why we need `redlock.d.ts`.

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "outDir": "dist",
    "rootDir": "src",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "forceConsistentCasingInFileNames": true,
    "resolveJsonModule": true,
    "declaration": true
  },
  "include": ["src/**/*"],
  "exclude": ["node_modules", "dist"]
}
```

---

### 3.3 `docker-compose.yml`

**Why:** Local Mongo **and** Redis — Phase 3 needs both.

```yaml
services:
  mongo:
    image: mongo:7
    ports:
      - "27017:27017"
    volumes:
      - tw_mongo:/data/db
  redis:
    image: redis:7-alpine
    ports:
      - "6379:6379"
    volumes:
      - tw_redis:/data

volumes:
  tw_mongo:
  tw_redis:
```

**Voice-over:** “Phase 1 only needed Mongo. Phase 3 adds Redis on port 6379 — that’s our lock store.”

---

### 3.4 `.env.example`

**Why:** Documents every env var the app reads.

```env
PORT=3000
NODE_ENV=development
MONGODB_URI=mongodb://127.0.0.1:27017/ticketwave
REDIS_URL=redis://127.0.0.1:6379
LOCK_TTL_MS=5000
LOCK_RETRY_COUNT=0
```

| Variable | Meaning |
|----------|---------|
| `REDIS_URL` | Where Redis lives |
| `LOCK_TTL_MS` | Lock auto-expires after this many ms (crash safety) |
| `LOCK_RETRY_COUNT` | `0` = fail immediately if lock held (no spinning) |

---

## 4. Types — `src/types/redlock.d.ts`

**Why this file exists:**  
The `redlock` npm package (v5 beta) does not ship clean TypeScript types that work with our `NodeNext` setup. Without a declaration file, imports like:

```ts
import Redlock, { ResourceLockedError, type Lock } from "redlock";
```

fail to type-check. So we teach TypeScript the shape of the module ourselves.

**What we declare:**

- `ResourceLockedError` / `ExecutionError` — errors Redlock throws when acquire fails  
- `Lock` — object with `release()` / `extend()`  
- `Settings` — retry / drift options  
- default `Redlock` class — `acquire(resources, duration)`

```ts
declare module "redlock" {
  import type { EventEmitter } from "node:events";
  import type { Redis, Cluster } from "ioredis";

  type Client = Redis | Cluster;

  export class ResourceLockedError extends Error {
    constructor(message: string);
  }

  export class ExecutionError extends Error {
    readonly attempts: ReadonlyArray<Promise<unknown>>;
    constructor(message: string, attempts: ReadonlyArray<Promise<unknown>>);
  }

  export class Lock {
    release(): Promise<unknown>;
    extend(duration: number): Promise<Lock>;
  }

  export interface Settings {
    driftFactor: number;
    retryCount: number;
    retryDelay: number;
    retryJitter: number;
    automaticExtensionThreshold: number;
  }

  export default class Redlock extends EventEmitter {
    constructor(clients: Iterable<Client>, settings?: Partial<Settings>);
    acquire(resources: string[], duration: number): Promise<Lock>;
    on(event: "error", listener: (err: Error) => void): this;
  }
}
```

**Voice-over:** “This isn’t business logic. It’s a type shim so TypeScript and Redlock get along. Include it in the video briefly — types matter when the package doesn’t ship them.”

---

## 5. Common layer (error plumbing)

These files did not change in Phase 3, but **`LOCK_BUSY` depends on them**. Show them so the viewer sees how a lock failure becomes JSON.

### 5.1 `src/common/app-error.ts`

**Why:** Every intentional API failure is an `AppError` with `statusCode` + `code`. Lock busy uses `409` / `LOCK_BUSY`.

```ts
export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "AppError";
  }
}
```

---

### 5.2 `src/common/async-handler.ts`

**Why:** Express 4 doesn’t catch async rejections. This wrapper forwards them to `errorHandler`.

```ts
import type { NextFunction, Request, Response } from "express";

export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>,
) {
  return (req: Request, res: Response, next: NextFunction) => {
    fn(req, res, next).catch(next);
  };
}
```

---

### 5.3 `src/common/error-handler.ts`

**Why:** Turns `AppError` into uniform JSON. When lock throws `LOCK_BUSY`, the client sees:

```json
{ "success": false, "error": { "code": "LOCK_BUSY", "message": "…" } }
```

```ts
import type { NextFunction, Request, Response } from "express";
import { AppError } from "./app-error.js";

export function notFound(_req: Request, _res: Response, next: NextFunction) {
  next(new AppError(404, "NOT_FOUND", "Route not found"));
}

export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
) {
  if (err instanceof AppError) {
    res.status(err.statusCode).json({
      success: false,
      error: { code: err.code, message: err.message },
    });
    return;
  }

  if (
    err &&
    typeof err === "object" &&
    "name" in err &&
    (err as { name: string }).name === "CastError"
  ) {
    res.status(400).json({
      success: false,
      error: { code: "INVALID_ID", message: "Invalid id format" },
    });
    return;
  }

  console.error("[error]", err);
  res.status(500).json({
    success: false,
    error: { code: "INTERNAL", message: "Internal server error" },
  });
}
```

**Voice-over:** “We don’t invent a special lock response format. Same error envelope as Phase 1 — only the code changes to `LOCK_BUSY`.”

---

## 6. Config layer

### 6.1 `src/config/env.config.ts`

**Why:** One place for env. Phase 3 adds Redis URL + lock knobs.

```ts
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
  mongodbUri:
    process.env.MONGODB_URI ?? "mongodb://127.0.0.1:27017/ticketwave",
  redisUrl: process.env.REDIS_URL ?? "redis://127.0.0.1:6379",
  lockTtlMs: num("LOCK_TTL_MS", 5_000),
  /** 0 = fail immediately if lock held (Phase 3) */
  lockRetryCount: num("LOCK_RETRY_COUNT", 0),
  isDev: (process.env.NODE_ENV ?? "development") !== "production",
};
```

**Voice-over:** “`LOCK_RETRY_COUNT=0` means: if someone else holds the lock, we fail fast. No spinning in a loop. That’s intentional for Phase 3 — we want to *see* contention.”

---

### 6.2 `src/config/database.config.ts`

**Why:** Mongo connect/disconnect — unchanged, still required at boot and in scripts.

```ts
import mongoose from "mongoose";
import { env } from "./env.config.js";

export async function connectMongo(): Promise<void> {
  mongoose.set("strictQuery", true);
  await mongoose.connect(env.mongodbUri);
  console.log("[mongo] connected");
}

export async function disconnectMongo(): Promise<void> {
  await mongoose.disconnect();
}
```

---

### 6.3 `src/config/redis.config.ts` *(new)*

**Why:** Shared Redis client for Redlock (and later BullMQ).

```ts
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
```

**Voice-over:** “One Redis connection for the whole process. At startup we `PING` — if Redis is down, the API refuses to start. Better than discovering lock failures mid-sale.”

| Option | Why |
|--------|-----|
| `maxRetriesPerRequest: null` | Plays nice with long-lived clients / future queue workers |
| `enableReadyCheck: true` | Wait until Redis is actually ready |
| `pingRedis()` | Fail fast at boot |

---

## 7. Models (unchanged — stock lives here)

### 7.1 `src/models/concert.model.ts`

**Why:** `remainingTickets` is the field the race was fighting over. Lock protects updates to this document.

```ts
import mongoose, { Schema } from "mongoose";

const concertSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    venue: { type: String, required: true, trim: true },
    capacity: { type: Number, required: true, min: 0 },
    remainingTickets: { type: Number, required: true, min: 0 },
  },
  { timestamps: true },
);

export const Concert = mongoose.model("Concert", concertSchema);
```

---

### 7.2 `src/models/order.model.ts`

**Why:** Each successful purchase creates one order. Under lock, with stock=1, we expect **exactly one** confirmed order after pressure.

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
      enum: ["confirmed", "failed"],
      default: "confirmed",
      required: true,
    },
  },
  { timestamps: true },
);

orderSchema.index({ concertId: 1, userId: 1 });

export const Order = mongoose.model("Order", orderSchema);
```

---

## 8. Lock service — `src/services/lock.service.ts` *(new, core)*

**Why:** All Redis/Redlock details live here so `ticket.service` stays readable.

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

### Line-by-line teaching notes

| Piece | Plain English |
|-------|----------------|
| `concertLockKey` | One lock name per concert — not a global “everything” lock |
| `new Redlock([redis], …)` | One Redis instance is enough for local/demo |
| `retryCount: 0` | Don’t spin — fail with `LOCK_BUSY` |
| `acquire(…, lockTtlMs)` | Lock expires after TTL even if process crashes |
| catch → `AppError 409` | Library errors become our API contract |
| `release` in try/catch | Never let a release glitch hide the purchase result |

**Voice-over:** “Acquire means: write a short-lived key in Redis that says ‘this concert is busy.’ Anyone else who tries gets `LOCK_BUSY`. When we’re done — success or sold out — we release in `finally`.”

---

## 9. Ticket service — `src/services/ticket.service.ts` *(changed)*

**Why:** This is the heart of Phase 3. Business steps stay Phase 1. Lock wraps them.

```ts
import mongoose from "mongoose";
import { Concert } from "../models/concert.model.js";
import { Order } from "../models/order.model.js";
import { AppError } from "../common/app-error.js";
import {
  acquireConcertLock,
  releaseConcertLock,
} from "./lock.service.js";

export type PurchaseSuccess = {
  orderId: string;
  remainingTickets: number;
};

/**
 * Critical section — same steps as Phase 1.
 * Only safe when caller already holds concert lock.
 */
async function executePurchase(
  concertId: string,
  userId: string,
): Promise<PurchaseSuccess> {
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
    orderId: String(order._id),
    remainingTickets: concert.remainingTickets,
  };
}

/**
 * Phase 3 — distributed lock around purchase.
 *
 * acquire concert:{id}
 * try { find → check → decrease → save → create }
 * finally { release }
 */
export async function purchaseTicket(
  concertId: string,
  userId: string,
): Promise<PurchaseSuccess> {
  if (!mongoose.isValidObjectId(concertId)) {
    throw new AppError(400, "INVALID_ID", "Invalid concertId");
  }

  const lock = await acquireConcertLock(concertId);

  try {
    return await executePurchase(concertId, userId);
  } finally {
    await releaseConcertLock(lock);
  }
}
```

### Teaching beats

1. **`executePurchase`** — identical Phase 1 sequence. Don’t rewrite stock logic to “fix” the race.  
2. **`purchaseTicket`** — validate id → acquire → try critical section → **always** release.  
3. Second buyer while lock held → `LOCK_BUSY` (never reaches Mongo decrease).  
4. After first buyer releases → next may get `SOLD_OUT` if stock is already 0.

**Voice-over:** “We didn’t replace Find-Check-Decrease. We built a door around it. Only one request opens that door for a given concert at a time.”

---

## 10. Controllers & routes

### 10.1 `src/controllers/ticket.controller.ts`

**Why:** Validates body, calls service. Unaware of Redis — good separation.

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

  res.status(201).json({ success: true, data });
}
```

---

### 10.2 `src/routes/ticket.routes.ts`

```ts
import { Router } from "express";
import { purchase } from "../controllers/ticket.controller.js";
import { asyncHandler } from "../common/async-handler.js";

export const ticketRoutes = Router();

ticketRoutes.post("/purchase", asyncHandler(purchase));
```

---

### 10.3 Concert list (supporting API — unchanged)

#### `src/services/concert.service.ts`

```ts
import { Concert } from "../models/concert.model.js";

export async function listConcerts() {
  return Concert.find().sort({ createdAt: -1 }).lean();
}
```

#### `src/controllers/concert.controller.ts`

```ts
import type { Request, Response } from "express";
import * as concertService from "../services/concert.service.js";

export async function listConcerts(_req: Request, res: Response) {
  const data = await concertService.listConcerts();
  res.json({ success: true, data });
}
```

#### `src/routes/concert.routes.ts`

```ts
import { Router } from "express";
import { listConcerts } from "../controllers/concert.controller.js";
import { asyncHandler } from "../common/async-handler.js";

export const concertRoutes = Router();

concertRoutes.get("/", asyncHandler(listConcerts));
```

**Voice-over:** “Listing concerts doesn’t need a lock — it’s read-only. Only purchase mutates stock.”

---

## 11. App & bootstrap

### 11.1 `src/app.ts`

**Why:** Wires middleware + routes. Health shows `phase: 3` for demos.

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
    res.json({ success: true, data: { ok: true, phase: 3 } });
  });

  app.use("/concerts", concertRoutes);
  app.use("/tickets", ticketRoutes);

  app.use(notFound);
  app.use(errorHandler);

  return app;
}
```

---

### 11.2 `src/main.ts`

**Why:** Connect Mongo **and** ping Redis before accepting traffic.

```ts
import { createApp } from "./app.js";
import { connectMongo } from "./config/database.config.js";
import { pingRedis } from "./config/redis.config.js";
import { env } from "./config/env.config.js";

async function bootstrap() {
  await connectMongo();
  await pingRedis();

  const app = createApp();
  app.listen(env.port, () => {
    console.log(`[api] phase=3-lock env=${env.nodeEnv} :${env.port}`);
  });
}

bootstrap().catch((err) => {
  console.error("[fatal]", err);
  process.exit(1);
});
```

**Voice-over:** “Boot order: Mongo, then Redis ping, then listen. If either dependency is missing, we crash early.”

---

## 12. Scripts

### 12.1 `src/scripts/seed.ts`

**Why:** Demo starts with **one** ticket so oversell is obvious without a lock — and correctness is obvious with a lock.

```ts
import {
  connectMongo,
  disconnectMongo,
} from "../config/database.config.js";
import { Concert } from "../models/concert.model.js";
import { Order } from "../models/order.model.js";

async function seed() {
  await connectMongo();
  await Order.deleteMany({});
  await Concert.deleteMany({});

  const concert = await Concert.create({
    name: "Lumen — Live in Concert",
    venue: "Main Arena",
    capacity: 4000,
    remainingTickets: 1,
  });

  console.log("[seed] concertId =", String(concert._id));
  console.log("[seed] remainingTickets =", concert.remainingTickets);

  await disconnectMongo();
  process.exit(0);
}

seed().catch(async (err) => {
  console.error(err);
  await disconnectMongo().catch(() => undefined);
  process.exit(1);
});
```

---

### 12.2 `src/scripts/pressure.ts`

**Why:** Same autocannon load as Phase 2 — but now we expect **SAFE**.

```ts
import autocannon from "autocannon";
import { connectMongo, disconnectMongo } from "../config/database.config.js";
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

  const fresh = await Concert.findById(concertId);
  const orders = await Order.countDocuments({ concertId });

  console.log("\n========== RACE CHECK ==========");
  console.log("remainingTickets =", fresh?.remainingTickets);
  console.log("order count      =", orders);
  console.log("================================");

  if (orders > 1 || (fresh != null && fresh.remainingTickets < 0)) {
    console.log("\nOVERSELL — race still present (or lock not running).");
  } else if (orders === 1 && fresh?.remainingTickets === 0) {
    console.log("\nSAFE under pressure — 1 order, stock 0 (Phase 3 lock working).");
  } else {
    console.log("\nCheck numbers. With lock: expect orders<=1 and stock>=0.");
  }

  await disconnectMongo();
}

main().catch(async (err) => {
  console.error(err);
  await disconnectMongo().catch(() => undefined);
  process.exit(1);
});
```

**Expected after Phase 3:**

```text
remainingTickets = 0
order count      = 1
SAFE under pressure — 1 order, stock 0 (Phase 3 lock working).
```

Many responses will be `409 LOCK_BUSY` or `409 SOLD_OUT` — that’s success, not failure of the lock.

---

## 13. Full walkthrough for the video

### Setup

```bash
docker compose up -d
npm install
cp .env.example .env   # if needed
npm run seed
npm run dev
```

Confirm health:

```bash
curl http://127.0.0.1:3000/health
# { "success": true, "data": { "ok": true, "phase": 3 } }
```

### Single successful buy

```bash
curl -X POST http://127.0.0.1:3000/tickets/purchase \
  -H "content-type: application/json" \
  -d "{\"concertId\":\"PASTE_ID\",\"userId\":\"alice\"}"
```

### Re-seed / reset, then pressure

```bash
npm run seed
# server already running
npm run pressure
```

### What to say on camera

1. “Phase 2 broke it — many orders for one ticket.”  
2. “Phase 3: Redis holds `concert:{id}` while we buy.”  
3. “Same Find → Check → Decrease — just serialized.”  
4. “Pressure again: one order, stock zero. Race fixed.”  
5. “Cost: some buyers get `LOCK_BUSY`. Next phase: queue them instead of failing.”

---

## 14. Mental model (draw this)

```text
┌─────────────┐     ┌─────────────┐
│ Request A   │     │ Request B   │
└──────┬──────┘     └──────┬──────┘
       │                   │
       ▼                   ▼
   acquire lock?       acquire lock?
       │                   │
      YES                 NO → 409 LOCK_BUSY
       │
       ▼
  Find → Check → Decrease → Save → Create
       │
       ▼
   release lock
```

TTL safety net: if the process dies mid-purchase, Redis deletes the lock after `LOCK_TTL_MS` so the system doesn’t stay stuck forever.

---

## 15. File checklist (nothing left out)

Use this as a packing list for the episode B-roll / screen share:

- [ ] `package.json`
- [ ] `tsconfig.json`
- [ ] `docker-compose.yml`
- [ ] `.env.example`
- [ ] `src/types/redlock.d.ts`
- [ ] `src/common/app-error.ts`
- [ ] `src/common/async-handler.ts`
- [ ] `src/common/error-handler.ts`
- [ ] `src/config/env.config.ts`
- [ ] `src/config/database.config.ts`
- [ ] `src/config/redis.config.ts`
- [ ] `src/models/concert.model.ts`
- [ ] `src/models/order.model.ts`
- [ ] `src/services/lock.service.ts`
- [ ] `src/services/ticket.service.ts`
- [ ] `src/services/concert.service.ts`
- [ ] `src/controllers/ticket.controller.ts`
- [ ] `src/controllers/concert.controller.ts`
- [ ] `src/routes/ticket.routes.ts`
- [ ] `src/routes/concert.routes.ts`
- [ ] `src/app.ts`
- [ ] `src/main.ts`
- [ ] `src/scripts/seed.ts`
- [ ] `src/scripts/pressure.ts`

---

## 16. What’s next (tease Phase 4)

Failing with `LOCK_BUSY` is honest — but rude for users.

**Next phase idea:** when the lock is busy, **enqueue** the purchase (BullMQ) and return `{ status: "queued" }`. A worker re-acquires the same Redis lock, then runs `executePurchase`.

Type `continue` when you want that phase.
