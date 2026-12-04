---
name: opentelemetry
description: Production observability standards for OpenTelemetry (OTLP traces, metrics, structured logs) and db-mcp telemetry endpoints (`sqlite://metrics`, `--metrics-export`, Prometheus `/metrics`, `AUDIT_LOG`). Use when instrumenting telemetry, configuring collectors, or debugging db-mcp metrics/audit pipelines. Do NOT use for SQL query authoring, Datadog-specific `pup`/dashboard configs (use `datadog`), or unrelated application business logic.
license: MIT
metadata:
  author: db-mcp
  version: "2.0.0"
---

# OpenTelemetry & db-mcp Observability

Production standards for instrumenting applications and operating `db-mcp` telemetry pipelines safely.

## 1. Distributed Tracing

- **Auto-Instrumentation & Manual Spans**: Use auto-instrumentation for HTTP/DB transport boundaries and reserve manual spans for complex operations.
- **Trace Context Propagation**: Propagate W3C `traceparent` and `tracestate` headers across HTTP and RPC boundaries.
- **Semantic Conventions**: Follow standard OpenTelemetry conventions (`http.request.method`, `http.response.status_code`, `db.system.name`) and `gen_ai.*` attributes (`gen_ai.system`, `gen_ai.usage.*`) for MCP/LLM tool invocations.

## 2. Span Implementation Guidelines

- **Status and Errors**: Set span status to `ERROR` and record the exception (`span.recordException`) when failures occur.
- **PII & Secret Hygiene**: Never attach raw passwords, tokens, connection secrets, SQLCipher keys, or unredacted PII to span attributes or metric labels.

```typescript
tracer.startActiveSpan("database.query", (span) => {
  try {
    span.setAttribute("db.system.name", "sqlite");
    const result = execute();
    span.setStatus({ code: SpanStatusCode.OK });
    return result;
  } catch (error) {
    span.recordException(error);
    span.setStatus({ code: SpanStatusCode.ERROR });
    throw error;
  } finally {
    span.end();
  }
});
```

## 3. Metrics & db-mcp Exposition Hygiene

- **RED Metrics**: Track Request rate, Error rate, and Duration histograms for percentile (`p50`/`p95`/`p99`) aggregation.
- **OTLP Cumulative Monotonic Sum Invariant**: Emit `CUMULATIVE` + `isMonotonic: true` only for values that strictly increase over the process lifetime; emit active connection/session counts as gauges.
- **db-mcp Streaming & Prometheus `/metrics`**:
  - In-memory summary is always available via the `sqlite://metrics` MCP resource (`text/yaml`).
  - Enable HTTP exposition via `--metrics-export prometheus` (or `METRICS_EXPORT=prometheus`), exposing `/metrics` on HTTP transport (`:3000/metrics` by default) or on the stdio metrics listener (`-p, --port <port>`, default `127.0.0.1:3105/metrics`).
  - Serve `Content-Type: text/plain; version=0.0.4; charset=utf-8`, escape `\`, `"`, and `\n` in label values, never emit empty metric headers, and restrict non-loopback listeners with `ALLOWED_HOSTS` / loopback Host validation.

## 4. Exporters & Infrastructure

- **OTLP Collector Routing**: Export telemetry via OTLP (gRPC or HTTP `:4318`) to an OpenTelemetry Collector or Datadog Agent rather than embedding vendor SDK credentials inside worker code.
- **Batching**: Use `BatchSpanProcessor` in production; reserve `SimpleSpanProcessor` for local debugging.
- **Container Host Resolution**: Use `${DD_REPORTED_HOSTNAME:-db-mcp-host}` and `host.docker.internal` (never hardcode machine-specific hostnames or host LAN/WSL vEthernet IPs in Compose/Prometheus templates).

## 5. Structured Logging & Audit Separation

- **Correlated JSON Logs**: Emit structured JSON logs to `stderr` (preserving MCP `stdout` JSON-RPC framing on stdio) with `trace_id` / `span_id` and `requestId` correlation.
- **Audit Logging**: Separate live audit trail writes (`--audit-log <path>` / `AUDIT_LOG`, `--audit-redact`, `--audit-reads`) from metric read-backs (`sqlite://metrics`, `sqlite_audit_search`). Protect OAuth tokens, audit paths (`ALLOWED_IO_ROOTS`), and config outputs against secret disclosure.

