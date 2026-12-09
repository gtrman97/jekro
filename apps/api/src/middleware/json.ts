import { json } from "express";
import type { RequestHandler } from "express";
import { ApiError } from "./errors.ts";

const requireJson: RequestHandler = (request, _response, next) => {
  if (!request.is("application/json")) {
    throw new ApiError(415, "Content-Type must be application/json");
  }
  next();
};

export const jsonBody = [requireJson, json({ strict: false, limit: "100kb" })];
