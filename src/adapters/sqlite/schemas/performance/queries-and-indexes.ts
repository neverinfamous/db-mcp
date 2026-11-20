import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import {
  INVALID_EXPLAIN_CODE_MODE_INPUT,
  INVALID_EXPLAIN_DIRECT_INPUT,
  coerceExplainCodeModeBindParams,
  coerceExplainCodeModeString,
  preprocessExplainCodeModeInput,
  preprocessExplainDirectInput,
} from "./explain-preprocess.js";
import {
  INVALID_INDEX_HIT_RATE_CODE_MODE_INPUT,
  INVALID_INDEX_HIT_RATE_INPUT,
  preprocessIndexHitRateDirectParams,
  unwrapIndexHitRateInput,
} from "./index-hit-rate-preprocess.js";

export const nullToUndefined = (val: unknown): unknown =>
  val === null ? undefined : val;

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
// or Code Mode coercers so McpServer.normalizeObjectSchema() preserves properties, additionalProperties: false,
// and alias payloads in tools/list while Direct MCP validates literal inputs strictly.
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
        nullToUndefined,
        z
          .union([z.array(z.unknown()), z.record(z.string(), z.unknown())])
          .optional(),
      )
      .describe("Optional parameters for the query"),
    params: z
      .preprocess(
        nullToUndefined,
        z
          .union([z.array(z.unknown()), z.record(z.string(), z.unknown())])
          .optional(),
      )
      .describe("Alias for parameters"),
  })
  .strict();

/** Strict Direct MCP post-preprocessing schema for `sqlite_explain_query`. */
export const ExplainQueryDirectPostPreprocessSchema = z
  .object({
    query: z.string().optional().describe("The SQL query to explain"),
    sql: z.string().optional().describe("Alias for query"),
    statement: z.string().optional().describe("Alias for query"),
    parameters: z
      .union([z.array(z.unknown()), z.record(z.string(), z.unknown())])
      .optional()
      .describe("Optional parameters for the query"),
    params: z
      .union([z.array(z.unknown()), z.record(z.string(), z.unknown())])
      .optional()
      .describe("Alias for parameters"),
  })
  .strict();

const codeModeExplainStringSchema = buildValidatedPreprocessSchema(
  coerceExplainCodeModeString,
  INVALID_EXPLAIN_CODE_MODE_INPUT,
  z.string().optional(),
);

const codeModeExplainBindParamsSchema = buildValidatedPreprocessSchema(
  coerceExplainCodeModeBindParams,
  INVALID_EXPLAIN_CODE_MODE_INPUT,
  z.union([z.array(z.unknown()), z.record(z.string(), z.unknown())]).optional(),
);

/** Direct MCP handler-side validation schema for `sqlite_explain_query`. */
export const ExplainQueryValidationSchema = buildValidatedPreprocessSchema(
  preprocessExplainDirectInput,
  INVALID_EXPLAIN_DIRECT_INPUT,
  ExplainQueryDirectPostPreprocessSchema,
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_explain_query`. */
export const ExplainQueryCodeModePostPreprocessSchema = z
  .object({
    query: codeModeExplainStringSchema
      .optional()
      .describe("The SQL query to explain"),
    sql: codeModeExplainStringSchema.optional().describe("Alias for query"),
    statement: codeModeExplainStringSchema
      .optional()
      .describe("Alias for query"),
    parameters: codeModeExplainBindParamsSchema
      .optional()
      .describe("Optional parameters for the query"),
    params: codeModeExplainBindParamsSchema
      .optional()
      .describe("Alias for parameters"),
  })
  .strict();

/** Code Mode handler-side validation schema for `sqlite_explain_query`. */
export const ExplainQueryCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessExplainCodeModeInput,
    INVALID_EXPLAIN_CODE_MODE_INPUT,
    ExplainQueryCodeModePostPreprocessSchema,
  );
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
        nullToUndefined,
        z
          .union([z.array(z.unknown()), z.record(z.string(), z.unknown())])
          .optional(),
      )
      .describe("Optional parameters for the query"),
    params: z
      .preprocess(
        nullToUndefined,
        z
          .union([z.array(z.unknown()), z.record(z.string(), z.unknown())])
          .optional(),
      )
      .describe("Alias for parameters"),
  })
  .strict();

/** Strict Direct MCP post-preprocessing schema for `sqlite_query_cost`. */
export const QueryCostDirectPostPreprocessSchema = z
  .object({
    query: z.string().optional().describe("The SQL query to estimate cost for"),
    sql: z.string().optional().describe("Alias for query"),
    statement: z.string().optional().describe("Alias for query"),
    parameters: z
      .union([z.array(z.unknown()), z.record(z.string(), z.unknown())])
      .optional()
      .describe("Optional parameters for the query"),
    params: z
      .union([z.array(z.unknown()), z.record(z.string(), z.unknown())])
      .optional()
      .describe("Alias for parameters"),
  })
  .strict();

/** Direct MCP handler-side validation schema for `sqlite_query_cost`. */
export const QueryCostValidationSchema = buildValidatedPreprocessSchema(
  preprocessExplainDirectInput,
  INVALID_EXPLAIN_DIRECT_INPUT,
  QueryCostDirectPostPreprocessSchema,
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_query_cost`. */
export const QueryCostCodeModePostPreprocessSchema = z
  .object({
    query: codeModeExplainStringSchema
      .optional()
      .describe("The SQL query to estimate cost for"),
    sql: codeModeExplainStringSchema.optional().describe("Alias for query"),
    statement: codeModeExplainStringSchema
      .optional()
      .describe("Alias for query"),
    parameters: codeModeExplainBindParamsSchema
      .optional()
      .describe("Optional parameters for the query"),
    params: codeModeExplainBindParamsSchema
      .optional()
      .describe("Alias for parameters"),
  })
  .strict();

/** Code Mode handler-side validation schema for `sqlite_query_cost`. */
export const QueryCostCodeModeValidationSchema = buildValidatedPreprocessSchema(
  preprocessExplainCodeModeInput,
  INVALID_EXPLAIN_CODE_MODE_INPUT,
  QueryCostCodeModePostPreprocessSchema,
);
export type QueryCostInput = z.infer<typeof QueryCostValidationSchema>;

const regNullStr = z.preprocess(nullToUndefined, z.string().optional());
const regNullBool = z.preprocess(nullToUndefined, z.boolean().optional());
const cmBool = z.preprocess(coerceScalarBoolean, z.boolean().optional());

const indexHitRateRegStringFields = {
  table: regNullStr.describe("Optional table to filter by"),
  tableName: regNullStr.describe("Alias for table"),
  tbl: regNullStr.describe("Alias for table"),
  name: regNullStr.describe("Alias for table"),
  schema: regNullStr.describe("Optional database schema (default: main)"),
  database: regNullStr.describe("Alias for schema"),
  db: regNullStr.describe("Alias for schema"),
  alias: regNullStr.describe("Alias for schema"),
};

const indexHitRateDirectStringFields = {
  table: z.string().optional().describe("Optional table to filter by"),
  tableName: z.string().optional().describe("Alias for table"),
  tbl: z.string().optional().describe("Alias for table"),
  name: z.string().optional().describe("Alias for table"),
  schema: z
    .string()
    .optional()
    .describe("Optional database schema (default: main)"),
  database: z.string().optional().describe("Alias for schema"),
  db: z.string().optional().describe("Alias for schema"),
  alias: z.string().optional().describe("Alias for schema"),
};

// [INVARIANT] Keep registration schema as pure top-level .strict() ZodObject
// without field-level .default(...) or Code Mode coercers so MCP SDK tools/list
// exposes all properties and additionalProperties: false, and Direct MCP validates
// literal boolean/string inputs strictly.
export const IndexHitRateSchema = z
  .object({
    ...indexHitRateRegStringFields,
    excludeSystemIndexes: regNullBool.describe(
      "Exclude internal SQLite, FTS, and SpatiaLite system indexes",
    ),
    excludeSystem: regNullBool.describe("Alias for excludeSystemIndexes"),
    includeSystemIndexes: regNullBool.describe(
      "Inverted alias for excludeSystemIndexes",
    ),
    includeSystem: regNullBool.describe(
      "Inverted alias for excludeSystemIndexes",
    ),
  })
  .strict();

/** Strict Direct MCP post-preprocessing schema for `sqlite_index_hit_rate`. */
export const IndexHitRateDirectPostPreprocessSchema = z
  .object({
    ...indexHitRateDirectStringFields,
    excludeSystemIndexes: z
      .boolean()
      .optional()
      .describe("Exclude internal SQLite, FTS, and SpatiaLite system indexes"),
    excludeSystem: z
      .boolean()
      .optional()
      .describe("Alias for excludeSystemIndexes"),
    includeSystemIndexes: z
      .boolean()
      .optional()
      .describe("Inverted alias for excludeSystemIndexes"),
    includeSystem: z
      .boolean()
      .optional()
      .describe("Inverted alias for excludeSystemIndexes"),
  })
  .strict();

/** Direct MCP handler-side validation schema for `sqlite_index_hit_rate`. */
export const IndexHitRateDirectValidationSchema = buildValidatedPreprocessSchema(
  preprocessIndexHitRateDirectParams,
  INVALID_INDEX_HIT_RATE_INPUT,
  IndexHitRateDirectPostPreprocessSchema,
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_index_hit_rate`. */
export const IndexHitRateCodeModePostPreprocessSchema = z
  .object({
    ...indexHitRateRegStringFields,
    excludeSystemIndexes: cmBool.describe(
      "Exclude internal SQLite, FTS, and SpatiaLite system indexes",
    ),
    excludeSystem: cmBool.describe("Alias for excludeSystemIndexes"),
    includeSystemIndexes: cmBool.describe(
      "Inverted alias for excludeSystemIndexes",
    ),
    includeSystem: cmBool.describe("Inverted alias for excludeSystemIndexes"),
  })
  .strict();

/** Code Mode handler-side validation schema for `sqlite_index_hit_rate`. */
export const IndexHitRateValidationSchema = buildValidatedPreprocessSchema(
  unwrapIndexHitRateInput,
  INVALID_INDEX_HIT_RATE_CODE_MODE_INPUT,
  IndexHitRateCodeModePostPreprocessSchema,
);
export const IndexHitRateCodeModeValidationSchema = IndexHitRateValidationSchema;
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
