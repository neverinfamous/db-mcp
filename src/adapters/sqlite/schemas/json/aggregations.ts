/* eslint-disable */
// @ts-nocheck
import { WhereConditionSchema } from "../where.js";
import { z } from "zod";
import { RowRecordSchema } from "../common.js";
import { ErrorFieldsMixin } from "../error-mixin.js";

const coerceNumber = (val: unknown): unknown => {
  if (typeof val === "string") {
    if (val.trim() === "") return undefined;
    const num = Number(val);
    return isNaN(num) ? val : num;
  }
  return val;
};

const JsonPropertySchemaSchema = z.object({
  type: z.string(),
  nullable: z.boolean(),
  count: z.number(),
  itemType: z.string().optional(),
});

const JsonDiffEntrySchema = z.object({
  rowid: z.number().optional(),
  path1Value: z.unknown(),
  path2Value: z.unknown(),
  identical: z.boolean(),
});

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
          row_id: z.number().optional(),
          key: z.union([z.string(), z.number()]),
          value: z.unknown(),
          type: z.string(),
        }),
      )
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonEachSchema = z.object({
  table: z.string().describe("Table name"),
  column: z.string().describe("JSON column name"),
  path: z.string().optional().describe("Path to expand (defaults to $)"),
  conditions: z
    .array(WhereConditionSchema)
    .optional()
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
  limit: z.preprocess(
    coerceNumber,
    z.number().max(10000).optional().default(100),
  ),
});

export const JsonGroupArraySchema = z.object({
  table: z.string().describe("Table name"),
  valueColumn: z
    .string()
    .describe(
      "Column to aggregate (or SQL expression if allowExpressions is true)",
    ),
  groupByColumn: z
    .string()
    .optional()
    .describe(
      "Column to group by. For JSON collection tables, use allowExpressions with json_extract(data, '$.field') instead.",
    ),
  conditions: z
    .array(WhereConditionSchema)
    .optional()
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
  allowExpressions: z
    .boolean()
    .optional()
    .describe(
      "Allow SQL expressions like json_extract() instead of plain column names",
    ),
});

export const JsonGroupObjectSchema = z.object({
  table: z.string().describe("Table name"),
  keyColumn: z
    .string()
    .optional()
    .describe(
      "Column for object keys (or SQL expression if allowExpressions is true). Defaults to rowid.",
    ),
  valueColumn: z
    .string()
    .optional()
    .describe(
      "Column for object values (or SQL expression if allowExpressions is true). For aggregates like COUNT(*), use aggregateFunction instead.",
    ),
  groupByColumn: z
    .string()
    .optional()
    .describe(
      "Column to group by. For JSON collection tables, use allowExpressions with json_extract(data, '$.field') instead.",
    ),
  conditions: z
    .array(WhereConditionSchema)
    .optional()
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
  allowExpressions: z
    .boolean()
    .optional()
    .describe(
      "Allow SQL expressions like json_extract() instead of plain column names. NOTE: Does NOT support aggregate functions - use aggregateFunction parameter instead.",
    ),
  aggregateFunction: z
    .string()
    .optional()
    .describe(
      "Aggregate function to use for values (e.g., 'COUNT(*)', 'SUM(amount)', 'AVG(price)'). When provided, builds object from pre-aggregated subquery results.",
    ),
});

