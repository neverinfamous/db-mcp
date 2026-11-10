import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { z } from "zod";
import { RowRecordSchema } from "../common.js";
import { ErrorFieldsMixin } from "../error-mixin.js";

const nullToUndefined = (val: unknown): unknown =>
  val === null ? undefined : val;

const coerceNumber = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "number") {
    if (!Number.isFinite(val)) return String(val);
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "bigint") {
    return val >= BigInt(Number.MIN_SAFE_INTEGER) &&
      val <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(val)
      : val.toString();
  }
  if (typeof val === "string") {
    const trimmed = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim();
    if (trimmed === "") return undefined;
    if (!/^[+-]?\d+$/.test(trimmed)) return val;
    const num = Number(trimmed);
    return Number.isSafeInteger(num) ? (Object.is(num, -0) ? 0 : num) : val;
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
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim()
      .toLowerCase();
    if (
      lower === "true" ||
      lower === "1" ||
      lower === "yes" ||
      lower === "on"
    )
      return true;
    if (
      lower === "false" ||
      lower === "0" ||
      lower === "no" ||
      lower === "off"
    )
      return false;
    if (lower === "") return undefined;
  }
  return val;
};
const coerceFlags = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "string") {
    const cleaned = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim();
    return cleaned === "" ? undefined : cleaned;
  }
  return val;
};

const isValidRegexPattern = (val: string): boolean => {
  try {
    new RegExp(val);
    return true;
  } catch {
    try {
      new RegExp(val, "u");
      return true;
    } catch {
      return false;
    }
  }
};

export const RegexMatchOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    matches: z.array(RowRecordSchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const RegexReplaceOutputSchema = z
  .object({
    success: z.boolean(),
    rowsAffected: z.number().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const RegexExtractSchema = z.object({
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
    .describe("Column to extract from"),
  tableName: z.preprocess(
    nullToUndefined,
    z.string().optional().describe("Legacy alias for table"),
  ),
  columnName: z.preprocess(
    nullToUndefined,
    z.string().optional().describe("Legacy alias for column"),
  ),
  pattern: z
    .string()
    .min(1, "Regular expression pattern cannot be empty")
    .max(200)
    .describe("Regular expression pattern (JS syntax, NO inline flags like (?i))")
    .refine(isValidRegexPattern, {
      message: "Invalid regular expression pattern",
    }),
  groupIndex: z.preprocess(
    coerceNumber,
    z.number().int().min(0).optional().default(0).describe("Capture group index"),
  ),
  flags: z.preprocess(
    coerceFlags,
    z.string().max(10).regex(/^[gimsuy]*$/, { message: "Invalid flags. Only g, i, m, s, u, y are allowed." }).optional().describe("Regex flags (e.g., 'i', 'g', 'm')"),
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
  whereClause: z.preprocess(
    nullToUndefined,
    z
      .string()
      .refine((w) => w.trim().length > 0, {
        message: "WHERE clause cannot be empty",
      })
      .optional()
      .describe("Deprecated: Use conditions instead"),
  ),
  limit: z.preprocess(
    coerceNumber,
    z.number().int().min(1).max(1000).optional().default(100),
  ),
  offset: z.preprocess(
    coerceNumber,
    z.number().int().min(0).optional().describe("Offset for pagination"),
  ),
  includeRowData: z.preprocess(
    coerceBoolean,
    z.boolean().optional().default(true).describe("If true, returns the entire row. If false, returns only the matched value to save bandwidth.")
  ),
});

export const RegexMatchSchema = z.object({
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
    .describe("Column to match"),
  tableName: z.preprocess(
    nullToUndefined,
    z.string().optional().describe("Legacy alias for table"),
  ),
  columnName: z.preprocess(
    nullToUndefined,
    z.string().optional().describe("Legacy alias for column"),
  ),
  pattern: z
    .string()
    .min(1, "Regular expression pattern cannot be empty")
    .max(200)
    .describe("Regular expression pattern (JS syntax, NO inline flags like (?i))")
    .refine(isValidRegexPattern, {
      message: "Invalid regular expression pattern",
    }),
  flags: z.preprocess(
    coerceFlags,
    z.string().max(10).regex(/^[gimsuy]*$/, { message: "Invalid flags. Only g, i, m, s, u, y are allowed." }).optional().describe("Regex flags (e.g., 'i', 'g', 'm')"),
  ),
  invertMatch: z.preprocess(
    coerceBoolean,
    z.boolean().optional().default(false).describe("If true, return rows that do not match the regex pattern"),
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
  whereClause: z.preprocess(
    nullToUndefined,
    z
      .string()
      .refine((w) => w.trim().length > 0, {
        message: "WHERE clause cannot be empty",
      })
      .optional()
      .describe("Deprecated: Use conditions instead"),
  ),
  limit: z.preprocess(
    coerceNumber,
    z.number().int().min(1).max(1000).optional().default(100),
  ),
  offset: z.preprocess(
    coerceNumber,
    z.number().int().min(0).optional().describe("Offset for pagination"),
  ),
  includeRowData: z.preprocess(
    coerceBoolean,
    z.boolean().optional().default(true).describe("If true, returns the entire row. If false, returns only the matched value to save bandwidth.")
  ),
});

export type RegexExtractInput = z.infer<typeof RegexExtractSchema>;

export type RegexMatchInput = z.infer<typeof RegexMatchSchema>;

