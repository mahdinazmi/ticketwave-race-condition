<div align="center">

# TicketWave

**One ticket left. Two buyers click Buy Now. Who gets it?**

Companion backend for the race-condition deep dive — from naive oversell to Redis lock + BullMQ queue.

[![YouTube Video](https://img.shields.io/badge/YouTube-Watch%20the%20video-red?style=for-the-badge&logo=youtube&logoColor=white)](https://www.youtube.com/watch?v=NUX9ARHjgN8)
[![Node.js](https://img.shields.io/badge/Node.js-20+-339933?style=for-the-badge&logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Express](https://img.shields.io/badge/Express-4-000000?style=for-the-badge&logo=express&logoColor=white)](https://expressjs.com/)
[![MongoDB](https://img.shields.io/badge/MongoDB-7-47A248?style=for-the-badge&logo=mongodb&logoColor=white)](https://www.mongodb.com/)
[![Redis](https://img.shields.io/badge/Redis-7-DC382D?style=for-the-badge&logo=redis&logoColor=white)](https://redis.io/)
[![BullMQ](https://img.shields.io/badge/BullMQ-Queue-FF6B6B?style=for-the-badge)](https://docs.bullmq.io/)

</div>

---

## Watch the video

<div align="center">

<a href="https://www.youtube.com/watch?v=NUX9ARHjgN8" target="_blank" rel="noopener noreferrer">
  <img
    src="assets/youtube-poster.png"
    alt="Race Condition — click to watch on YouTube"
    width="720"
  />
</a>

<br />

<sub>
  GitHub READMEs can’t embed a YouTube player — click the poster to open the video on YouTube.
</sub>

<br />

**[youtube.com/watch?v=NUX9ARHjgN8](https://www.youtube.com/watch?v=NUX9ARHjgN8)**

</div>

> Same story in code: naive purchase, prove the race with autocannon, fix with a distributed lock, then queue buyers instead of rejecting them.

---

## The problem

Imagine a concert with **exactly one ticket** left.

| Step | What happens |
|------|----------------|
| 1 | Two customers hit **Buy Now** at the same time |
| 2 | Both requests read `remainingTickets = 1` |
| 3 | Both think they won |
| 4 | Both create an order → **oversell** |

That is a **race condition**. The business flow looks correct for one user — it breaks under concurrency.

```text
Find Concert → Check Inventory → Decrease → Save → Create Order
```

Later phases **wrap** this sequence. They never rewrite it.

---

## Four phases

| Phase | What we add | Under `npm run pressure` |
|:-----:|-------------|--------------------------|
| **1** | Naive purchase (Mongo + Express) | Oversells in parallel |
| **2** | Autocannon load test | Race **reproduced** |
| **3** | Redis + Redlock (`concert:{id}`) | **SAFE** — but `409 LOCK_BUSY` |
| **4** | BullMQ + worker **(current)** | **SAFE** — 1 confirmed, rest queued → failed |

<details>
<summary><strong>Phase 4 flow</strong></summary>

```text
Request 1     →  acquire lock  →  confirmed (201)
Request 2..N  →  LOCK_BUSY   →  order queued + BullMQ job  →  202
Worker        →  spin on same lock  →  confirmed or failed
```

**Lock** = who may change stock  
**Queue** = waiting room when the door is shut

</details>

### Deep-dive docs

| Phase | Guide |
|-------|-------|
| 1 | [Naive purchase](docs/phase-1.md) |
| 2 | [Put under pressure](docs/phase-2.md) |
| 3 | [Distributed lock](docs/phase-3.md) |
| 4 | [Queue fallback](docs/phase-4.md) |

---

## Quick start

### Prerequisites

- **Node.js** 20+
- **Docker** (Mongo + Redis) — or local Mongo on `27017` and Redis on `6379`

### Run

```bash
docker compose up -d
cp .env.example .env    # optional — defaults work locally
npm install
npm run seed
npm run dev             # API + purchase worker
```

### Verify

```bash
curl http://127.0.0.1:3000/health
```

```json
{ "success": true, "data": { "ok": true, "phase": 4 } }
```

### Pressure test

Second terminal (server already running):

```bash
npm run pressure
```

Expected after the queue drains:

```text
========== RACE CHECK ==========
remainingTickets = 0
confirmed orders = 1
queued orders    = 0
failed orders    ≈ 194
================================

SAFE — 1 confirmed order, stock 0 (Phase 4 lock + queue).
```

---

## API

All responses share one envelope:

```json
{ "success": true, "data": { } }
```

```json
{ "success": false, "error": { "code": "SOLD_OUT", "message": "…" } }
```

### Endpoints

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/health` | Liveness + current phase |
| `GET` | `/concerts` | List concerts — copy `_id` after `npm run seed` |
| `POST` | `/tickets/purchase` | Buy Now |

### Purchase

**Body**

```json
{
  "concertId": "PASTE_OBJECT_ID",
  "userId": "alice"
}
```

**Responses**

| Status | Meaning |
|--------|---------|
| `201` | Lock acquired — `{ "status": "confirmed", "orderId", "remainingTickets" }` |
| `202` | Lock busy — `{ "status": "queued", "orderId", "jobId" }` |
| `400` | `VALIDATION` or `INVALID_ID` |
| `404` | `NOT_FOUND` |
| `409` | `SOLD_OUT` |

**Example**

```bash
curl -X POST http://127.0.0.1:3000/tickets/purchase \
  -H "content-type: application/json" \
  -d "{\"concertId\":\"PASTE_ID\",\"userId\":\"alice\"}"
```

---

## Configuration

Copy `.env.example` to `.env` if you need overrides:

| Variable | Default | Purpose |
|----------|---------|---------|
| `PORT` | `3000` | HTTP port |
| `MONGODB_URI` | `mongodb://127.0.0.1:27017/ticketwave` | Mongo connection |
| `REDIS_URL` | `redis://127.0.0.1:6379` | Redis — lock + queue |
| `LOCK_TTL_MS` | `5000` | Lock auto-expires (crash safety) |
| `LOCK_RETRY_COUNT` | `0` | `0` = fail fast if lock held → enqueue in Phase 4 |

---

## Project structure

```text
src/
├── main.ts                 Boot: Mongo → Redis ping → worker → listen
├── app.ts                  Express app + routes
├── common/                 AppError, asyncHandler, error JSON
├── config/                 env, Mongo, Redis, BullMQ queue
├── models/                 Concert, Order
├── services/               purchase logic + Redlock
├── controllers/            HTTP adapters
├── routes/                 URL wiring
├── workers/                purchase worker
└── scripts/                seed, pressure test
```

**Layer rule:** routes map URLs → controllers validate HTTP → **services own stock + lock**.

---

## Scripts

| Command | What it does |
|---------|----------------|
| `npm run dev` | API + worker with hot reload |
| `npm run build` | Compile TypeScript to `dist/` |
| `npm run start` | Run compiled `dist/main.js` |
| `npm run seed` | One concert, `remainingTickets = 1` |
| `npm run pressure` | Autocannon — 50 connections × 200 requests |

---

## Stack

| Layer | Technology |
|-------|------------|
| Runtime | Node.js |
| Language | TypeScript |
| HTTP | Express |
| Database | MongoDB + Mongoose |
| Lock | Redis + Redlock |
| Queue | BullMQ |
| Load test | autocannon |

---

<div align="center">

**Companion code for the video — not a production ticketing system.**

[Watch on YouTube](https://www.youtube.com/watch?v=NUX9ARHjgN8) · [Report an issue](https://github.com/mahdinazmi/ticketwave-race-condition/issues)

</div>
