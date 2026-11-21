import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { WhereConditionSchema } from "../where.js";
import {
  coerceDirectJsonConditionsReg,
  directJsonNullToUndefined,
  directJsonNumberReg,
} from "./core-direct-guards.js";
import {
  INVALID_JSON_CORE_INPUT,
  coerceOptionalJsonRegistrationString,
} from "./core-preprocess.js";
import {
  optionalDirectJsonConditions,
  optionalDirectJsonString,
  sharedDirectJsonTableAndColumnRegistrationFields,
} from "./core.js";
import { OptionalDirectJsonWhereReg } from "./jsonb-storage.js";
import {
  INVALID_FILTER_PATHS_VALUE,
  INVALID_PATHS_VALUE,
} from "./select-query-guards.js";
import {
  coerceDirectRegFilterPaths,
  preprocessJsonQueryDirectInput,
  preprocessJsonSelectDirectInput,
} from "./select-query-direct-preprocess.js";
import {
  coerceJsonConditionsValue,
  coerceJsonFilterPathsValue,
  coerceJsonPathsValidation,
  coerceJsonSelectQueryInt,
  coerceNullableWhereString,
  preprocessJsonQueryInput,
  preprocessJsonSelectInput,
} from "./select-query-preprocess.js";

export {
  preprocessJsonQueryDirectInput,
  preprocessJsonSelectDirectInput,
};

const optionalDirectRegPaths = z.preprocess(
  directJsonNullToUndefined,
  z.union([z.array(z.string()), z.string()]).optional(),
);

const optionalDirectRegNumber = z.preprocess(
  directJsonNumberReg,
  z.number().optional(),
);

const optionalDirectRegFilterPaths = z.preprocess(
  coerceDirectRegFilterPaths,
  z.record(z.string(), z.unknown()).optional(),
);

const optionalCodeModeSchema = buildValidatedPreprocessSchema(
  coerceOptionalJsonRegistrationString,
  INVALID_JSON_CORE_INPUT,
  z
    .string()
    .refine((s) => s.trim().length > 0, {
      message: "Schema name cannot be empty",
    })
    .optional(),
  "Invalid schema: expected a schema name string",
).optional();

const optionalCodeModePaths = buildValidatedPreprocessSchema(
  coerceJsonPathsValidation,
  INVALID_PATHS_VALUE,
  z.array(z.string()).max(100).optional(),
  "Invalid paths: expected a JSON path string or array of strings",
).optional();

const optionalCodeModeConditions = buildValidatedPreprocessSchema(
  coerceJsonConditionsValue,
  INVALID_FILTER_PATHS_VALUE,
  z
    .array(WhereConditionSchema)
    .min(1, "conditions cannot be empty when provided")
    .optional(),
  "Invalid conditions: expected condition objects or array",
).optional();

const optionalCodeModeFilterPaths = buildValidatedPreprocessSchema(
  coerceJsonFilterPathsValue,
  INVALID_FILTER_PATHS_VALUE,
  z.record(z.string(), z.unknown()).optional(),
  "Invalid filterPaths: expected plain object mapping JSON paths to filter values",
).optional();

const optionalCodeModeWhereClause = z.preprocess(
  coerceNullableWhereString,
  z
    .string()
    .refine((w) => w.trim().length > 0, {
      message: "WHERE clause cannot be empty",
    })
    .optional(),
);

/**
 * [BOUNDARY] Pure `.strict()` MCP registration schema for `sqlite_json_select`.
 * Contains zero top-level `z.preprocess`/`.transform()` and zero `.default()` calls
 * so `tools/list` preserves full JSON Schema metadata and alias parameters.
 */
export const JsonSelectSchema = z
  .object({
    ...sharedDirectJsonTableAndColumnRegistrationFields,
    paths: optionalDirectRegPaths.describe("JSON paths to extract"),
    path: optionalDirectRegPaths.describe("Alias for paths"),
    selectPaths: optionalDirectRegPaths.describe("Alias for paths"),
    select_paths: optionalDirectRegPaths.describe("Alias for paths"),
    selectPath: optionalDirectRegPaths.describe("Alias for paths"),
    select_path: optionalDirectRegPaths.describe("Alias for paths"),
    jsonPath: optionalDirectRegPaths.describe("Alias for paths"),
    json_path: optionalDirectRegPaths.describe("Alias for paths"),
    jsonPaths: optionalDirectRegPaths.describe("Alias for paths"),
    json_paths: optionalDirectRegPaths.describe("Alias for paths"),
    keys: optionalDirectRegPaths.describe("Alias for paths"),
    conditions: optionalDirectJsonConditions.describe("Optional WHERE conditions"),
    condition: optionalDirectJsonConditions.describe("Alias for conditions"),
    filter: optionalDirectJsonConditions.describe("Alias for conditions"),
    whereClause: optionalDirectJsonString.describe(
      "Optional SQL WHERE clause for complex conditions (e.g. using json_extract)",
    ),
    where: OptionalDirectJsonWhereReg.describe("Alias for whereClause"),
    where_clause: optionalDirectJsonString.describe("Alias for whereClause"),
    offset: optionalDirectRegNumber.describe(
      "Number of rows to skip (must be >= 0)",
    ),
    skip: optionalDirectRegNumber.describe("Alias for offset"),
    pageOffset: optionalDirectRegNumber.describe("Alias for offset"),
    page_offset: optionalDirectRegNumber.describe("Alias for offset"),
    limit: optionalDirectRegNumber.describe(
      "Maximum number of rows to return (1-10000)",
    ),
    maxResults: optionalDirectRegNumber.describe("Alias for limit"),
    max_results: optionalDirectRegNumber.describe("Alias for limit"),
    maxRows: optionalDirectRegNumber.describe("Alias for limit"),
    max_rows: optionalDirectRegNumber.describe("Alias for limit"),
    topK: optionalDirectRegNumber.describe("Alias for limit"),
    top_k: optionalDirectRegNumber.describe("Alias for limit"),
  })
  .strict();

const sharedDirectPostFields = {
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
  schema: z
    .string()
    .min(1, "Schema name cannot be empty")
    .refine((s) => s.trim().length > 0, {
      message: "Schema name cannot be empty",
    })
    .optional()
    .describe("Optional database schema"),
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
    .describe("JSON column name"),
  conditions: z
    .preprocess(
      coerceDirectJsonConditionsReg,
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
    .describe(
      "Optional SQL WHERE clause for complex conditions (e.g. using json_extract)",
    ),
  offset: z
    .number({ error: () => "offset must be an integer" })
    .int("offset must be an integer")
    .min(0, "offset must be at least 0")
    .default(0),
  limit: z
    .number({ error: () => "limit must be an integer" })
    .int("limit must be an integer")
    .min(1, "limit must be at least 1")
    .max(10000, "limit must be at most 10000")
    .default(100),
};

/** Direct MCP strict post-preprocess validation schema for `sqlite_json_select`. */
export const JsonSelectDirectPostPreprocessSchema = z
  .object({
    ...sharedDirectPostFields,
    paths: z
      .array(z.string())
      .max(100)
      .optional()
      .describe("JSON paths to extract"),
  })
  .strict();

/** Code Mode strict post-preprocess validation schema for `sqlite_json_select`. */
export const JsonSelectPostPreprocessSchema = z
  .object({
    table: sharedDirectPostFields.table,
    schema: optionalCodeModeSchema.describe("Optional database schema"),
    column: sharedDirectPostFields.column,
    paths: optionalCodeModePaths.describe("JSON paths to extract"),
    conditions: optionalCodeModeConditions.describe("Optional WHERE conditions"),
    whereClause: optionalCodeModeWhereClause.describe(
      "Optional SQL WHERE clause for complex conditions (e.g. using json_extract)",
    ),
    offset: z.preprocess(
      coerceJsonSelectQueryInt,
      z.number().int().min(0).default(0),
    ),
    limit: z.preprocess(
      coerceJsonSelectQueryInt,
      z.number().int().min(1).max(10000).default(100),
    ),
  })
  .strict();

/** Handler-side direct MCP validation schema for `sqlite_json_select`. */
export const JsonSelectValidationSchema = buildValidatedPreprocessSchema(
  preprocessJsonSelectDirectInput,
  INVALID_JSON_CORE_INPUT,
  JsonSelectDirectPostPreprocessSchema,
);

/** Handler-side Code Mode validation schema for `sqlite_json_select`. */
export const JsonSelectCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    (val) => preprocessJsonSelectInput(val, true),
    INVALID_JSON_CORE_INPUT,
    JsonSelectPostPreprocessSchema,
  );

/**
 * [BOUNDARY] Pure `.strict()` MCP registration schema for `sqlite_json_query`.
 */
export const JsonQuerySchema = z
  .object({
    ...sharedDirectJsonTableAndColumnRegistrationFields,
    filterPaths: optionalDirectRegFilterPaths.describe(
      'JSON path filters (max 50 keys, e.g., { "$.type": "article" })',
    ),
    filters: optionalDirectRegFilterPaths.describe("Alias for filterPaths"),
    filter_paths: optionalDirectRegFilterPaths.describe(
      "Alias for filterPaths",
    ),
    selectPaths: optionalDirectRegPaths.describe(
      "JSON paths to extract from matching rows",
    ),
    paths: optionalDirectRegPaths.describe("Alias for selectPaths"),
    path: optionalDirectRegPaths.describe("Alias for selectPaths"),
    selectPath: optionalDirectRegPaths.describe("Alias for selectPaths"),
    select_path: optionalDirectRegPaths.describe("Alias for selectPaths"),
    select_paths: optionalDirectRegPaths.describe("Alias for selectPaths"),
    jsonPath: optionalDirectRegPaths.describe("Alias for selectPaths"),
    json_path: optionalDirectRegPaths.describe("Alias for selectPaths"),
    jsonPaths: optionalDirectRegPaths.describe("Alias for selectPaths"),
    json_paths: optionalDirectRegPaths.describe("Alias for selectPaths"),
    keys: optionalDirectRegPaths.describe("Alias for selectPaths"),
    conditions: optionalDirectJsonConditions.describe("Optional WHERE conditions"),
    condition: optionalDirectJsonConditions.describe("Alias for conditions"),
    filter: optionalDirectJsonConditions.describe("Alias for conditions"),
    whereClause: optionalDirectJsonString.describe(
      "Optional SQL WHERE clause for complex conditions (e.g. using json_extract)",
    ),
    where: OptionalDirectJsonWhereReg.describe("Alias for whereClause"),
    where_clause: optionalDirectJsonString.describe("Alias for whereClause"),
    offset: optionalDirectRegNumber.describe(
      "Number of rows to skip (must be >= 0)",
    ),
    skip: optionalDirectRegNumber.describe("Alias for offset"),
    pageOffset: optionalDirectRegNumber.describe("Alias for offset"),
    page_offset: optionalDirectRegNumber.describe("Alias for offset"),
    limit: optionalDirectRegNumber.describe(
      "Maximum number of rows to return (1-10000)",
    ),
    maxResults: optionalDirectRegNumber.describe("Alias for limit"),
    max_results: optionalDirectRegNumber.describe("Alias for limit"),
    maxRows: optionalDirectRegNumber.describe("Alias for limit"),
    max_rows: optionalDirectRegNumber.describe("Alias for limit"),
    topK: optionalDirectRegNumber.describe("Alias for limit"),
    top_k: optionalDirectRegNumber.describe("Alias for limit"),
  })
  .strict();

/** Direct MCP strict post-preprocess validation schema for `sqlite_json_query`. */
export const JsonQueryDirectPostPreprocessSchema = z
  .object({
    ...sharedDirectPostFields,
    filterPaths: z
      .record(z.string(), z.unknown())
      .optional()
      .describe("JSON path filters (key = path, value = expected value)"),
    selectPaths: z
      .array(z.string())
      .max(100)
      .optional()
      .describe("JSON paths to extract from matching rows"),
  })
  .strict();

/** Code Mode strict post-preprocess validation schema for `sqlite_json_query`. */
export const JsonQueryPostPreprocessSchema = z
  .object({
    table: sharedDirectPostFields.table,
    schema: optionalCodeModeSchema.describe("Optional database schema"),
    column: sharedDirectPostFields.column,
    filterPaths: optionalCodeModeFilterPaths.describe(
      "JSON path filters (key = path, value = expected value)",
    ),
    selectPaths: optionalCodeModePaths.describe(
      "JSON paths to extract from matching rows",
    ),
    conditions: optionalCodeModeConditions.describe("Optional WHERE conditions"),
    whereClause: optionalCodeModeWhereClause.describe(
      "Optional SQL WHERE clause for complex conditions (e.g. using json_extract)",
    ),
    offset: z.preprocess(
      coerceJsonSelectQueryInt,
      z.number().int().min(0).default(0),
    ),
    limit: z.preprocess(
      coerceJsonSelectQueryInt,
      z.number().int().min(1).max(10000).default(100),
    ),
  })
  .strict();

/** Handler-side direct MCP validation schema for `sqlite_json_query`. */
export const JsonQueryValidationSchema = buildValidatedPreprocessSchema(
  preprocessJsonQueryDirectInput,
  INVALID_JSON_CORE_INPUT,
  JsonQueryDirectPostPreprocessSchema,
);

/** Handler-side Code Mode validation schema for `sqlite_json_query`. */
export const JsonQueryCodeModeValidationSchema = buildValidatedPreprocessSchema(
  (val) => preprocessJsonQueryInput(val, true),
  INVALID_JSON_CORE_INPUT,
  JsonQueryPostPreprocessSchema,
);

export type JsonSelectInput = z.infer<typeof JsonSelectSchema>;
export type JsonSelectValidationInput = z.infer<
  typeof JsonSelectDirectPostPreprocessSchema
>;
export type JsonQueryInput = z.infer<typeof JsonQuerySchema>;
export type JsonQueryValidationInput = z.infer<
  typeof JsonQueryDirectPostPreprocessSchema
>;
