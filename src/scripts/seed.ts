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
