/**
 * Core Date and Time Math Schemas and Helpers
 */

import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { OptionalWhereConditionsSchema } from "../where.js";
import {
  DirectOptionalSchemaField,
  directConvenienceFilterFields,
  directConvenienceTableFields,
} from "./count-exists.js";
import { INVALID_CORE_CONVENIENCE_INPUT } from "./convenience-preprocess.js";
import {
  coerceDirectOptionalNumber,
  coerceDirectOptionalStringArray,
  directNullToUndefined,
} from "./direct-dirty-guards.js";
import {
  DATE_DIFF_ALIAS_MAP,
  preprocessDateDiffInput,
} from "./date-diff-preprocess.js";
import { preprocessDateDiffDirectInput } from "./date-diff-enable-versioning-direct-preprocess.js";
import { preprocessDateAddDirectInput } from "./truncate-date-add-direct-preprocess.js";
import {
  DATE_ADD_ALIAS_MAP,
  DATE_UNIT_ALIASES,
  coerceDateUnit,
  coerceSelectColumns,
  inferTableFromQualifiedColumns,
  preprocessDateAddInput,
  splitUnquotedDots,
} from "./datetime-preprocess.js";

export {
  DATE_ADD_ALIAS_MAP,
  DATE_DIFF_ALIAS_MAP,
  DATE_UNIT_ALIASES,
  coerceDateUnit,
  coerceSelectColumns,
  inferTableFromQualifiedColumns,
  preprocessDateAddDirectInput,
  preprocessDateAddInput,
  preprocessDateDiffDirectInput,
  preprocessDateDiffInput,
  splitUnquotedDots,
};

const optionalDateAddDirectColumn = z.preprocess(
  directNullToUndefined,
  z.string().optional(),
);

const optionalDateAddDirectNumber = z.preprocess(
  coerceDirectOptionalNumber,
  z.number().optional(),
);

const optionalDateAddDirectLimit = z.preprocess(
  coerceDirectOptionalNumber,
  z.number().int().min(1).max(1000).optional(),
);

const optionalDateAddDirectSelect = z.preprocess(
  coerceDirectOptionalStringArray,
  z.array(z.string()).optional(),
);

const sharedDateAddDirectLimitAndSelectFields = {
  limit: optionalDateAddDirectLimit.describe(
    "Maximum number of rows to return (default: 50)",
  ),
  maxResults: optionalDateAddDirectLimit.describe("Alias for limit"),
  max_results: optionalDateAddDirectLimit.describe("Alias for limit"),
  maxRows: optionalDateAddDirectLimit.describe("Alias for limit"),
  max_rows: optionalDateAddDirectLimit.describe("Alias for limit"),
  selectColumns: optionalDateAddDirectSelect.describe(
    "Specific columns to return in addition to the computed result. By default, only the computed result is returned.",
  ),
  select_columns: optionalDateAddDirectSelect.describe(
    "Alias for selectColumns",
  ),
  returnColumns: optionalDateAddDirectSelect.describe(
    "Alias for selectColumns",
  ),
  return_columns: optionalDateAddDirectSelect.describe(
    "Alias for selectColumns",
  ),
  select: optionalDateAddDirectSelect.describe("Alias for selectColumns"),
  cols: optionalDateAddDirectSelect.describe("Alias for selectColumns"),
  fields: optionalDateAddDirectSelect.describe("Alias for selectColumns"),
  columnNames: optionalDateAddDirectSelect.describe("Alias for selectColumns"),
  column_names: optionalDateAddDirectSelect.describe("Alias for selectColumns"),
};

const sharedDatePostTailFields = {
  conditions: OptionalWhereConditionsSchema.describe(
    "Optional WHERE conditions",
  ),
  whereClause: z
    .string()
    .optional()
    .describe("Deprecated: Use conditions instead"),
  limit: z
    .number()
    .int()
    .min(1)
    .max(1000)
    .optional()
    .default(50)
    .describe("Maximum number of rows to return (default: 50)"),
  selectColumns: z
    .array(
      z
        .string()
        .min(1, "Select column name cannot be empty")
        .refine((c) => c.trim().length > 0, {
          message: "Select column name cannot be empty",
        }),
    )
    .optional()
    .describe(
      "Specific columns to return in addition to the computed result. By default, only the computed result is returned.",
    ),
};

const dateAddDirectSpecificFields = {
  column: optionalDateAddDirectColumn.describe(
    "Column containing date/time values",
  ),
  columnName: optionalDateAddDirectColumn.describe("Alias for column"),
  column_name: optionalDateAddDirectColumn.describe("Alias for column"),
  col: optionalDateAddDirectColumn.describe("Alias for column"),
  field: optionalDateAddDirectColumn.describe("Alias for column"),
  amount: optionalDateAddDirectNumber.describe(
    "Amount of time to add (use negative to subtract)",
  ),
  unit: z
    .preprocess(
      directNullToUndefined,
      z
        .enum(["days", "months", "years", "hours", "minutes", "seconds"])
        .optional(),
    )
    .describe("Time unit"),
  columns: optionalDateAddDirectSelect.describe(
    "Alias for selectColumns or single column",
  ),
  ...sharedDateAddDirectLimitAndSelectFields,
};

const dateDiffDirectSpecificFields = {
  column1: optionalDateAddDirectColumn.describe("First date/time column"),
  column_1: optionalDateAddDirectColumn.describe("Alias for column1"),
  col1: optionalDateAddDirectColumn.describe("Alias for column1"),
  col_1: optionalDateAddDirectColumn.describe("Alias for column1"),
  columnName1: optionalDateAddDirectColumn.describe("Alias for column1"),
  column_name_1: optionalDateAddDirectColumn.describe("Alias for column1"),
  endColumn: optionalDateAddDirectColumn.describe("Alias for column1"),
  end_column: optionalDateAddDirectColumn.describe("Alias for column1"),
  column2: optionalDateAddDirectColumn.describe(
    "Second date/time column (column1 - column2)",
  ),
  column_2: optionalDateAddDirectColumn.describe("Alias for column2"),
  col2: optionalDateAddDirectColumn.describe("Alias for column2"),
  col_2: optionalDateAddDirectColumn.describe("Alias for column2"),
  columnName2: optionalDateAddDirectColumn.describe("Alias for column2"),
  column_name_2: optionalDateAddDirectColumn.describe("Alias for column2"),
  startColumn: optionalDateAddDirectColumn.describe("Alias for column2"),
  start_column: optionalDateAddDirectColumn.describe("Alias for column2"),
  unit: z
    .preprocess(
      directNullToUndefined,
      z.enum(["days", "hours", "minutes", "seconds"]).optional(),
    )
    .describe("Unit for the difference result"),
  columns: optionalDateAddDirectSelect.describe(
    "Alias for selectColumns or [column1, column2] pair",
  ),
  ...sharedDateAddDirectLimitAndSelectFields,
};

// [INVARIANT] Dual-schema MCP registration: keep top-level .strict() ZodObjects
// without top-level z.preprocess or field-level .default(...) so tools/list
// preserves full JSON Schema metadata and additionalProperties: false.

/** MCP registration schema for `sqlite_date_add`. */
export const DateAddSchema = z
  .object({
    ...directConvenienceTableFields,
    ...dateAddDirectSpecificFields,
    ...directConvenienceFilterFields,
  })
  .strict();

/** Strict Direct MCP post-preprocessing schema for `sqlite_date_add`. */
export const DateAddDirectPostPreprocessSchema = z
  .object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Table name"),
    schema: DirectOptionalSchemaField.describe(
      "Optional database schema (e.g., 'main', 'temp', or attached database alias)",
    ),
    column: z
      .string()
      .min(1, "Column name is required")
      .refine((c) => c.trim().length > 0, {
        message: "Column name cannot be empty",
      })
      .describe("Column containing date/time values"),
    amount: z
      .number()
      .refine((n) => Number.isFinite(n), {
        message: "Amount must be a finite number",
      })
      .describe("Amount of time to add (use negative to subtract)"),
    unit: z
      .enum(["days", "months", "years", "hours", "minutes", "seconds"])
      .describe("Time unit"),
    ...sharedDatePostTailFields,
  })
  .strict();

/** Direct MCP handler-side validation schema for `sqlite_date_add`. */
export const DateAddValidationSchema = buildValidatedPreprocessSchema(
  preprocessDateAddDirectInput,
  INVALID_CORE_CONVENIENCE_INPUT,
  DateAddDirectPostPreprocessSchema,
  "Invalid parameters: expected a clean plain object with valid date_add parameters",
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_date_add`. */
export const DateAddPostPreprocessSchema = z
  .object({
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
      .describe("Column containing date/time values"),
    amount: z
      .number()
      .refine((n) => Number.isFinite(n), {
        message: "Amount must be a finite number",
      })
      .describe("Amount of time to add (use negative to subtract)"),
    unit: z
      .enum(["days", "months", "years", "hours", "minutes", "seconds"])
      .describe("Time unit"),
    ...sharedDatePostTailFields,
  })
  .strict();

/** Code Mode handler-side validation schema for `sqlite_date_add` with alias/container preprocessing. */
export const DateAddCodeModeValidationSchema = buildValidatedPreprocessSchema(
  preprocessDateAddInput,
  INVALID_CORE_CONVENIENCE_INPUT,
  DateAddPostPreprocessSchema,
  "Invalid parameters: expected a clean plain object with valid date_add parameters",
);

/** Validated `sqlite_date_add` input shape. */
export type DateAddInput = z.infer<typeof DateAddPostPreprocessSchema>;

/** MCP registration schema for `sqlite_date_diff`. */
export const DateDiffSchema = z
  .object({
    ...directConvenienceTableFields,
    ...dateDiffDirectSpecificFields,
    ...directConvenienceFilterFields,
  })
  .strict();

/** Strict Direct MCP post-preprocessing schema for `sqlite_date_diff`. */
export const DateDiffDirectPostPreprocessSchema = z
  .object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Table name"),
    schema: DirectOptionalSchemaField.describe(
      "Optional database schema (e.g., 'main', 'temp', or attached database alias)",
    ),
    column1: z
      .string()
      .min(1, "First date/time column is required")
      .refine((c) => c.trim().length > 0, {
        message: "Column name cannot be empty",
      })
      .describe("First date/time column"),
    column2: z
      .string()
      .min(1, "Second date/time column is required")
      .refine((c) => c.trim().length > 0, {
        message: "Column name cannot be empty",
      })
      .describe("Second date/time column (column1 - column2)"),
    unit: z
      .enum(["days", "hours", "minutes", "seconds"])
      .describe("Unit for the difference result"),
    ...sharedDatePostTailFields,
  })
  .strict();

/** Direct MCP handler-side validation schema for `sqlite_date_diff`. */
export const DateDiffValidationSchema = buildValidatedPreprocessSchema(
  preprocessDateDiffDirectInput,
  INVALID_CORE_CONVENIENCE_INPUT,
  DateDiffDirectPostPreprocessSchema,
  "Invalid parameters: expected a clean plain object with valid date_diff parameters",
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_date_diff`. */
export const DateDiffPostPreprocessSchema = z
  .object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Table name"),
    column1: z
      .string()
      .min(1, "First date/time column is required")
      .refine((c) => c.trim().length > 0, {
        message: "Column name cannot be empty",
      })
      .describe("First date/time column"),
    column2: z
      .string()
      .min(1, "Second date/time column is required")
      .refine((c) => c.trim().length > 0, {
        message: "Column name cannot be empty",
      })
      .describe("Second date/time column (column1 - column2)"),
    unit: z
      .enum(["days", "hours", "minutes", "seconds"])
      .describe("Unit for the difference result"),
    ...sharedDatePostTailFields,
  })
  .strict();

/** Code Mode handler-side validation schema for `sqlite_date_diff` with alias/container preprocessing. */
export const DateDiffCodeModeValidationSchema = buildValidatedPreprocessSchema(
  preprocessDateDiffInput,
  INVALID_CORE_CONVENIENCE_INPUT,
  DateDiffPostPreprocessSchema,
  "Invalid parameters: expected a clean plain object with valid date_diff parameters",
);

/** Validated `sqlite_date_diff` input shape. */
export type DateDiffInput = z.infer<typeof DateDiffPostPreprocessSchema>;
