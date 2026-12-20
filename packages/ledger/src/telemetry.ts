import { ROOT_CONTEXT, SpanStatusCode, trace, TraceFlags } from "@opentelemetry/api";
import type { Span } from "@opentelemetry/api";
import { TracerProvider } from "@opentelemetry/sdk-trace";
import type { Pool, PoolClient } from "pg";

import { withTransaction } from "./transaction.js";
import type { LedgerAction } from "./types.js";

// Only export this service's allowlisted fields. No ambient HTTP headers, SDK
// resource attributes, exception messages, payloads or external collector.
const tracer = new TracerProvider({
  spanProcessors: [{
    onStart() {},
    async forceFlush() {},
    async shutdown() {},
    onEnd(span) {
      const { traceId, spanId } = span.spanContext();
      console.log(JSON.stringify({
        event: "action_span", name: span.name, trace_id: traceId, span_id: spanId,
        parent_span_id: span.parentSpanContext?.spanId, action_id: span.attributes.action_id,
        outcome: span.attributes.outcome, error: span.status.code === SpanStatusCode.ERROR,
        started_ms: span.startTime[0] * 1000 + span.startTime[1] / 1e6,
        duration_ms: span.duration[0] * 1000 + span.duration[1] / 1e6,
      }));
    },
  }],
}).getTracer("@jekro/ledger");

export type StartSpan = (phase: "propose" | "approve" | "reject" | "execute", parent?: string | null) => string | null;

export async function actionTransaction<T extends LedgerAction | null>(
  pool: Pool, operation: (client: PoolClient, start: StartSpan) => Promise<T>,
): Promise<T> {
  if (process.env.JEKRO_TELEMETRY !== "true") return withTransaction(pool, client => operation(client, () => null));

  const spans: Span[] = [];
  const start: StartSpan = (phase, parent) => {
    const [, traceId, spanId] = parent?.split("-") ?? [];
    const context = traceId && spanId ? trace.setSpanContext(ROOT_CONTEXT, {
      traceId, spanId, isRemote: true, traceFlags: TraceFlags.SAMPLED,
    }) : ROOT_CONTEXT;
    const span = tracer.startSpan("action." + phase, {}, context);
    spans.push(span);
    const ids = span.spanContext();
    return `00-${ids.traceId}-${ids.spanId}-01`;
  };

  // End after COMMIT so a rolled-back effect never appears as a success.
  let result: T | undefined;
  try {
    result = await withTransaction(pool, client => operation(client, start));
    return result;
  } finally {
    for (const span of spans.reverse()) {
      if (result) span.setAttribute("action_id", result.id);
      span.setAttribute("outcome", result === undefined ? "interrupted" : result?.status ?? "expired");
      if (!result || result.status === "failed") span.setStatus({ code: SpanStatusCode.ERROR });
      span.end();
    }
  }
}
