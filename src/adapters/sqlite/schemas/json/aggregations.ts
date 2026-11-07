import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";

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

export const JsonEachSchema = z.object({
  table: z
    .string()
    .min(1, "Table name is required")
    .refine((t) => t.trim().length > 0, {
      message: "Table name cannot be empty",
    })
    .describe("Table name"),
  column: z
    .string()
    .min(1, "Column name is required")
    .refine((c) => c.trim().length > 0, {
      message: "Column name cannot be empty",
    })
    .describe("JSON column name"),
  path: z
    .string()
    .nullable()
    .optional()
    .transform((v) =>
      v === null || v === undefined
        ? undefined
        : v.trim().startsWith("$")
          ? v.trim()
          : v,
    )
    .describe("Path to expand (defaults to $)"),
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
    .optional()
    .transform((v) => v ?? undefined)
    .describe("Deprecated: Use conditions instead"),
  limit: z.preprocess(
    coerceDecimalInteger,
    z.number().int().min(1).max(10000).optional().default(100),
  ),
  offset: z.preprocess(
    coerceDecimalInteger,
    z.number().int().min(0).optional().default(0),
  ),
});

export const JsonGroupArraySchema = z.object({
  table: z
    .string()
    .min(1, "Table name is required")
    .refine((t) => t.trim().length > 0, {
      message: "Table name cannot be empty",
    })
    .describe("Table name"),
  valueColumn: z
    .string()
    .min(1, "valueColumn is required")
    .refine((c) => c.trim().length > 0, {
      message: "valueColumn cannot be empty",
    })
    .describe(
      "Column to aggregate (or SQL expression if allowExpressions is true)",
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

