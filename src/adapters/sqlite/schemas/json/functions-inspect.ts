import { WhereConditionSchema } from "../where.js";
import { z } from "zod";
import { coerceAnalyzeSampleSize } from "./admin-collection-coercers.js";
import { hasDisallowedDirectJsonContainerInputs } from "./array-append-preprocess.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";
import { sharedJsonTableAndColumnRegistrationFields } from "./core.js";
import {
  JSON_EXTRACT_ALIAS_GROUPS,
  coerceNullableStringPreservingBlank,
  coerceOptionalExtractConditions,
  normalizeJsonExtractPath,
  preprocessJsonExtractInput,
  preprocessJsonInspectInput,
} from "./validate-extract-preprocess.js";

export {
  JSON_EXTRACT_ALIAS_GROUPS,
  preprocessJsonExtractInput,
  preprocessJsonInspectInput,
};

export const extractPathFieldSchema = z.preprocess(
  coerceNullableStringPreservingBlank,
  z.string().optional(),
);

export const extractConditionsRegFieldSchema = z.preprocess(
  coerceOptionalExtractConditions,
  z.union([z.array(WhereConditionSchema), z.string()]).optional(),
);

export const extractConditionsFieldSchema = z.preprocess(
  coerceOptionalExtractConditions,
  z
    .array(WhereConditionSchema)
    .min(1, "conditions cannot be empty when provided")
    .optional(),
);

export const extractLimitRegFieldSchema = z.preprocess(
  coerceAnalyzeSampleSize,
  z.number().optional(),
);

export const extractLimitFieldSchema = z.preprocess(
  coerceAnalyzeSampleSize,
  z.number().int().min(1).max(10000).optional(),
);

export const extractOffsetRegFieldSchema = z.preprocess(
  coerceAnalyzeSampleSize,
  z.number().optional(),
);

export const extractOffsetFieldSchema = z.preprocess(
  coerceAnalyzeSampleSize,
  z.number().int().min(0).optional(),
);

/**
 * Pure `.strict()` ZodObject registration schema for `sqlite_json_extract`.
 * Preserves MCP `tools/list` JSON Schema without `.default(...)` or `null`
 * union types, while allowing aliases and dotted `table.column` inputs to
 * reach handler normalization.
 */
type JsonReadPathFieldKey =
  | "path"
  | "jsonPath"
  | "json_path"
  | "selectPath"
  | "select_path"
  | "selectPaths"
  | "select_paths"
  | "paths"
  | "expr"
  | "expression"
  | "targetPath"
  | "target_path"
  | "objectPath"
  | "object_path"
  | "arrayPath"
  | "array_path";

export function buildJsonReadPathFields(
  pathDescription: string,
  pathAliasLabel: string,
): Record<JsonReadPathFieldKey, typeof extractPathFieldSchema> {
  const aliasDescription = `Alias for path: ${pathAliasLabel}`;
  return {
    path: extractPathFieldSchema.describe(pathDescription),
    jsonPath: extractPathFieldSchema.describe(aliasDescription),
    json_path: extractPathFieldSchema.describe(aliasDescription),
    selectPath: extractPathFieldSchema.describe(aliasDescription),
    select_path: extractPathFieldSchema.describe(aliasDescription),
    selectPaths: extractPathFieldSchema.describe(aliasDescription),
    select_paths: extractPathFieldSchema.describe(aliasDescription),
    paths: extractPathFieldSchema.describe(aliasDescription),
    expr: extractPathFieldSchema.describe(aliasDescription),
    expression: extractPathFieldSchema.describe(aliasDescription),
    targetPath: extractPathFieldSchema.describe(aliasDescription),
    target_path: extractPathFieldSchema.describe(aliasDescription),
    objectPath: extractPathFieldSchema.describe(aliasDescription),
    object_path: extractPathFieldSchema.describe(aliasDescription),
    arrayPath: extractPathFieldSchema.describe(aliasDescription),
    array_path: extractPathFieldSchema.describe(aliasDescription),
  };
}

export const sharedJsonReadFilterAndPageFields = {
  conditions: extractConditionsRegFieldSchema.describe(
    "Optional WHERE conditions",
  ),
  condition: extractConditionsRegFieldSchema.describe(
    "Alias for conditions: Optional WHERE conditions",
  ),
  filter: extractConditionsRegFieldSchema.describe(
    "Alias for conditions: Optional WHERE conditions",
  ),
  whereClause: extractPathFieldSchema.describe(
    "Deprecated: Use conditions instead",
  ),
  where: extractPathFieldSchema.describe(
    "Alias for whereClause: Optional SQL WHERE clause filter",
  ),
  where_clause: extractPathFieldSchema.describe(
    "Alias for whereClause: Optional SQL WHERE clause filter",
  ),
  limit: extractLimitRegFieldSchema.describe(
    "Maximum rows to return (1-10000, default: 100)",
  ),
  maxResults: extractLimitRegFieldSchema.describe(
    "Alias for limit: Maximum rows to return (1-10000)",
  ),
  max_results: extractLimitRegFieldSchema.describe(
    "Alias for limit: Maximum rows to return (1-10000)",
  ),
  maxRows: extractLimitRegFieldSchema.describe(
    "Alias for limit: Maximum rows to return (1-10000)",
  ),
  max_rows: extractLimitRegFieldSchema.describe(
    "Alias for limit: Maximum rows to return (1-10000)",
  ),
  topK: extractLimitRegFieldSchema.describe(
    "Alias for limit: Maximum rows to return (1-10000)",
  ),
  top_k: extractLimitRegFieldSchema.describe(
    "Alias for limit: Maximum rows to return (1-10000)",
  ),
  offset: extractOffsetRegFieldSchema.describe(
    "Number of rows to skip (default: 0)",
  ),
  skip: extractOffsetRegFieldSchema.describe(
    "Alias for offset: Number of rows to skip",
  ),
  pageOffset: extractOffsetRegFieldSchema.describe(
    "Alias for offset: Number of rows to skip",
  ),
  page_offset: extractOffsetRegFieldSchema.describe(
    "Alias for offset: Number of rows to skip",
  ),
};

export const JsonExtractSchema = z
  .object({
    ...sharedJsonTableAndColumnRegistrationFields,
    ...buildJsonReadPathFields(
      "JSON path to extract (defaults to $)",
      "JSON path to extract",
    ),
    ...sharedJsonReadFilterAndPageFields,
  })
  .strict();

export const JsonExtractPostPreprocessSchema = z
  .object({
    table: z
      .string({ message: "Table name is required" })
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      }),
    schema: z
      .string()
      .refine((s) => s.trim().length > 0, {
        message: "Schema name cannot be empty",
      })
      .optional(),
    column: z
      .string({ message: "Column name is required" })
      .min(1, "Column name is required")
      .refine((c) => c.trim().length > 0, {
        message: "Column name cannot be empty",
      }),
    path: z.string().optional().transform(normalizeJsonExtractPath),
    conditions: extractConditionsFieldSchema,
    whereClause: z
      .string()
      .refine((w) => w.trim().length > 0, {
        message: "WHERE clause cannot be empty",
      })
      .optional(),
    limit: z.preprocess(
      coerceAnalyzeSampleSize,
      z.number().int().min(1).max(10000).optional().default(100),
    ),
    offset: z.preprocess(
      coerceAnalyzeSampleSize,
      z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional().default(0),
    ),
  })
  .strict();

/** Handler-side validation schema for `sqlite_json_extract`. */
export const JsonExtractValidationSchema = z.preprocess(
  (val) => preprocessJsonExtractInput(val, false),
  JsonExtractPostPreprocessSchema,
);

export type JsonExtractInput = z.infer<typeof JsonExtractValidationSchema>;

export const JSON_TYPE_ALIAS_GROUPS = JSON_EXTRACT_ALIAS_GROUPS;
export const preprocessJsonTypeInput = (
  rawVal: unknown,
  isCodeMode = false,
): unknown => preprocessJsonInspectInput(rawVal, isCodeMode);

export const JsonTypeSchema = z
  .object({
    ...sharedJsonTableAndColumnRegistrationFields,
    ...buildJsonReadPathFields("JSON path (defaults to $)", "JSON path"),
    ...sharedJsonReadFilterAndPageFields,
  })
  .strict();

export const JsonTypePostPreprocessSchema = JsonExtractPostPreprocessSchema;
export const JsonTypeValidationSchema = z.preprocess(
  (val) => preprocessJsonTypeInput(val, false),
  JsonTypePostPreprocessSchema,
);
export type JsonTypeInput = z.infer<typeof JsonTypeValidationSchema>;

export const JSON_ARRAY_LENGTH_ALIAS_GROUPS = JSON_EXTRACT_ALIAS_GROUPS;
export const preprocessJsonArrayLengthInput = (
  rawVal: unknown,
  isCodeMode = false,
): unknown => preprocessJsonInspectInput(rawVal, isCodeMode);

export const JsonArrayLengthSchema = z
  .object({
    ...sharedJsonTableAndColumnRegistrationFields,
    ...buildJsonReadPathFields("Path to array (defaults to $)", "Path to array"),
    ...sharedJsonReadFilterAndPageFields,
  })
  .strict();

export const JsonArrayLengthPostPreprocessSchema =
  JsonExtractPostPreprocessSchema;
export const JsonArrayLengthValidationSchema = z.preprocess(
  (val) => preprocessJsonArrayLengthInput(val, false),
  JsonArrayLengthPostPreprocessSchema,
);
export type JsonArrayLengthInput = z.infer<
  typeof JsonArrayLengthValidationSchema
>;

export const JSON_KEYS_ALIAS_GROUPS = JSON_EXTRACT_ALIAS_GROUPS;
export const preprocessJsonKeysInput = (
  rawVal: unknown,
  isCodeMode = false,
): unknown => {
  if (!isCodeMode && hasDisallowedDirectJsonContainerInputs(rawVal)) {
    return INVALID_JSON_CORE_INPUT;
  }
  return preprocessJsonInspectInput(rawVal, isCodeMode);
};

/**
 * [BOUNDARY] Pure `.strict()` MCP registration schema for `sqlite_json_keys`.
 * Preserves MCP `tools/list` JSON Schema without `.default(...)` or `null`
 * union types, while allowing aliases and dotted `table.column` inputs to
 * reach handler normalization.
 */
export const JsonKeysSchema = z
  .object({
    ...sharedJsonTableAndColumnRegistrationFields,
    ...buildJsonReadPathFields("Path to object (defaults to $)", "Path to object"),
    ...sharedJsonReadFilterAndPageFields,
  })
  .strict();

export const JsonKeysPostPreprocessSchema = JsonExtractPostPreprocessSchema;
export const JsonKeysValidationSchema = z.preprocess(
  (val) => preprocessJsonKeysInput(val, false),
  JsonKeysPostPreprocessSchema,
);
export type JsonKeysInput = z.infer<typeof JsonKeysValidationSchema>;
