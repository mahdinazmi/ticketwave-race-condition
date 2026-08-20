import { Concert } from "../models/concert.model.js";

export async function listConcerts() {
  return Concert.find().sort({ createdAt: -1 }).lean();
}
