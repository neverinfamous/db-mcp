import { z } from "zod";
import { WhereConditionSchema } from "../where.js";
import { sharedJsonTableAndColumnRegistrationFields } from "./core.js";
import { coerceOptionalJsonRegistrationString } from "./core-preprocess.js";
import {
  coerceJsonConditionsValue,
  coerceJsonFilterPathsValue,
  coerceJsonPathsRegistration,
  coerceJsonPathsValidation,
  coerceJsonSelectQueryInt,
  coerceNullableWhereString,
  preprocessJsonQueryInput,
  preprocessJsonSelectInput,
} from "./select-query-preprocess.js";

const optionalRegString = z.preprocess(
  coerceOptionalJsonRegistrationString,
  z.string().optional(),
);

const optionalRegPaths = z.preprocess(
  coerceJsonPathsRegistration,
  z.union([z.array(z.string()), z.string()]).optional(),
);

const optionalRegConditions = z.preprocess(
  coerceJsonConditionsValue,
  z.union([z.array(WhereConditionSchema), z.string()]).optional(),
);

const optionalValidationConditions = z.preprocess(
  coerceJsonConditionsValue,
  z
    .array(WhereConditionSchema)
    .min(1, "conditions cannot be empty when provided")
    .optional(),
);

const optionalRegWhereClause = z.preprocess(
  coerceNullableWhereString,
  z.string().optional(),
);

const optionalValidationWhereClause = z.preprocess(
  coerceNullableWhereString,
  z
    .string()
    .refine((w) => w.trim().length > 0, {
      message: "WHERE clause cannot be empty",
    })
    .optional(),
);

const optionalRegOffset = z.preprocess(
  coerceJsonSelectQueryInt,
  z.number().optional(),
);

const optionalRegLimit = z.preprocess(
  coerceJsonSelectQueryInt,
  z.number().optional(),
);

const optionalRegFilterPaths = z.preprocess(
  coerceJsonFilterPathsValue,
  z.record(z.string(), z.unknown()).optional(),
);

/**
 * [BOUNDARY] Pure `.strict()` MCP registration schema for `sqlite_json_select`.
 * Contains zero top-level `z.preprocess`/`.transform()` and zero `.default()` calls
 * so `tools/list` preserves full JSON Schema metadata and alias parameters.
 */
export const JsonSelectSchema = z
  .object({
    ...sharedJsonTableAndColumnRegistrationFields,
    paths: optionalRegPaths.describe("JSON paths to extract"),
    path: optionalRegPaths.describe("Alias for paths"),
    selectPaths: optionalRegPaths.describe("Alias for paths"),
    select_paths: optionalRegPaths.describe("Alias for paths"),
    selectPath: optionalRegPaths.describe("Alias for paths"),
    select_path: optionalRegPaths.describe("Alias for paths"),
    jsonPath: optionalRegPaths.describe("Alias for paths"),
    json_path: optionalRegPaths.describe("Alias for paths"),
    jsonPaths: optionalRegPaths.describe("Alias for paths"),
    json_paths: optionalRegPaths.describe("Alias for paths"),
    keys: optionalRegPaths.describe("Alias for paths"),
    conditions: optionalRegConditions.describe("Optional WHERE conditions"),
    condition: optionalRegConditions.describe("Alias for conditions"),
    filter: optionalRegConditions.describe("Alias for conditions"),
    whereClause: optionalRegWhereClause.describe(
      "Optional SQL WHERE clause for complex conditions (e.g. using json_extract)",
    ),
    where: optionalRegWhereClause.describe("Alias for whereClause"),
    where_clause: optionalRegWhereClause.describe("Alias for whereClause"),
    offset: optionalRegOffset.describe(
      "Number of rows to skip (must be >= 0)",
    ),
    skip: optionalRegOffset.describe("Alias for offset"),
    pageOffset: optionalRegOffset.describe("Alias for offset"),
    page_offset: optionalRegOffset.describe("Alias for offset"),
    limit: optionalRegLimit.describe(
      "Maximum number of rows to return (1-10000)",
    ),
    maxResults: optionalRegLimit.describe("Alias for limit"),
    max_results: optionalRegLimit.describe("Alias for limit"),
    maxRows: optionalRegLimit.describe("Alias for limit"),
    max_rows: optionalRegLimit.describe("Alias for limit"),
    topK: optionalRegLimit.describe("Alias for limit"),
    top_k: optionalRegLimit.describe("Alias for limit"),
  })
  .strict();

/**
 * Handler-side strict post-preprocess validation schema for `sqlite_json_select`.
 */
export const JsonSelectPostPreprocessSchema = z
  .object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Table name"),
    schema: optionalRegString
      .refine((s) => s === undefined || s.trim().length > 0, {
        message: "Schema name cannot be empty",
      })
      .describe("Optional database schema"),
    column: z
      .string()
      .min(1, "Column name is required")
      .refine((c) => c.trim().length > 0, {
        message: "Column name cannot be empty",
      })
      .describe("JSON column name"),
    paths: z
      .preprocess(
        coerceJsonPathsValidation,
        z.array(z.string()).max(100).optional(),
      )
      .describe("JSON paths to extract"),
    conditions: optionalValidationConditions.describe("Optional WHERE conditions"),
    whereClause: optionalValidationWhereClause.describe(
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

/**
 * Handler-side direct MCP validation schema for `sqlite_json_select`.
 */
export const JsonSelectValidationSchema = z.preprocess(
  (val) => preprocessJsonSelectInput(val, false),
  JsonSelectPostPreprocessSchema,
);

/**
 * [BOUNDARY] Pure `.strict()` MCP registration schema for `sqlite_json_query`.
 */
export const JsonQuerySchema = z
  .object({
    ...sharedJsonTableAndColumnRegistrationFields,
    filterPaths: optionalRegFilterPaths.describe(
      'JSON path filters (max 50 keys, e.g., { "$.type": "article" })',
    ),
    filters: optionalRegFilterPaths.describe("Alias for filterPaths"),
    filter_paths: optionalRegFilterPaths.describe("Alias for filterPaths"),
    selectPaths: optionalRegPaths.describe(
      "JSON paths to extract from matching rows",
    ),
    paths: optionalRegPaths.describe("Alias for selectPaths"),
    path: optionalRegPaths.describe("Alias for selectPaths"),
    selectPath: optionalRegPaths.describe("Alias for selectPaths"),
    select_path: optionalRegPaths.describe("Alias for selectPaths"),
    select_paths: optionalRegPaths.describe("Alias for selectPaths"),
    jsonPath: optionalRegPaths.describe("Alias for selectPaths"),
    json_path: optionalRegPaths.describe("Alias for selectPaths"),
    jsonPaths: optionalRegPaths.describe("Alias for selectPaths"),
    json_paths: optionalRegPaths.describe("Alias for selectPaths"),
    keys: optionalRegPaths.describe("Alias for selectPaths"),
    conditions: optionalRegConditions.describe("Optional WHERE conditions"),
    condition: optionalRegConditions.describe("Alias for conditions"),
    filter: optionalRegConditions.describe("Alias for conditions"),
    whereClause: optionalRegWhereClause.describe(
      "Optional SQL WHERE clause for complex conditions (e.g. using json_extract)",
    ),
    where: optionalRegWhereClause.describe("Alias for whereClause"),
    where_clause: optionalRegWhereClause.describe("Alias for whereClause"),
    offset: optionalRegOffset.describe(
      "Number of rows to skip (must be >= 0)",
    ),
    skip: optionalRegOffset.describe("Alias for offset"),
    pageOffset: optionalRegOffset.describe("Alias for offset"),
    page_offset: optionalRegOffset.describe("Alias for offset"),
    limit: optionalRegLimit.describe(
      "Maximum number of rows to return (1-10000)",
    ),
    maxResults: optionalRegLimit.describe("Alias for limit"),
    max_results: optionalRegLimit.describe("Alias for limit"),
    maxRows: optionalRegLimit.describe("Alias for limit"),
    max_rows: optionalRegLimit.describe("Alias for limit"),
    topK: optionalRegLimit.describe("Alias for limit"),
    top_k: optionalRegLimit.describe("Alias for limit"),
  })
  .strict();

/**
 * Handler-side strict validation schema for `sqlite_json_query` after alias/table normalization.
 */
/**
 * Handler-side strict post-preprocess validation schema for `sqlite_json_query`.
 */
export const JsonQueryPostPreprocessSchema = z
  .object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Table name"),
    schema: optionalRegString
      .refine((s) => s === undefined || s.trim().length > 0, {
        message: "Schema name cannot be empty",
      })
      .describe("Optional database schema"),
    column: z
      .string()
      .min(1, "Column name is required")
      .refine((c) => c.trim().length > 0, {
        message: "Column name cannot be empty",
      })
      .describe("JSON column name"),
    filterPaths: optionalRegFilterPaths.describe(
      "JSON path filters (key = path, value = expected value)",
    ),
    selectPaths: z
      .preprocess(
        coerceJsonPathsValidation,
        z.array(z.string()).max(100).optional(),
      )
      .describe("JSON paths to extract from matching rows"),
    conditions: optionalValidationConditions.describe("Optional WHERE conditions"),
    whereClause: optionalValidationWhereClause.describe(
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

/**
 * Handler-side direct MCP validation schema for `sqlite_json_query`.
 */
export const JsonQueryValidationSchema = z.preprocess(
  (val) => preprocessJsonQueryInput(val, false),
  JsonQueryPostPreprocessSchema,
);

export type JsonSelectInput = z.infer<typeof JsonSelectSchema>;
export type JsonSelectValidationInput = z.infer<
  typeof JsonSelectValidationSchema
>;
export type JsonQueryInput = z.infer<typeof JsonQuerySchema>;
export type JsonQueryValidationInput = z.infer<
  typeof JsonQueryValidationSchema
>;
