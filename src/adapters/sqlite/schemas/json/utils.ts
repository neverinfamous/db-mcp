import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { sharedJsonTableAndColumnRegistrationFields } from "./core.js";
import { coerceJsonbExpectedVersion } from "./jsonb-storage-preprocess.js";
import {
  OptionalJsonbConditionsReg,
  OptionalJsonbExpectedVersionReg,
  OptionalJsonbWhereReg,
} from "./jsonb-storage.js";
import {
  JSON_NORMALIZE_ALIAS_GROUPS,
  JSON_NORMALIZE_FORMAT_ALIASES,
  coerceNormalizeOutputFormat,
  prepareJsonNormalizeForShift,
  preprocessJsonNormalizeColumnInput,
} from "./normalize-security-preprocess.js";

const coerceDecimalInteger = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "bigint") {
    const num = Number(val);
    return Number.isSafeInteger(num) ? num : val;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "string") {
    const trimmed = val.trim().replace(/^["'`]|["'`]$/g, "").trim();
    if (trimmed === "") return undefined;
    if (!/^-?\d+$/.test(trimmed)) return val;
    const num = Number(trimmed);
    return isNaN(num) ? val : Object.is(num, -0) ? 0 : num;
  }
  return val;
};

const coerceBoolean = (val: unknown): unknown => {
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
      .replace(/^["'`]|["'`]$/g, "")
      .trim()
      .toLowerCase();
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
    if (lower === "") return undefined;
  }
  return val;
};

const JsonDiffEntrySchema = z.object({
  rowid: z.union([z.number(), z.string()]).optional(),
  path1Value: z.unknown().optional(),
  path2Value: z.unknown().optional(),
  identical: z.boolean(),
});

export const JsonMergeOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    rowsAffected: z.number().optional(),
    warning: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonPrettyOutputSchema = z
  .object({
    success: z.boolean(),
    formatted: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonbConvertOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    rowsAffected: z.number().optional(),
    hint: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonNormalizeColumnOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    normalized: z.number().optional(),
    unchanged: z.number().optional(),
    errors: z.number().optional(),
    total: z.number().optional(),
    outputFormat: z.string().optional(),
    firstErrorDetail: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

// JsonMergeSchema, validation schemas, and JsonMergeInput are defined in ./validate-merge.js
export {
  preprocessJsonMergeInput,
} from "./validate-merge-preprocess.js";
export {
  JsonMergeSchema,
  JsonMergePostPreprocessSchema,
  JsonMergeValidationSchema,
  type JsonMergeInput,
} from "./validate-merge.js";

export const JsonDiffSchema = z.object({
  table: z
    .string()
    .min(1, "Table name is required")
    .refine((t) => t.trim().length > 0, {
      message: "Table name cannot be empty",
    })
    .describe("Table name"),
  column: z
    .string()
    .min(1, "Column name is required")
    .refine((c) => c.trim().length > 0, {
      message: "Column name cannot be empty",
    })
    .describe("JSON column name"),
  path1: z
    .string()
    .transform((v) => (v.trim().startsWith("$") ? v.trim() : v))
    .describe("First JSON path to compare (e.g., $.before)"),
  path2: z
    .string()
    .transform((v) => (v.trim().startsWith("$") ? v.trim() : v))
    .describe("Second JSON path to compare (e.g., $.after)"),
  conditions: z
    .preprocess(
      normalizeConditions,
      z
        .array(WhereConditionSchema)
        .min(1, "conditions cannot be empty when provided")
        .optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .refine((w) => w.trim().length > 0, {
      message: "WHERE clause cannot be empty",
    })
    .optional()
    .nullable()
    .transform((v) => v ?? undefined)
    .describe("Deprecated: Use conditions instead"),
  limit: z.preprocess(
    coerceDecimalInteger,
    z
      .number()
      .int()
      .min(1, "limit must be at least 1")
      .optional()
      .default(50)
      .describe("Maximum rows to compare (default: 50, max: 100)"),
  ),
  offset: z.preprocess(
    coerceDecimalInteger,
    z
      .number()
      .int()
      .min(0, "offset must be at least 0")
      .optional()
      .default(0)
      .describe("Number of matching rows to skip (default: 0)"),
  ),
  onlyDifferences: z.preprocess(
    coerceBoolean,
    z
      .boolean()
      .optional()
      .default(false)
      .describe("Only return rows where the values differ"),
  ),
});

export const JsonDiffOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    diffs: z.array(JsonDiffEntrySchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

// JsonMergeInput is re-exported above from ./validate-merge.js

export type JsonDiffInput = z.infer<typeof JsonDiffSchema>;

export {
  JSON_PRETTY_JSON_ALIASES,
  JSON_PRETTY_ALIAS_GROUPS,
  JsonPrettySchema,
  JsonPrettyPostPreprocessSchema,
  JsonPrettyValidationSchema,
  preprocessJsonPrettyInput,
  type JsonPrettyInput,
} from "./pretty-preprocess.js";

export {
  JSONB_COLUMN_ALIASES,
  JSONB_CONDITIONS_ALIASES,
  JSONB_CONVERT_ALIAS_GROUPS,
  JSONB_CONVERT_VERSION_ALIASES,
  JSONB_SCHEMA_ALIASES,
  JSONB_TABLE_ALIASES,
  JSONB_WHERE_ALIASES,
  preprocessJsonbConvertInput,
} from "./jsonb-storage-preprocess.js";
export {
  JsonbConvertPostPreprocessSchema,
  JsonbConvertSchema,
  JsonbConvertValidationSchema,
  type JsonbConvertInput,
} from "./jsonb-storage.js";

export {
  JSON_NORMALIZE_ALIAS_GROUPS,
  JSON_NORMALIZE_FORMAT_ALIASES,
  coerceNormalizeOutputFormat,
  prepareJsonNormalizeForShift,
  preprocessJsonNormalizeColumnInput,
};

const OptionalNormalizeOutputFormatReg = z.preprocess(
  coerceNormalizeOutputFormat,
  z.enum(["preserve", "text", "jsonb"]).optional(),
);

/**
 * [BOUNDARY] Pure `.strict()` MCP registration schema for `sqlite_json_normalize_column`.
 * Exposes all documented aliases and descriptions with zero top-level
 * preprocessors, zero `.default(...)` injectors, and zero `null` schema types.
 */
export const JsonNormalizeColumnSchema = z
  .object({
    ...sharedJsonTableAndColumnRegistrationFields,
    outputFormat: OptionalNormalizeOutputFormatReg.describe(
      "Output format: 'preserve' original format (default), 'text', or 'jsonb'",
    ),
    output_format: OptionalNormalizeOutputFormatReg.describe(
      "Alias for outputFormat",
    ),
    targetFormat: OptionalNormalizeOutputFormatReg.describe(
      "Alias for outputFormat",
    ),
    target_format: OptionalNormalizeOutputFormatReg.describe(
      "Alias for outputFormat",
    ),
    format: OptionalNormalizeOutputFormatReg.describe("Alias for outputFormat"),
    mode: OptionalNormalizeOutputFormatReg.describe("Alias for outputFormat"),
    conditions: OptionalJsonbConditionsReg.describe(
      "Optional WHERE conditions (condition objects or equality map)",
    ),
    condition: OptionalJsonbConditionsReg.describe("Alias for conditions"),
    filter: OptionalJsonbConditionsReg.describe("Alias for conditions"),
    whereClause: OptionalJsonbWhereReg.describe(
      "Optional SQL WHERE clause (deprecated; prefer conditions)",
    ),
    where: OptionalJsonbWhereReg.describe("Alias for whereClause"),
    where_clause: OptionalJsonbWhereReg.describe("Alias for whereClause"),
    expectedVersion: OptionalJsonbExpectedVersionReg.describe(
      "Expected version for optimistic concurrency control",
    ),
    expected_version: OptionalJsonbExpectedVersionReg.describe(
      "Alias for expectedVersion",
    ),
    version: OptionalJsonbExpectedVersionReg.describe(
      "Alias for expectedVersion",
    ),
  })
  .strict();

/** Canonical strict post-preprocess contract for `sqlite_json_normalize_column`. */
export const JsonNormalizeColumnPostPreprocessSchema = z
  .object({
    table: z
      .string({
        error: (issue) =>
          issue.input === undefined
            ? "Table name is required"
            : "Table name must be a string",
      })
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Table name"),
    schema: z.string().optional().describe("Optional database schema"),
    column: z
      .string({
        error: (issue) =>
          issue.input === undefined
            ? "Column name is required"
            : "Column name must be a string",
      })
      .min(1, "Column name is required")
      .refine((c) => c.trim().length > 0, {
        message: "Column name cannot be empty",
      })
      .describe("JSON column to normalize"),
    outputFormat: z
      .enum(["preserve", "text", "jsonb"])
      .optional()
      .default("preserve")
      .describe(
        "Output format: 'preserve' original format (default), 'text', or 'jsonb'",
      ),
    conditions: z
      .preprocess(
        normalizeConditions,
        z
          .array(WhereConditionSchema)
          .min(1, "conditions cannot be empty when provided")
          .optional(),
      )
      .describe("Optional WHERE conditions"),
    whereClause: z
      .string()
      .refine((w) => w.trim().length > 0, {
        message: "WHERE clause cannot be empty",
      })
      .optional()
      .describe("Deprecated: Use conditions instead"),
    expectedVersion: z
      .preprocess(
        coerceJsonbExpectedVersion,
        z
          .number({ error: () => "Must be an integer" })
          .int({ message: "Must be an integer" })
          .min(1, { message: "expectedVersion must be at least 1" })
          .refine((n) => Number.isSafeInteger(n) && n < Number.MAX_SAFE_INTEGER, {
            message:
              "expectedVersion must be a safe integer less than MAX_SAFE_INTEGER",
          })
          .optional(),
      )
      .describe("Expected version for optimistic concurrency control"),
  })
  .strict();

/** Handler-side validation schema for `sqlite_json_normalize_column`. */
export const JsonNormalizeColumnValidationSchema = z.preprocess(
  preprocessJsonNormalizeColumnInput,
  JsonNormalizeColumnPostPreprocessSchema,
);

export type JsonNormalizeColumnInput = z.infer<
  typeof JsonNormalizeColumnPostPreprocessSchema
>;

