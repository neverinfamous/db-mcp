import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { RowRecordSchema } from "../common.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import {
  INVALID_REGEX_INPUT,
  extractDirectRegexDottedContext,
  preprocessRegexDirectParams,
  regexDirectNullToUndefined,
} from "./regex-direct-preprocess.js";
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
  preprocessRegexCodeModeInput,
  preprocessRegexToolInput,
  regexNullToUndefined,
} from "./regex-preprocess.js";
export {
  extractDirectRegexDottedContext,
  preprocessRegexDirectParams,
  regexDirectNullToUndefined,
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

// Direct MCP registration primitives: strict JSON types + null->undefined only,
// leaving domain bounds (.min/.max/.int) to post-preprocess handler schemas.
export const DirectRegStringOptional = z.preprocess(
  regexDirectNullToUndefined,
  z.string().optional(),
);
export const DirectRegStringOrArrayOptional = z.preprocess(
  regexDirectNullToUndefined,
  z.union([z.string(), z.array(z.string())]).optional(),
);
export const DirectRegNumberOptional = z.preprocess(
  regexDirectNullToUndefined,
  z.number().optional(),
);
export const DirectRegBooleanOptional = z.preprocess(
  regexDirectNullToUndefined,
  z.boolean().optional(),
);
export const RegexConditionRegItemSchema = z.looseObject({
  column: z
    .string()
    .optional()
    .describe("Column name or expression to apply the condition against"),
  operator: z
    .string()
    .optional()
    .describe("SQL operator to use for the condition"),
  value: z
    .unknown()
    .optional()
    .describe("Value to compare against. Use arrays for IN/NOT IN operators"),
  isExpression: z
    .boolean()
    .optional()
    .describe(
      "If true, the column is treated as an expression (e.g., json_extract(...)) and is not quoted",
    ),
});
export const DirectRegConditionsOptional = z.preprocess(
  regexDirectNullToUndefined,
  z
    .union([
      z.array(RegexConditionRegItemSchema),
      z.record(z.string(), z.unknown()),
      z.string(),
    ])
    .optional(),
);

// Code Mode post-preprocess helpers (used by RegexExtractCodeModeValidationSchema
// and RegexMatchCodeModeValidationSchema).
const RegexNonNegativeIntOptional = z.preprocess(
  coerceRegexNumber,
  z.number().int().min(0).max(100000).optional(),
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
  table: DirectRegStringOptional.describe("Table name"),
  tableName: DirectRegStringOptional.describe("Legacy alias for table"),
  name: DirectRegStringOptional.describe("Alias for table"),
  tbl: DirectRegStringOptional.describe("Alias for table"),
  column: DirectRegStringOptional.describe("Column to evaluate regex against"),
  columnName: DirectRegStringOptional.describe("Legacy alias for column"),
  col: DirectRegStringOptional.describe("Alias for column"),
  field: DirectRegStringOptional.describe("Alias for column"),
  columns: DirectRegStringOrArrayOptional.describe("Alias for column"),
  columnNames: DirectRegStringOrArrayOptional.describe("Alias for column"),
  cols: DirectRegStringOrArrayOptional.describe("Alias for column"),
  fields: DirectRegStringOrArrayOptional.describe("Alias for column"),
  schema: DirectRegStringOptional.describe(
    "Optional database schema alias (e.g., 'main', 'temp', or attached database)",
  ),
  database: DirectRegStringOptional.describe("Alias for schema"),
  db: DirectRegStringOptional.describe("Alias for schema"),
  alias: DirectRegStringOptional.describe("Alias for schema"),
  pattern: DirectRegStringOptional.describe(
    "Regular expression pattern (JS syntax, NO inline flags like (?i))",
  ),
  regex: DirectRegStringOptional.describe("Alias for pattern"),
  regexp: DirectRegStringOptional.describe("Alias for pattern"),
  expr: DirectRegStringOptional.describe("Alias for pattern"),
  expression: DirectRegStringOptional.describe("Alias for pattern"),
  flags: DirectRegStringOptional.describe(
    "Regex flags (only g, i, m, s, u, y allowed, e.g., 'i', 'g', 'm')",
  ),
  regexFlags: DirectRegStringOptional.describe("Alias for flags"),
  conditions: DirectRegConditionsOptional.describe("Optional WHERE conditions"),
  condition: z.unknown().optional().describe("Alias for conditions"),
  filter: z.unknown().optional().describe("Alias for conditions"),
  whereClause: DirectRegStringOptional.describe(
    "Deprecated: Use conditions instead",
  ),
  where: z
    .unknown()
    .optional()
    .describe("Alias for whereClause or conditions"),
  limit: DirectRegNumberOptional.describe(
    "Maximum number of matching rows to return (default: 100, max: 1000)",
  ),
  maxResults: DirectRegNumberOptional.describe("Alias for limit"),
  maxRows: DirectRegNumberOptional.describe("Alias for limit"),
  topK: DirectRegNumberOptional.describe("Alias for limit"),
  offset: DirectRegNumberOptional.describe("Offset for pagination"),
  skip: DirectRegNumberOptional.describe("Alias for offset"),
  includeRowData: DirectRegBooleanOptional.describe(
    "If true (default), returns the entire row. If false, returns only the matched value to save bandwidth.",
  ),
  includeRow: DirectRegBooleanOptional.describe("Alias for includeRowData"),
  returnRowData: DirectRegBooleanOptional.describe("Alias for includeRowData"),
  fullRow: DirectRegBooleanOptional.describe("Alias for includeRowData"),
};

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_regex_extract`.
 * Top-level `.strict()` ZodObject with optional fields, no `.default(...)`
 * injectors, and no domain bounds so `tools/list` exposes full JSON Schema
 * and handler validation produces structured domain errors.
 */
export const RegexExtractSchema = z
  .object({
    ...sharedRegexRegistrationFields,
    column: DirectRegStringOptional.describe("Column to extract from"),
    groupIndex: DirectRegNumberOptional.describe(
      "Capture group index (default: 0)",
    ),
    group: DirectRegNumberOptional.describe("Alias for groupIndex"),
    captureGroup: DirectRegNumberOptional.describe("Alias for groupIndex"),
    index: DirectRegNumberOptional.describe("Alias for groupIndex"),
  })
  .strict();

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_regex_match`.
 */
export const RegexMatchSchema = z
  .object({
    ...sharedRegexRegistrationFields,
    column: DirectRegStringOptional.describe("Column to match against"),
    invertMatch: DirectRegBooleanOptional.describe(
      "If true, return rows that do not match the regex pattern (default: false)",
    ),
    invert: DirectRegBooleanOptional.describe("Alias for invertMatch"),
    negate: DirectRegBooleanOptional.describe("Alias for invertMatch"),
    not: DirectRegBooleanOptional.describe("Alias for invertMatch"),
  })
  .strict();

const sharedDirectPostPreprocessFields = {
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
  flags: z
    .preprocess(regexDirectNullToUndefined, z.string().max(10).optional())
    .describe("Regex flags (e.g., 'i', 'g', 'm')"),
  conditions: z
    .preprocess(
      (v) => (v === null ? undefined : normalizeConditions(v)),
      z
        .array(WhereConditionSchema)
        .min(1, "conditions cannot be empty when provided")
        .optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: z.preprocess(
    regexDirectNullToUndefined,
    z
      .string()
      .refine((w) => w.trim().length > 0, {
        message: "WHERE clause cannot be empty",
      })
      .optional()
      .describe("Deprecated: Use conditions instead"),
  ),
  limit: z.preprocess(
    regexDirectNullToUndefined,
    z
      .number()
      .int()
      .min(1)
      .max(1000)
      .optional()
      .default(100)
      .describe("Maximum number of matching rows to return"),
  ),
  offset: z
    .preprocess(
      regexDirectNullToUndefined,
      z.number().int().min(0).max(100000).optional(),
    )
    .describe("Offset for pagination"),
  includeRowData: z.preprocess(
    regexDirectNullToUndefined,
    z
      .boolean()
      .optional()
      .default(true)
      .describe(
        "If true, returns the entire row. If false, returns only the matched value to save bandwidth.",
      ),
  ),
};

export const RegexExtractDirectPostPreprocessSchema = z
  .object({
    ...sharedDirectPostPreprocessFields,
    groupIndex: z.preprocess(
      regexDirectNullToUndefined,
      z
        .number()
        .int()
        .min(0)
        .max(100)
        .optional()
        .default(0)
        .describe("Capture group index"),
    ),
  })
  .strict();

export const RegexMatchDirectPostPreprocessSchema = z
  .object({
    ...sharedDirectPostPreprocessFields,
    invertMatch: z.preprocess(
      regexDirectNullToUndefined,
      z
        .boolean()
        .optional()
        .default(false)
        .describe("If true, return rows that do not match the regex pattern"),
    ),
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
        .max(100)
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

export const RegexExtractValidationSchema = buildValidatedPreprocessSchema(
  (raw) => preprocessRegexDirectParams(raw, "regexExtract"),
  INVALID_REGEX_INPUT,
  RegexExtractDirectPostPreprocessSchema,
);

export const RegexMatchValidationSchema = buildValidatedPreprocessSchema(
  (raw) => preprocessRegexDirectParams(raw, "regexMatch"),
  INVALID_REGEX_INPUT,
  RegexMatchDirectPostPreprocessSchema,
);

export const RegexExtractCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    (raw) => preprocessRegexToolInput(raw, "regexExtract"),
    INVALID_REGEX_INPUT,
    RegexExtractPostPreprocessSchema,
  );

export const RegexMatchCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    (raw) => preprocessRegexToolInput(raw, "regexMatch"),
    INVALID_REGEX_INPUT,
    RegexMatchPostPreprocessSchema,
  );

export type RegexExtractInput = z.infer<typeof RegexExtractPostPreprocessSchema>;
export type RegexMatchInput = z.infer<typeof RegexMatchPostPreprocessSchema>;

