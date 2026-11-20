import { WhereConditionSchema } from "../where.js";
import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { coerceAnalyzeSampleSize } from "./admin-collection-coercers.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";
import { INVALID_FILTER_PATHS_VALUE } from "./select-query-guards.js";
import { sharedDirectJsonTableAndColumnRegistrationFields } from "./core.js";
import {
  coerceDirectJsonConditionsReg,
  directJsonNullToUndefined,
  directJsonNumberReg,
  preprocessJsonExtractDirectInput,
} from "./validate-extract-direct-preprocess.js";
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
  preprocessJsonExtractDirectInput,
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

export const extractConditionsFieldSchema = buildValidatedPreprocessSchema(
  coerceOptionalExtractConditions,
  INVALID_FILTER_PATHS_VALUE,
  z
    .array(WhereConditionSchema)
    .min(1, "conditions cannot be empty when provided")
    .optional(),
  "Invalid conditions: expected clean condition objects or array",
).optional();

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

export const directExtractStringRegField = z.preprocess(
  directJsonNullToUndefined,
  z.string().optional(),
);

export const directExtractNumberRegField = z.preprocess(
  directJsonNumberReg,
  z.number().optional(),
);

export const directExtractConditionsRegField = z.preprocess(
  coerceDirectJsonConditionsReg,
  z.union([z.array(WhereConditionSchema), z.string()]).optional(),
);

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

function buildPathFieldsWithSchema<T extends z.ZodType>(
  pathDescription: string,
  pathAliasLabel: string,
  fieldSchema: T,
): Record<JsonReadPathFieldKey, T> {
  const aliasDescription = `Alias for path: ${pathAliasLabel}`;
  return {
    path: fieldSchema.describe(pathDescription),
    jsonPath: fieldSchema.describe(aliasDescription),
    json_path: fieldSchema.describe(aliasDescription),
    selectPath: fieldSchema.describe(aliasDescription),
    select_path: fieldSchema.describe(aliasDescription),
    selectPaths: fieldSchema.describe(aliasDescription),
    select_paths: fieldSchema.describe(aliasDescription),
    paths: fieldSchema.describe(aliasDescription),
    expr: fieldSchema.describe(aliasDescription),
    expression: fieldSchema.describe(aliasDescription),
    targetPath: fieldSchema.describe(aliasDescription),
    target_path: fieldSchema.describe(aliasDescription),
    objectPath: fieldSchema.describe(aliasDescription),
    object_path: fieldSchema.describe(aliasDescription),
    arrayPath: fieldSchema.describe(aliasDescription),
    array_path: fieldSchema.describe(aliasDescription),
  };
}

export function buildJsonReadPathFields(
  pathDescription: string,
  pathAliasLabel: string,
): Record<JsonReadPathFieldKey, typeof extractPathFieldSchema> {
  return buildPathFieldsWithSchema(
    pathDescription,
    pathAliasLabel,
    extractPathFieldSchema,
  );
}

type JsonFilterCondKey = "conditions" | "condition" | "filter";
type JsonFilterWhereKey = "whereClause" | "where" | "where_clause";
type JsonFilterLimitKey =
  | "limit"
  | "maxResults"
  | "max_results"
  | "maxRows"
  | "max_rows"
  | "topK"
  | "top_k";
type JsonFilterOffsetKey = "offset" | "skip" | "pageOffset" | "page_offset";

type JsonReadFilterAndPageFields<
  TCond extends z.ZodType,
  TWhere extends z.ZodType,
  TLimit extends z.ZodType,
  TOffset extends z.ZodType,
> = Record<JsonFilterCondKey, TCond> &
  Record<JsonFilterWhereKey, TWhere> &
  Record<JsonFilterLimitKey, TLimit> &
  Record<JsonFilterOffsetKey, TOffset>;

function buildFilterAndPageFieldsWithSchema<
  TCond extends z.ZodType,
  TWhere extends z.ZodType,
  TLimit extends z.ZodType,
  TOffset extends z.ZodType,
>(
  condField: TCond,
  whereField: TWhere,
  limitField: TLimit,
  offsetField: TOffset,
): JsonReadFilterAndPageFields<TCond, TWhere, TLimit, TOffset> {
  return {
    conditions: condField.describe("Optional WHERE conditions"),
    condition: condField.describe(
      "Alias for conditions: Optional WHERE conditions",
    ),
    filter: condField.describe(
      "Alias for conditions: Optional WHERE conditions",
    ),
    whereClause: whereField.describe("Deprecated: Use conditions instead"),
    where: whereField.describe(
      "Alias for whereClause: Optional SQL WHERE clause filter",
    ),
    where_clause: whereField.describe(
      "Alias for whereClause: Optional SQL WHERE clause filter",
    ),
    limit: limitField.describe("Maximum rows to return (1-10000, default: 100)"),
    maxResults: limitField.describe(
      "Alias for limit: Maximum rows to return (1-10000)",
    ),
    max_results: limitField.describe(
      "Alias for limit: Maximum rows to return (1-10000)",
    ),
    maxRows: limitField.describe(
      "Alias for limit: Maximum rows to return (1-10000)",
    ),
    max_rows: limitField.describe(
      "Alias for limit: Maximum rows to return (1-10000)",
    ),
    topK: limitField.describe(
      "Alias for limit: Maximum rows to return (1-10000)",
    ),
    top_k: limitField.describe(
      "Alias for limit: Maximum rows to return (1-10000)",
    ),
    offset: offsetField.describe("Number of rows to skip (default: 0)"),
    skip: offsetField.describe("Alias for offset: Number of rows to skip"),
    pageOffset: offsetField.describe("Alias for offset: Number of rows to skip"),
    page_offset: offsetField.describe(
      "Alias for offset: Number of rows to skip",
    ),
  };
}

export const sharedJsonReadFilterAndPageFields =
  buildFilterAndPageFieldsWithSchema(
    extractConditionsRegFieldSchema,
    extractPathFieldSchema,
    extractLimitRegFieldSchema,
    extractOffsetRegFieldSchema,
  );

export const sharedDirectJsonFilterAndPageFields =
  buildFilterAndPageFieldsWithSchema(
    directExtractConditionsRegField,
    directExtractStringRegField,
    directExtractNumberRegField,
    directExtractNumberRegField,
  );

const sharedDirectJsonReadBaseFields = {
  ...sharedDirectJsonTableAndColumnRegistrationFields,
  ...sharedDirectJsonFilterAndPageFields,
};

export const buildDirectJsonReadFields = (
  pathDescription: string,
  pathAliasLabel: string,
): typeof sharedDirectJsonReadBaseFields &
  Record<JsonReadPathFieldKey, typeof directExtractStringRegField> => ({
  ...sharedDirectJsonReadBaseFields,
  ...buildPathFieldsWithSchema(
    pathDescription,
    pathAliasLabel,
    directExtractStringRegField,
  ),
});

/**
 * [BOUNDARY] Pure `.strict()` ZodObject registration schema for `sqlite_json_extract`.
 * Preserves MCP `tools/list` JSON Schema without `.default(...)`, `null` union types,
 * or Code Mode container/string/BigInt coercions.
 */
export const JsonExtractSchema = z
  .object(buildDirectJsonReadFields("JSON path to extract (defaults to $)", "JSON path to extract"))
  .strict();

export const JsonExtractDirectPostPreprocessSchema = z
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
      }),
    schema: z
      .string()
      .refine((s) => s.trim().length > 0, {
        message: "Schema name cannot be empty",
      })
      .optional(),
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
      }),
    path: z.string().optional().transform(normalizeJsonExtractPath),
    conditions: z.preprocess(
      coerceDirectJsonConditionsReg,
      z
        .array(WhereConditionSchema)
        .min(1, "conditions cannot be empty when provided")
        .optional(),
    ),
    whereClause: z
      .string()
      .refine((w) => w.trim().length > 0, {
        message: "WHERE clause cannot be empty",
      })
      .optional(),
    limit: z.preprocess(
      directJsonNumberReg,
      z.number().int().min(1).max(10000).optional().default(100),
    ),
    offset: z.preprocess(
      directJsonNumberReg,
      z
        .number()
        .int()
        .min(0)
        .max(Number.MAX_SAFE_INTEGER)
        .optional()
        .default(0),
    ),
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

/** Direct MCP handler-side validation schema for `sqlite_json_extract`. */
export const JsonExtractValidationSchema = buildValidatedPreprocessSchema(
  preprocessJsonExtractDirectInput,
  INVALID_JSON_CORE_INPUT,
  JsonExtractDirectPostPreprocessSchema,
);

/** Code Mode handler-side validation schema for `sqlite_json_extract`. */
export const JsonExtractCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    (val) => preprocessJsonExtractInput(val, true),
    INVALID_JSON_CORE_INPUT,
    JsonExtractPostPreprocessSchema,
  );

export type JsonExtractInput = z.infer<typeof JsonExtractValidationSchema>;

export const JSON_TYPE_ALIAS_GROUPS = JSON_EXTRACT_ALIAS_GROUPS;
export const preprocessJsonTypeDirectInput = preprocessJsonExtractDirectInput;
export const preprocessJsonTypeInput = (
  rawVal: unknown,
  isCodeMode = false,
): unknown =>
  isCodeMode
    ? preprocessJsonInspectInput(rawVal, true)
    : preprocessJsonTypeDirectInput(rawVal);

/**
 * [BOUNDARY] Pure `.strict()` ZodObject registration schema for `sqlite_json_type`.
 * Preserves MCP `tools/list` JSON Schema without `.default(...)`, `null` union types,
 * or Code Mode container/string/BigInt coercions.
 */
export const JsonTypeSchema = z
  .object(buildDirectJsonReadFields("JSON path (defaults to $)", "JSON path"))
  .strict();

export const JsonTypeDirectPostPreprocessSchema =
  JsonExtractDirectPostPreprocessSchema;
export const JsonTypePostPreprocessSchema = JsonExtractPostPreprocessSchema;

/** Direct MCP handler-side validation schema for `sqlite_json_type`. */
export const JsonTypeValidationSchema = buildValidatedPreprocessSchema(
  preprocessJsonTypeDirectInput,
  INVALID_JSON_CORE_INPUT,
  JsonTypeDirectPostPreprocessSchema,
);

/** Code Mode handler-side validation schema for `sqlite_json_type`. */
export const JsonTypeCodeModeValidationSchema = buildValidatedPreprocessSchema(
  (val) => preprocessJsonTypeInput(val, true),
  INVALID_JSON_CORE_INPUT,
  JsonTypePostPreprocessSchema,
);

export type JsonTypeInput = z.infer<typeof JsonTypeValidationSchema>;

export const JSON_ARRAY_LENGTH_ALIAS_GROUPS = JSON_EXTRACT_ALIAS_GROUPS;
export const preprocessJsonArrayLengthDirectInput =
  preprocessJsonExtractDirectInput;
export const preprocessJsonArrayLengthInput = (
  rawVal: unknown,
  isCodeMode = false,
): unknown =>
  isCodeMode
    ? preprocessJsonInspectInput(rawVal, true)
    : preprocessJsonArrayLengthDirectInput(rawVal);

/**
 * [BOUNDARY] Pure `.strict()` ZodObject registration schema for `sqlite_json_array_length`.
 * Preserves MCP `tools/list` JSON Schema without `.default(...)`, `null` union types,
 * or Code Mode container/string/BigInt coercions.
 */
export const JsonArrayLengthSchema = z
  .object(buildDirectJsonReadFields("Path to array (defaults to $)", "Path to array"))
  .strict();

export const JsonArrayLengthDirectPostPreprocessSchema = JsonExtractDirectPostPreprocessSchema;
export const JsonArrayLengthPostPreprocessSchema = JsonExtractPostPreprocessSchema;

/** Direct MCP handler-side validation schema for `sqlite_json_array_length`. */
export const JsonArrayLengthValidationSchema = buildValidatedPreprocessSchema(
  preprocessJsonArrayLengthDirectInput,
  INVALID_JSON_CORE_INPUT,
  JsonArrayLengthDirectPostPreprocessSchema,
);

/** Code Mode handler-side validation schema for `sqlite_json_array_length`. */
export const JsonArrayLengthCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    (val) => preprocessJsonArrayLengthInput(val, true),
    INVALID_JSON_CORE_INPUT,
    JsonArrayLengthPostPreprocessSchema,
  );

export type JsonArrayLengthInput = z.infer<
  typeof JsonArrayLengthValidationSchema
>;

export const JSON_KEYS_ALIAS_GROUPS = JSON_EXTRACT_ALIAS_GROUPS;
export const preprocessJsonKeysDirectInput = preprocessJsonExtractDirectInput;
export const preprocessJsonKeysInput = (
  rawVal: unknown,
  isCodeMode = false,
): unknown =>
  isCodeMode
    ? preprocessJsonInspectInput(rawVal, true)
    : preprocessJsonKeysDirectInput(rawVal);

/**
 * [BOUNDARY] Pure `.strict()` ZodObject registration schema for `sqlite_json_keys`.
 * Preserves MCP `tools/list` JSON Schema without `.default(...)`, `null`
 * union types, or Code Mode container/string/BigInt coercions.
 */
export const JsonKeysSchema = z
  .object(buildDirectJsonReadFields("Path to object (defaults to $)", "Path to object"))
  .strict();

export const JsonKeysDirectPostPreprocessSchema =
  JsonExtractDirectPostPreprocessSchema;
export const JsonKeysPostPreprocessSchema = JsonExtractPostPreprocessSchema;

/** Direct MCP handler-side validation schema for `sqlite_json_keys`. */
export const JsonKeysValidationSchema = buildValidatedPreprocessSchema(
  preprocessJsonKeysDirectInput,
  INVALID_JSON_CORE_INPUT,
  JsonKeysDirectPostPreprocessSchema,
);

/** Code Mode handler-side validation schema for `sqlite_json_keys`. */
export const JsonKeysCodeModeValidationSchema = buildValidatedPreprocessSchema(
  (val) => preprocessJsonKeysInput(val, true),
  INVALID_JSON_CORE_INPUT,
  JsonKeysPostPreprocessSchema,
);

export type JsonKeysInput = z.infer<typeof JsonKeysValidationSchema>;
