/**
 * Dual-Schema Contract & Preprocessing for sqlite_window_ntile and sqlite_stats_windowNtile
 *
 * - `WindowNtileSchema`: top-level `.strict()` ZodObject without top-level
 *   `z.preprocess`, required fields, field-level `.default(...)`, or Code Mode
 *   coercions so MCP `tools/list` exposes all properties, descriptions, and
 *   `additionalProperties: false`.
 * - `WindowNtileValidationSchema`: Direct MCP handler validation schema
 *   rejecting containers/non-plain/`snake_case` inputs and resolving aliases literally.
 * - `WindowNtileCodeModeValidationSchema`: Code Mode handler validation schema
 *   resolving `snake_case` keys, tuple/Map/Set inputs, scalar coercions,
 *   argument swaps, and dotted `table.column` shorthands.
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
  CodeModeOptString,
  DirectLimitInt,
  DirectOptString,
  directTableAliasFields,
  directWhereFields,
} from "./topn-and-distinct.js";
import { DirectPositiveIntOptional } from "./window-cumulative-direct-preprocess.js";
import {
  DirectRowNumberOffsetInt,
  DirectRowNumberSelectColsSchema,
  DirectWindowDirectionSchema,
  DirectWindowIdentifierSchema,
  rejectBlankDirectSelectColAliases,
} from "./window-row-number-direct-preprocess.js";
import { coerceWindowClauseField } from "./window-row-number-codemode.js";
import {
  WINDOW_NTILE_DIRECT_ALIAS_MAP,
  preprocessWindowNtileDirectBase,
  preprocessWindowNtileDirectParams,
  rejectBlankDirectNtileAliases,
} from "./window-ntile-direct-preprocess.js";
import {
  WINDOW_NTILE_ALIAS_MAP,
  WINDOW_NTILE_SNAKE_ALIAS_MAP,
  preprocessWindowNtileInput,
  preprocessWindowNtilePreSplit,
  splitNtileDottedRef,
} from "./window-ntile-codemode.js";

export {
  WINDOW_NTILE_ALIAS_MAP,
  WINDOW_NTILE_DIRECT_ALIAS_MAP,
  WINDOW_NTILE_SNAKE_ALIAS_MAP,
  preprocessWindowNtileDirectBase,
  preprocessWindowNtileDirectParams,
  preprocessWindowNtileInput,
  preprocessWindowNtilePreSplit,
  rejectBlankDirectNtileAliases,
  splitNtileDottedRef,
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

const WindowNtileCodeModeSelectColsSchema = z.preprocess(
  shieldCodeModeSelectCols,
  z.array(z.string().trim().min(1)).min(1).optional(),
);

// [INVARIANT] Top-level `.strict()` ZodObject with no top-level z.preprocess,
// no field-level .default(...), and no Code Mode coercions for strict MCP registration.
export const WindowNtileSchema = z
  .object({
    ...directTableAliasFields,
    buckets: DirectPositiveIntOptional.describe(
      "Number of buckets (e.g., 4 for quartiles, 10 for deciles)",
    ),
    numBuckets: DirectPositiveIntOptional.describe("Alias for buckets"),
    tiles: DirectPositiveIntOptional.describe("Alias for buckets"),
    bucketCount: DirectPositiveIntOptional.describe("Alias for buckets"),
    ntiles: DirectPositiveIntOptional.describe("Alias for buckets"),
    quantiles: DirectPositiveIntOptional.describe("Alias for buckets"),
    groups: DirectPositiveIntOptional.describe("Alias for buckets"),
    n: DirectPositiveIntOptional.describe(
      "Alias for buckets (or limit when buckets is specified)",
    ),
    orderBy: DirectOptString.describe(
      "Column(s) to order by (determines bucket assignment)",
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
    valueColumn: DirectOptString.describe("Alias for orderBy"),
    targetColumn: DirectOptString.describe("Alias for orderBy"),
    direction: DirectOptString.describe(
      "Optional sort direction modifier (e.g., 'ASC', 'DESC', 'NULLS FIRST')",
    ),
    orderDirection: DirectOptString.describe("Alias for direction"),
    sortOrder: DirectOptString.describe("Alias for direction"),
    dir: DirectOptString.describe("Alias for direction"),
    partitionBy: DirectOptString.describe("Optional column(s) to partition by"),
    partition: DirectOptString.describe("Alias for partitionBy"),
    partitionColumn: DirectOptString.describe("Alias for partitionBy"),
    groupBy: DirectOptString.describe("Alias for partitionBy"),
    groupByColumn: DirectOptString.describe("Alias for partitionBy"),
    groupColumn: DirectOptString.describe("Alias for partitionBy"),
    selectColumns: DirectRowNumberSelectColsSchema.describe(
      "Columns to include in result (default: up to 10 non-long-content columns)",
    ),
    columns: DirectRowNumberSelectColsSchema.describe("Alias for selectColumns"),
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

export const WindowNtileDirectPostPreprocessSchema = WindowNtileSchema.extend({
  table: DirectWindowIdentifierSchema.describe("Table name"),
  buckets: z
    .preprocess(shieldSymbol, z.number().int().min(1).max(10000))
    .describe("Number of buckets (e.g., 4 for quartiles, 10 for deciles)"),
  orderBy: DirectWindowIdentifierSchema.describe(
    "Column(s) to order by (determines bucket assignment)",
  ),
  direction: DirectWindowDirectionSchema.describe(
    "Optional sort direction modifier (e.g., 'ASC', 'DESC', 'NULLS FIRST')",
  ),
  orderDirection: DirectWindowDirectionSchema.describe("Alias for direction"),
  sortOrder: DirectWindowDirectionSchema.describe("Alias for direction"),
  dir: DirectWindowDirectionSchema.describe("Alias for direction"),
  partitionBy: z
    .preprocess(
      shieldDirectNullOrSymbol,
      DirectWindowIdentifierSchema.optional(),
    )
    .describe("Optional column(s) to partition by"),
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
    rejectBlankDirectNtileAliases(data, ctx);
  });

/** Direct MCP handler validation schema for `sqlite_window_ntile` / `sqlite_stats_windowNtile`. */
export const WindowNtileValidationSchema = buildValidatedPreprocessSchema(
  preprocessWindowNtileDirectParams,
  INVALID_STATS_INPUT,
  WindowNtileDirectPostPreprocessSchema,
);

export const WindowNtileCodeModePostPreprocessSchema = WindowNtileSchema.extend({
  table: z
    .preprocess(shieldCodeModeString, z.string().trim().min(1))
    .describe("Table name"),
  buckets: z
    .preprocess(shieldCodeModeNumber, z.number().int().min(1).max(10000))
    .describe("Number of buckets (e.g., 4 for quartiles, 10 for deciles)"),
  orderBy: z
    .preprocess(shieldCodeModeWindowClause, z.string().trim().min(1))
    .describe("Column(s) to order by (determines bucket assignment)"),
  direction: DirectWindowDirectionSchema.describe(
    "Optional sort direction modifier (e.g., 'ASC', 'DESC', 'NULLS FIRST')",
  ),
  partitionBy: z
    .preprocess(shieldCodeModeWindowClause, z.string().trim().min(1).optional())
    .describe("Optional column(s) to partition by"),
  selectColumns: WindowNtileCodeModeSelectColsSchema.describe(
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
    .describe("Number of rows to skip for pagination"),
  conditions: z
    .preprocess(shieldCodeModeConditions, z.array(WhereConditionSchema).optional())
    .describe("Optional WHERE conditions"),
  whereClause: CodeModeOptString.describe("Deprecated: Use conditions instead"),
}).strict();

export const WindowNtilePostPreprocessSchema =
  WindowNtileCodeModePostPreprocessSchema;

/** Code Mode handler validation schema for `sqlite_window_ntile` / `sqlite_stats_windowNtile`. */
export const WindowNtileCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessWindowNtileInput,
    INVALID_STATS_INPUT,
    WindowNtileCodeModePostPreprocessSchema,
  );

export type WindowNtileInput = z.infer<typeof WindowNtileValidationSchema>;
