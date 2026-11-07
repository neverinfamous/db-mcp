/**
 * Core Query Input/Output Schemas & Basic Coercion Helpers
 */

import { z } from "zod";
import { RowRecordSchema } from "../common.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { resolveAliasesMoved } from "../../types.js";
import { isRecord } from "../../../../utils/type-guards.js";

export const coerceNumber = (val: unknown): unknown => {
  if (val === null) return undefined;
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
    if (/^[+-]?0[xbo]/i.test(trimmed)) return val;
    const num = Number(trimmed);
    if (isNaN(num)) return val;
    return Object.is(num, -0) ? 0 : num;
  }
  return val;
};

/**
 * sqlite_read_query output
 */
export const ReadQueryOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    rows: z.array(RowRecordSchema).optional(),
    nextCursor: z.string().optional(),
    executionTimeMs: z.number().optional(),
    streamed: z.boolean().optional(),
    chunksEmitted: z.number().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_write_query output
 */
export const WriteQueryOutputSchema = z
  .object({
    success: z.boolean(),
    rowsAffected: z.number().optional(),
    rows: z.array(RowRecordSchema).optional(),
    executionTimeMs: z.number().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_count output
 */
export const CountOutputSchema = z
  .object({
    success: z.boolean(),
    count: z.number().optional(),
    executionTimeMs: z.number().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * sqlite_exists output
 */
export const ExistsOutputSchema = z
  .object({
    success: z.boolean(),
    exists: z.boolean().optional(),
    executionTimeMs: z.number().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * Date Math output
 */
export const DateMathOutputSchema = z
  .object({
    success: z.boolean(),
    rows: z.array(z.record(z.string(), z.unknown())).optional(),
    count: z.number().optional(),
    executionTimeMs: z.number().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const coerceBoolean = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "number") {
    if (val === 1) return true;
    if (val === 0) return false;
  }
  if (typeof val === "bigint") {
    if (val === 1n) return true;
    if (val === 0n) return false;
  }
  if (typeof val === "string") {
    const lower = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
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
  return val;
};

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
        if (Array.isArray(parsed) || isRecord(parsed)) {
          return parsed;
        }
      } catch {
        // Leave as original string so Zod rejects invalid JSON string for params
      }
    }
  }
  return val;
};

export const ReadQuerySchema = z.preprocess(
  (val) => {
    const resolved = resolveAliasesMoved(val, {
      sql: "query",
      statement: "query",
      parameters: "params",
      values: "params",
      args: "params",
      queryParams: "params",
      query_params: "params",
      maxRows: "limit",
      max_rows: "limit",
      maxResults: "limit",
      max_results: "limit",
      chunk_size: "chunkSize",
    });
    if (isRecord(resolved)) {
      const target: Record<string, unknown> = { ...resolved };
      if (target["sql"] === null) delete target["sql"];
      if (target["params"] === null) delete target["params"];
      if (target["cursor"] === null) delete target["cursor"];
      if (target["stream"] === null) delete target["stream"];
      if (target["chunkSize"] === null) delete target["chunkSize"];
      if (target["limit"] === null) delete target["limit"];
      return target;
    }
    return resolved;
  },
  z.object({
    query: z.string().default("").describe("SELECT query to execute"),
    sql: z.string().optional().describe("Alias for query"),
    params: z
      .preprocess(
        coerceBindParams,
        z
          .union([z.array(z.unknown()), z.record(z.string(), z.unknown())])
          .optional(),
      )
      .describe("Query parameters for prepared statements (array or object)"),
    cursor: z.string().optional().describe("Opaque cursor for pagination"),
    stream: z.preprocess(
      coerceBoolean,
      z.boolean()
        .optional()
        .default(false),
    ).describe(
      "Stream results row-by-row via MCP progress notifications instead of returning all rows in the response. " +
        "Requires a progressToken in the request _meta. Falls back to normal behavior if unavailable. " +
        "The final response contains rowCount and metadata but not the rows themselves.",
    ),
    chunkSize: z.preprocess(
      coerceNumber,
      z.number()
        .int()
        .positive()
        .optional(),
    ).describe(
      "When streaming, the number of rows to include in each progress notification chunk (default 10)",
    ),
    limit: z
      .preprocess(
        coerceNumber,
        z.number().int().min(1).max(2000).optional().default(50),
      )
      .describe("Maximum number of rows to return (default: 50, max: 2000)"),
  }),
);

export const WriteQuerySchema = z.preprocess(
  (val) => {
    const resolved = resolveAliasesMoved(val, {
      sql: "query",
      statement: "query",
      parameters: "params",
      values: "params",
      args: "params",
      queryParams: "params",
      query_params: "params",
      version: "expectedVersion",
      expected_version: "expectedVersion",
    });
    if (isRecord(resolved)) {
      const target: Record<string, unknown> = { ...resolved };
      if (target["sql"] === null) delete target["sql"];
      if (target["params"] === null) delete target["params"];
      if (target["expectedVersion"] === null) delete target["expectedVersion"];
      return target;
    }
    return resolved;
  },
  z.object({
    query: z.string().default("").describe("INSERT/UPDATE/DELETE query to execute"),
    sql: z.string().optional().describe("Alias for query"),
    params: z
      .preprocess(
        coerceBindParams,
        z
          .union([z.array(z.unknown()), z.record(z.string(), z.unknown())])
          .optional(),
      )
      .describe("Query parameters for prepared statements (array or object)"),
    expectedVersion: z.preprocess(
      coerceNumber,
      z
        .number()
        .refine((n) => Number.isInteger(n), { message: "Must be an integer" })
        .refine((n) => n >= 1, {
          message: "expectedVersion must be at least 1",
        })
        .refine(
          (n) => Number.isSafeInteger(n) && n < Number.MAX_SAFE_INTEGER,
          {
            message:
              "expectedVersion must be a safe integer less than MAX_SAFE_INTEGER",
          },
        )
        .optional()
        .describe(
          "If set and rowsAffected is 0, throws ConflictError instead of returning silently. Use with manual WHERE _version = ? guards.",
        ),
    ),
  }),
);

export type ReadQueryInput = z.infer<typeof ReadQuerySchema>;
export type WriteQueryInput = z.infer<typeof WriteQuerySchema>;
