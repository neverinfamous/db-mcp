import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import {
  coerceAnalyzeSampleSize,
  coerceCreateCollectionBoolean,
} from "./admin-collection-coercers.js";
import {
  JSON_EACH_ALIAS_GROUPS,
  JSON_GROUP_ARRAY_ALIAS_GROUPS,
  preprocessJsonEachInput,
  preprocessJsonGroupArrayInput,
} from "./aggregations-preprocess.js";
import { sharedJsonTableAndColumnRegistrationFields } from "./core.js";
import {
  JsonExtractPostPreprocessSchema,
  buildJsonReadPathFields,
  extractConditionsFieldSchema,
  extractPathFieldSchema,
  sharedJsonReadFilterAndPageFields,
} from "./functions-inspect.js";

export {
  JSON_EACH_ALIAS_GROUPS,
  JSON_GROUP_ARRAY_ALIAS_GROUPS,
  preprocessJsonEachInput,
  preprocessJsonGroupArrayInput,
};

const coerceDecimalInteger = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "bigint") {
    const num = Number(val);
    if (Number.isSafeInteger(num)) {
      return Object.is(num, -0) ? 0 : num;
    }
    return val;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "string") {
    const trimmed = val.trim().replace(/^["'`]|["'`]$/g, "").trim();
    if (trimmed === "") return undefined;
    if (!/^-?\d+$/.test(trimmed)) return val;
    const num = Number(trimmed);
    if (Number.isSafeInteger(num)) {
      return Object.is(num, -0) ? 0 : num;
    }
    return isNaN(num) ? val : num;
  }
  return val;
};

const coerceBoolean = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (val === 1 || val === 1n) return true;
  if (val === 0 || val === 0n) return false;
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

export const JsonGroupArrayOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    rows: z.array(z.record(z.string(), z.unknown())).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonGroupObjectOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    rows: z.array(z.record(z.string(), z.unknown())).optional(),
    hint: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonEachOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    elements: z
      .array(
        z.object({
          row_id: z.union([z.number(), z.string()]).optional(),
          key: z.union([z.string(), z.number()]).nullable(),
          value: z.unknown(),
          type: z.string(),
        }),
      )
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/**
 * [BOUNDARY] Pure `.strict()` MCP registration schema for `sqlite_json_each`.
 * Preserves MCP `tools/list` JSON Schema without `.default(...)` or `null`
 * union types, while allowing aliases and dotted `table.column` inputs to
 * reach handler normalization.
 */
export const JsonEachSchema = z
  .object({
    ...sharedJsonTableAndColumnRegistrationFields,
    ...buildJsonReadPathFields(
      "Path to expand (defaults to $)",
      "Path to expand",
    ),
    ...sharedJsonReadFilterAndPageFields,
  })
  .strict();

export const JsonEachPostPreprocessSchema = JsonExtractPostPreprocessSchema;

/** Handler-side validation schema for `sqlite_json_each`. */
export const JsonEachValidationSchema = z.preprocess(
  preprocessJsonEachInput,
  JsonEachPostPreprocessSchema,
);

export type JsonEachInput = z.infer<typeof JsonEachValidationSchema>;

const OptionalGroupBooleanReg = z.preprocess(
  coerceCreateCollectionBoolean,
  z.boolean().optional(),
);

/**
 * [BOUNDARY] Pure `.strict()` MCP registration schema for `sqlite_json_group_array`.
 * Preserves MCP `tools/list` JSON Schema without `.default(...)` or `null`
 * union types, while allowing aliases, `schema`+`table`, and positional
 * `table.column` inference to reach handler normalization.
 */
export const JsonGroupArraySchema = z
  .object({
    table: extractPathFieldSchema.describe("Table name"),
    tableName: extractPathFieldSchema.describe("Legacy alias for table"),
    table_name: extractPathFieldSchema.describe("Alias for table"),
    name: extractPathFieldSchema.describe("Alias for table"),
    tbl: extractPathFieldSchema.describe("Alias for table"),
    collection: extractPathFieldSchema.describe("Alias for table"),
    collectionName: extractPathFieldSchema.describe("Alias for table"),
    collection_name: extractPathFieldSchema.describe("Alias for table"),
    schema: extractPathFieldSchema.describe(
      "Optional database schema qualifier (e.g., 'main', 'temp', or attached DB alias)",
    ),
    database: extractPathFieldSchema.describe("Alias for schema"),
    db: extractPathFieldSchema.describe("Alias for schema"),
    alias: extractPathFieldSchema.describe("Alias for schema"),
    valueColumn: extractPathFieldSchema.describe(
      "Column to aggregate (or SQL expression if allowExpressions is true)",
    ),
    value_column: extractPathFieldSchema.describe("Alias for valueColumn"),
    valColumn: extractPathFieldSchema.describe("Alias for valueColumn"),
    val_column: extractPathFieldSchema.describe("Alias for valueColumn"),
    valueCol: extractPathFieldSchema.describe("Alias for valueColumn"),
    value_col: extractPathFieldSchema.describe("Alias for valueColumn"),
    valueColumnName: extractPathFieldSchema.describe("Alias for valueColumn"),
    value_column_name: extractPathFieldSchema.describe("Alias for valueColumn"),
    value: extractPathFieldSchema.describe("Alias for valueColumn"),
    column: extractPathFieldSchema.describe("Alias for valueColumn"),
    columnName: extractPathFieldSchema.describe("Alias for valueColumn"),
    column_name: extractPathFieldSchema.describe("Alias for valueColumn"),
    col: extractPathFieldSchema.describe("Alias for valueColumn"),
    field: extractPathFieldSchema.describe("Alias for valueColumn"),
    jsonColumn: extractPathFieldSchema.describe("Alias for valueColumn"),
    json_column: extractPathFieldSchema.describe("Alias for valueColumn"),
    dataColumn: extractPathFieldSchema.describe("Alias for valueColumn"),
    data_column: extractPathFieldSchema.describe("Alias for valueColumn"),
    groupByColumn: extractPathFieldSchema.describe(
      "Column to group by. For JSON collection tables, use allowExpressions with json_extract(data, '$.field') instead.",
    ),
    group_by_column: extractPathFieldSchema.describe("Alias for groupByColumn"),
    groupBy: extractPathFieldSchema.describe("Alias for groupByColumn"),
    group_by: extractPathFieldSchema.describe("Alias for groupByColumn"),
    groupColumn: extractPathFieldSchema.describe("Alias for groupByColumn"),
    group_column: extractPathFieldSchema.describe("Alias for groupByColumn"),
    group: extractPathFieldSchema.describe("Alias for groupByColumn"),
    allowExpressions: OptionalGroupBooleanReg.describe(
      "Allow SQL expressions (like json_extract) instead of strict column identifiers",
    ),
    allow_expressions: OptionalGroupBooleanReg.describe(
      "Alias for allowExpressions",
    ),
    allowExpression: OptionalGroupBooleanReg.describe(
      "Alias for allowExpressions",
    ),
    allow_expression: OptionalGroupBooleanReg.describe(
      "Alias for allowExpressions",
    ),
    expressions: OptionalGroupBooleanReg.describe("Alias for allowExpressions"),
    rawExpression: OptionalGroupBooleanReg.describe(
      "Alias for allowExpressions",
    ),
    raw_expression: OptionalGroupBooleanReg.describe(
      "Alias for allowExpressions",
    ),
    ...sharedJsonReadFilterAndPageFields,
  })
  .strict();

export const JsonGroupArrayPostPreprocessSchema = z
  .object({
    table: z
      .string({ message: "Table name is required" })
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      }),
    valueColumn: z
      .string({ message: "valueColumn is required" })
      .min(1, "valueColumn is required")
      .refine((c) => c.trim().length > 0, {
        message: "valueColumn cannot be empty",
      }),
    groupByColumn: z
      .string()
      .min(1, "groupByColumn cannot be empty")
      .refine((c) => c.trim().length > 0, {
        message: "groupByColumn cannot be empty",
      })
      .optional(),
    conditions: extractConditionsFieldSchema,
    whereClause: z
      .string()
      .refine((w) => w.trim().length > 0, {
        message: "WHERE clause cannot be empty",
      })
      .optional(),
    allowExpressions: z.preprocess(
      coerceCreateCollectionBoolean,
      z.boolean().optional().default(false),
    ),
    limit: z.preprocess(
      coerceAnalyzeSampleSize,
      z.number().int().min(1).max(10000).optional().default(100),
    ),
    offset: z.preprocess(
      coerceAnalyzeSampleSize,
      z.number().int().min(0).optional().default(0),
    ),
  })
  .strict();

/** Handler-side validation schema for `sqlite_json_group_array`. */
export const JsonGroupArrayValidationSchema = z.preprocess(
  preprocessJsonGroupArrayInput,
  JsonGroupArrayPostPreprocessSchema,
);

export type JsonGroupArrayInput = z.infer<
  typeof JsonGroupArrayValidationSchema
>;

export const JsonGroupObjectSchema = z.object({
  table: z
    .string()
    .min(1, "Table name is required")
    .refine((t) => t.trim().length > 0, {
      message: "Table name cannot be empty",
    })
    .describe("Table name"),
  keyColumn: z
    .string()
    .min(1, "keyColumn cannot be empty")
    .refine((c) => c.trim().length > 0, {
      message: "keyColumn cannot be empty",
    })
    .nullable()
    .optional()
    .transform((v) => v ?? undefined)
    .describe(
      "Column for object keys (or SQL expression if allowExpressions is true). Defaults to rowid.",
    ),
  valueColumn: z
    .string()
    .min(1, "valueColumn cannot be empty")
    .refine((c) => c.trim().length > 0, {
      message: "valueColumn cannot be empty",
    })
    .nullable()
    .optional()
    .transform((v) => v ?? undefined)
    .describe(
      "Column for object values (or SQL expression if allowExpressions is true). For aggregates like COUNT(*), use aggregateFunction instead.",
    ),
  groupByColumn: z
    .string()
    .min(1, "groupByColumn cannot be empty")
    .refine((c) => c.trim().length > 0, {
      message: "groupByColumn cannot be empty",
    })
    .nullable()
    .optional()
    .transform((v) => v ?? undefined)
    .describe(
      "Column to group by. For JSON collection tables, use allowExpressions with json_extract(data, '$.field') instead.",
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
    .nullable()
    .transform((v) => v ?? undefined)
    .describe("Deprecated: Use conditions instead"),
  aggregateFunction: z
    .string()
    .min(1, "aggregateFunction cannot be empty")
    .refine((f) => f.trim().length > 0, {
      message: "aggregateFunction cannot be empty",
    })
    .nullable()
    .optional()
    .transform((v) => v ?? undefined)
    .describe(
      "Aggregate function to use for values (e.g., 'COUNT(*)', 'SUM(amount)', 'AVG(price)'). When provided, builds object from pre-aggregated subquery results.",
    ),
  allowExpressions: z
    .preprocess(coerceBoolean, z.boolean().optional().default(false))
    .describe("Allow SQL expressions (like json_extract) instead of strict column identifiers"),
  limit: z.preprocess(
    coerceDecimalInteger,
    z.number().int().min(1).max(10000).optional().default(100),
  ),
  offset: z.preprocess(
    coerceDecimalInteger,
    z.number().int().min(0).optional().default(0),
  ),
});

