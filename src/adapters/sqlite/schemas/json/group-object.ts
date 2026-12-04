/**
 * JSON Group Object Dual-Schema Definitions
 *
 * Exports:
 * - `JsonGroupObjectSchema`: pure top-level `.strict()` `ZodObject` for MCP
 *   registration (descriptions preserved, zero defaults, zero `null` types).
 * - `JsonGroupObjectPostPreprocessSchema`: strict canonical validation schema.
 * - `JsonGroupObjectValidationSchema`: handler/test schema wiring
 *   `preprocessJsonGroupObjectInput` -> `JsonGroupObjectPostPreprocessSchema`.
 */

import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { WhereConditionSchema, normalizeConditions } from "../where.js";
import {
  coerceAnalyzeSampleSize,
  coerceCreateCollectionBoolean,
  withoutSymbolSentinel,
} from "./admin-collection-coercers.js";
import {
  coerceDirectJsonConditionsReg,
  directJsonNullToUndefined,
  directJsonNumberReg,
} from "./core-direct-guards.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";
import { preprocessJsonGroupObjectDirectInput } from "./group-object-direct-preprocess.js";
import { preprocessJsonGroupObjectInput } from "./group-object-preprocess.js";

const regStringField = z.preprocess(
  directJsonNullToUndefined,
  z.string().optional(),
);

const regBooleanField = z.preprocess(
  directJsonNullToUndefined,
  z.boolean().optional(),
);

const regNumberField = z.preprocess(
  directJsonNumberReg,
  z.number().optional(),
);

const regConditionsField = z.preprocess(
  coerceDirectJsonConditionsReg,
  z.union([z.array(WhereConditionSchema), z.string()]).optional(),
);

const regWhereField = z.preprocess(
  directJsonNullToUndefined,
  z.string().optional(),
);

/**
 * Pure `.strict()` ZodObject registration schema for `sqlite_json_group_object`.
 * Exposes canonical fields and all documented aliases with non-empty descriptions,
 * zero `.default(...)` properties, and zero `type: "null"` schemas so `{}` and
 * domain-invalid edge values reach the handler cleanly.
 */
export const JsonGroupObjectSchema = z
  .object({
    table: regStringField.describe("Table name"),
    tableName: regStringField.describe("Alias for table: Table name"),
    table_name: regStringField.describe("Alias for table: Table name"),
    name: regStringField.describe("Alias for table: Table name"),
    tbl: regStringField.describe("Alias for table: Table name"),
    collection: regStringField.describe(
      "Alias for table: JSON collection table name",
    ),
    collectionName: regStringField.describe(
      "Alias for table: JSON collection table name",
    ),
    collection_name: regStringField.describe(
      "Alias for table: JSON collection table name",
    ),
    schema: regStringField.describe(
      "Optional schema/database name (e.g., 'main', 'temp', or attached database alias)",
    ),
    database: regStringField.describe("Alias for schema: Database/schema name"),
    db: regStringField.describe("Alias for schema: Database/schema name"),
    alias: regStringField.describe(
      "Alias for schema: Attached database alias",
    ),
    keyColumn: regStringField.describe(
      "Column for object keys (or SQL expression if allowExpressions is true). Defaults to rowid.",
    ),
    key_column: regStringField.describe(
      "Alias for keyColumn: Column for object keys",
    ),
    key: regStringField.describe("Alias for keyColumn: Column for object keys"),
    keyCol: regStringField.describe(
      "Alias for keyColumn: Column for object keys",
    ),
    key_col: regStringField.describe(
      "Alias for keyColumn: Column for object keys",
    ),
    keyColumnName: regStringField.describe(
      "Alias for keyColumn: Column for object keys",
    ),
    key_column_name: regStringField.describe(
      "Alias for keyColumn: Column for object keys",
    ),
    valueColumn: regStringField.describe(
      "Column for object values (or SQL expression if allowExpressions is true). For aggregates like COUNT(*), use aggregateFunction instead.",
    ),
    value_column: regStringField.describe(
      "Alias for valueColumn: Column for object values",
    ),
    value: regStringField.describe(
      "Alias for valueColumn: Column for object values",
    ),
    valColumn: regStringField.describe(
      "Alias for valueColumn: Column for object values",
    ),
    val_column: regStringField.describe(
      "Alias for valueColumn: Column for object values",
    ),
    valueCol: regStringField.describe(
      "Alias for valueColumn: Column for object values",
    ),
    value_col: regStringField.describe(
      "Alias for valueColumn: Column for object values",
    ),
    valueColumnName: regStringField.describe(
      "Alias for valueColumn: Column for object values",
    ),
    value_column_name: regStringField.describe(
      "Alias for valueColumn: Column for object values",
    ),
    column: regStringField.describe(
      "Column for object values (or keyColumn if valueColumn/aggregateFunction is set)",
    ),
    columnName: regStringField.describe(
      "Alias for column: Target key or value column",
    ),
    column_name: regStringField.describe(
      "Alias for column: Target key or value column",
    ),
    col: regStringField.describe("Alias for column: Target key or value column"),
    field: regStringField.describe(
      "Alias for column: Target key or value column",
    ),
    groupByColumn: regStringField.describe(
      "Column to group by. For JSON collection tables, use allowExpressions with json_extract(data, '$.field') instead.",
    ),
    group_by_column: regStringField.describe(
      "Alias for groupByColumn: Column to group by",
    ),
    groupBy: regStringField.describe(
      "Alias for groupByColumn: Column to group by",
    ),
    group_by: regStringField.describe(
      "Alias for groupByColumn: Column to group by",
    ),
    groupColumn: regStringField.describe(
      "Alias for groupByColumn: Column to group by",
    ),
    group_column: regStringField.describe(
      "Alias for groupByColumn: Column to group by",
    ),
    group: regStringField.describe(
      "Alias for groupByColumn: Column to group by",
    ),
    aggregateFunction: regStringField.describe(
      "Aggregate function to use for values (e.g., 'COUNT(*)', 'SUM(amount)', 'AVG(price)'). When provided, builds object from pre-aggregated subquery results.",
    ),
    aggregate_function: regStringField.describe(
      "Alias for aggregateFunction: Aggregate SQL expression",
    ),
    aggregate: regStringField.describe(
      "Alias for aggregateFunction: Aggregate SQL expression",
    ),
    agg: regStringField.describe(
      "Alias for aggregateFunction: Aggregate SQL expression",
    ),
    aggFunction: regStringField.describe(
      "Alias for aggregateFunction: Aggregate SQL expression",
    ),
    agg_function: regStringField.describe(
      "Alias for aggregateFunction: Aggregate SQL expression",
    ),
    allowExpressions: regBooleanField.describe(
      "Allow SQL expressions (like json_extract) instead of strict column identifiers",
    ),
    allow_expressions: regBooleanField.describe(
      "Alias for allowExpressions: Allow SQL expressions",
    ),
    allowExpression: regBooleanField.describe(
      "Alias for allowExpressions: Allow SQL expressions",
    ),
    allow_expression: regBooleanField.describe(
      "Alias for allowExpressions: Allow SQL expressions",
    ),
    expressions: regBooleanField.describe(
      "Alias for allowExpressions: Allow SQL expressions",
    ),
    rawExpression: regBooleanField.describe(
      "Alias for allowExpressions: Allow SQL expressions",
    ),
    raw_expression: regBooleanField.describe(
      "Alias for allowExpressions: Allow SQL expressions",
    ),
    conditions: regConditionsField.describe("Optional WHERE conditions"),
    condition: regConditionsField.describe(
      "Alias for conditions: Optional WHERE condition",
    ),
    filter: regConditionsField.describe(
      "Alias for conditions: Optional WHERE filter",
    ),
    whereClause: regWhereField.describe("Deprecated: Use conditions instead"),
    where: regWhereField.describe("Alias for whereClause: Raw SQL WHERE clause"),
    where_clause: regWhereField.describe(
      "Alias for whereClause: Raw SQL WHERE clause",
    ),
    limit: regNumberField.describe(
      "Maximum number of rows/groups to return (1-10000, default 100)",
    ),
    maxResults: regNumberField.describe(
      "Alias for limit: Maximum rows/groups to return",
    ),
    max_results: regNumberField.describe(
      "Alias for limit: Maximum rows/groups to return",
    ),
    maxRows: regNumberField.describe(
      "Alias for limit: Maximum rows/groups to return",
    ),
    max_rows: regNumberField.describe(
      "Alias for limit: Maximum rows/groups to return",
    ),
    topK: regNumberField.describe(
      "Alias for limit: Maximum rows/groups to return",
    ),
    top_k: regNumberField.describe(
      "Alias for limit: Maximum rows/groups to return",
    ),
    offset: regNumberField.describe("Number of rows/groups to skip (default 0)"),
    skip: regNumberField.describe(
      "Alias for offset: Number of rows/groups to skip",
    ),
    pageOffset: regNumberField.describe(
      "Alias for offset: Number of rows/groups to skip",
    ),
    page_offset: regNumberField.describe(
      "Alias for offset: Number of rows/groups to skip",
    ),
  })
  .strict();

const sharedGroupObjectPostBaseFields = {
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
    .describe("Optional schema/database name"),
  keyColumn: z
    .string()
    .min(1, "keyColumn cannot be empty")
    .refine((c) => c.trim().length > 0, {
      message: "keyColumn cannot be empty",
    })
    .optional()
    .describe(
      "Column for object keys (or SQL expression if allowExpressions is true). Defaults to rowid.",
    ),
  valueColumn: z
    .string()
    .min(1, "valueColumn cannot be empty")
    .refine((c) => c.trim().length > 0, {
      message: "valueColumn cannot be empty",
    })
    .optional()
    .describe(
      "Column for object values (or SQL expression if allowExpressions is true). For aggregates like COUNT(*), use aggregateFunction instead.",
    ),
  groupByColumn: z
    .string()
    .min(1, "groupByColumn cannot be empty")
    .refine((c) => c.trim().length > 0, {
      message: "groupByColumn cannot be empty",
    })
    .optional()
    .describe(
      "Column to group by. For JSON collection tables, use allowExpressions with json_extract(data, '$.field') instead.",
    ),
  whereClause: z
    .string()
    .refine((w) => w.trim().length > 0, {
      message: "WHERE clause cannot be empty",
    })
    .optional()
    .describe("Deprecated: Use conditions instead"),
  aggregateFunction: z
    .string()
    .min(1, "aggregateFunction cannot be empty")
    .refine((f) => f.trim().length > 0, {
      message: "aggregateFunction cannot be empty",
    })
    .optional()
    .describe(
      "Aggregate function to use for values (e.g., 'COUNT(*)', 'SUM(amount)', 'AVG(price)'). When provided, builds object from pre-aggregated subquery results.",
    ),
};

/** Direct MCP post-preprocess validation schema for `sqlite_json_group_object`. */
export const JsonGroupObjectDirectPostPreprocessSchema = z
  .object({
    ...sharedGroupObjectPostBaseFields,
    conditions: z
      .preprocess(
        coerceDirectJsonConditionsReg,
        z
          .array(WhereConditionSchema)
          .min(1, "conditions cannot be empty when provided")
          .optional(),
      )
      .describe("Optional WHERE conditions"),
    allowExpressions: z
      .preprocess(
        directJsonNullToUndefined,
        z.boolean().optional().default(false),
      )
      .describe(
        "Allow SQL expressions (like json_extract) instead of strict column identifiers",
      ),
    limit: z
      .preprocess(
        directJsonNumberReg,
        z
          .number()
          .int("limit must be an integer")
          .min(1, "limit must be at least 1")
          .max(10000, "limit must be at most 10000")
          .optional()
          .default(100),
      )
      .describe("Maximum number of rows/groups to return (1-10000)"),
    offset: z
      .preprocess(
        directJsonNumberReg,
        z
          .number()
          .int("offset must be an integer")
          .min(0, "offset must be non-negative")
          .max(Number.MAX_SAFE_INTEGER, "offset must be a safe integer")
          .optional()
          .default(0),
      )
      .describe("Number of rows/groups to skip"),
  })
  .strict();

/** Code Mode post-preprocess validation schema for `sqlite_json_group_object`. */
export const JsonGroupObjectPostPreprocessSchema = z
  .object({
    ...sharedGroupObjectPostBaseFields,
    conditions: z
      .preprocess(
        normalizeConditions,
        z
          .array(WhereConditionSchema)
          .min(1, "conditions cannot be empty when provided")
          .optional(),
      )
      .describe("Optional WHERE conditions"),
    allowExpressions: z
      .preprocess(
        withoutSymbolSentinel(coerceCreateCollectionBoolean),
        z.boolean().optional().default(false),
      )
      .describe(
        "Allow SQL expressions (like json_extract) instead of strict column identifiers",
      ),
    limit: z
      .preprocess(
        withoutSymbolSentinel(coerceAnalyzeSampleSize),
        z
          .number()
          .int("limit must be an integer")
          .min(1, "limit must be at least 1")
          .max(10000, "limit must be at most 10000")
          .optional()
          .default(100),
      )
      .describe("Maximum number of rows/groups to return (1-10000)"),
    offset: z
      .preprocess(
        withoutSymbolSentinel(coerceAnalyzeSampleSize),
        z
          .number()
          .int("offset must be an integer")
          .min(0, "offset must be non-negative")
          .max(Number.MAX_SAFE_INTEGER, "offset must be a safe integer")
          .optional()
          .default(0),
      )
      .describe("Number of rows/groups to skip"),
  })
  .strict();

/** Direct MCP handler-side validation schema for `sqlite_json_group_object`. */
export const JsonGroupObjectValidationSchema = buildValidatedPreprocessSchema(
  preprocessJsonGroupObjectDirectInput,
  INVALID_JSON_CORE_INPUT,
  JsonGroupObjectDirectPostPreprocessSchema,
);

/** Code Mode handler-side validation schema for `sqlite_json_group_object`. */
export const JsonGroupObjectCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    (val) => preprocessJsonGroupObjectInput(val, true),
    INVALID_JSON_CORE_INPUT,
    JsonGroupObjectPostPreprocessSchema,
  );

export type JsonGroupObjectInput = z.infer<
  typeof JsonGroupObjectDirectPostPreprocessSchema
>;
