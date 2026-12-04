/**
 * Core Query Input/Output Schemas & Dual Validation Pipelines
 *
 * Implements the Dual-Schema pattern for `sqlite_read_query` and
 * `sqlite_write_query`: pure `.strict()` `ZodObject` registration schemas
 * (`ReadQuerySchema`, `WriteQuerySchema`) preserve complete MCP JSON Schema
 * properties/descriptions without `.default()` clobbering or Code Mode coercions,
 * `*ValidationSchema` enforces strict literal Direct MCP input hygiene, and
 * `*CodeModeValidationSchema` preserves flexible Code Mode coercions behind
 * `context.isCodeMode === true`.
 */

import { z } from "zod";
import { isPlainZeroArgObject } from "../../../../utils/type-guards.js";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { RowRecordSchema } from "../common.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import {
  INVALID_CORE_QUERY_INPUT,
  coerceDirectCoreBindParams,
  coerceDirectCoreNumber,
  directCoreNullToUndefined,
  directCoreRegistrationNumber,
  directCoreRegistrationParams,
  preprocessReadQueryDirectInput,
  preprocessWriteQueryDirectInput,
} from "./queries-direct-preprocess.js";
import {
  coerceBindParams,
  coerceBoolean,
  coerceNumber,
  nullToUndefined,
  preprocessReadQueryInput,
  preprocessWriteQueryInput,
} from "./queries-preprocess.js";

export { coerceBindParams, coerceBoolean, coerceNumber };

const OptionalDirectCoreString = z.preprocess(
  directCoreNullToUndefined,
  z.string().optional(),
);

const OptionalDirectCoreRegistrationParams = z.preprocess(
  directCoreRegistrationParams,
  z
    .union([
      z.array(z.unknown()),
      z
        .record(z.string(), z.unknown())
        .refine((val) => isPlainZeroArgObject(val), {
          message: "params must be an array or plain object",
        }),
    ])
    .optional(),
);

const OptionalDirectCoreStream = z.preprocess(
  directCoreNullToUndefined,
  z.boolean().optional(),
);

const OptionalDirectCoreRegistrationChunkSize = z.preprocess(
  directCoreRegistrationNumber,
  z
    .number()
    .int()
    .min(1)
    .refine((n) => Number.isSafeInteger(n), {
      message: "chunkSize must be a safe positive integer",
    })
    .optional(),
);

const OptionalDirectCoreRegistrationLimit = z.preprocess(
  directCoreRegistrationNumber,
  z.number().int().min(1).max(2000).optional(),
);

const OptionalDirectCoreRegistrationExpectedVersion = z.preprocess(
  directCoreRegistrationNumber,
  z
    .number()
    .int({ message: "Must be an integer" })
    .min(1, { message: "expectedVersion must be at least 1" })
    .refine((n) => Number.isSafeInteger(n) && n < Number.MAX_SAFE_INTEGER, {
      message:
        "expectedVersion must be a safe integer less than MAX_SAFE_INTEGER",
    })
    .optional(),
);

const OptionalDirectCoreParams = buildValidatedPreprocessSchema(
  coerceDirectCoreBindParams,
  INVALID_CORE_QUERY_INPUT,
  z
    .union([z.array(z.unknown()), z.record(z.string(), z.unknown())])
    .optional(),
  "Invalid params: expected an array or plain object of bindable SQLite values",
).optional();

const OptionalDirectCoreChunkSize = buildValidatedPreprocessSchema(
  coerceDirectCoreNumber,
  INVALID_CORE_QUERY_INPUT,
  z
    .number()
    .int()
    .min(1)
    .refine((n) => Number.isSafeInteger(n), {
      message: "chunkSize must be a safe positive integer",
    })
    .optional(),
  "Invalid chunkSize: expected a safe positive integer",
).optional();

const DirectCoreLimitWithDefault = buildValidatedPreprocessSchema(
  coerceDirectCoreNumber,
  INVALID_CORE_QUERY_INPUT,
  z.number().int().min(1).max(2000).optional().default(50),
  "Invalid limit: expected an integer between 1 and 2000",
)
  .optional()
  .default(50);

const OptionalDirectCoreExpectedVersion = buildValidatedPreprocessSchema(
  coerceDirectCoreNumber,
  INVALID_CORE_QUERY_INPUT,
  z
    .number()
    .int({ message: "Must be an integer" })
    .min(1, { message: "expectedVersion must be at least 1" })
    .refine((n) => Number.isSafeInteger(n) && n < Number.MAX_SAFE_INTEGER, {
      message:
        "expectedVersion must be a safe integer less than MAX_SAFE_INTEGER",
    })
    .optional(),
  "Invalid expectedVersion: expected a safe positive integer",
).optional();

const OptionalCoreString = z.preprocess(nullToUndefined, z.string().optional());

const OptionalCoreParams = buildValidatedPreprocessSchema(
  coerceBindParams,
  INVALID_CORE_QUERY_INPUT,
  z
    .union([z.array(z.unknown()), z.record(z.string(), z.unknown())])
    .optional(),
  "Invalid params: expected an array, plain object, Set, Map, or JSON string of bindable SQLite values",
).optional();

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

const sharedDirectQueryStringAliases = {
  sql: OptionalDirectCoreString.describe("Alias for query"),
  statement: OptionalDirectCoreString.describe("Alias for query"),
  q: OptionalDirectCoreString.describe("Alias for query"),
  sqlQuery: OptionalDirectCoreString.describe("Alias for query"),
  sql_query: OptionalDirectCoreString.describe("Alias for query"),
};

const sharedDirectParamsAliases = {
  parameters: OptionalDirectCoreRegistrationParams.describe("Alias for params"),
  values: OptionalDirectCoreRegistrationParams.describe("Alias for params"),
  args: OptionalDirectCoreRegistrationParams.describe("Alias for params"),
  queryParams: OptionalDirectCoreRegistrationParams.describe("Alias for params"),
  query_params: OptionalDirectCoreRegistrationParams.describe("Alias for params"),
};

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_read_query`.
 * Pure top-level `.strict()` `ZodObject` with optional fields and no `.default()`
 * injectors or Code Mode coercions so `tools/list` exposes full JSON Schema and
 * Direct MCP validates literal inputs deterministically.
 */
export const ReadQuerySchema = z
  .object({
    query: OptionalDirectCoreString.describe(
      "SELECT query to execute (required unless provided via an alias)",
    ),
    ...sharedDirectQueryStringAliases,
    params: OptionalDirectCoreRegistrationParams.describe(
      "Query parameters for prepared statements (array or object)",
    ),
    ...sharedDirectParamsAliases,
    cursor: OptionalDirectCoreString.describe("Opaque cursor for pagination"),
    stream: OptionalDirectCoreStream.describe(
      "Stream results row-by-row via MCP progress notifications instead of returning all rows in the response. " +
        "Requires a progressToken in the request _meta. Falls back to normal behavior if unavailable. " +
        "The final response contains rowCount and metadata but not the rows themselves.",
    ),
    chunkSize: OptionalDirectCoreRegistrationChunkSize.describe(
      "When streaming, the number of rows to include in each progress notification chunk (default 10)",
    ),
    chunk_size: OptionalDirectCoreRegistrationChunkSize.describe(
      "Alias for chunkSize",
    ),
    limit: OptionalDirectCoreRegistrationLimit.describe(
      "Maximum number of rows to return (default: 50, max: 2000)",
    ),
    maxRows: OptionalDirectCoreRegistrationLimit.describe("Alias for limit"),
    max_rows: OptionalDirectCoreRegistrationLimit.describe("Alias for limit"),
    maxResults: OptionalDirectCoreRegistrationLimit.describe("Alias for limit"),
    max_results: OptionalDirectCoreRegistrationLimit.describe("Alias for limit"),
  })
  .strict();

export const ReadQueryDirectPostPreprocessSchema = z
  .object({
    query: z
      .string({
        error: (issue) =>
          issue.input === undefined
            ? "Query is required. Provide a valid SELECT, PRAGMA, EXPLAIN, or WITH statement."
            : "Query must be a SQL string.",
      })
      .refine((q) => q.trim().length > 0, {
        message:
          "Query cannot be empty. Provide a valid SELECT, PRAGMA, EXPLAIN, or WITH statement.",
      })
      .describe("SELECT query to execute"),
    params: OptionalDirectCoreParams.describe(
      "Query parameters for prepared statements (array or object)",
    ),
    cursor: OptionalDirectCoreString.describe("Opaque cursor for pagination"),
    stream: z
      .preprocess(
        directCoreNullToUndefined,
        z.boolean().optional().default(false),
      )
      .describe(
        "Stream results row-by-row via MCP progress notifications instead of returning all rows in the response. " +
          "Requires a progressToken in the request _meta. Falls back to normal behavior if unavailable. " +
          "The final response contains rowCount and metadata but not the rows themselves.",
      ),
    chunkSize: OptionalDirectCoreChunkSize.describe(
      "When streaming, the number of rows to include in each progress notification chunk (default 10)",
    ),
    limit: DirectCoreLimitWithDefault.describe(
      "Maximum number of rows to return (default: 50, max: 2000)",
    ),
  })
  .strict();

export const ReadQueryValidationSchema = buildValidatedPreprocessSchema(
  preprocessReadQueryDirectInput,
  INVALID_CORE_QUERY_INPUT,
  ReadQueryDirectPostPreprocessSchema,
  "Invalid parameters: expected a plain object with valid query parameters",
);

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

export const ReadQueryCodeModeValidationSchema = buildValidatedPreprocessSchema(
  preprocessReadQueryInput,
  INVALID_CORE_QUERY_INPUT,
  ReadQueryPostPreprocessSchema,
  "Invalid parameters: expected a plain object with valid query parameters",
);

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_write_query`.
 * Pure top-level `.strict()` `ZodObject` with optional fields and no `.default()`
 * injectors or Code Mode coercions so `tools/list` exposes full JSON Schema and
 * Direct MCP validates literal inputs deterministically.
 */
export const WriteQuerySchema = z
  .object({
    query: OptionalDirectCoreString.describe(
      "INSERT/UPDATE/DELETE query to execute (required unless provided via an alias)",
    ),
    ...sharedDirectQueryStringAliases,
    params: OptionalDirectCoreRegistrationParams.describe(
      "Query parameters for prepared statements (array or object)",
    ),
    ...sharedDirectParamsAliases,
    expectedVersion: OptionalDirectCoreRegistrationExpectedVersion.describe(
      "If set and rowsAffected is 0, throws ConflictError instead of returning silently. Use with manual WHERE _version = ? guards.",
    ),
    version: OptionalDirectCoreRegistrationExpectedVersion.describe(
      "Alias for expectedVersion",
    ),
    expected_version: OptionalDirectCoreRegistrationExpectedVersion.describe(
      "Alias for expectedVersion",
    ),
  })
  .strict();

export const WriteQueryDirectPostPreprocessSchema = z
  .object({
    query: z
      .string({
        error: (issue) =>
          issue.input === undefined
            ? "Query is required. Provide a valid INSERT, UPDATE, DELETE, or REPLACE statement."
            : "Query must be a SQL string.",
      })
      .refine((q) => q.trim().length > 0, {
        message:
          "Query cannot be empty. Provide a valid INSERT, UPDATE, DELETE, or REPLACE statement.",
      })
      .describe("INSERT/UPDATE/DELETE query to execute"),
    params: OptionalDirectCoreParams.describe(
      "Query parameters for prepared statements (array or object)",
    ),
    expectedVersion: OptionalDirectCoreExpectedVersion.describe(
      "If set and rowsAffected is 0, throws ConflictError instead of returning silently. Use with manual WHERE _version = ? guards.",
    ),
  })
  .strict();

export const WriteQueryValidationSchema = buildValidatedPreprocessSchema(
  preprocessWriteQueryDirectInput,
  INVALID_CORE_QUERY_INPUT,
  WriteQueryDirectPostPreprocessSchema,
  "Invalid parameters: expected a plain object with valid query parameters",
);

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

export const WriteQueryCodeModeValidationSchema = buildValidatedPreprocessSchema(
  preprocessWriteQueryInput,
  INVALID_CORE_QUERY_INPUT,
  WriteQueryPostPreprocessSchema,
  "Invalid parameters: expected a plain object with valid query parameters",
);

export type ReadQueryInput = z.infer<typeof ReadQueryPostPreprocessSchema>;
export type WriteQueryInput = z.infer<typeof WriteQueryPostPreprocessSchema>;
