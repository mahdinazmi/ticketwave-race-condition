import { Router } from "express";
import { listConcerts } from "../controllers/concert.controller.js";
import { asyncHandler } from "../common/async-handler.js";

export const concertRoutes = Router();

concertRoutes.get("/", asyncHandler(listConcerts));
