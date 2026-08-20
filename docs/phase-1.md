# Phase 1 — Naive Purchase

## 1. What this phase is

### Bridge from the video

In the video we already explained the **problem**:

1. Only **one** ticket left.
2. Two customers click **Buy Now** at almost the same time.
3. Both requests read `tickets_remaining = 1`.
4. Both think they own the ticket.
5. Both create an order → **oversell** (race condition).

Phase 1 does **not** re-teach that story from zero.

Phase 1 answers:  
**“OK, how do we implement that naive Buy Now in a real project?”**

### What we build

A small backend API that:

| Does | Does not (yet) |
|------|----------------|
| Store concerts + orders in MongoDB | Use Redis |
| Expose `POST /tickets/purchase` | Use a distributed lock |
| Check stock, decrease stock, create order | Use BullMQ / queues |
| Use clean folders (routes → controllers → services) | Fix the race |

### Why start naive?

In real teams you usually:

1. Implement the **business flow** first (buy a ticket).
2. Then prove concurrency breaks it.
3. Then add protection (lock / queue).

Phase 1 is step 1: the **baseline implementation**.

It is not “broken trash code.”  
It is **correct-looking business logic without concurrency control** — exactly what the video warned about.

---

## 2. Goal

### Success criteria for Phase 1

You can:

1. Seed one concert with `remainingTickets = 1`.
2. Call `POST /tickets/purchase` with a `concertId` + `userId`.
3. Get a confirmed order and see stock go to `0`.
4. Call again (after stock is empty) and get `SOLD_OUT`.

### The purchase algorithm (must match this)

```
Find Concert
  → Check Inventory
  → Decrease Inventory
  → Save Concert
  → Create Order
```

That sequence is the whole Phase 1 product.

Later phases keep this idea, but wrap it with locks / queues.

---

## 3. Stack — why each piece

### Node.js

JavaScript runtime on the server.  
Runs our Express process (`npm run dev` → `main.ts`).

### TypeScript

Adds types so `concertId`, return values, and errors are clearer.  
Compiles / runs via `tsx` in development.

### Express

HTTP framework.

- Listens on a port (default `3000`)
- Maps URLs to handlers (`/tickets/purchase`)
- Parses JSON body
- Uses middleware (CORS, errors)

### MongoDB

Database.

- One collection for concerts (inventory lives here)
- One collection for orders (proof of purchase)

### Mongoose

ODM (Object Document Mapper) for Mongo.

- Defines schema (fields + types)
- Gives us `Concert` / `Order` models
- Helpers like `findById`, `create`, `save`

### What we deliberately skip in Phase 1

| Skipped | Why later |
|---------|-----------|
| Redis | Needed for distributed lock (Phase 2) |
| Redlock | Lock library on Redis (Phase 2) |
| BullMQ | Queue fallback when lock busy (Phase 3–4) |
| Worker process | Processes queued buys safely (Phase 4) |

---

## 4. Domain models

### 4.1 Concert — the shared resource

File: `src/models/concert.model.ts`

A **concert** is the thing many users fight over.

| Field | Type | Why it exists |
|-------|------|----------------|
| `name` | string | Human title of the event |
| `venue` | string | Where it happens |
| `capacity` | number | Original total seats (context / display) |
| `remainingTickets` | number | **Live stock** — how many can still be sold |
| `createdAt` / `updatedAt` | dates | Added by Mongoose `timestamps: true` |

#### Why `remainingTickets` matters

Every purchase:

1. **Reads** `remainingTickets`
2. **Writes** `remainingTickets - 1`

That read/write gap is where the race lives.

#### Why seed with `1`

Matches the video story: “exactly one ticket left.”  
Easier to demo oversell risk under concurrency.

#### Extra Mongo field you will see

`_id` — Mongo’s primary key (ObjectId).  
Clients send this as `concertId` in the purchase body.  
We do **not** use slugs in Phase 1 (keep it simple).

---

### 4.2 Order — proof of sale

File: `src/models/order.model.ts`

An **order** means: “this user successfully bought this concert (in Phase 1’s naive world).”

| Field | Type | Why it exists |
|-------|------|----------------|
| `concertId` | ObjectId | Links to the Concert document |
| `userId` | string | Who bought — demo uses plain strings like `user_1` |
| `status` | `confirmed` \| `failed` | Phase 1 mostly writes `confirmed` |
| timestamps | dates | When the order was created |

#### Index note

We index `concertId` and `userId` for faster lookups later.  
Phase 1 does not enforce “one order per user” as a hard unique business rule in the service (keep naive flow clear). That can be tightened later if needed.

---

## 5. Purchase flow — detailed

File: `src/services/ticket.service.ts`  
Function: `purchaseTicket(concertId, userId)`

This is the **heart** of Phase 1.

### Step 1 — Validate ObjectId format

```text
mongoose.isValidObjectId(concertId)
```

| Result | Meaning |
|--------|---------|
| false | Client sent garbage id → throw `400 INVALID_ID` |
| true | Continue |

Why: avoid useless DB calls and confusing CastErrors when possible.

### Step 2 — Find concert

```text
Concert.findById(concertId)
```

| Result | Meaning |
|--------|---------|
| `null` | No such concert → `404 NOT_FOUND` |
| document | Continue with that concert in memory |

### Step 3 — Check inventory

```text
if (remainingTickets <= 0) → SOLD_OUT
```

This is the video’s “ticket available?” check.

| Result | HTTP idea |
|--------|-----------|
| no tickets | `409 SOLD_OUT` |
| at least 1 | Continue |

### Step 4 — Decrease in memory

```text
concert.remainingTickets -= 1
```

Only changes the object in Node memory so far.  
Database not updated yet.

### Step 5 — Save concert

```text
await concert.save()
```

Writes new `remainingTickets` to MongoDB.

### Step 6 — Create order

```text
Order.create({ concertId, userId, status: "confirmed" })
```

Persists the sale record.

### Step 7 — Return data

Returns:

- `orderId` — new order’s `_id`
- `remainingTickets` — stock after this sale

Controller wraps that in `{ success: true, data: ... }`.

---

### Where the race happens (map to video)

Imagine stock = 1. Two requests A and B:

```text
Time →

A: find concert (sees 1)
B: find concert (sees 1)
A: check OK
B: check OK
A: decrease → 0, save
B: decrease → 0, save   ← both “succeeded”
A: create order
B: create order          ← two orders, one ticket story
```

Phase 1 **allows** this interleaving because there is no lock around steps 2–6.

Sequential requests (one fully finishes before the next starts) usually look fine:

1st buy → success, stock 0  
2nd buy → `SOLD_OUT`

Concurrency is the danger — same as the video.

---

## 6. API reference

### Response envelope (all endpoints)

We use one JSON style everywhere.

**Success**

```json
{
  "success": true,
  "data": { }
}
```

**Failure**

```json
{
  "success": false,
  "error": {
    "code": "SOME_CODE",
    "message": "Human readable text"
  }
}
```

Why: clients always know where to look (`data` vs `error`).  
`code` is stable for programmatic handling; `message` is for humans.

---

### `GET /health`

**Purpose:** Is the process alive?

**Example response**

```json
{
  "success": true,
  "data": { "ok": true, "phase": 1 }
}
```

`phase: 1` reminds you this build is still the naive version.

Defined inline in `app.ts` (tiny endpoint — no full controller needed).

---

### `GET /concerts`

**Purpose:** List concerts so you can copy `_id` after seeding.

**Path through code**

1. `concert.routes.ts` — `GET /`
2. `concert.controller.ts` — `listConcerts`
3. `concert.service.ts` — `Concert.find()...`
4. JSON `{ success: true, data: [ ...concerts ] }`

---

### `POST /tickets/purchase`

**Purpose:** Buy Now (naive).

**URL:** `/tickets/purchase`  
**Full path:** `http://localhost:3000/tickets/purchase`

**Headers**

```text
Content-Type: application/json
```

**Body**

```json
{
  "concertId": "664f0123abcd...",
  "userId": "user_1"
}
```

| Field | Required | Rules |
|-------|----------|--------|
| `concertId` | yes | Non-empty string, valid ObjectId, must exist in DB |
| `userId` | yes | Non-empty string (demo identity) |

**Controller checks** (`ticket.controller.ts`):

- missing / non-string / blank → `400 VALIDATION`

**Service checks** (`ticket.service.ts`):

- bad ObjectId → `400 INVALID_ID`
- missing concert → `404 NOT_FOUND`
- no stock → `409 SOLD_OUT`

**Success `201 Created`**

```json
{
  "success": true,
  "data": {
    "orderId": "6650...",
    "remainingTickets": 0
  }
}
```

**Error table**

| HTTP | `error.code` | Meaning |
|------|--------------|---------|
| 400 | `VALIDATION` | Body missing `concertId` or `userId` |
| 400 | `INVALID_ID` | `concertId` not a valid ObjectId |
| 404 | `NOT_FOUND` | Concert id not in DB (or unknown route) |
| 409 | `SOLD_OUT` | Stock already 0 |
| 500 | `INTERNAL` | Unexpected crash |

---

## 7. Project layout — deep dive

```
src/
  main.ts                 boot process
  app.ts                  build Express app
  common/                 shared HTTP helpers
  config/                 env + database
  models/                 Mongoose schemas
  services/               business rules
  controllers/            HTTP adapters
  routes/                 URL wiring
  scripts/                one-off tools (seed)
```

### Layer rule (important)

| Layer | Allowed to do | Must not do |
|-------|----------------|-------------|
| **routes** | Map method + path → controller | Business logic, DB calls |
| **controllers** | Read req, validate input shape, call service, write res | Inventory math, direct model updates (prefer service) |
| **services** | Business rules + DB via models | Know about Express `req`/`res` |
| **models** | Schema + persistence helpers | Purchase orchestration |
| **common** | Errors / async wrap / error JSON | Ticket selling rules |

This split matters for Phase 2: we add the lock inside **service** (or a lock helper used by service), without rewriting routes.

---

### `main.ts` — process entry

Job:

1. `connectMongo()`
2. `createApp()`
3. `app.listen(port)`

If boot fails → log + `process.exit(1)`.

Function is named `bootstrap` (common Nest-style naming).

---

### `app.ts` — HTTP application factory

Job:

1. `express()`
2. `cors()` — allow browser tools / frontends to call API
3. `express.json({ limit: "32kb" })` — parse JSON bodies, keep payload small
4. Mount `/health`, `/concerts`, `/tickets`
5. `notFound` — unknown routes → 404
6. `errorHandler` — last middleware, formats errors

Why separate from `main.ts`?  
Boot (DB + listen) ≠ app definition (routes + middleware). Cleaner tests later too.

---

### `config/env.config.ts`

Reads environment variables:

| Var | Default | Meaning |
|-----|---------|---------|
| `PORT` | `3000` | HTTP port |
| `MONGODB_URI` | `mongodb://127.0.0.1:27017/ticketwave` | DB connection string |
| `NODE_ENV` | `development` | environment name |

Copy from `.env.example` → `.env` if needed.

---

### `config/database.config.ts`

| Function | Job |
|----------|-----|
| `connectMongo()` | Connect Mongoose to URI |
| `disconnectMongo()` | Close connection (used by seed script) |

Sets `strictQuery` for safer query behavior.

---

### `common/app-error.ts`

Custom error class:

- `statusCode` — HTTP status
- `code` — machine code (`SOLD_OUT`, …)
- `message` — human text

Services/controllers `throw new AppError(...)` instead of manually crafting every response.

---

### `common/async-handler.ts`

Express does not catch async rejections automatically in older patterns.

`asyncHandler(fn)` wraps route handlers so:

```text
fn(...).catch(next)
```

Errors reach `errorHandler`.

---

### `common/error-handler.ts`

Central place for error JSON.

Handles:

1. `AppError` → use its status/code/message
2. Mongoose `CastError` → `400 INVALID_ID`
3. Unknown → log + `500 INTERNAL`

Also exports `notFound` for unmatched routes.

---

### `models/*`

Only schemas.  
No “buy ticket” function here.

---

### `services/ticket.service.ts`

Naive purchase algorithm (section 5).

### `services/concert.service.ts`

`listConcerts()` — fetch concerts sorted by newest first.

---

### `controllers/ticket.controller.ts`

1. Read `req.body`
2. Validate strings present
3. Call `ticketService.purchaseTicket`
4. Respond `201` + `{ success, data }`

Does **not** decrease stock itself.

### `controllers/concert.controller.ts`

Calls concert service, returns list.

---

### `routes/ticket.routes.ts`

```text
POST /purchase  →  asyncHandler(purchase)
```

Mounted at `/tickets` in `app.ts` → full path `/tickets/purchase`.

### `routes/concert.routes.ts`

```text
GET /  →  asyncHandler(listConcerts)
```

Mounted at `/concerts` → `/concerts`.

---

### `scripts/seed.ts`

One-off script (not the API server).

1. Connect DB  
2. Delete old orders + concerts  
3. Create one concert with `remainingTickets: 1`  
4. Print `concertId`  
5. Disconnect + exit  

Run with: `npm run seed`

---

## 8. Full request path (one successful buy)

```text
1. Client sends POST /tickets/purchase + JSON body
2. Express parses JSON (express.json)
3. ticket.routes matches POST /purchase
4. asyncHandler runs ticket.controller.purchase
5. Controller validates concertId + userId
6. ticket.service.purchaseTicket runs:
     validate ObjectId
     find concert
     check remainingTickets
     decrease
     save concert
     create order
7. Controller sends 201 { success: true, data }
```

If step 5–6 throws `AppError`:

```text
→ asyncHandler next(err)
→ errorHandler
→ { success: false, error: { code, message } }
```

---

## 9. How to run (detailed)

### Prerequisites

- Node.js installed
- MongoDB running locally **or** Docker

### Install dependencies

```bash
cd backend
npm i
```

### Environment

File `.env` (example):

```env
PORT=3000
NODE_ENV=development
MONGODB_URI=mongodb://127.0.0.1:27017/ticketwave
```

### Start Mongo (optional Docker)

```bash
docker compose up -d
```

`docker-compose.yml` only starts Mongo in Phase 1 (no Redis yet).

### Seed data

```bash
npm run seed
```

Terminal prints something like:

```text
[seed] concertId = 664f...
[seed] remainingTickets = 1
```

**Copy that id.**

### Start API

```bash
npm run dev
```

Uses `tsx watch src/main.ts` — reloads on file changes.

### Smoke test health

```bash
curl http://localhost:3000/health
```

### List concerts

```bash
curl http://localhost:3000/concerts
```

### Purchase (Windows PowerShell-friendly curl)

```bash
curl -X POST http://localhost:3000/tickets/purchase ^
  -H "Content-Type: application/json" ^
  -d "{\"concertId\":\"PASTE_ID\",\"userId\":\"user_1\"}"
```

### Expected sequential behavior

| Call | Likely result |
|------|----------------|
| 1st purchase | `201` confirmed, `remainingTickets: 0` |
| 2nd purchase (same concert) | `409 SOLD_OUT` |

That proves Phase 1 business flow works **one-at-a-time**.

---

## 10. What Phase 1 proves (and does not)

### Proves

- Models + API + layers work
- Buy Now path is implemented in real code
- Same algorithm as the video’s naive backend
- Single-buyer happy path is clear

### Does not prove / does not fix

- Safety under heavy parallel clicks
- No double-sell guarantee
- No distributed lock
- No queue fallback

| Situation | Phase 1 expectation |
|-----------|---------------------|
| One user, one request | Success |
| Second request after stock 0 | `SOLD_OUT` |
| Many parallel requests, stock 1 | **May oversell** (race) |

---

## 11. Next phase (preview only)

**Phase 2 — Distributed Lock (Redis + Redlock)**

Same purchase steps, but:

```text
acquire lock(concert:{id})
try {
  find → check → decrease → save → create order
} finally {
  release lock
}
```

Only one request updates that concert’s inventory at a time.

Type `continue` when you want Phase 2 implemented.
