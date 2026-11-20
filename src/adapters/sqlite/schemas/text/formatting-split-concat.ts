import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import {
  DirectRegBooleanOptional,
  DirectRegConditionsOptional,
  DirectRegNumberOptional,
  DirectRegStringOptional,
  DirectRegStringOrArrayOptional,
} from "./regex.js";
import { splitUnquotedBySep } from "./regex-codemode-helpers.js";
import {
  INVALID_SPLIT_CONCAT_INPUT,
  preprocessConcatDirectParams,
  preprocessSplitDirectParams,
} from "./split-concat-direct-preprocess.js";
import {
  preprocessConcatToolInput,
  preprocessSplitToolInput,
} from "./split-concat-preprocess.js";

export {
  INVALID_SPLIT_CONCAT_INPUT,
  extractDirectConcatDottedContext,
  extractDirectSplitDottedContext,
  preprocessConcatDirectParams,
  preprocessSplitDirectParams,
} from "./split-concat-direct-preprocess.js";
export {
  preprocessConcatToolInput,
  preprocessSplitToolInput,
} from "./split-concat-preprocess.js";

const unwrapSingleElement = (val: unknown): unknown => {
  if (val instanceof Set || Object.prototype.toString.call(val) === "[object Set]") {
    const arr = Array.from(val as Iterable<unknown>);
    return arr.length === 1 ? arr[0] : val;
  }
  return Array.isArray(val) && val.length === 1 ? (val as unknown[])[0] : val;
};

export const coerceNumber = (rawVal: unknown): unknown => {
  const val = unwrapSingleElement(rawVal);
  if (val === null) return undefined;
  if (typeof val === "number") {
    return Number.isFinite(val)
      ? Object.is(val, -0)
        ? 0
        : val
      : String(val);
  }
  if (typeof val === "bigint") {
    if (
      val >= BigInt(Number.MIN_SAFE_INTEGER) &&
      val <= BigInt(Number.MAX_SAFE_INTEGER)
    ) {
      return Number(val);
    }
    return String(val);
  }
  if (typeof val === "string") {
    const trimmed = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim();
    if (trimmed === "") return undefined;
    if (!/^[+-]?\d+$/.test(trimmed)) return val;
    const num = Number(trimmed);
    return Number.isSafeInteger(num) ? (Object.is(num, -0) ? 0 : num) : val;
  }
  return val;
};

export const coerceBoolean = (rawVal: unknown): unknown => {
  const val = unwrapSingleElement(rawVal);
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
    if (
      lower === "true" ||
      lower === "1" ||
      lower === "yes" ||
      lower === "on"
    )
      return true;
    if (
      lower === "false" ||
      lower === "0" ||
      lower === "no" ||
      lower === "off"
    )
      return false;
    if (lower === "") return undefined;
  }
  return val;
};

export const nullToUndefined = (val: unknown): unknown =>
  val === null ? undefined : val;

export const splitTopLevelCommaList = (input: string): string[] =>
  splitUnquotedBySep(input, ",");

export const coerceConcatColumns = (val: unknown): unknown => {
  if (
    val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]"
  ) {
    return Array.from(val as Iterable<unknown>);
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return [val];
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return parsed;
      } catch {
        /* ignore */
      }
    }
    if (trimmed.includes(",")) {
      const splitParts = splitTopLevelCommaList(trimmed);
      if (splitParts.length > 1) {
        return splitParts;
      }
    }
    return [val];
  }
  return val;
};

export const TextNormalizeOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    rows: z
      .array(
        z.object({
          rowid: z.union([z.number(), z.string()]),
          original: z.string().nullable().optional(),
          normalized: z.string().nullable(),
          matches: z.boolean().optional(),
        }),
      )
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const TextSplitOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    rows: z
      .array(
        z.object({
          rowid: z.union([z.number(), z.string()]),
          parts: z.array(z.string()),
        }),
      )
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const TextConcatOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    rows: z
      .array(
        z.object({
          rowid: z.union([z.number(), z.string()]),
          value: z.string(),
        }),
      )
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const TextStringOptional = z.preprocess(nullToUndefined, z.string().optional());
export const TextStringOrArrayOptional = z.preprocess(
  nullToUndefined,
  z.union([z.string(), z.array(z.string())]).optional(),
);
export const TextNonNegativeIntOptional = z.preprocess(
  coerceNumber,
  z.number().int().min(0).optional(),
);
export const TextLimitOptional = z.preprocess(
  coerceNumber,
  z.number().int().min(1).max(10000).optional(),
);
const TextMaxSplitsOptional = z.preprocess(
  coerceNumber,
  z.number().int().min(1).max(1000).optional(),
);
export const TextConditionsOptional = z.preprocess(
  normalizeConditions,
  z
    .array(WhereConditionSchema)
    .min(1, "conditions cannot be empty when provided")
    .optional(),
);

export const sharedSplitConcatRegistrationFields = {
  table: TextStringOptional.describe("Table name"),
  tableName: TextStringOptional.describe("Legacy alias for table"),
  name: TextStringOptional.describe("Alias for table"),
  tbl: TextStringOptional.describe("Alias for table"),
  schema: TextStringOptional.describe(
    "Optional database schema alias (e.g., 'main', 'temp', or attached database)",
  ),
  database: TextStringOptional.describe("Alias for schema"),
  db: TextStringOptional.describe("Alias for schema"),
  alias: TextStringOptional.describe("Alias for schema"),
  conditions: TextConditionsOptional.describe("Optional WHERE conditions"),
  condition: z.unknown().optional().describe("Alias for conditions"),
  filter: z.unknown().optional().describe("Alias for conditions"),
  whereClause: TextStringOptional.describe("Deprecated: Use conditions instead"),
  where: z.unknown().optional().describe("Alias for whereClause or conditions"),
  limit: TextLimitOptional.describe("Maximum number of rows to return"),
  maxResults: TextLimitOptional.describe("Alias for limit"),
  maxRows: TextLimitOptional.describe("Alias for limit"),
  topK: TextLimitOptional.describe("Alias for limit"),
  offset: TextNonNegativeIntOptional.describe("Offset for pagination"),
  skip: TextNonNegativeIntOptional.describe("Alias for offset"),
};

const sharedDirectSplitConcatRegistrationFields = {
  table: DirectRegStringOptional.describe("Table name"),
  tableName: DirectRegStringOptional.describe("Legacy alias for table"),
  name: DirectRegStringOptional.describe("Alias for table"),
  tbl: DirectRegStringOptional.describe("Alias for table"),
  schema: DirectRegStringOptional.describe(
    "Optional database schema alias (e.g., 'main', 'temp', or attached database)",
  ),
  database: DirectRegStringOptional.describe("Alias for schema"),
  db: DirectRegStringOptional.describe("Alias for schema"),
  alias: DirectRegStringOptional.describe("Alias for schema"),
  conditions: DirectRegConditionsOptional.describe("Optional WHERE conditions"),
  condition: z.unknown().optional().describe("Alias for conditions"),
  filter: z.unknown().optional().describe("Alias for conditions"),
  whereClause: DirectRegStringOptional.describe(
    "Deprecated: Use conditions instead",
  ),
  where: z.unknown().optional().describe("Alias for whereClause or conditions"),
  limit: DirectRegNumberOptional.describe("Maximum number of rows to return"),
  maxResults: DirectRegNumberOptional.describe("Alias for limit"),
  maxRows: DirectRegNumberOptional.describe("Alias for limit"),
  topK: DirectRegNumberOptional.describe("Alias for limit"),
  offset: DirectRegNumberOptional.describe("Offset for pagination"),
  skip: DirectRegNumberOptional.describe("Alias for offset"),
};

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_text_split`.
 * Top-level `.strict()` ZodObject with optional fields, no `.default(...)`
 * injectors, and no domain bounds so `tools/list` exposes full JSON Schema
 * and handler validation produces structured domain errors.
 */
export const TextSplitSchema = z
  .object({
    ...sharedDirectSplitConcatRegistrationFields,
    column: DirectRegStringOptional.describe("Column to split"),
    columnName: DirectRegStringOptional.describe("Legacy alias for column"),
    col: DirectRegStringOptional.describe("Alias for column"),
    field: DirectRegStringOptional.describe("Alias for column"),
    columns: DirectRegStringOrArrayOptional.describe("Alias for column"),
    columnNames: DirectRegStringOrArrayOptional.describe("Alias for column"),
    cols: DirectRegStringOrArrayOptional.describe("Alias for column"),
    fields: DirectRegStringOrArrayOptional.describe("Alias for column"),
    delimiter: DirectRegStringOptional.describe("Delimiter string"),
    delim: DirectRegStringOptional.describe("Alias for delimiter"),
    sep: DirectRegStringOptional.describe("Alias for delimiter"),
    separator: DirectRegStringOptional.describe("Alias for delimiter"),
    splitBy: DirectRegStringOptional.describe("Alias for delimiter"),
    maxSplits: DirectRegNumberOptional.describe(
      "Maximum number of splits per text value",
    ),
    maxParts: DirectRegNumberOptional.describe("Alias for maxSplits"),
    trim: DirectRegBooleanOptional.describe(
      "Whether to trim whitespace from split parts",
    ),
    trimParts: DirectRegBooleanOptional.describe("Alias for trim"),
  })
  .strict();

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_text_concat`.
 */
export const TextConcatSchema = z
  .object({
    ...sharedDirectSplitConcatRegistrationFields,
    columns: DirectRegStringOrArrayOptional.describe("Columns to concatenate"),
    columnNames: DirectRegStringOrArrayOptional.describe(
      "Legacy alias for columns",
    ),
    cols: DirectRegStringOrArrayOptional.describe("Alias for columns"),
    fields: DirectRegStringOrArrayOptional.describe("Alias for columns"),
    column: DirectRegStringOptional.describe("Single-column alias for columns"),
    columnName: DirectRegStringOptional.describe("Alias for columns"),
    col: DirectRegStringOptional.describe("Alias for columns"),
    field: DirectRegStringOptional.describe("Alias for columns"),
    separator: DirectRegStringOptional.describe("Separator between values"),
    sep: DirectRegStringOptional.describe("Alias for separator"),
    delim: DirectRegStringOptional.describe("Alias for separator"),
    delimiter: DirectRegStringOptional.describe("Alias for separator"),
  })
  .strict();

export const sharedSplitConcatPostFields = {
  table: z
    .string()
    .min(1, "Table name is required")
    .refine((t) => t.trim().length > 0, {
      message: "Table name cannot be empty",
    })
    .describe("Table name"),
  schema: z.string().optional().describe("Optional database schema alias"),
  conditions: TextConditionsOptional.describe("Optional WHERE conditions"),
  whereClause: z
    .preprocess(
      nullToUndefined,
      z
        .string()
        .refine((w) => w.trim().length > 0, {
          message: "WHERE clause cannot be empty",
        })
        .optional(),
    )
    .describe("Deprecated: Use conditions instead"),
  limit: z
    .preprocess(coerceNumber, z.number().int().min(1).max(10000).optional().default(100))
    .describe("Maximum number of rows to return"),
  offset: TextNonNegativeIntOptional.describe("Offset for pagination"),
};

export const TextSplitPostPreprocessSchema = z
  .object({
    ...sharedSplitConcatPostFields,
    column: z
      .string()
      .min(1, "Column name is required")
      .refine((c) => c.trim().length > 0, {
        message: "Column name cannot be empty",
      })
      .describe("Column to split"),
    delimiter: z.string().max(1000).describe("Delimiter string"),
    maxSplits: TextMaxSplitsOptional.describe(
      "Maximum number of splits per text value",
    ),
    trim: z
      .preprocess(coerceBoolean, z.boolean().optional().default(false))
      .describe("Whether to trim whitespace from split parts"),
  })
  .strict();

export const TextConcatPostPreprocessSchema = z
  .object({
    ...sharedSplitConcatPostFields,
    columns: z
      .preprocess(
        coerceConcatColumns,
        z
          .array(
            z
              .string()
              .min(1, "Column name cannot be empty")
              .refine((c) => c.trim().length > 0, {
                message: "Column name cannot be empty",
              }),
          )
          .min(1)
          .max(100),
      )
      .describe("Columns to concatenate"),
    separator: z
      .preprocess(nullToUndefined, z.string().max(1000).optional().default(""))
      .describe("Separator between values"),
  })
  .strict();

const sharedDirectPostFields = {
  table: sharedSplitConcatPostFields.table,
  schema: sharedSplitConcatPostFields.schema,
  conditions: z
    .preprocess(
      (v) => (v === null ? undefined : normalizeConditions(v)),
      z
        .array(WhereConditionSchema)
        .min(1, "conditions cannot be empty when provided")
        .optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: sharedSplitConcatPostFields.whereClause,
  limit: z
    .preprocess(
      nullToUndefined,
      z.number().int().min(1).max(10000).optional().default(100),
    )
    .describe("Maximum number of rows to return"),
  offset: z
    .preprocess(nullToUndefined, z.number().int().min(0).optional())
    .describe("Offset for pagination"),
};

export const TextSplitDirectPostPreprocessSchema = z
  .object({
    ...sharedDirectPostFields,
    column: TextSplitPostPreprocessSchema.shape.column,
    delimiter: TextSplitPostPreprocessSchema.shape.delimiter,
    maxSplits: z
      .preprocess(nullToUndefined, z.number().int().min(1).max(1000).optional())
      .describe("Maximum number of splits per text value"),
    trim: z
      .preprocess(nullToUndefined, z.boolean().optional().default(false))
      .describe("Whether to trim whitespace from split parts"),
  })
  .strict();

export const TextConcatDirectPostPreprocessSchema = z
  .object({
    ...sharedDirectPostFields,
    columns: z
      .preprocess(
        (v) => (typeof v === "string" ? [v] : v),
        z
          .array(
            z
              .string()
              .min(1, "Column name cannot be empty")
              .refine((c) => c.trim().length > 0, {
                message: "Column name cannot be empty",
              }),
          )
          .min(1)
          .max(100),
      )
      .describe("Columns to concatenate"),
    separator: TextConcatPostPreprocessSchema.shape.separator,
  })
  .strict();

export const TextSplitValidationSchema = buildValidatedPreprocessSchema(
  preprocessSplitDirectParams,
  INVALID_SPLIT_CONCAT_INPUT,
  TextSplitDirectPostPreprocessSchema,
);

export const TextConcatValidationSchema = buildValidatedPreprocessSchema(
  preprocessConcatDirectParams,
  INVALID_SPLIT_CONCAT_INPUT,
  TextConcatDirectPostPreprocessSchema,
);

export const TextSplitCodeModeValidationSchema = buildValidatedPreprocessSchema(
  preprocessSplitToolInput,
  INVALID_SPLIT_CONCAT_INPUT,
  TextSplitPostPreprocessSchema,
);

export const TextConcatCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessConcatToolInput,
    INVALID_SPLIT_CONCAT_INPUT,
    TextConcatPostPreprocessSchema,
  );

export type TextSplitInput = z.infer<typeof TextSplitPostPreprocessSchema>;
export type TextConcatInput = z.infer<typeof TextConcatPostPreprocessSchema>;
