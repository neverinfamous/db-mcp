import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { z } from "zod";
import { coerceAnalyzeSampleSize } from "./admin-collection-coercers.js";
import { sharedJsonTableAndColumnRegistrationFields } from "./core.js";
import {
  JSON_EXTRACT_ALIAS_GROUPS,
  coerceNullableStringPreservingBlank,
  coerceOptionalExtractConditions,
  normalizeJsonExtractPath,
  preprocessJsonExtractInput,
} from "./validate-extract-preprocess.js";

export const coerceDecimalInteger = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "bigint") {
    const num = Number(val);
    if (Number.isSafeInteger(num)) {
      return Object.is(num, -0) ? 0 : num;
    }
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (val === null) return undefined;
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

export { JSON_EXTRACT_ALIAS_GROUPS, preprocessJsonExtractInput };

const extractPathFieldSchema = z.preprocess(
  coerceNullableStringPreservingBlank,
  z.string().optional(),
);

const extractConditionsFieldSchema = z.preprocess(
  coerceOptionalExtractConditions,
  z
    .array(WhereConditionSchema)
    .min(1, "conditions cannot be empty when provided")
    .optional(),
);

const extractLimitFieldSchema = z.preprocess(
  coerceAnalyzeSampleSize,
  z.number().int().min(1).max(10000).optional(),
);

const extractOffsetFieldSchema = z.preprocess(
  coerceAnalyzeSampleSize,
  z.number().int().min(0).optional(),
);

/**
 * Pure `.strict()` ZodObject registration schema for `sqlite_json_extract`.
 * Preserves MCP `tools/list` JSON Schema without `.default(...)` or `null`
 * union types, while allowing aliases and dotted `table.column` inputs to
 * reach handler normalization.
 */
export const JsonExtractSchema = z
  .object({
    ...sharedJsonTableAndColumnRegistrationFields,
    path: extractPathFieldSchema.describe("JSON path to extract (defaults to $)"),
    jsonPath: extractPathFieldSchema.describe("Alias for path: JSON path to extract"),
    json_path: extractPathFieldSchema.describe("Alias for path: JSON path to extract"),
    selectPath: extractPathFieldSchema.describe("Alias for path: JSON path to extract"),
    select_path: extractPathFieldSchema.describe("Alias for path: JSON path to extract"),
    selectPaths: extractPathFieldSchema.describe("Alias for path: JSON path to extract"),
    select_paths: extractPathFieldSchema.describe("Alias for path: JSON path to extract"),
    paths: extractPathFieldSchema.describe("Alias for path: JSON path to extract"),
    expr: extractPathFieldSchema.describe("Alias for path: JSON path to extract"),
    expression: extractPathFieldSchema.describe("Alias for path: JSON path to extract"),
    targetPath: extractPathFieldSchema.describe("Alias for path: JSON path to extract"),
    target_path: extractPathFieldSchema.describe("Alias for path: JSON path to extract"),
    objectPath: extractPathFieldSchema.describe("Alias for path: JSON path to extract"),
    object_path: extractPathFieldSchema.describe("Alias for path: JSON path to extract"),
    arrayPath: extractPathFieldSchema.describe("Alias for path: JSON path to extract"),
    array_path: extractPathFieldSchema.describe("Alias for path: JSON path to extract"),
    conditions: extractConditionsFieldSchema.describe("Optional WHERE conditions"),
    condition: extractConditionsFieldSchema.describe("Alias for conditions: Optional WHERE conditions"),
    filter: extractConditionsFieldSchema.describe("Alias for conditions: Optional WHERE conditions"),
    whereClause: extractPathFieldSchema.describe("Deprecated: Use conditions instead"),
    where: extractPathFieldSchema.describe("Alias for whereClause: Optional SQL WHERE clause filter"),
    where_clause: extractPathFieldSchema.describe("Alias for whereClause: Optional SQL WHERE clause filter"),
    limit: extractLimitFieldSchema.describe("Maximum rows to return (1-10000, default: 100)"),
    maxResults: extractLimitFieldSchema.describe("Alias for limit: Maximum rows to return (1-10000)"),
    max_results: extractLimitFieldSchema.describe("Alias for limit: Maximum rows to return (1-10000)"),
    maxRows: extractLimitFieldSchema.describe("Alias for limit: Maximum rows to return (1-10000)"),
    max_rows: extractLimitFieldSchema.describe("Alias for limit: Maximum rows to return (1-10000)"),
    topK: extractLimitFieldSchema.describe("Alias for limit: Maximum rows to return (1-10000)"),
    top_k: extractLimitFieldSchema.describe("Alias for limit: Maximum rows to return (1-10000)"),
    offset: extractOffsetFieldSchema.describe("Number of rows to skip (default: 0)"),
    skip: extractOffsetFieldSchema.describe("Alias for offset: Number of rows to skip"),
    pageOffset: extractOffsetFieldSchema.describe("Alias for offset: Number of rows to skip"),
    page_offset: extractOffsetFieldSchema.describe("Alias for offset: Number of rows to skip"),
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
      z.number().int().min(0).optional().default(0),
    ),
  })
  .strict();

/** Handler-side validation schema for `sqlite_json_extract`. */
export const JsonExtractValidationSchema = z.preprocess(
  preprocessJsonExtractInput,
  JsonExtractPostPreprocessSchema,
);

export type JsonExtractInput = z.infer<typeof JsonExtractValidationSchema>;

export const JsonTypeSchema = z.object({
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
    .describe("JSON path (defaults to $)"),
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

export const JsonArrayLengthSchema = z.object({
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
    .describe("Path to array (defaults to $)"),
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

export const JsonArrayAppendSchema = z.object({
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
    .describe("Path to array (defaults to $)"),
  value: z.unknown().describe("Value to append"),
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
    .nullable()
    .optional()
    .transform((v) => v ?? undefined)
    .describe("Deprecated: Use conditions instead"),
  expectedVersion: z.preprocess(
    coerceDecimalInteger,
    z
      .number()
      .int({ message: "Must be an integer" })
      .min(1, { message: "expectedVersion must be at least 1" })
      .refine((n) => Number.isSafeInteger(n) && n < Number.MAX_SAFE_INTEGER, {
        message:
          "expectedVersion must be a safe integer less than MAX_SAFE_INTEGER",
      })
      .optional()
      .describe("Expected version for optimistic concurrency control"),
  ),
});

export const JsonKeysSchema = z.object({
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
    .describe("Path to object (defaults to $)"),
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
