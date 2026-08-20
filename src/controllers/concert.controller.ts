import type { Request, Response } from "express";
import * as concertService from "../services/concert.service.js";

export async function listConcerts(_req: Request, res: Response) {
  const data = await concertService.listConcerts();
  res.json({ success: true, data });
}
