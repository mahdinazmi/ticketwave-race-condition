import express from "express";
import cors from "cors";
import { ticketRoutes } from "./routes/ticket.routes.js";
import { concertRoutes } from "./routes/concert.routes.js";
import { errorHandler, notFound } from "./common/error-handler.js";

export function createApp() {
  const app = express();

  app.use(cors());
  app.use(express.json({ limit: "32kb" }));

  app.get("/health", (_req, res) => {
    res.json({ success: true, data: { ok: true, phase: 4 } });
  });

  app.use("/concerts", concertRoutes);
  app.use("/tickets", ticketRoutes);

  app.use(notFound);
  app.use(errorHandler);

  return app;
}
