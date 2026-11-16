import { z } from "zod";
import { RowRecordSchema } from "../common.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import {
  TextStringOptional,
  TextStringOrArrayOptional,
  coerceNumber,
  sharedSplitConcatPostFields,
  sharedSplitConcatRegistrationFields,
} from "./formatting-split-concat.js";
import {
  preprocessCaseToolInput,
  preprocessSubstringToolInput,
} from "./case-substring-preprocess.js";
import { preprocessNormalizeToolInput } from "./normalize-validate-preprocess.js";
import {
  coerceReplaceTrimConditionsReg,
  coerceReplaceTrimRegNumber,
} from "./replace-trim-preprocess.js";

const TextSafeInt = z.preprocess(
  coerceNumber,
  z.number().int().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
);

export const TextSafeIntOptional = z.preprocess(
  coerceNumber,
  z
    .number()
    .int()
    .min(Number.MIN_SAFE_INTEGER)
    .max(Number.MAX_SAFE_INTEGER)
    .optional(),
);

export const TextTransformRegNumberOptional = z.preprocess(
  coerceReplaceTrimRegNumber,
  z.number().optional(),
);

const TextConditionRegItemSchema = z.looseObject({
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

export const TextTransformConditionsRegOptional = z.preprocess(
  coerceReplaceTrimConditionsReg,
  z
    .union([
      z.array(TextConditionRegItemSchema),
      z.record(z.string(), z.unknown()),
      z.string(),
    ])
    .optional(),
);

export const sharedTransformTableAndWhereRegistrationFields = {
  table: TextStringOptional.describe("Table name"),
  tableName: TextStringOptional.describe("Legacy alias for table"),
  table_name: TextStringOptional.describe("Alias for table"),
  name: TextStringOptional.describe("Alias for table"),
  tbl: TextStringOptional.describe("Alias for table"),
  schema: TextStringOptional.describe(
    "Optional database schema alias (e.g., 'main', 'temp', or attached database)",
  ),
  database: TextStringOptional.describe("Alias for schema"),
  db: TextStringOptional.describe("Alias for schema"),
  alias: TextStringOptional.describe("Alias for schema"),
  column_name: TextStringOptional.describe("Alias for column"),
  column_names: TextStringOrArrayOptional.describe("Alias for column"),
  conditions: TextTransformConditionsRegOptional.describe(
    "Optional WHERE conditions",
  ),
  condition: z.unknown().optional().describe("Alias for conditions"),
  filter: z.unknown().optional().describe("Alias for conditions"),
  whereClause: TextStringOptional.describe("Deprecated: Use conditions instead"),
  where_clause: TextStringOptional.describe("Alias for whereClause"),
  where: z.unknown().optional().describe("Alias for whereClause or conditions"),
};

export const sharedTransformPaginationRegistrationFields = {
  limit: TextTransformRegNumberOptional.describe(
    "Maximum number of rows to return",
  ),
  maxResults: TextTransformRegNumberOptional.describe("Alias for limit"),
  max_results: TextTransformRegNumberOptional.describe("Alias for limit"),
  maxRows: TextTransformRegNumberOptional.describe("Alias for limit"),
  max_rows: TextTransformRegNumberOptional.describe("Alias for limit"),
  topK: TextTransformRegNumberOptional.describe("Alias for limit"),
  top_k: TextTransformRegNumberOptional.describe("Alias for limit"),
  offset: TextTransformRegNumberOptional.describe("Offset for pagination"),
  skip: TextTransformRegNumberOptional.describe("Alias for offset"),
};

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

const sharedCaseModeAliases = {
  caseMode: TextStringOptional.describe("Alias for mode"),
  case_mode: TextStringOptional.describe("Alias for mode"),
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
    ...sharedTransformTableAndWhereRegistrationFields,
    ...sharedTransformPaginationRegistrationFields,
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
  startIndex: TextTransformRegNumberOptional.describe("Alias for start"),
  start_index: TextTransformRegNumberOptional.describe("Alias for start"),
  startPos: TextTransformRegNumberOptional.describe("Alias for start"),
  start_pos: TextTransformRegNumberOptional.describe("Alias for start"),
  position: TextTransformRegNumberOptional.describe("Alias for start"),
  pos: TextTransformRegNumberOptional.describe("Alias for start"),
  from: TextTransformRegNumberOptional.describe("Alias for start"),
  index: TextTransformRegNumberOptional.describe("Alias for start"),
};

const sharedSubstringLengthAliases = {
  len: TextTransformRegNumberOptional.describe("Alias for length"),
  count: TextTransformRegNumberOptional.describe("Alias for length"),
  size: TextTransformRegNumberOptional.describe("Alias for length"),
  numChars: TextTransformRegNumberOptional.describe("Alias for length"),
  num_chars: TextTransformRegNumberOptional.describe("Alias for length"),
};

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_text_substring`.
 * Top-level `.strict()` ZodObject with optional fields and no `.default(...)`
 * injectors so `tools/list` exposes full JSON Schema and SDK pre-parse never
 * rejects or clobbers documented aliases.
 */
export const TextSubstringSchema = z
  .object({
    ...sharedTransformTableAndWhereRegistrationFields,
    ...sharedTransformPaginationRegistrationFields,
    ...buildTransformColumnRegistrationFields("Column to extract from"),
    start: TextTransformRegNumberOptional.describe(
      "Start position (1-indexed; negative counts from end)",
    ),
    ...sharedSubstringStartAliases,
    length: TextTransformRegNumberOptional.describe(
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

export type TextCaseInput = z.infer<typeof TextCasePostPreprocessSchema>;
export type TextSubstringInput = z.infer<typeof TextSubstringPostPreprocessSchema>;
export type TextNormalizeInput = z.infer<typeof TextNormalizePostPreprocessSchema>;
