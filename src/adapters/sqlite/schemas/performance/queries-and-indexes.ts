import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import {
  preprocessIndexHitRateDirectParams,
  unwrapIndexHitRateInput,
} from "./index-hit-rate-preprocess.js";

export const nullToUndefined = (val: unknown): unknown =>
  val === null ? undefined : val;

export const coerceBindParams = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    return Array.from(val as Iterable<unknown>);
  }
  if (
    val instanceof Map ||
    Object.prototype.toString.call(val) === "[object Map]"
  ) {
    return Object.fromEntries(val as Iterable<[unknown, unknown]>);
  }
  if (
    ArrayBuffer.isView(val) &&
    !(val instanceof DataView) &&
    !(typeof Buffer !== "undefined" && Buffer.isBuffer(val)) &&
    !(val instanceof Uint8Array)
  ) {
    return Array.from(val as unknown as ArrayLike<unknown>);
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (
      (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
      (trimmed.startsWith("{") && trimmed.endsWith("}"))
    ) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (
          Array.isArray(parsed) ||
          (typeof parsed === "object" && parsed !== null)
        ) {
          return parsed;
        }
      } catch {
        // Leave as original string so Zod rejects invalid JSON string for parameters
      }
    }
  }
  return val;
};

export const coerceNumber = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    val = Array.from(val as Iterable<unknown>);
  }
  if (Array.isArray(val)) {
    if (val.length === 0) return undefined;
    if (val.length === 1) return coerceNumber(val[0]);
    return val;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "bigint") {
    if (
      val >= BigInt(Number.MIN_SAFE_INTEGER) &&
      val <= BigInt(Number.MAX_SAFE_INTEGER)
    ) {
      return Number(val);
    }
    return val;
  }
  if (typeof val === "string") {
    const trimmed = val
      .trim()
      .replace(/^([`"'])(.*)\1$/, "$2")
      .trim();
    if (trimmed === "") return undefined;
    if (!/^[-+]?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?$/.test(trimmed)) return val;
    const num = Number(trimmed);
    return Number.isFinite(num) ? (Object.is(num, -0) ? 0 : num) : val;
  }
  return val;
};

export const coerceScalarNumber = (val: unknown): unknown => {
  if (val === null || val === undefined) return undefined;
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "bigint") {
    if (
      val >= BigInt(Number.MIN_SAFE_INTEGER) &&
      val <= BigInt(Number.MAX_SAFE_INTEGER)
    ) {
      return Number(val);
    }
    return val;
  }
  if (typeof val === "string") {
    const trimmed = val
      .trim()
      .replace(/^([`"'])(.*)\1$/, "$2")
      .trim();
    if (!/^[-+]?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?$/.test(trimmed)) return val;
    const num = Number(trimmed);
    return Number.isFinite(num) ? (Object.is(num, -0) ? 0 : num) : val;
  }
  return val;
};

export const coerceScalarBoolean = (val: unknown): unknown => {
  if (val === null || val === undefined) return undefined;
  if (typeof val === "boolean") return val;
  if (typeof val === "number") {
    if (val === 1) return true;
    if (val === 0) return false;
    return val;
  }
  if (typeof val === "bigint") {
    if (val === 1n) return true;
    if (val === 0n) return false;
    return val;
  }
  if (typeof val === "string") {
    const lower = val
      .trim()
      .replace(/^([`"'])(.*)\1$/, "$2")
      .trim()
      .toLowerCase();
    if (lower === "true" || lower === "1" || lower === "yes" || lower === "on")
      return true;
    if (
      lower === "false" ||
      lower === "0" ||
      lower === "no" ||
      lower === "off"
    )
      return false;
  }
  return val;
};

export const coerceBoolean = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    val = Array.from(val as Iterable<unknown>);
  }
  if (Array.isArray(val)) {
    if (val.length === 0) return undefined;
    if (val.length === 1) return coerceBoolean(val[0]);
    return val;
  }
  if (typeof val === "string") {
    const lower = val
      .trim()
      .replace(/^([`"'])(.*)\1$/, "$2")
      .trim()
      .toLowerCase();
    if (lower === "") return undefined;
    if (lower === "true" || lower === "1" || lower === "yes" || lower === "on")
      return true;
    if (
      lower === "false" ||
      lower === "0" ||
      lower === "no" ||
      lower === "off"
    )
      return false;
  }
  if (typeof val === "number") {
    if (val === 1) return true;
    if (val === 0) return false;
  }
  if (typeof val === "bigint") {
    if (val === 1n) return true;
    if (val === 0n) return false;
  }
  return val;
};

// =============================================================================
// Performance Query & Index Inputs
// =============================================================================

// [INVARIANT]: Keep top-level registration schemas as pure .strict() ZodObjects with zero .default(...)
// so McpServer.normalizeObjectSchema() preserves properties, additionalProperties: false, and alias payloads in tools/list.
// Companion *ValidationSchema exports apply handler-side defaults after alias normalization.
export const ExplainQuerySchema = z
  .object({
    query: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("The SQL query to explain"),
    sql: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for query"),
    statement: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for query"),
    parameters: z
      .preprocess(
        coerceBindParams,
        z
          .union([z.array(z.unknown()), z.record(z.string(), z.unknown())])
          .optional(),
      )
      .describe("Optional parameters for the query"),
    params: z
      .preprocess(
        coerceBindParams,
        z
          .union([z.array(z.unknown()), z.record(z.string(), z.unknown())])
          .optional(),
      )
      .describe("Alias for parameters"),
  })
  .strict();

export const ExplainQueryValidationSchema = ExplainQuerySchema.extend({
  query: z
    .preprocess(nullToUndefined, z.string().default(""))
    .describe("The SQL query to explain"),
}).strict();
export type ExplainQueryInput = z.infer<typeof ExplainQueryValidationSchema>;

export const QueryCostSchema = z
  .object({
    query: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("The SQL query to estimate cost for"),
    sql: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for query"),
    statement: z
      .preprocess(nullToUndefined, z.string().optional())
      .describe("Alias for query"),
    parameters: z
      .preprocess(
        coerceBindParams,
        z
          .union([z.array(z.unknown()), z.record(z.string(), z.unknown())])
          .optional(),
      )
      .describe("Optional parameters for the query"),
    params: z
      .preprocess(
        coerceBindParams,
        z
          .union([z.array(z.unknown()), z.record(z.string(), z.unknown())])
          .optional(),
      )
      .describe("Alias for parameters"),
  })
  .strict();

export const QueryCostValidationSchema = QueryCostSchema.extend({
  query: z
    .preprocess(nullToUndefined, z.string().default(""))
    .describe("The SQL query to estimate cost for"),
}).strict();
export type QueryCostInput = z.infer<typeof QueryCostValidationSchema>;

// [INVARIANT] Keep registration schema as top-level ZodObject (.strict()) so
// MCP SDK tools/list exposes all properties and additionalProperties: false.
export const IndexHitRateSchema = z
  .object({
    table: z.preprocess(nullToUndefined, z.string().optional()).describe("Optional table to filter by"),
    tableName: z.preprocess(nullToUndefined, z.string().optional()).describe("Alias for table"),
    tbl: z.preprocess(nullToUndefined, z.string().optional()).describe("Alias for table"),
    name: z.preprocess(nullToUndefined, z.string().optional()).describe("Alias for table"),
    schema: z.preprocess(nullToUndefined, z.string().optional()).describe("Optional database schema (default: main)"),
    database: z.preprocess(nullToUndefined, z.string().optional()).describe("Alias for schema"),
    db: z.preprocess(nullToUndefined, z.string().optional()).describe("Alias for schema"),
    alias: z.preprocess(nullToUndefined, z.string().optional()).describe("Alias for schema"),
    excludeSystemIndexes: z
      .preprocess(coerceScalarBoolean, z.boolean().optional())
      .describe("Exclude internal SQLite, FTS, and SpatiaLite system indexes"),
    excludeSystem: z
      .preprocess(coerceScalarBoolean, z.boolean().optional())
      .describe("Alias for excludeSystemIndexes"),
    includeSystemIndexes: z
      .preprocess(coerceScalarBoolean, z.boolean().optional())
      .describe("Inverted alias for excludeSystemIndexes"),
    includeSystem: z
      .preprocess(coerceScalarBoolean, z.boolean().optional())
      .describe("Inverted alias for excludeSystemIndexes"),
  })
  .strict();
export const IndexHitRateDirectValidationSchema = z.preprocess(
  preprocessIndexHitRateDirectParams,
  IndexHitRateSchema,
);
export const IndexHitRateValidationSchema = z.preprocess(
  unwrapIndexHitRateInput,
  IndexHitRateSchema,
);
export type IndexHitRateInput = z.infer<typeof IndexHitRateSchema>;

// =============================================================================
// Performance Query & Index Outputs
// =============================================================================

export const PerformanceExplainQueryOutputSchema = z
  .object({
    success: z.boolean(),
    query: z.string().optional(),
    plan: z.array(z.record(z.string(), z.unknown())).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const PerformanceQueryCostOutputSchema = z
  .object({
    success: z.boolean(),
    query: z.string().optional(),
    estimatedRows: z.number().optional(),
    cost: z.number().optional(),
    plan: z.array(z.record(z.string(), z.unknown())).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const PerformanceIndexHitRateOutputSchema = z
  .object({
    success: z.boolean(),
    hitRates: z
      .array(
        z.object({
          table: z.string().nullable().optional(),
          index: z.string().nullable().optional(),
          stat: z.string().nullable().optional(),
        }),
      )
      .optional(),
    message: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);
