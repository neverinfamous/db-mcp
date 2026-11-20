import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { RowRecordSchema } from "../common.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { WhereConditionSchema, normalizeConditions } from "../where.js";
import {
  TextStringOptional,
  TextStringOrArrayOptional,
  coerceNumber,
  nullToUndefined,
  sharedSplitConcatPostFields,
} from "./formatting-split-concat.js";
import {
  INVALID_CASE_SUBSTRING_INPUT,
  preprocessCaseDirectParams,
  preprocessSubstringDirectParams,
} from "./case-substring-direct-preprocess.js";
import {
  preprocessCaseToolInput,
  preprocessSubstringToolInput,
} from "./case-substring-preprocess.js";
import {
  INVALID_NORMALIZE_VALIDATE_INPUT,
  coerceDirectNormalizeValidateConditionsGuard,
  extractDirectNormalizeValidateDottedContext,
  preprocessNormalizeDirectParams,
} from "./normalize-validate-direct-preprocess.js";
import { preprocessNormalizeToolInput } from "./normalize-validate-preprocess.js";
import {
  DirectRegConditionsOptional,
  DirectRegNumberOptional,
  DirectRegStringOptional,
  DirectRegStringOrArrayOptional,
  RegexConditionRegItemSchema,
} from "./regex.js";
import {
  coerceReplaceTrimConditionsReg,
  coerceReplaceTrimRegNumber,
} from "./replace-trim-preprocess.js";

export { INVALID_NORMALIZE_VALIDATE_INPUT, extractDirectNormalizeValidateDottedContext, preprocessNormalizeDirectParams };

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

const sharedDirectCaseSubstringRegistrationFields = {
  table: DirectRegStringOptional.describe("Table name"),
  tableName: DirectRegStringOptional.describe("Legacy alias for table"),
  table_name: DirectRegStringOptional.describe("Alias for table"),
  name: DirectRegStringOptional.describe("Alias for table"),
  tbl: DirectRegStringOptional.describe("Alias for table"),
  schema: DirectRegStringOptional.describe(
    "Optional database schema alias (e.g., 'main', 'temp', or attached database)",
  ),
  database: DirectRegStringOptional.describe("Alias for schema"),
  db: DirectRegStringOptional.describe("Alias for schema"),
  alias: DirectRegStringOptional.describe("Alias for schema"),
  column_name: DirectRegStringOptional.describe("Alias for column"),
  column_names: DirectRegStringOrArrayOptional.describe("Alias for column"),
  conditions: DirectRegConditionsOptional.describe("Optional WHERE conditions"),
  condition: z.unknown().optional().describe("Alias for conditions"),
  filter: z.unknown().optional().describe("Alias for conditions"),
  whereClause: DirectRegStringOptional.describe(
    "Deprecated: Use conditions instead",
  ),
  where_clause: DirectRegStringOptional.describe("Alias for whereClause"),
  where: z
    .unknown()
    .optional()
    .describe("Alias for whereClause or conditions"),
  limit: DirectRegNumberOptional.describe("Maximum number of rows to return"),
  maxResults: DirectRegNumberOptional.describe("Alias for limit"),
  max_results: DirectRegNumberOptional.describe("Alias for limit"),
  maxRows: DirectRegNumberOptional.describe("Alias for limit"),
  max_rows: DirectRegNumberOptional.describe("Alias for limit"),
  topK: DirectRegNumberOptional.describe("Alias for limit"),
  top_k: DirectRegNumberOptional.describe("Alias for limit"),
  offset: DirectRegNumberOptional.describe("Offset for pagination"),
  skip: DirectRegNumberOptional.describe("Alias for offset"),
};

function buildDirectTransformColumnRegistrationFields(
  columnDescription: string,
): {
  column: typeof DirectRegStringOptional;
  columnName: typeof DirectRegStringOptional;
  col: typeof DirectRegStringOptional;
  field: typeof DirectRegStringOptional;
  columns: typeof DirectRegStringOrArrayOptional;
  columnNames: typeof DirectRegStringOrArrayOptional;
  cols: typeof DirectRegStringOrArrayOptional;
  fields: typeof DirectRegStringOrArrayOptional;
} {
  return {
    column: DirectRegStringOptional.describe(columnDescription),
    columnName: DirectRegStringOptional.describe("Legacy alias for column"),
    col: DirectRegStringOptional.describe("Alias for column"),
    field: DirectRegStringOptional.describe("Alias for column"),
    columns: DirectRegStringOrArrayOptional.describe("Alias for column"),
    columnNames: DirectRegStringOrArrayOptional.describe("Alias for column"),
    cols: DirectRegStringOrArrayOptional.describe("Alias for column"),
    fields: DirectRegStringOrArrayOptional.describe("Alias for column"),
  };
}

const sharedDirectTransformPostFields = {
  table: sharedSplitConcatPostFields.table,
  schema: sharedSplitConcatPostFields.schema,
  conditions: z
    .preprocess(
      (v) => (v === null ? undefined : normalizeConditions(v)),
      z
        .array(WhereConditionSchema)
        .min(1, "conditions cannot be empty when provided")
        .optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: sharedSplitConcatPostFields.whereClause,
  limit: z
    .preprocess(
      nullToUndefined,
      z.number().int().min(1).max(10000).optional().default(100),
    )
    .describe("Maximum number of rows to return"),
  offset: z
    .preprocess(nullToUndefined, z.number().int().min(0).optional())
    .describe("Offset for pagination"),
};

const sharedCaseModeAliases = {
  caseMode: DirectRegStringOptional.describe("Alias for mode"),
  case_mode: DirectRegStringOptional.describe("Alias for mode"),
  case: DirectRegStringOptional.describe("Alias for mode"),
  type: DirectRegStringOptional.describe("Alias for mode"),
  operation: DirectRegStringOptional.describe("Alias for mode"),
  action: DirectRegStringOptional.describe("Alias for mode"),
  format: DirectRegStringOptional.describe("Alias for mode"),
  to: DirectRegStringOptional.describe("Alias for mode"),
  direction: DirectRegStringOptional.describe("Alias for mode"),
};

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_text_case`.
 * Top-level `.strict()` ZodObject with optional fields and no `.default(...)`
 * injectors so `tools/list` exposes full JSON Schema and SDK pre-parse never
 * rejects or clobbers documented aliases.
 */
export const TextCaseSchema = z
  .object({
    ...sharedDirectCaseSubstringRegistrationFields,
    ...buildDirectTransformColumnRegistrationFields("Column to transform"),
    mode: DirectRegStringOptional.describe(
      "Case transformation: 'upper' or 'lower'",
    ),
    ...sharedCaseModeAliases,
  })
  .strict();

export const TextCaseDirectPostPreprocessSchema = z
  .object({
    ...sharedDirectTransformPostFields,
    column: buildTransformColumnPostField("Column to transform"),
    mode: z.string().describe("Case transformation: 'upper' or 'lower'"),
  })
  .strict();

export const TextCasePostPreprocessSchema = z
  .object({
    ...sharedSplitConcatPostFields,
    column: buildTransformColumnPostField("Column to transform"),
    mode: z.string().describe("Case transformation: 'upper' or 'lower'"),
  })
  .strict();

export const TextCaseValidationSchema = buildValidatedPreprocessSchema(
  preprocessCaseDirectParams,
  INVALID_CASE_SUBSTRING_INPUT,
  TextCaseDirectPostPreprocessSchema,
);

export const TextCaseCodeModeValidationSchema = buildValidatedPreprocessSchema(
  preprocessCaseToolInput,
  INVALID_CASE_SUBSTRING_INPUT,
  TextCasePostPreprocessSchema,
);

const sharedSubstringStartAliases = {
  startIndex: DirectRegNumberOptional.describe("Alias for start"),
  start_index: DirectRegNumberOptional.describe("Alias for start"),
  startPos: DirectRegNumberOptional.describe("Alias for start"),
  start_pos: DirectRegNumberOptional.describe("Alias for start"),
  position: DirectRegNumberOptional.describe("Alias for start"),
  pos: DirectRegNumberOptional.describe("Alias for start"),
  from: DirectRegNumberOptional.describe("Alias for start"),
  index: DirectRegNumberOptional.describe("Alias for start"),
};

const sharedSubstringLengthAliases = {
  len: DirectRegNumberOptional.describe("Alias for length"),
  count: DirectRegNumberOptional.describe("Alias for length"),
  size: DirectRegNumberOptional.describe("Alias for length"),
  numChars: DirectRegNumberOptional.describe("Alias for length"),
  num_chars: DirectRegNumberOptional.describe("Alias for length"),
};

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_text_substring`.
 * Top-level `.strict()` ZodObject with optional fields and no `.default(...)`
 * injectors so `tools/list` exposes full JSON Schema and SDK pre-parse never
 * rejects or clobbers documented aliases.
 */
export const TextSubstringSchema = z
  .object({
    ...sharedDirectCaseSubstringRegistrationFields,
    ...buildDirectTransformColumnRegistrationFields("Column to extract from"),
    start: DirectRegNumberOptional.describe(
      "Start position (1-indexed; negative counts from end)",
    ),
    ...sharedSubstringStartAliases,
    length: DirectRegNumberOptional.describe(
      "Number of characters (omit for remainder; negative extracts before start)",
    ),
    ...sharedSubstringLengthAliases,
  })
  .strict();

export const TextSubstringDirectPostPreprocessSchema = z
  .object({
    ...sharedDirectTransformPostFields,
    column: buildTransformColumnPostField("Column to extract from"),
    start: z
      .number()
      .int()
      .min(Number.MIN_SAFE_INTEGER)
      .max(Number.MAX_SAFE_INTEGER)
      .describe("Start position (1-indexed; negative counts from end)"),
    length: z
      .preprocess(
        nullToUndefined,
        z
          .number()
          .int()
          .min(Number.MIN_SAFE_INTEGER)
          .max(Number.MAX_SAFE_INTEGER)
          .optional(),
      )
      .describe(
        "Number of characters (omit for remainder; negative extracts before start)",
      ),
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

export const TextSubstringValidationSchema = buildValidatedPreprocessSchema(
  preprocessSubstringDirectParams,
  INVALID_CASE_SUBSTRING_INPUT,
  TextSubstringDirectPostPreprocessSchema,
);

export const TextSubstringCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessSubstringToolInput,
    INVALID_CASE_SUBSTRING_INPUT,
    TextSubstringPostPreprocessSchema,
  );

const DirectNormalizeConditionsOptional = z.preprocess(
  coerceDirectNormalizeValidateConditionsGuard,
  z
    .union([
      z.array(RegexConditionRegItemSchema),
      z.record(z.string(), z.unknown()),
      z.string(),
    ])
    .optional(),
);

const sharedNormalizeModeAliases = {
  form: DirectRegStringOptional.describe("Alias for mode"),
  normalization: DirectRegStringOptional.describe("Alias for mode"),
  type: DirectRegStringOptional.describe("Alias for mode"),
  operation: DirectRegStringOptional.describe("Alias for mode"),
  action: DirectRegStringOptional.describe("Alias for mode"),
  format: DirectRegStringOptional.describe("Alias for mode"),
};

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_text_normalize`.
 * Top-level `.strict()` ZodObject with optional fields and no `.default(...)`
 * injectors so `tools/list` exposes full JSON Schema and SDK pre-parse never
 * rejects or clobbers documented aliases.
 */
export const TextNormalizeSchema = z
  .object({
    ...sharedDirectCaseSubstringRegistrationFields,
    conditions: DirectNormalizeConditionsOptional.describe(
      "Optional WHERE conditions",
    ),
    ...buildDirectTransformColumnRegistrationFields("Column to normalize"),
    mode: DirectRegStringOptional.describe(
      "Normalization mode: 'nfc', 'nfd', 'nfkc', 'nfkd', 'strip_accents', or 'accents'",
    ),
    ...sharedNormalizeModeAliases,
  })
  .strict();

export const TextNormalizeDirectPostPreprocessSchema = z
  .object({
    ...sharedDirectTransformPostFields,
    column: buildTransformColumnPostField("Column to normalize"),
    mode: z
      .string()
      .describe(
        "Normalization mode: 'nfc', 'nfd', 'nfkc', 'nfkd', 'strip_accents', or 'accents'",
      ),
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

export const TextNormalizeValidationSchema = buildValidatedPreprocessSchema(
  preprocessNormalizeDirectParams,
  INVALID_NORMALIZE_VALIDATE_INPUT,
  TextNormalizeDirectPostPreprocessSchema,
);

export const TextNormalizeCodeModeValidationSchema = buildValidatedPreprocessSchema(
  preprocessNormalizeToolInput,
  INVALID_NORMALIZE_VALIDATE_INPUT,
  TextNormalizePostPreprocessSchema,
);

export type TextCaseInput = z.infer<typeof TextCasePostPreprocessSchema>;
export type TextSubstringInput = z.infer<typeof TextSubstringPostPreprocessSchema>;
export type TextNormalizeInput = z.infer<typeof TextNormalizePostPreprocessSchema>;
