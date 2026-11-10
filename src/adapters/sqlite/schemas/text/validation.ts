import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";

const unwrapSingleElement = (val: unknown): unknown => {
  if (val instanceof Set || Object.prototype.toString.call(val) === "[object Set]") {
    const arr = Array.from(val as Iterable<unknown>);
    return arr.length === 1 ? arr[0] : val;
  }
  return Array.isArray(val) && val.length === 1 ? val[0] : val;
};

const coerceNumber = (rawVal: unknown): unknown => {
  const val = unwrapSingleElement(rawVal);
  if (val === null) return undefined;
  if (typeof val === "number") {
    return Number.isFinite(val)
      ? Object.is(val, -0)
        ? 0
        : val
      : String(val);
  }
  if (typeof val === "bigint") {
    if (
      val >= BigInt(Number.MIN_SAFE_INTEGER) &&
      val <= BigInt(Number.MAX_SAFE_INTEGER)
    ) {
      return Number(val);
    }
    return String(val);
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
const nullToUndefined = (val: unknown): unknown =>
  val === null ? undefined : val;
const coerceFlags = (rawVal: unknown): unknown => {
  const val = unwrapSingleElement(rawVal);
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
export const TextValidateOutputSchema = z
  .object({
    success: z.boolean(),
    totalRows: z.number().optional(),
    validCount: z.number().optional(),
    invalidCount: z.number().optional(),
    invalidRows: z
      .array(
        z.object({
          value: z.string().nullable(),
          rowid: z.union([z.number(), z.string()]).optional(),
        }),
      )
      .optional(),
    truncated: z.boolean().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const TextValidateSchema = z.object({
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
    .describe("Column to validate"),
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
    .describe(
      "Validation pattern: 'email', 'phone', 'url', 'uuid', 'ipv4', or 'custom'",
    ),
  customPattern: z.preprocess(
    nullToUndefined,
    z
      .string()
      .max(200)
      .optional()
      .describe("Custom regex (required if pattern=custom)"),
  ),
  customFlags: z.preprocess(
    coerceFlags,
    z
      .string()
      .max(10)
      .regex(/^[gimsuy]*$/, {
        message: "Invalid flags. Only g, i, m, s, u, y are allowed.",
      })
      .optional()
      .describe("Regex flags for custom pattern (e.g., 'i')"),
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
  limit: z.preprocess(coerceNumber, z.number().int().positive().max(10000).optional().default(100)).describe("Maximum number of rows to return"),
  offset: z.preprocess(
    coerceNumber,
    z.number().int().min(0).optional().describe("Offset for pagination"),
  ),
  maxInvalid: z.preprocess(
    coerceNumber,
    z
      .number()
      .int()
      .nonnegative()
      .optional()
      .default(20)
      .describe(
        "Maximum number of invalid rows to return (default 20). Reduces payload size.",
      ),
  ),
});

export type TextValidateInput = z.infer<typeof TextValidateSchema>;

