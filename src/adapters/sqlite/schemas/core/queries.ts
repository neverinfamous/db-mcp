/**
 * Core Query Input/Output Schemas & Basic Coercion Helpers
 *
 * Implements the Dual-Schema pattern for `sqlite_read_query` and
 * `sqlite_write_query`: pure `.strict()` `ZodObject` registration schemas
 * (`ReadQuerySchema`, `WriteQuerySchema`) preserve complete MCP JSON Schema
 * properties/descriptions without `.default()` clobbering, while
 * `*ValidationSchema` pipelines normalize aliases and reject non-plain objects.
 */

import { z } from "zod";
import { RowRecordSchema } from "../common.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import {
  coerceBindParams,
  coerceBoolean,
  coerceNumber,
  nullToUndefined,
  preprocessReadQueryInput,
  preprocessWriteQueryInput,
} from "./queries-preprocess.js";

export { coerceBindParams, coerceBoolean, coerceNumber };

const OptionalCoreString = z.preprocess(nullToUndefined, z.string().optional());

const OptionalCoreParams = z.preprocess(
  coerceBindParams,
  z
    .union([z.array(z.unknown()), z.record(z.string(), z.unknown())])
    .optional(),
);

const OptionalCoreStream = z.preprocess(coerceBoolean, z.boolean().optional());

const OptionalCoreChunkSize = z.preprocess(
  coerceNumber,
  z
    .number()
    .int()
    .min(1)
    .refine((n) => Number.isSafeInteger(n), {
      message: "chunkSize must be a safe positive integer",
    })
    .optional(),
);

const OptionalCoreLimit = z.preprocess(
  coerceNumber,
  z.number().int().min(1).max(2000).optional(),
);

const OptionalCoreExpectedVersion = z.preprocess(
  coerceNumber,
  z
    .number()
    .int()
    .min(1)
    .refine((n) => Number.isSafeInteger(n) && n < Number.MAX_SAFE_INTEGER, {
      message:
        "expectedVersion must be a safe integer less than MAX_SAFE_INTEGER",
    })
    .optional(),
);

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

const sharedQueryStringAliases = {
  sql: OptionalCoreString.describe("Alias for query"),
  statement: OptionalCoreString.describe("Alias for query"),
  q: OptionalCoreString.describe("Alias for query"),
  sqlQuery: OptionalCoreString.describe("Alias for query"),
  sql_query: OptionalCoreString.describe("Alias for query"),
};

const sharedParamsAliases = {
  parameters: OptionalCoreParams.describe("Alias for params"),
  values: OptionalCoreParams.describe("Alias for params"),
  args: OptionalCoreParams.describe("Alias for params"),
  queryParams: OptionalCoreParams.describe("Alias for params"),
  query_params: OptionalCoreParams.describe("Alias for params"),
};

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_read_query`.
 * Pure top-level `.strict()` `ZodObject` with optional fields and no `.default()`
 * injectors so `tools/list` exposes full JSON Schema and SDK pre-parse never
 * rejects or clobbers documented aliases.
 */
export const ReadQuerySchema = z
  .object({
    query: OptionalCoreString.describe(
      "SELECT query to execute (required unless provided via an alias)",
    ),
    ...sharedQueryStringAliases,
    params: OptionalCoreParams.describe(
      "Query parameters for prepared statements (array or object)",
    ),
    ...sharedParamsAliases,
    cursor: OptionalCoreString.describe("Opaque cursor for pagination"),
    stream: OptionalCoreStream.describe(
      "Stream results row-by-row via MCP progress notifications instead of returning all rows in the response. " +
        "Requires a progressToken in the request _meta. Falls back to normal behavior if unavailable. " +
        "The final response contains rowCount and metadata but not the rows themselves.",
    ),
    chunkSize: OptionalCoreChunkSize.describe(
      "When streaming, the number of rows to include in each progress notification chunk (default 10)",
    ),
    chunk_size: OptionalCoreChunkSize.describe("Alias for chunkSize"),
    limit: OptionalCoreLimit.describe(
      "Maximum number of rows to return (default: 50, max: 2000)",
    ),
    maxRows: OptionalCoreLimit.describe("Alias for limit"),
    max_rows: OptionalCoreLimit.describe("Alias for limit"),
    maxResults: OptionalCoreLimit.describe("Alias for limit"),
    max_results: OptionalCoreLimit.describe("Alias for limit"),
  })
  .strict();

export const ReadQueryPostPreprocessSchema = z
  .object({
    query: z
      .string({
        error: (issue) =>
          issue.input === undefined
            ? "Query is required. Provide a valid SELECT, PRAGMA, EXPLAIN, or WITH statement."
            : "Query must be a SQL string.",
      })
      .describe("SELECT query to execute"),
    params: OptionalCoreParams.describe(
      "Query parameters for prepared statements (array or object)",
    ),
    cursor: OptionalCoreString.describe("Opaque cursor for pagination"),
    stream: z
      .preprocess(coerceBoolean, z.boolean().optional().default(false))
      .describe(
        "Stream results row-by-row via MCP progress notifications instead of returning all rows in the response. " +
          "Requires a progressToken in the request _meta. Falls back to normal behavior if unavailable. " +
          "The final response contains rowCount and metadata but not the rows themselves.",
      ),
    chunkSize: OptionalCoreChunkSize.describe(
      "When streaming, the number of rows to include in each progress notification chunk (default 10)",
    ),
    limit: z
      .preprocess(
        coerceNumber,
        z.number().int().min(1).max(2000).optional().default(50),
      )
      .describe("Maximum number of rows to return (default: 50, max: 2000)"),
  })
  .strict();

export const ReadQueryValidationSchema = z.preprocess(
  preprocessReadQueryInput,
  ReadQueryPostPreprocessSchema,
);

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_write_query`.
 * Pure top-level `.strict()` `ZodObject` with optional fields and no `.default()`
 * injectors so `tools/list` exposes full JSON Schema and SDK pre-parse never
 * rejects or clobbers documented aliases.
 */
export const WriteQuerySchema = z
  .object({
    query: OptionalCoreString.describe(
      "INSERT/UPDATE/DELETE query to execute (required unless provided via an alias)",
    ),
    ...sharedQueryStringAliases,
    params: OptionalCoreParams.describe(
      "Query parameters for prepared statements (array or object)",
    ),
    ...sharedParamsAliases,
    expectedVersion: OptionalCoreExpectedVersion.describe(
      "If set and rowsAffected is 0, throws ConflictError instead of returning silently. Use with manual WHERE _version = ? guards.",
    ),
    version: OptionalCoreExpectedVersion.describe("Alias for expectedVersion"),
    expected_version: OptionalCoreExpectedVersion.describe(
      "Alias for expectedVersion",
    ),
  })
  .strict();

export const WriteQueryPostPreprocessSchema = z
  .object({
    query: z
      .string({
        error: (issue) =>
          issue.input === undefined
            ? "Query is required. Provide a valid INSERT, UPDATE, DELETE, or REPLACE statement."
            : "Query must be a SQL string.",
      })
      .describe("INSERT/UPDATE/DELETE query to execute"),
    params: OptionalCoreParams.describe(
      "Query parameters for prepared statements (array or object)",
    ),
    expectedVersion: z
      .preprocess(
        coerceNumber,
        z
          .number()
          .int({ message: "Must be an integer" })
          .min(1, { message: "expectedVersion must be at least 1" })
          .refine(
            (n) => Number.isSafeInteger(n) && n < Number.MAX_SAFE_INTEGER,
            {
              message:
                "expectedVersion must be a safe integer less than MAX_SAFE_INTEGER",
            },
          )
          .optional(),
      )
      .describe(
        "If set and rowsAffected is 0, throws ConflictError instead of returning silently. Use with manual WHERE _version = ? guards.",
      ),
  })
  .strict();

export const WriteQueryValidationSchema = z.preprocess(
  preprocessWriteQueryInput,
  WriteQueryPostPreprocessSchema,
);

export type ReadQueryInput = z.infer<typeof ReadQueryPostPreprocessSchema>;
export type WriteQueryInput = z.infer<typeof WriteQueryPostPreprocessSchema>;
