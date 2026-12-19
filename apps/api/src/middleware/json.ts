import { json } from "express";
import type { RequestHandler } from "express";
import { ApiError } from "./errors.ts";

const requireJson: RequestHandler = (request, _response, next) => {
  if (!request.is("application/json")) {
    throw new ApiError(415, "Content-Type must be application/json");
  }
  next();
};

export const credentialPattern = /jekro_[A-Za-z0-9_-]{43}/;

// Prevent accidental key copies in persisted names, previews and ticket history.
// Inspect decoded JSON so escaped characters cannot hide a key.
const rejectCredentials: RequestHandler = (request, _response, next) => {
  if (credentialPattern.test(JSON.stringify(request.body))) throw new ApiError(400, "Remove credentials from input");
  next();
};

export const jsonBody = [requireJson, json({ strict: false, limit: "100kb" }), rejectCredentials];
