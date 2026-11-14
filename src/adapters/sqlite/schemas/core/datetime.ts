/**
 * Core Date and Time Math Schemas and Helpers
 */

import { z } from "zod";
import { OptionalWhereConditionsSchema } from "../where.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { coerceNumber } from "./queries.js";
import {
  convenienceFilterFields,
  convenienceTableFields,
  preprocessFilterParams,
} from "./convenience.js";
import { coerceOptionalRegistrationString } from "./convenience-preprocess.js";
import {
  DATE_ADD_ALIAS_MAP,
  DATE_UNIT_ALIASES,
  coerceDateUnit,
  coerceOptionalRegistrationDateUnit,
  coerceOptionalRegistrationNumber,
  coerceOptionalRegistrationSelectColumns,
  coerceSelectColumns,
  inferTableFromQualifiedColumns,
  preprocessDateAddInput,
  splitUnquotedDots,
} from "./datetime-preprocess.js";

export {
  DATE_ADD_ALIAS_MAP,
  DATE_UNIT_ALIASES,
  coerceDateUnit,
  coerceSelectColumns,
  inferTableFromQualifiedColumns,
  preprocessDateAddInput,
  splitUnquotedDots,
};

const optionalDateAddColumn = z.preprocess(
  coerceOptionalRegistrationString,
  z.string().optional(),
);

const optionalDateAddLimit = z.preprocess(
  coerceOptionalRegistrationNumber,
  z.number().int().min(1).max(1000).optional(),
);

const optionalDateAddSelect = z.preprocess(
  coerceOptionalRegistrationSelectColumns,
  z.array(z.string()).optional(),
);

const dateAddSpecificFields = {
  column: optionalDateAddColumn.describe("Column containing date/time values"),
  columnName: optionalDateAddColumn.describe("Alias for column"),
  column_name: optionalDateAddColumn.describe("Alias for column"),
  col: optionalDateAddColumn.describe("Alias for column"),
  field: optionalDateAddColumn.describe("Alias for column"),
  amount: z
    .preprocess(coerceOptionalRegistrationNumber, z.number().optional())
    .describe("Amount of time to add (use negative to subtract)"),
  unit: z
    .preprocess(
      coerceOptionalRegistrationDateUnit,
      z
        .enum(["days", "months", "years", "hours", "minutes", "seconds"])
        .optional(),
    )
    .describe("Time unit"),
  limit: optionalDateAddLimit.describe(
    "Maximum number of rows to return (default: 50)",
  ),
  maxResults: optionalDateAddLimit.describe("Alias for limit"),
  max_results: optionalDateAddLimit.describe("Alias for limit"),
  maxRows: optionalDateAddLimit.describe("Alias for limit"),
  max_rows: optionalDateAddLimit.describe("Alias for limit"),
  selectColumns: optionalDateAddSelect.describe(
    "Specific columns to return in addition to the computed result. By default, only the computed result is returned.",
  ),
  select_columns: optionalDateAddSelect.describe("Alias for selectColumns"),
  columns: optionalDateAddSelect.describe(
    "Alias for selectColumns or single column",
  ),
  returnColumns: optionalDateAddSelect.describe("Alias for selectColumns"),
  return_columns: optionalDateAddSelect.describe("Alias for selectColumns"),
  select: optionalDateAddSelect.describe("Alias for selectColumns"),
  cols: optionalDateAddSelect.describe("Alias for selectColumns"),
  fields: optionalDateAddSelect.describe("Alias for selectColumns"),
  columnNames: optionalDateAddSelect.describe("Alias for selectColumns"),
  column_names: optionalDateAddSelect.describe("Alias for selectColumns"),
};

// [INVARIANT] Dual-schema MCP registration: keep top-level .strict() ZodObjects
// without top-level z.preprocess or field-level .default(...) so tools/list
// preserves full JSON Schema metadata and additionalProperties: false.

/** MCP registration schema for `sqlite_date_add`. */
export const DateAddSchema = z
  .object({
    ...convenienceTableFields,
    ...dateAddSpecificFields,
    ...convenienceFilterFields,
  })
  .strict();

/** Canonical post-preprocessing schema for `sqlite_date_add`. */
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
  })
  .strict();

/** Handler-side validation schema for `sqlite_date_add` with alias/container preprocessing. */
export const DateAddValidationSchema = z.preprocess(
  preprocessDateAddInput,
  DateAddPostPreprocessSchema,
);

/** Validated `sqlite_date_add` input shape. */
export type DateAddInput = z.infer<typeof DateAddPostPreprocessSchema>;

export const DateDiffSchema = z.preprocess(
  (val) => {
    const resolved = preprocessFilterParams(val, {
      col1: "column1",
      col2: "column2",
      columnName1: "column1",
      columnName2: "column2",
      startColumn: "column2",
      endColumn: "column1",
      maxResults: "limit",
      max_results: "limit",
      maxRows: "limit",
      max_rows: "limit",
    });
    if (!isRecord(resolved)) return resolved;
    const copy = { ...resolved };
    if (copy["columns"] !== undefined) {
      copy["columns"] = coerceSelectColumns(copy["columns"]);
    }
    let consumedColumnsAsOperands = false;
    if (
      copy["column1"] === undefined &&
      copy["column2"] === undefined &&
      Array.isArray(copy["columns"]) &&
      copy["columns"].length === 2
    ) {
      copy["column1"] = copy["columns"][0];
      copy["column2"] = copy["columns"][1];
      consumedColumnsAsOperands = true;
    }
    inferTableFromQualifiedColumns(copy, ["column1", "column2"]);
    if (copy["selectColumns"] === undefined) {
      if (!consumedColumnsAsOperands && copy["columns"] !== undefined) {
        copy["selectColumns"] = copy["columns"];
      } else if (copy["returnColumns"] !== undefined) {
        copy["selectColumns"] = copy["returnColumns"];
      } else if (copy["select"] !== undefined) {
        copy["selectColumns"] = copy["select"];
      } else if (copy["cols"] !== undefined) {
        copy["selectColumns"] = copy["cols"];
      } else if (copy["fields"] !== undefined) {
        copy["selectColumns"] = copy["fields"];
      } else if (copy["columnNames"] !== undefined) {
        copy["selectColumns"] = copy["columnNames"];
      }
    }
    return copy;
  },
  z.object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Table name"),
    tableName: z.string().optional().describe("Alias for table"),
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
      .preprocess(
        coerceDateUnit,
        z.enum(["days", "hours", "minutes", "seconds"]),
      )
      .describe("Unit for the difference result"),
    conditions: OptionalWhereConditionsSchema.describe("Optional WHERE conditions"),
    whereClause: z
      .string()
      .optional()
      .describe("Deprecated: Use conditions instead"),
    limit: z
      .preprocess(
        coerceNumber,
        z.number().int().min(1).max(1000).optional().default(50),
      )
      .describe("Maximum number of rows to return (default: 50)"),
    selectColumns: z
      .preprocess(
        coerceSelectColumns,
        z
          .array(
            z
              .string()
              .min(1, "Select column name cannot be empty")
              .refine((c) => c.trim().length > 0, {
                message: "Select column name cannot be empty",
              }),
          )
          .optional(),
      )
      .describe(
        "Specific columns to return in addition to the computed result. By default, only the computed result is returned.",
      ),
  }),
);
