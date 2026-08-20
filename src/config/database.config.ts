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
