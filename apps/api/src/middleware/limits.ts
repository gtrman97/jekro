import type { RequestHandler, Response } from "express";
import { ApiError } from "./errors.ts";

// Bounded per-process backstop. Do not trust client-supplied forwarding headers.
// Keep the ingress limit too, especially when scaling to multiple API replicas.
export function perMinute(max: number) {
  const counts = new Map<string, number>();
  let until = Date.now() + 60_000;
  return (id: string, response: Response) => {
    const now = Date.now();
    if (now >= until) {
      counts.clear();
      until = now + 60_000;
    }
    const used = counts.get(id) ?? 0;
    if (used >= max || (!used && counts.size >= 10_000)) {
      response.set("Retry-After", String(Math.ceil((until - now) / 1000)));
      throw new ApiError(429, "Too many requests");
    }
    counts.set(id, used + 1);
  };
}

export function limitPeer(max: number): RequestHandler {
  const consume = perMinute(max);
  return (request, response, next) => {
    consume(request.socket.remoteAddress ?? "unknown", response);
    next();
  };
}
