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

export {
  JsonDiffSchema,
  JsonDiffPostPreprocessSchema,
  JsonDiffValidationSchema,
  JsonDiffOutputSchema,
  type JsonDiffInput,
} from "./diff.js";
export {
  JSON_DIFF_TABLE_ALIASES,
  JSON_DIFF_SCHEMA_ALIASES,
  JSON_DIFF_COLUMN_ALIASES,
  JSON_DIFF_PATH1_ALIASES,
  JSON_DIFF_PATH2_ALIASES,
  JSON_DIFF_PATHS_ALIASES,
  JSON_DIFF_CONDITIONS_ALIASES,
  JSON_DIFF_WHERE_ALIASES,
  JSON_DIFF_LIMIT_ALIASES,
  JSON_DIFF_OFFSET_ALIASES,
  JSON_DIFF_ONLY_DIFF_ALIASES,
  JSON_DIFF_ALIAS_GROUPS,
} from "./diff-aliases.js";
export {
  prepareJsonDiffForShift,
  preprocessJsonDiffInput,
} from "./diff-preprocess.js";

// JsonMergeInput is re-exported above from ./validate-merge.js

export {
  JSON_PRETTY_JSON_ALIASES,
  JSON_PRETTY_ALIAS_GROUPS,
  JSON_PRETTY_OPTION_KEYS,
  JsonPrettySchema,
  JsonPrettyDirectPostPreprocessSchema,
  JsonPrettyPostPreprocessSchema,
  JsonPrettyValidationSchema,
  JsonPrettyCodeModeValidationSchema,
  preprocessJsonPrettyDirectInput,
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
  prepareJsonbConvertForShift,
  preprocessJsonbConvertDirectInput,
  preprocessJsonbConvertInput,
} from "./jsonb-storage-preprocess.js";
export {
  JsonbConvertCodeModeValidationSchema,
  JsonbConvertDirectPostPreprocessSchema,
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
  (val) => preprocessJsonNormalizeColumnInput(val, false),
  JsonNormalizeColumnPostPreprocessSchema,
);

export type JsonNormalizeColumnInput = z.infer<
  typeof JsonNormalizeColumnPostPreprocessSchema
>;

