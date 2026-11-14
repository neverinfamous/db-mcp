import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { z } from "zod";
import { RowRecordSchema } from "../common.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import {
  coerceRegexBoolean,
  coerceRegexFlags,
  coerceRegexNumber,
  preprocessRegexToolInput,
  regexNullToUndefined,
} from "./regex-preprocess.js";

export {
  INVALID_REGEX_INPUT,
  coerceRegexBoolean,
  coerceRegexFlags,
  coerceRegexNumber,
  preprocessRegexToolInput,
  regexNullToUndefined,
} from "./regex-preprocess.js";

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

const RegexStringOptional = z.preprocess(
  regexNullToUndefined,
  z.string().optional(),
);
const RegexStringOrArrayOptional = z.preprocess(
  regexNullToUndefined,
  z.union([z.string(), z.array(z.string())]).optional(),
);
const RegexNonNegativeIntOptional = z.preprocess(
  coerceRegexNumber,
  z.number().int().min(0).optional(),
);
const RegexLimitOptional = z.preprocess(
  coerceRegexNumber,
  z.number().int().min(1).max(1000).optional(),
);
const RegexBooleanOptional = z.preprocess(
  coerceRegexBoolean,
  z.boolean().optional(),
);
const RegexFlagsOptional = z.preprocess(
  coerceRegexFlags,
  z.string().max(10).optional(),
);
const RegexConditionsOptional = z.preprocess(
  normalizeConditions,
  z
    .array(WhereConditionSchema)
    .min(1, "conditions cannot be empty when provided")
    .optional(),
);

const sharedRegexRegistrationFields = {
  table: RegexStringOptional.describe("Table name"),
  tableName: RegexStringOptional.describe("Legacy alias for table"),
  name: RegexStringOptional.describe("Alias for table"),
  tbl: RegexStringOptional.describe("Alias for table"),
  column: RegexStringOptional.describe("Column to evaluate regex against"),
  columnName: RegexStringOptional.describe("Legacy alias for column"),
  col: RegexStringOptional.describe("Alias for column"),
  field: RegexStringOptional.describe("Alias for column"),
  columns: RegexStringOrArrayOptional.describe("Alias for column"),
  columnNames: RegexStringOrArrayOptional.describe("Alias for column"),
  cols: RegexStringOrArrayOptional.describe("Alias for column"),
  fields: RegexStringOrArrayOptional.describe("Alias for column"),
  schema: RegexStringOptional.describe(
    "Optional database schema alias (e.g., 'main', 'temp', or attached database)",
  ),
  database: RegexStringOptional.describe("Alias for schema"),
  db: RegexStringOptional.describe("Alias for schema"),
  alias: RegexStringOptional.describe("Alias for schema"),
  pattern: RegexStringOptional.describe(
    "Regular expression pattern (JS syntax, NO inline flags like (?i))",
  ),
  regex: RegexStringOptional.describe("Alias for pattern"),
  regexp: RegexStringOptional.describe("Alias for pattern"),
  expr: RegexStringOptional.describe("Alias for pattern"),
  expression: RegexStringOptional.describe("Alias for pattern"),
  flags: RegexFlagsOptional.describe(
    "Regex flags (only g, i, m, s, u, y allowed, e.g., 'i', 'g', 'm')",
  ),
  regexFlags: RegexFlagsOptional.describe("Alias for flags"),
  conditions: RegexConditionsOptional.describe("Optional WHERE conditions"),
  condition: z.unknown().optional().describe("Alias for conditions"),
  filter: z.unknown().optional().describe("Alias for conditions"),
  whereClause: RegexStringOptional.describe("Deprecated: Use conditions instead"),
  where: z
    .unknown()
    .optional()
    .describe("Alias for whereClause or conditions"),
  limit: RegexLimitOptional.describe(
    "Maximum number of matching rows to return (default: 100, max: 1000)",
  ),
  maxResults: RegexLimitOptional.describe("Alias for limit"),
  maxRows: RegexLimitOptional.describe("Alias for limit"),
  topK: RegexLimitOptional.describe("Alias for limit"),
  offset: RegexNonNegativeIntOptional.describe("Offset for pagination"),
  skip: RegexNonNegativeIntOptional.describe("Alias for offset"),
  includeRowData: RegexBooleanOptional.describe(
    "If true (default), returns the entire row. If false, returns only the matched value to save bandwidth.",
  ),
  includeRow: RegexBooleanOptional.describe("Alias for includeRowData"),
  returnRowData: RegexBooleanOptional.describe("Alias for includeRowData"),
  fullRow: RegexBooleanOptional.describe("Alias for includeRowData"),
};

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_regex_extract`.
 * Top-level `.strict()` ZodObject with optional fields and no `.default(...)`
 * injectors so `tools/list` exposes full JSON Schema and SDK pre-parse never
 * rejects or clobbers documented aliases.
 */
export const RegexExtractSchema = z
  .object({
    ...sharedRegexRegistrationFields,
    column: RegexStringOptional.describe("Column to extract from"),
    groupIndex: RegexNonNegativeIntOptional.describe(
      "Capture group index (default: 0)",
    ),
    group: RegexNonNegativeIntOptional.describe("Alias for groupIndex"),
    captureGroup: RegexNonNegativeIntOptional.describe("Alias for groupIndex"),
    index: RegexNonNegativeIntOptional.describe("Alias for groupIndex"),
  })
  .strict();

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_regex_match`.
 */
export const RegexMatchSchema = z
  .object({
    ...sharedRegexRegistrationFields,
    column: RegexStringOptional.describe("Column to match against"),
    invertMatch: RegexBooleanOptional.describe(
      "If true, return rows that do not match the regex pattern (default: false)",
    ),
    invert: RegexBooleanOptional.describe("Alias for invertMatch"),
    negate: RegexBooleanOptional.describe("Alias for invertMatch"),
    not: RegexBooleanOptional.describe("Alias for invertMatch"),
  })
  .strict();

const sharedPostPreprocessFields = {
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
    .describe("Column name"),
  schema: z.string().optional().describe("Optional database schema alias"),
  pattern: z
    .string()
    .min(1, "Regular expression pattern cannot be empty")
    .max(200)
    .describe(
      "Regular expression pattern (JS syntax, NO inline flags like (?i))",
    ),
  flags: RegexFlagsOptional.describe("Regex flags (e.g., 'i', 'g', 'm')"),
  conditions: RegexConditionsOptional.describe("Optional WHERE conditions"),
  whereClause: z.preprocess(
    regexNullToUndefined,
    z
      .string()
      .refine((w) => w.trim().length > 0, {
        message: "WHERE clause cannot be empty",
      })
      .optional()
      .describe("Deprecated: Use conditions instead"),
  ),
  limit: z.preprocess(
    coerceRegexNumber,
    z
      .number()
      .int()
      .min(1)
      .max(1000)
      .optional()
      .default(100)
      .describe("Maximum number of matching rows to return"),
  ),
  offset: RegexNonNegativeIntOptional.describe("Offset for pagination"),
  includeRowData: z.preprocess(
    coerceRegexBoolean,
    z
      .boolean()
      .optional()
      .default(true)
      .describe(
        "If true, returns the entire row. If false, returns only the matched value to save bandwidth.",
      ),
  ),
};

export const RegexExtractPostPreprocessSchema = z
  .object({
    ...sharedPostPreprocessFields,
    groupIndex: z.preprocess(
      coerceRegexNumber,
      z
        .number()
        .int()
        .min(0)
        .optional()
        .default(0)
        .describe("Capture group index"),
    ),
  })
  .strict();

export const RegexMatchPostPreprocessSchema = z
  .object({
    ...sharedPostPreprocessFields,
    invertMatch: z.preprocess(
      coerceRegexBoolean,
      z
        .boolean()
        .optional()
        .default(false)
        .describe("If true, return rows that do not match the regex pattern"),
    ),
  })
  .strict();

export const RegexExtractValidationSchema = z.preprocess(
  (raw) => preprocessRegexToolInput(raw, "regexExtract"),
  RegexExtractPostPreprocessSchema,
);

export const RegexMatchValidationSchema = z.preprocess(
  (raw) => preprocessRegexToolInput(raw, "regexMatch"),
  RegexMatchPostPreprocessSchema,
);

export type RegexExtractInput = z.infer<typeof RegexExtractPostPreprocessSchema>;
export type RegexMatchInput = z.infer<typeof RegexMatchPostPreprocessSchema>;

