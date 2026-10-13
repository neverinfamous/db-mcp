import { WhereConditionSchema, normalizeConditions } from "../where.js";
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
const coerceBoolean = (val: unknown): unknown => {
  if (typeof val === "string") {
    if (val.toLowerCase() === "true") return true;
    if (val.toLowerCase() === "false") return false;
  }
  return val;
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
  table: z.string().describe("Table name"),
  column: z.string().describe("Column to extract from"),
  pattern: z.string().max(200).describe("Regular expression pattern (JS syntax, NO inline flags like (?i))").refine(
    (val) => {
      try {
        new RegExp(val);
        return true;
      } catch {
        return false;
      }
    },
    { message: "Invalid regular expression pattern" }
  ),
  groupIndex: z.preprocess(
    coerceNumber,
    z.number().int().min(0).optional().default(0).describe("Capture group index"),
  ),
  flags: z.string().max(10).regex(/^[gimsuy]*$/, { message: "Invalid flags. Only g, i, m, s, u, y are allowed." }).optional().describe("Regex flags (e.g., 'i', 'g', 'm')"),
  conditions: z
    .preprocess(
      normalizeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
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
  table: z.string().describe("Table name"),
  column: z.string().describe("Column to match"),
  pattern: z.string().max(200).describe("Regular expression pattern (JS syntax, NO inline flags like (?i))").refine(
    (val) => {
      try {
        new RegExp(val);
        return true;
      } catch {
        return false;
      }
    },
    { message: "Invalid regular expression pattern" }
  ),
  flags: z.string().max(10).regex(/^[gimsuy]*$/, { message: "Invalid flags. Only g, i, m, s, u, y are allowed." }).optional().describe("Regex flags (e.g., 'i', 'g', 'm')"),
  invertMatch: z.preprocess(
    coerceBoolean,
    z.boolean().optional().default(false).describe("If true, return rows that do not match the regex pattern"),
  ),
  conditions: z
    .preprocess(
      normalizeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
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

