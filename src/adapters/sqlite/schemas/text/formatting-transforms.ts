import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { z } from "zod";
import { RowRecordSchema } from "../common.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import {
  TextStringOptional,
  TextStringOrArrayOptional,
  coerceNumber,
  nullToUndefined,
  sharedSplitConcatPostFields,
  sharedSplitConcatRegistrationFields,
} from "./formatting-split-concat.js";
import {
  preprocessCaseToolInput,
  preprocessSubstringToolInput,
} from "./case-substring-preprocess.js";
import { preprocessNormalizeToolInput } from "./normalize-validate-preprocess.js";

const TextSafeInt = z.preprocess(
  coerceNumber,
  z.number().int().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
);

const TextSafeIntOptional = z.preprocess(
  coerceNumber,
  z
    .number()
    .int()
    .min(Number.MIN_SAFE_INTEGER)
    .max(Number.MAX_SAFE_INTEGER)
    .optional(),
);

export function buildTransformColumnRegistrationFields(columnDescription: string): {
  column: typeof TextStringOptional;
  columnName: typeof TextStringOptional;
  col: typeof TextStringOptional;
  field: typeof TextStringOptional;
  columns: typeof TextStringOrArrayOptional;
  columnNames: typeof TextStringOrArrayOptional;
  cols: typeof TextStringOrArrayOptional;
  fields: typeof TextStringOrArrayOptional;
} {
  return {
    column: TextStringOptional.describe(columnDescription),
    columnName: TextStringOptional.describe("Legacy alias for column"),
    col: TextStringOptional.describe("Alias for column"),
    field: TextStringOptional.describe("Alias for column"),
    columns: TextStringOrArrayOptional.describe("Alias for column"),
    columnNames: TextStringOrArrayOptional.describe("Alias for column"),
    cols: TextStringOrArrayOptional.describe("Alias for column"),
    fields: TextStringOrArrayOptional.describe("Alias for column"),
  };
}

export function buildTransformColumnPostField(columnDescription: string): z.ZodString {
  return z
    .string()
    .min(1, "Column name is required")
    .refine((c) => c.trim().length > 0, {
      message: "Column name cannot be empty",
    })
    .describe(columnDescription);
}

export const TextTrimOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    results: z.array(RowRecordSchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const TextCaseOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    results: z.array(RowRecordSchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const TextSubstringOutputSchema = z
  .object({
    success: z.boolean(),
    rowCount: z.number().optional(),
    results: z.array(RowRecordSchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const TextTrimSchema = z.object({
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
    .describe("Column to trim"),
  tableName: z.preprocess(nullToUndefined, z.string().optional().describe("Legacy alias for table")),
  columnName: z.preprocess(nullToUndefined, z.string().optional().describe("Legacy alias for column")),
  mode: z.preprocess(
    nullToUndefined,
    z
      .string()
      .optional()
      .default("both")
      .describe("Trim mode: 'both', 'left', or 'right'"),
  ),
  characters: z.preprocess(
    nullToUndefined,
    z
      .string()
      .max(1000)
      .optional()
      .describe("Characters to remove (default: whitespace)"),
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
  limit: z.preprocess(coerceNumber, z.number().int().min(1).max(10000).optional().default(100)).describe("Maximum number of rows to return"),
  offset: z.preprocess(coerceNumber, z.number().int().min(0).optional().describe("Offset for pagination")),
});

const sharedCaseModeAliases = {
  caseMode: TextStringOptional.describe("Alias for mode"),
  case: TextStringOptional.describe("Alias for mode"),
  type: TextStringOptional.describe("Alias for mode"),
  operation: TextStringOptional.describe("Alias for mode"),
  action: TextStringOptional.describe("Alias for mode"),
  format: TextStringOptional.describe("Alias for mode"),
  to: TextStringOptional.describe("Alias for mode"),
  direction: TextStringOptional.describe("Alias for mode"),
};

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_text_case`.
 * Top-level `.strict()` ZodObject with optional fields and no `.default(...)`
 * injectors so `tools/list` exposes full JSON Schema and SDK pre-parse never
 * rejects or clobbers documented aliases.
 */
export const TextCaseSchema = z
  .object({
    ...sharedSplitConcatRegistrationFields,
    ...buildTransformColumnRegistrationFields("Column to transform"),
    mode: TextStringOptional.describe("Case transformation: 'upper' or 'lower'"),
    ...sharedCaseModeAliases,
  })
  .strict();

export const TextCasePostPreprocessSchema = z
  .object({
    ...sharedSplitConcatPostFields,
    column: buildTransformColumnPostField("Column to transform"),
    mode: z.string().describe("Case transformation: 'upper' or 'lower'"),
  })
  .strict();

export const TextCaseValidationSchema = z.preprocess(
  preprocessCaseToolInput,
  TextCasePostPreprocessSchema,
);

const sharedSubstringStartAliases = {
  startIndex: TextSafeIntOptional.describe("Alias for start"),
  startPos: TextSafeIntOptional.describe("Alias for start"),
  position: TextSafeIntOptional.describe("Alias for start"),
  pos: TextSafeIntOptional.describe("Alias for start"),
  from: TextSafeIntOptional.describe("Alias for start"),
  index: TextSafeIntOptional.describe("Alias for start"),
};

const sharedSubstringLengthAliases = {
  len: TextSafeIntOptional.describe("Alias for length"),
  count: TextSafeIntOptional.describe("Alias for length"),
  size: TextSafeIntOptional.describe("Alias for length"),
  numChars: TextSafeIntOptional.describe("Alias for length"),
};

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_text_substring`.
 * Top-level `.strict()` ZodObject with optional fields and no `.default(...)`
 * injectors so `tools/list` exposes full JSON Schema and SDK pre-parse never
 * rejects or clobbers documented aliases.
 */
export const TextSubstringSchema = z
  .object({
    ...sharedSplitConcatRegistrationFields,
    ...buildTransformColumnRegistrationFields("Column to extract from"),
    start: TextSafeIntOptional.describe(
      "Start position (1-indexed; negative counts from end)",
    ),
    ...sharedSubstringStartAliases,
    length: TextSafeIntOptional.describe(
      "Number of characters (omit for remainder; negative extracts before start)",
    ),
    ...sharedSubstringLengthAliases,
  })
  .strict();

export const TextSubstringPostPreprocessSchema = z
  .object({
    ...sharedSplitConcatPostFields,
    column: buildTransformColumnPostField("Column to extract from"),
    start: TextSafeInt.describe(
      "Start position (1-indexed; negative counts from end)",
    ),
    length: TextSafeIntOptional.describe(
      "Number of characters (omit for remainder; negative extracts before start)",
    ),
  })
  .strict();

export const TextSubstringValidationSchema = z.preprocess(
  preprocessSubstringToolInput,
  TextSubstringPostPreprocessSchema,
);

const sharedNormalizeModeAliases = {
  form: TextStringOptional.describe("Alias for mode"),
  normalization: TextStringOptional.describe("Alias for mode"),
  type: TextStringOptional.describe("Alias for mode"),
  operation: TextStringOptional.describe("Alias for mode"),
  action: TextStringOptional.describe("Alias for mode"),
  format: TextStringOptional.describe("Alias for mode"),
};

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_text_normalize`.
 * Top-level `.strict()` ZodObject with optional fields and no `.default(...)`
 * injectors so `tools/list` exposes full JSON Schema and SDK pre-parse never
 * rejects or clobbers documented aliases.
 */
export const TextNormalizeSchema = z
  .object({
    ...sharedSplitConcatRegistrationFields,
    ...buildTransformColumnRegistrationFields("Column to normalize"),
    mode: TextStringOptional.describe(
      "Normalization mode: 'nfc', 'nfd', 'nfkc', 'nfkd', 'strip_accents', or 'accents'",
    ),
    ...sharedNormalizeModeAliases,
  })
  .strict();

export const TextNormalizePostPreprocessSchema = z
  .object({
    ...sharedSplitConcatPostFields,
    column: buildTransformColumnPostField("Column to normalize"),
    mode: z
      .string()
      .describe(
        "Normalization mode: 'nfc', 'nfd', 'nfkc', 'nfkd', 'strip_accents', or 'accents'",
      ),
  })
  .strict();

export const TextNormalizeValidationSchema = z.preprocess(
  preprocessNormalizeToolInput,
  TextNormalizePostPreprocessSchema,
);

export type TextTrimInput = z.infer<typeof TextTrimSchema>;
export type TextCaseInput = z.infer<typeof TextCasePostPreprocessSchema>;
export type TextSubstringInput = z.infer<typeof TextSubstringPostPreprocessSchema>;
export type TextNormalizeInput = z.infer<typeof TextNormalizePostPreprocessSchema>;
