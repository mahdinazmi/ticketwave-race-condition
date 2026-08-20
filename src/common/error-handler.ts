import type { NextFunction, Request, Response } from "express";
import { AppError } from "./app-error.js";

export function notFound(_req: Request, _res: Response, next: NextFunction) {
  next(new AppError(404, "NOT_FOUND", "Route not found"));
}

export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
) {
  if (err instanceof AppError) {
    res.status(err.statusCode).json({
      success: false,
      error: { code: err.code, message: err.message },
    });
    return;
  }

  if (
    err &&
    typeof err === "object" &&
    "name" in err &&
    (err as { name: string }).name === "CastError"
  ) {
    res.status(400).json({
      success: false,
      error: { code: "INVALID_ID", message: "Invalid id format" },
    });
    return;
  }

  console.error("[error]", err);
  res.status(500).json({
    success: false,
    error: { code: "INTERNAL", message: "Internal server error" },
  });
}
