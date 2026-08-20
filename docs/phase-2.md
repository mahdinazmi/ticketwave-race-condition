# Phase 2 — Put It Under Pressure

## Goal

Test the existing **Phase 1** purchase flow under concurrent requests and **reproduce the race condition**.

Do **not** change the purchase logic.

---

## What this phase is

Phase 1 built naive Buy Now:

```text
Find → Check → Decrease → Save → Create Order
```

That works for one request at a time.

Phase 2 answers:

> What happens when many requests hit `POST /tickets/purchase` at once?

We use **autocannon** to flood the API. Purchase code stays exactly Phase 1.

---

## Plan tasks → code

### 1. Install Autocannon

```bash
npm install -D autocannon
```

**Where:** `package.json` → `devDependencies.autocannon`  
**Script:** `"pressure": "tsx src/scripts/pressure.ts"`

---

### 2. Do not change purchase logic

**File:** `src/services/ticket.service.ts`

Still the same Phase 1 function `purchaseTicket`:

| Step | Code |
|------|------|
| Validate id | `mongoose.isValidObjectId` |
| Find | `Concert.findById` |
| Check | `remainingTickets <= 0` → `SOLD_OUT` |
| Decrease | `remainingTickets -= 1` |
| Save | `concert.save()` |
| Create order | `Order.create(...)` |

No Redis. No lock. No queue.

---

### 3. Pressure script

**File:** `src/scripts/pressure.ts`

What it does:

1. Connect Mongo  
2. Delete orders, set `remainingTickets = 1`  
3. Run autocannon:
   - `POST /tickets/purchase`
   - body `{ concertId, userId: "pressure_user" }`
   - `connections: 50`, `amount: 200`  
4. Print autocannon stats  
5. Print DB:
   - `remainingTickets`
   - order count  
6. If `orders > 1` or stock `< 0` → **race reproduced**

---

## How to run

Terminal A:

```bash
cd backend
npm i
npm run seed
npm run dev
```

Terminal B:

```bash
cd backend
npm run pressure
```

---

## What you should see

Autocannon latency / RPS table, then:

```text
========== RACE CHECK ==========
remainingTickets = ...
order count      = ...
================================
```

| Result | Meaning |
|--------|---------|
| `order count > 1` with start stock `1` | **Race reproduced** (oversell) |
| `remainingTickets < 0` | **Race reproduced** (inconsistent stock) |
| Clean `orders = 1`, stock `0` | Timing luck — run `npm run pressure` again |

This matches the video: concurrent Buy Now breaks naive check-then-update.

---

## Files touched (Phase 2 only)

| File | Change |
|------|--------|
| `package.json` | add `autocannon`, script `pressure` |
| `src/scripts/pressure.ts` | **NEW** load test |
| `src/services/ticket.service.ts` | **unchanged logic** (reverted to Phase 1 if lock was added) |
| `docs/phase-2.md` | this doc |

Removed mistaken “lock phase” leftovers: Redis / Redlock / `lock.service` / old `race.ts`.

---

## What Phase 2 proves

| Proves | Does not do |
|--------|-------------|
| Naive purchase fails under concurrency | Fix the race |
| Video race is real on your machine | Add Redis lock (later) |

---

## Next

After you can reproduce oversell with `npm run pressure`, next phase adds protection (distributed lock).

**Phase 2 is complete. Type `continue` when ready for the next phase.**
