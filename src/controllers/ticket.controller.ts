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

  if (data.status === "queued") {
    res.status(202).json({ success: true, data });
    return;
  }

  res.status(201).json({ success: true, data });
}
