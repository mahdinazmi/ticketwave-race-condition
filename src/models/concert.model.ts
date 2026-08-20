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
