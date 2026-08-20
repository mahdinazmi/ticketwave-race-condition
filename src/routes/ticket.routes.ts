import { Router } from "express";
import { purchase } from "../controllers/ticket.controller.js";
import { asyncHandler } from "../common/async-handler.js";

export const ticketRoutes = Router();

ticketRoutes.post("/purchase", asyncHandler(purchase));
