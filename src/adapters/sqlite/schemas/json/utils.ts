import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import {
  coerceDirectJsonConditionsReg,
  directJsonNullToUndefined,
  directJsonNumberReg,
} from "./core-direct-guards.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";
import {
  optionalDirectJsonConditions,
  optionalDirectJsonExpectedVersion,
  optionalDirectJsonString,
  sharedDirectJsonTableAndColumnRegistrationFields,
} from "./core.js";
import { coerceJsonbExpectedVersion } from "./jsonb-storage-preprocess.js";
import {
  OptionalDirectJsonWhereReg,
  expectedVersionPostNumberSchema,
  sharedJsonbConvertPostBaseFields,
} from "./jsonb-storage.js";
import {
  JSON_NORMALIZE_ALIAS_GROUPS,
  JSON_NORMALIZE_FORMAT_ALIASES,
  coerceNormalizeOutputFormat,
  prepareJsonNormalizeForShift,
  preprocessJsonNormalizeColumnDirectInput,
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
  preprocessJsonMergeDirectInput,
  preprocessJsonMergeInput,
} from "./validate-merge-preprocess.js";
export {
  JsonMergeSchema,
  JsonMergeDirectPostPreprocessSchema,
  JsonMergePostPreprocessSchema,
  JsonMergeValidationSchema,
  JsonMergeCodeModeValidationSchema,
  type JsonMergeInput,
} from "./validate-merge.js";

export {
  JsonDiffSchema,
  JsonDiffDirectPostPreprocessSchema,
  JsonDiffPostPreprocessSchema,
  JsonDiffValidationSchema,
  JsonDiffCodeModeValidationSchema,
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
  preprocessJsonDiffDirectInput,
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
  preprocessJsonNormalizeColumnDirectInput,
  preprocessJsonNormalizeColumnInput,
};

const OptionalDirectNormalizeOutputFormatReg = z.preprocess(
  directJsonNullToUndefined,
  z.enum(["preserve", "text", "jsonb"]).optional(),
);

/**
 * [BOUNDARY] Pure `.strict()` MCP registration schema for `sqlite_json_normalize_column`.
 * Exposes all documented aliases and descriptions with zero top-level
 * preprocessors, zero `.default(...)` injectors, and zero `null` schema types.
 */
export const JsonNormalizeColumnSchema = z
  .object({
    ...sharedDirectJsonTableAndColumnRegistrationFields,
    outputFormat: OptionalDirectNormalizeOutputFormatReg.describe(
      "Output format: 'preserve' original format (default), 'text', or 'jsonb'",
    ),
    output_format: OptionalDirectNormalizeOutputFormatReg.describe(
      "Alias for outputFormat",
    ),
    targetFormat: OptionalDirectNormalizeOutputFormatReg.describe(
      "Alias for outputFormat",
    ),
    target_format: OptionalDirectNormalizeOutputFormatReg.describe(
      "Alias for outputFormat",
    ),
    format: OptionalDirectNormalizeOutputFormatReg.describe(
      "Alias for outputFormat",
    ),
    mode: OptionalDirectNormalizeOutputFormatReg.describe(
      "Alias for outputFormat",
    ),
    conditions: optionalDirectJsonConditions.describe(
      "Optional WHERE conditions (condition objects or equality map)",
    ),
    condition: optionalDirectJsonConditions.describe("Alias for conditions"),
    filter: optionalDirectJsonConditions.describe("Alias for conditions"),
    whereClause: optionalDirectJsonString.describe(
      "Optional SQL WHERE clause (deprecated; prefer conditions)",
    ),
    where: OptionalDirectJsonWhereReg.describe(
      "Alias for whereClause or conditions",
    ),
    where_clause: optionalDirectJsonString.describe("Alias for whereClause"),
    expectedVersion: optionalDirectJsonExpectedVersion.describe(
      "Expected version for optimistic concurrency control",
    ),
    expected_version: optionalDirectJsonExpectedVersion.describe(
      "Alias for expectedVersion",
    ),
    version: optionalDirectJsonExpectedVersion.describe(
      "Alias for expectedVersion",
    ),
  })
  .strict();

const sharedJsonNormalizePostBaseFields = {
  ...sharedJsonbConvertPostBaseFields,
  column: sharedJsonbConvertPostBaseFields.column.describe(
    "JSON column to normalize",
  ),
};

const outputFormatPostEnumSchema = z
  .enum(["preserve", "text", "jsonb"])
  .optional()
  .default("preserve")
  .describe(
    "Output format: 'preserve' original format (default), 'text', or 'jsonb'",
  );

/** Direct MCP post-preprocess contract for `sqlite_json_normalize_column`. */
export const JsonNormalizeColumnDirectPostPreprocessSchema = z
  .object({
    ...sharedJsonNormalizePostBaseFields,
    outputFormat: z.preprocess(
      directJsonNullToUndefined,
      outputFormatPostEnumSchema,
    ),
    conditions: z
      .preprocess(
        coerceDirectJsonConditionsReg,
        z
          .array(WhereConditionSchema)
          .min(1, "conditions cannot be empty when provided")
          .optional(),
      )
      .describe("Optional WHERE conditions"),
    expectedVersion: z
      .preprocess(directJsonNumberReg, expectedVersionPostNumberSchema)
      .describe("Expected version for optimistic concurrency control"),
  })
  .strict();

/** Code Mode post-preprocess contract for `sqlite_json_normalize_column`. */
export const JsonNormalizeColumnPostPreprocessSchema = z
  .object({
    ...sharedJsonNormalizePostBaseFields,
    outputFormat: outputFormatPostEnumSchema,
    conditions: z
      .preprocess(
        normalizeConditions,
        z
          .array(WhereConditionSchema)
          .min(1, "conditions cannot be empty when provided")
          .optional(),
      )
      .describe("Optional WHERE conditions"),
    expectedVersion: z
      .preprocess(coerceJsonbExpectedVersion, expectedVersionPostNumberSchema)
      .describe("Expected version for optimistic concurrency control"),
  })
  .strict();

/** Direct MCP handler-side validation schema for `sqlite_json_normalize_column`. */
export const JsonNormalizeColumnValidationSchema = buildValidatedPreprocessSchema(
  preprocessJsonNormalizeColumnDirectInput,
  INVALID_JSON_CORE_INPUT,
  JsonNormalizeColumnDirectPostPreprocessSchema,
);

/** Code Mode handler-side validation schema for `sqlite_json_normalize_column`. */
export const JsonNormalizeColumnCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    (val) => preprocessJsonNormalizeColumnInput(val, true),
    INVALID_JSON_CORE_INPUT,
    JsonNormalizeColumnPostPreprocessSchema,
  );

export type JsonNormalizeColumnInput = z.infer<
  typeof JsonNormalizeColumnDirectPostPreprocessSchema
>;

