import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";

const coerceDecimalInteger = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "bigint") {
    const num = Number(val);
    return Number.isSafeInteger(num) ? num : val;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "string") {
    const trimmed = val.trim().replace(/^["'`]|["'`]$/g, "").trim();
    if (trimmed === "") return undefined;
    if (!/^-?\d+$/.test(trimmed)) return val;
    const num = Number(trimmed);
    return isNaN(num) ? val : Object.is(num, -0) ? 0 : num;
  }
  return val;
};

const coerceBoolean = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "number") {
    if (val === 1) return true;
    if (val === 0) return false;
  }
  if (typeof val === "bigint") {
    if (val === 1n) return true;
    if (val === 0n) return false;
  }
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

const JsonDiffEntrySchema = z.object({
  rowid: z.union([z.number(), z.string()]).optional(),
  path1Value: z.unknown().optional(),
  path2Value: z.unknown().optional(),
  identical: z.boolean(),
});

export const JsonMergeOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    rowsAffected: z.number().optional(),
    warning: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonPrettyOutputSchema = z
  .object({
    success: z.boolean(),
    formatted: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonbConvertOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    rowsAffected: z.number().optional(),
    hint: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonNormalizeColumnOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    normalized: z.number().optional(),
    unchanged: z.number().optional(),
    errors: z.number().optional(),
    total: z.number().optional(),
    outputFormat: z.string().optional(),
    firstErrorDetail: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const JsonMergeSchema = z.object({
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
  mergeData: z
    .preprocess((val) => {
      if (
        val instanceof Map ||
        Object.prototype.toString.call(val) === "[object Map]"
      ) {
        return Object.fromEntries(val as Iterable<[string, unknown]>);
      }
      if (typeof val === "string") {
        try {
          const parsed = JSON.parse(val) as unknown;
          if (
            typeof parsed === "object" &&
            parsed !== null &&
            !Array.isArray(parsed)
          ) {
            return parsed;
          }
        } catch {
          return val;
        }
      }
      return val;
    }, z.record(z.string(), z.unknown()))
    .describe("JSON object to merge"),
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
  deep: z.preprocess(
    coerceBoolean,
    z.boolean().optional().default(false).describe("Deep merge"),
  ),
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

export const JsonDiffSchema = z.object({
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
  path1: z
    .string()
    .transform((v) => (v.trim().startsWith("$") ? v.trim() : v))
    .describe("First JSON path to compare (e.g., $.before)"),
  path2: z
    .string()
    .transform((v) => (v.trim().startsWith("$") ? v.trim() : v))
    .describe("Second JSON path to compare (e.g., $.after)"),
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
  limit: z.preprocess(
    coerceDecimalInteger,
    z
      .number()
      .int()
      .min(1, "limit must be at least 1")
      .optional()
      .default(50)
      .describe("Maximum rows to compare (default: 50, max: 100)"),
  ),
  offset: z.preprocess(
    coerceDecimalInteger,
    z
      .number()
      .int()
      .min(0, "offset must be at least 0")
      .optional()
      .default(0)
      .describe("Number of matching rows to skip (default: 0)"),
  ),
  onlyDifferences: z.preprocess(
    coerceBoolean,
    z
      .boolean()
      .optional()
      .default(false)
      .describe("Only return rows where the values differ"),
  ),
});

export const JsonDiffOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    diffs: z.array(JsonDiffEntrySchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export type JsonMergeInput = z.infer<typeof JsonMergeSchema>;

export type JsonDiffInput = z.infer<typeof JsonDiffSchema>;

export const JsonPrettySchema = z.object({
  json: z.unknown().describe("JSON string, object, or buffer to pretty print"),
});

export const JsonbConvertSchema = z.object({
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
    .describe("JSON column to convert"),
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

export type JsonbConvertInput = z.infer<typeof JsonbConvertSchema>;

export const JsonNormalizeColumnSchema = z.object({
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
    .describe("JSON column to normalize"),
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
  outputFormat: z.preprocess(
    (val) => {
      if (val === null) return undefined;
      if (typeof val === "string") {
        const cleaned = val
          .trim()
          .replace(/^["'`]|["'`]$/g, "")
          .trim()
          .toLowerCase();
        return cleaned === "" ? undefined : cleaned;
      }
      return val;
    },
    z
      .enum(["preserve", "text", "jsonb"])
      .optional()
      .default("preserve")
      .describe(
        "Output format: 'preserve' original format (default), 'text', or 'jsonb'",
      ),
  ),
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

