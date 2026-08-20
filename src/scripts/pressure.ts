import autocannon from "autocannon";
import { connectMongo, disconnectMongo } from "../config/database.config.js";
import { Concert } from "../models/concert.model.js";
import { Order } from "../models/order.model.js";
import { env } from "../config/env.config.js";
import { waitForQueueDrain } from "../config/queue.config.js";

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
