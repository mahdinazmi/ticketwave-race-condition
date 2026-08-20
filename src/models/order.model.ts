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
