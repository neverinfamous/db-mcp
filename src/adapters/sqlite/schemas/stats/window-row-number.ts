/**
 * Window Row Number Schemas (`sqlite_window_row_number` / `sqlite_stats_windowRowNumber`).
 *
 * Dual-Schema Contract:
 * - `WindowRowNumberSchema`: top-level `.strict()` ZodObject without top-level
 *   `z.preprocess`, required fields, or field-level `.default(...)` so MCP
 *   `tools/list` exposes all 52 parameters with `additionalProperties: false`.
 * - `WindowRowNumberValidationSchema`: Direct MCP validation schema resolving
 *   camelCase aliases strictly without Code Mode coercions or containers.
 * - `WindowRowNumberCodeModeValidationSchema`: Code Mode validation schema
 *   supporting `Map`/`Set`/array containers, `snake_case`, CSV/JSON lists,
 *   quoted direction modifiers, and dotted `table.column` splitting.
 */

import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { WhereConditionSchema, normalizeConditions } from "../where.js";
import {
  INVALID_STATS_INPUT,
  coerceDirectStatsRegistrationConditions,
  statsDirectNullToUndefined,
} from "./basic-count-direct-preprocess.js";
import { unwrapSingleStatsValue } from "./basic-count-codemode-preprocess.js";
import {
  shieldArraySymbols,
  shieldNormalizedConditions,
  shieldSymbol,
} from "./percentile-corr-dirty-guards.js";
import { coerceStatsNumber } from "./percentile-corr-coercion.js";
import { coerceSelectColumns } from "./topn-distinct-coercion.js";
import {
  DirectLimitInt,
  DirectOptString,
  directTableAliasFields,
  directWhereFields,
} from "./topn-and-distinct.js";
import {
  DirectRowNumberOffsetInt,
  DirectRowNumberSelectColsSchema,
  DirectWindowDirectionSchema,
  DirectWindowIdentifierSchema,
  preprocessWindowRowNumberDirectBase,
  preprocessWindowRowNumberDirectParams,
  rejectBlankDirectSelectColAliases,
} from "./window-row-number-direct-preprocess.js";
import {
  WINDOW_ROW_NUMBER_ALIAS_MAP,
  WINDOW_ROW_NUMBER_SNAKE_ALIAS_MAP,
  coerceWindowClauseField,
  preprocessWindowRowNumberInput,
  preprocessWindowRowNumberPreSplit,
  splitRowNumberDottedRef,
  unwrapWindowRowNumberCodeModeContainer,
} from "./window-row-number-codemode.js";

export {
  WINDOW_ROW_NUMBER_ALIAS_MAP,
  WINDOW_ROW_NUMBER_SNAKE_ALIAS_MAP,
  coerceWindowClauseField,
  preprocessWindowRowNumberDirectBase,
  preprocessWindowRowNumberDirectParams,
  preprocessWindowRowNumberInput,
  preprocessWindowRowNumberInput as preprocessWindowRowNumberCodeModeInput,
  preprocessWindowRowNumberPreSplit,
  preprocessWindowRowNumberPreSplit as preprocessWindowRowNumberCodeModePreSplit,
  splitRowNumberDottedRef,
  unwrapWindowRowNumberCodeModeContainer,
};

const shieldDirectNullOrSymbol = (v: unknown): unknown =>
  shieldSymbol(statsDirectNullToUndefined(v));

const shieldDirectArraySymbols = (v: unknown): unknown =>
  shieldArraySymbols(statsDirectNullToUndefined(v));

const shieldCodeModeString = (v: unknown): unknown =>
  shieldSymbol(unwrapSingleStatsValue(v));

const shieldCodeModeWindowClause = (v: unknown): unknown =>
  shieldSymbol(coerceWindowClauseField(v));

const shieldCodeModeSelectCols = (v: unknown): unknown =>
  shieldArraySymbols(coerceSelectColumns(v));

const shieldCodeModeNumber = (v: unknown): unknown =>
  shieldSymbol(coerceStatsNumber(v));

const shieldCodeModeConditions = (v: unknown): unknown =>
  shieldNormalizedConditions(v, normalizeConditions);

const WindowSelectColsOptionalSchema = z.preprocess(
  shieldCodeModeSelectCols,
  z.array(z.string().trim().min(1)).min(1).optional(),
);

// [INVARIANT] Top-level `.strict()` ZodObject with no top-level z.preprocess,
// no field-level .default(...), and no Code Mode coercions for strict MCP registration.
export const WindowRowNumberSchema = z
  .object({
    ...directTableAliasFields,
    orderBy: DirectOptString.describe(
      "Column(s) to order by (determines sequential row_number)",
    ),
    order: DirectOptString.describe("Alias for orderBy"),
    sort: DirectOptString.describe("Alias for orderBy"),
    sortBy: DirectOptString.describe("Alias for orderBy"),
    orderColumn: DirectOptString.describe("Alias for orderBy"),
    sortColumn: DirectOptString.describe("Alias for orderBy"),
    column: DirectOptString.describe("Alias for orderBy"),
    col: DirectOptString.describe("Alias for orderBy"),
    columnName: DirectOptString.describe("Alias for orderBy"),
    field: DirectOptString.describe("Alias for orderBy"),
    direction: DirectOptString.describe(
      "Optional sort direction modifier (e.g., 'ASC', 'DESC', 'NULLS FIRST')",
    ),
    orderDirection: DirectOptString.describe("Alias for direction"),
    sortOrder: DirectOptString.describe("Alias for direction"),
    dir: DirectOptString.describe("Alias for direction"),
    partitionBy: DirectOptString.describe(
      "Optional column(s) to partition row numbering by",
    ),
    partition: DirectOptString.describe("Alias for partitionBy"),
    partitionColumn: DirectOptString.describe("Alias for partitionBy"),
    groupBy: DirectOptString.describe("Alias for partitionBy"),
    groupByColumn: DirectOptString.describe("Alias for partitionBy"),
    groupColumn: DirectOptString.describe("Alias for partitionBy"),
    selectColumns: DirectRowNumberSelectColsSchema.describe(
      "Columns to include in result (default: up to 10 non-long-content columns)",
    ),
    columns: DirectRowNumberSelectColsSchema.describe(
      "Alias for selectColumns",
    ),
    includeColumns: DirectRowNumberSelectColsSchema.describe(
      "Alias for selectColumns",
    ),
    select: DirectRowNumberSelectColsSchema.describe("Alias for selectColumns"),
    returnColumns: DirectRowNumberSelectColsSchema.describe(
      "Alias for selectColumns",
    ),
    cols: DirectRowNumberSelectColsSchema.describe("Alias for selectColumns"),
    fields: DirectRowNumberSelectColsSchema.describe("Alias for selectColumns"),
    columnNames: DirectRowNumberSelectColsSchema.describe(
      "Alias for selectColumns",
    ),
    selectColumn: DirectRowNumberSelectColsSchema.describe(
      "Alias for selectColumns",
    ),
    limit: DirectLimitInt.describe(
      "Maximum rows to return (1-1000, default: 20)",
    ),
    n: DirectLimitInt.describe("Alias for limit"),
    top: DirectLimitInt.describe("Alias for limit"),
    max: DirectLimitInt.describe("Alias for limit"),
    count: DirectLimitInt.describe("Alias for limit"),
    maxResults: DirectLimitInt.describe("Alias for limit"),
    maxRows: DirectLimitInt.describe("Alias for limit"),
    offset: DirectRowNumberOffsetInt.describe("Number of rows to skip"),
    pageOffset: DirectRowNumberOffsetInt.describe("Alias for offset"),
    skip: DirectRowNumberOffsetInt.describe("Alias for offset"),
    ...directWhereFields,
    conditions: z
      .preprocess(
        coerceDirectStatsRegistrationConditions,
        z.array(WhereConditionSchema).optional(),
      )
      .describe("Optional WHERE conditions"),
  })
  .strict();

export const WindowRowNumberDirectPostPreprocessSchema =
  WindowRowNumberSchema.extend({
    table: DirectWindowIdentifierSchema.describe("Table name"),
    orderBy: DirectWindowIdentifierSchema.describe(
      "Column(s) to order by (determines sequential row_number)",
    ),
    direction: DirectWindowDirectionSchema.describe(
      "Optional sort direction modifier (e.g., 'ASC', 'DESC', 'NULLS FIRST')",
    ),
    partitionBy: z
      .preprocess(
        shieldDirectNullOrSymbol,
        DirectWindowIdentifierSchema.optional(),
      )
      .describe("Optional column(s) to partition row numbering by"),
    selectColumns: z
      .preprocess(
        shieldDirectArraySymbols,
        z.array(DirectWindowIdentifierSchema).min(1).optional(),
      )
      .describe(
        "Columns to include in result (default: up to 10 non-long-content columns)",
      ),
    limit: z
      .preprocess(
        shieldDirectNullOrSymbol,
        z.number().int().min(1).max(1000).optional().default(20),
      )
      .describe("Maximum rows to return (1-1000, default: 20)"),
  })
    .strict()
    .superRefine((data, ctx) => {
      rejectBlankDirectSelectColAliases(data, ctx);
    });

/** Direct MCP handler validation schema for `sqlite_window_row_number` / `sqlite_stats_windowRowNumber`. */
export const WindowRowNumberValidationSchema = buildValidatedPreprocessSchema(
  preprocessWindowRowNumberDirectParams,
  INVALID_STATS_INPUT,
  WindowRowNumberDirectPostPreprocessSchema,
);

export const WindowRowNumberCodeModePostPreprocessSchema =
  WindowRowNumberSchema.extend({
    table: z
      .preprocess(shieldCodeModeString, z.string().trim().min(1))
      .describe("Table name"),
    orderBy: z
      .preprocess(shieldCodeModeWindowClause, z.string().trim().min(1))
      .describe("Column(s) to order by (determines sequential row_number)"),
    direction: DirectWindowDirectionSchema.describe(
      "Optional sort direction modifier (e.g., 'ASC', 'DESC', 'NULLS FIRST')",
    ),
    partitionBy: z
      .preprocess(shieldCodeModeWindowClause, z.string().trim().min(1).optional())
      .describe("Optional column(s) to partition row numbering by"),
    selectColumns: WindowSelectColsOptionalSchema.describe(
      "Columns to include in result (default: up to 10 non-long-content columns)",
    ),
    limit: z
      .preprocess(
        shieldCodeModeNumber,
        z.number().int().min(1).max(1000).optional().default(20),
      )
      .describe("Maximum rows to return (1-1000, default: 20)"),
    offset: z
      .preprocess(shieldCodeModeNumber, z.number().int().min(0).optional())
      .describe("Number of rows to skip"),
    conditions: z
      .preprocess(shieldCodeModeConditions, z.array(WhereConditionSchema).optional())
      .describe("Optional WHERE conditions"),
  }).strict();

export const WindowRowNumberPostPreprocessSchema =
  WindowRowNumberCodeModePostPreprocessSchema;

/** Code Mode handler validation schema for `sqlite_window_row_number` / `sqlite_stats_windowRowNumber`. */
export const WindowRowNumberCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessWindowRowNumberInput,
    INVALID_STATS_INPUT,
    WindowRowNumberCodeModePostPreprocessSchema,
  );

export type WindowRowNumberInput = z.infer<
  typeof WindowRowNumberValidationSchema
>;
