import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { WhereConditionSchema } from "../where.js";
import {
  coerceAnalyzeSampleSize,
  coerceCreateCollectionBoolean,
  withoutSymbolSentinel,
} from "./admin-collection-coercers.js";
import {
  JSON_EACH_ALIAS_GROUPS,
  JSON_GROUP_ARRAY_ALIAS_GROUPS,
  preprocessJsonEachDirectInput,
  preprocessJsonEachInput,
  preprocessJsonGroupArrayDirectInput,
  preprocessJsonGroupArrayInput,
} from "./aggregations-preprocess.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";
import {
  JsonExtractDirectPostPreprocessSchema,
  JsonExtractPostPreprocessSchema,
  buildDirectJsonReadFields,
  directExtractStringRegField,
  extractConditionsFieldSchema,
  sharedDirectJsonFilterAndPageFields,
} from "./functions-inspect.js";
import {
  coerceDirectJsonConditionsReg,
  directJsonNullToUndefined,
  directJsonNumberReg,
} from "./validate-extract-direct-preprocess.js";

export {
  JSON_EACH_ALIAS_GROUPS,
  JSON_GROUP_ARRAY_ALIAS_GROUPS,
  preprocessJsonEachDirectInput,
  preprocessJsonEachInput,
  preprocessJsonGroupArrayDirectInput,
  preprocessJsonGroupArrayInput,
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
 * Preserves MCP `tools/list` JSON Schema without `.default(...)`, `null`
 * union types, or Code Mode container/string/BigInt coercions.
 */
export const JsonEachSchema = z
  .object(
    buildDirectJsonReadFields(
      "Path to expand (defaults to $)",
      "Path to expand",
    ),
  )
  .strict();

export const JsonEachDirectPostPreprocessSchema =
  JsonExtractDirectPostPreprocessSchema;

export const JsonEachPostPreprocessSchema = JsonExtractPostPreprocessSchema;

/** Direct MCP handler-side validation schema for `sqlite_json_each`. */
export const JsonEachValidationSchema = buildValidatedPreprocessSchema(
  preprocessJsonEachDirectInput,
  INVALID_JSON_CORE_INPUT,
  JsonEachDirectPostPreprocessSchema,
);

/** Code Mode handler-side validation schema for `sqlite_json_each`. */
export const JsonEachCodeModeValidationSchema = buildValidatedPreprocessSchema(
  (val) => preprocessJsonEachInput(val, true),
  INVALID_JSON_CORE_INPUT,
  JsonEachPostPreprocessSchema,
);

export type JsonEachInput = z.infer<typeof JsonEachValidationSchema>;

const OptionalDirectGroupBooleanReg = z.preprocess(
  directJsonNullToUndefined,
  z.boolean().optional(),
);

/**
 * [BOUNDARY] Pure `.strict()` MCP registration schema for `sqlite_json_group_array`.
 * Preserves MCP `tools/list` JSON Schema without `.default(...)`, `null`
 * union types, or Code Mode container/string/BigInt coercions.
 */
export const JsonGroupArraySchema = z
  .object({
    table: directExtractStringRegField.describe("Table name"),
    tableName: directExtractStringRegField.describe("Legacy alias for table"),
    table_name: directExtractStringRegField.describe("Alias for table"),
    name: directExtractStringRegField.describe("Alias for table"),
    tbl: directExtractStringRegField.describe("Alias for table"),
    collection: directExtractStringRegField.describe("Alias for table"),
    collectionName: directExtractStringRegField.describe("Alias for table"),
    collection_name: directExtractStringRegField.describe("Alias for table"),
    schema: directExtractStringRegField.describe(
      "Optional database schema qualifier (e.g., 'main', 'temp', or attached DB alias)",
    ),
    database: directExtractStringRegField.describe("Alias for schema"),
    db: directExtractStringRegField.describe("Alias for schema"),
    alias: directExtractStringRegField.describe("Alias for schema"),
    valueColumn: directExtractStringRegField.describe(
      "Column to aggregate (or SQL expression if allowExpressions is true)",
    ),
    value_column: directExtractStringRegField.describe("Alias for valueColumn"),
    valColumn: directExtractStringRegField.describe("Alias for valueColumn"),
    val_column: directExtractStringRegField.describe("Alias for valueColumn"),
    valueCol: directExtractStringRegField.describe("Alias for valueColumn"),
    value_col: directExtractStringRegField.describe("Alias for valueColumn"),
    valueColumnName: directExtractStringRegField.describe(
      "Alias for valueColumn",
    ),
    value_column_name: directExtractStringRegField.describe(
      "Alias for valueColumn",
    ),
    value: directExtractStringRegField.describe("Alias for valueColumn"),
    column: directExtractStringRegField.describe("Alias for valueColumn"),
    columnName: directExtractStringRegField.describe("Alias for valueColumn"),
    column_name: directExtractStringRegField.describe("Alias for valueColumn"),
    col: directExtractStringRegField.describe("Alias for valueColumn"),
    field: directExtractStringRegField.describe("Alias for valueColumn"),
    jsonColumn: directExtractStringRegField.describe("Alias for valueColumn"),
    json_column: directExtractStringRegField.describe("Alias for valueColumn"),
    dataColumn: directExtractStringRegField.describe("Alias for valueColumn"),
    data_column: directExtractStringRegField.describe("Alias for valueColumn"),
    groupByColumn: directExtractStringRegField.describe(
      "Column to group by. For JSON collection tables, use allowExpressions with json_extract(data, '$.field') instead.",
    ),
    group_by_column: directExtractStringRegField.describe(
      "Alias for groupByColumn",
    ),
    groupBy: directExtractStringRegField.describe("Alias for groupByColumn"),
    group_by: directExtractStringRegField.describe("Alias for groupByColumn"),
    groupColumn: directExtractStringRegField.describe(
      "Alias for groupByColumn",
    ),
    group_column: directExtractStringRegField.describe(
      "Alias for groupByColumn",
    ),
    group: directExtractStringRegField.describe("Alias for groupByColumn"),
    allowExpressions: OptionalDirectGroupBooleanReg.describe(
      "Allow SQL expressions (like json_extract) instead of strict column identifiers",
    ),
    allow_expressions: OptionalDirectGroupBooleanReg.describe(
      "Alias for allowExpressions",
    ),
    allowExpression: OptionalDirectGroupBooleanReg.describe(
      "Alias for allowExpressions",
    ),
    allow_expression: OptionalDirectGroupBooleanReg.describe(
      "Alias for allowExpressions",
    ),
    expressions: OptionalDirectGroupBooleanReg.describe(
      "Alias for allowExpressions",
    ),
    rawExpression: OptionalDirectGroupBooleanReg.describe(
      "Alias for allowExpressions",
    ),
    raw_expression: OptionalDirectGroupBooleanReg.describe(
      "Alias for allowExpressions",
    ),
    ...sharedDirectJsonFilterAndPageFields,
  })
  .strict();

const sharedGroupArrayPostBaseFields = {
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
  valueColumn: z
    .string({
      error: (issue) =>
        issue.input === undefined
          ? "valueColumn is required"
          : "valueColumn must be a string",
    })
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
  whereClause: z
    .string()
    .refine((w) => w.trim().length > 0, {
      message: "WHERE clause cannot be empty",
    })
    .optional(),
};

/** Direct MCP post-preprocess validation schema for `sqlite_json_group_array`. */
export const JsonGroupArrayDirectPostPreprocessSchema = z
  .object({
    ...sharedGroupArrayPostBaseFields,
    conditions: z.preprocess(
      coerceDirectJsonConditionsReg,
      z
        .array(WhereConditionSchema)
        .min(1, "conditions cannot be empty when provided")
        .optional(),
    ),
    allowExpressions: z.preprocess(
      directJsonNullToUndefined,
      z.boolean().optional().default(false),
    ),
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

/** Code Mode post-preprocess validation schema for `sqlite_json_group_array`. */
export const JsonGroupArrayPostPreprocessSchema = z
  .object({
    ...sharedGroupArrayPostBaseFields,
    conditions: extractConditionsFieldSchema,
    allowExpressions: z.preprocess(
      withoutSymbolSentinel(coerceCreateCollectionBoolean),
      z.boolean().optional().default(false),
    ),
    limit: z.preprocess(
      withoutSymbolSentinel(coerceAnalyzeSampleSize),
      z.number().int().min(1).max(10000).optional().default(100),
    ),
    offset: z.preprocess(
      withoutSymbolSentinel(coerceAnalyzeSampleSize),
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

/** Direct MCP handler-side validation schema for `sqlite_json_group_array`. */
export const JsonGroupArrayValidationSchema = buildValidatedPreprocessSchema(
  preprocessJsonGroupArrayDirectInput,
  INVALID_JSON_CORE_INPUT,
  JsonGroupArrayDirectPostPreprocessSchema,
);

/** Code Mode handler-side validation schema for `sqlite_json_group_array`. */
export const JsonGroupArrayCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    (val) => preprocessJsonGroupArrayInput(val, true),
    INVALID_JSON_CORE_INPUT,
    JsonGroupArrayPostPreprocessSchema,
  );

export type JsonGroupArrayInput = z.infer<
  typeof JsonGroupArrayValidationSchema
>;

export {
  JSON_GROUP_OBJECT_ALIAS_GROUPS,
  JSON_GROUP_OBJECT_AGGREGATE_ALIASES,
  JSON_GROUP_OBJECT_ALLOW_EXPRESSIONS_ALIASES,
  JSON_GROUP_OBJECT_CONDITIONS_ALIASES,
  JSON_GROUP_OBJECT_GENERIC_COLUMN_ALIASES,
  JSON_GROUP_OBJECT_GROUP_BY_ALIASES,
  JSON_GROUP_OBJECT_KEY_COLUMN_ALIASES,
  JSON_GROUP_OBJECT_LIMIT_ALIASES,
  JSON_GROUP_OBJECT_OFFSET_ALIASES,
  JSON_GROUP_OBJECT_SCHEMA_ALIASES,
  JSON_GROUP_OBJECT_TABLE_ALIASES,
  JSON_GROUP_OBJECT_VALUE_COLUMN_ALIASES,
  JSON_GROUP_OBJECT_WHERE_ALIASES,
  coerceGroupObjectOptionalRegBoolean,
  coerceGroupObjectOptionalRegNumber,
  preprocessJsonGroupObjectDirectInput,
  preprocessJsonGroupObjectInput,
} from "./group-object-preprocess.js";

export {
  JsonGroupObjectSchema,
  JsonGroupObjectDirectPostPreprocessSchema,
  JsonGroupObjectPostPreprocessSchema,
  JsonGroupObjectValidationSchema,
  JsonGroupObjectCodeModeValidationSchema,
  type JsonGroupObjectInput,
} from "./group-object.js";

