import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { isSetLike } from "../schema-container-guards.js";
import { WhereConditionSchema, normalizeConditions } from "../where.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import {
  coerceNumber,
  nullToUndefined,
  sharedSplitConcatPostFields,
} from "./formatting-split-concat.js";
import { buildTransformColumnPostField } from "./formatting-transforms.js";
import {
  INVALID_NORMALIZE_VALIDATE_INPUT,
  coerceDirectNormalizeValidateConditionsGuard,
  preprocessValidateDirectParams,
} from "./normalize-validate-direct-preprocess.js";
import { preprocessValidateToolInput } from "./normalize-validate-preprocess.js";

export { preprocessValidateDirectParams };
import {
  DirectRegNumberOptional,
  DirectRegStringOptional,
  DirectRegStringOrArrayOptional,
  RegexConditionRegItemSchema,
  regexDirectNullToUndefined,
} from "./regex.js";

const unwrapSingleElement = (val: unknown): unknown => {
  if (isSetLike(val)) {
    const arr = Array.from(val);
    return arr.length === 1 ? arr[0] : val;
  }
  if (Array.isArray(val)) {
    const items: readonly unknown[] = val;
    return items.length === 1 ? items[0] : val;
  }
  return val;
};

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

const TextValidateCustomPatternOptional = z.preprocess(
  nullToUndefined,
  z.string().max(200).optional(),
);

const TextValidateFlagsOptional = z.preprocess(
  coerceFlags,
  z
    .string()
    .max(10)
    .regex(/^[gimsuy]*$/, {
      message: "Invalid flags. Only g, i, m, s, u, y are allowed.",
    })
    .optional(),
);

const DirectValidateConditionsOptional = z.preprocess(
  coerceDirectNormalizeValidateConditionsGuard,
  z
    .union([
      z.array(RegexConditionRegItemSchema),
      z.record(z.string(), z.unknown()),
      z.string(),
    ])
    .optional(),
);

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

const sharedDirectValidateCommonFields = {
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
  column: DirectRegStringOptional.describe("Column to validate"),
  columnName: DirectRegStringOptional.describe("Legacy alias for column"),
  column_name: DirectRegStringOptional.describe("Alias for column"),
  col: DirectRegStringOptional.describe("Alias for column"),
  field: DirectRegStringOptional.describe("Alias for column"),
  columns: DirectRegStringOrArrayOptional.describe("Alias for column"),
  columnNames: DirectRegStringOrArrayOptional.describe("Alias for column"),
  column_names: DirectRegStringOrArrayOptional.describe("Alias for column"),
  cols: DirectRegStringOrArrayOptional.describe("Alias for column"),
  fields: DirectRegStringOrArrayOptional.describe("Alias for column"),
  conditions: DirectValidateConditionsOptional.describe(
    "Optional WHERE conditions",
  ),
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

const sharedValidatePatternAliases = {
  type: DirectRegStringOptional.describe("Alias for pattern"),
  validationType: DirectRegStringOptional.describe("Alias for pattern"),
  validation_type: DirectRegStringOptional.describe("Alias for pattern"),
  format: DirectRegStringOptional.describe("Alias for pattern"),
  mode: DirectRegStringOptional.describe("Alias for pattern"),
  rule: DirectRegStringOptional.describe("Alias for pattern"),
  validator: DirectRegStringOptional.describe("Alias for pattern"),
};

const sharedValidateCustomPatternAliases = {
  custom_pattern: DirectRegStringOptional.describe("Alias for customPattern"),
  regex: DirectRegStringOptional.describe("Alias for customPattern"),
  regexp: DirectRegStringOptional.describe("Alias for customPattern"),
  customRegex: DirectRegStringOptional.describe("Alias for customPattern"),
  custom_regex: DirectRegStringOptional.describe("Alias for customPattern"),
  expr: DirectRegStringOptional.describe("Alias for customPattern"),
  expression: DirectRegStringOptional.describe("Alias for customPattern"),
};

const sharedValidateFlagsAliases = {
  custom_flags: DirectRegStringOptional.describe("Alias for customFlags"),
  flags: DirectRegStringOptional.describe("Alias for customFlags"),
  regexFlags: DirectRegStringOptional.describe("Alias for customFlags"),
  regex_flags: DirectRegStringOptional.describe("Alias for customFlags"),
};

const sharedValidateMaxInvalidAliases = {
  max_invalid: DirectRegNumberOptional.describe("Alias for maxInvalid"),
  maxInvalidRows: DirectRegNumberOptional.describe("Alias for maxInvalid"),
  max_invalid_rows: DirectRegNumberOptional.describe("Alias for maxInvalid"),
  maxErrors: DirectRegNumberOptional.describe("Alias for maxInvalid"),
  max_errors: DirectRegNumberOptional.describe("Alias for maxInvalid"),
};

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_text_validate`.
 * Top-level `.strict()` ZodObject with optional fields and no `.default(...)`
 * injectors so `tools/list` exposes full JSON Schema and SDK pre-parse never
 * rejects or clobbers documented aliases.
 */
export const TextValidateSchema = z
  .object({
    ...sharedDirectValidateCommonFields,
    pattern: DirectRegStringOptional.describe(
      "Validation pattern: 'email', 'phone', 'url', 'uuid', 'ipv4', or 'custom'",
    ),
    ...sharedValidatePatternAliases,
    customPattern: DirectRegStringOptional.describe(
      "Custom regex (required if pattern=custom)",
    ),
    ...sharedValidateCustomPatternAliases,
    customFlags: DirectRegStringOptional.describe(
      "Regex flags for custom pattern (e.g., 'i')",
    ),
    ...sharedValidateFlagsAliases,
    maxInvalid: DirectRegNumberOptional.describe(
      "Maximum number of invalid rows to return (default 20). Reduces payload size.",
    ),
    ...sharedValidateMaxInvalidAliases,
  })
  .strict();

export const TextValidateDirectPostPreprocessSchema = z
  .object({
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
        regexDirectNullToUndefined,
        z.number().int().min(1).max(10000).optional().default(100),
      )
      .describe("Maximum number of rows to return"),
    offset: z
      .preprocess(regexDirectNullToUndefined, z.number().int().min(0).optional())
      .describe("Offset for pagination"),
    column: buildTransformColumnPostField("Column to validate"),
    pattern: z
      .string()
      .describe(
        "Validation pattern: 'email', 'phone', 'url', 'uuid', 'ipv4', or 'custom'",
      ),
    customPattern: z
      .preprocess(regexDirectNullToUndefined, z.string().max(200).optional())
      .describe("Custom regex (required if pattern=custom)"),
    customFlags: z
      .preprocess(
        regexDirectNullToUndefined,
        z
          .string()
          .max(10)
          .regex(/^[gimsuy]*$/, {
            message: "Invalid flags. Only g, i, m, s, u, y are allowed.",
          })
          .optional(),
      )
      .describe("Regex flags for custom pattern (e.g., 'i')"),
    maxInvalid: z
      .preprocess(
        regexDirectNullToUndefined,
        z.number().int().min(0).max(10000).optional().default(20),
      )
      .describe(
        "Maximum number of invalid rows to return (default 20). Reduces payload size.",
      ),
  })
  .strict();

export const TextValidatePostPreprocessSchema = z
  .object({
    ...sharedSplitConcatPostFields,
    column: buildTransformColumnPostField("Column to validate"),
    pattern: z
      .string()
      .describe(
        "Validation pattern: 'email', 'phone', 'url', 'uuid', 'ipv4', or 'custom'",
      ),
    customPattern: TextValidateCustomPatternOptional.describe(
      "Custom regex (required if pattern=custom)",
    ),
    customFlags: TextValidateFlagsOptional.describe(
      "Regex flags for custom pattern (e.g., 'i')",
    ),
    maxInvalid: z
      .preprocess(
        coerceNumber,
        z.number().int().min(0).max(10000).optional().default(20),
      )
      .describe(
        "Maximum number of invalid rows to return (default 20). Reduces payload size.",
      ),
  })
  .strict();

export const TextValidateValidationSchema = buildValidatedPreprocessSchema(
  preprocessValidateDirectParams,
  INVALID_NORMALIZE_VALIDATE_INPUT,
  TextValidateDirectPostPreprocessSchema,
);

export const TextValidateCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessValidateToolInput,
    INVALID_NORMALIZE_VALIDATE_INPUT,
    TextValidatePostPreprocessSchema,
  );

export type TextValidateInput = z.infer<typeof TextValidatePostPreprocessSchema>;
