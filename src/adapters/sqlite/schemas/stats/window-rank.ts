/**
 * Dual-Schema Contract & Preprocessing for sqlite_window_rank and sqlite_stats_windowRank
 *
 * - `WindowRankSchema`: top-level `.strict()` ZodObject without top-level
 *   `z.preprocess`, required fields, field-level `.default(...)`, or Code Mode
 *   coercions so MCP `tools/list` exposes all 63 properties, descriptions,
 *   and `additionalProperties: false`.
 * - `WindowRankValidationSchema`: Direct MCP validation schema resolving
 *   documented camelCase aliases literally without Code Mode coercions or containers.
 * - `WindowRankCodeModeValidationSchema`: Code Mode validation schema resolving
 *   snake_case aliases, tuple/Map/Set inputs, dotted shorthands, and synonyms.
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
  CodeModeOptString,
  DirectLimitInt,
  DirectOptString,
  directTableAliasFields,
  directWhereFields,
} from "./topn-and-distinct.js";
import { coerceStatsNumber } from "./percentile-corr-coercion.js";
import { coerceSelectColumns } from "./topn-distinct-coercion.js";
import {
  DirectRowNumberOffsetInt,
  DirectRowNumberSelectColsSchema,
  DirectWindowDirectionSchema,
  DirectWindowIdentifierSchema,
  rejectBlankDirectSelectColAliases,
} from "./window-row-number-direct-preprocess.js";
import { coerceWindowClauseField } from "./window-row-number-codemode.js";
import {
  DirectRankTypeOptionalSchema,
  preprocessWindowRankDirectBase,
  preprocessWindowRankDirectParams,
} from "./window-rank-direct-preprocess.js";
import {
  WINDOW_RANK_ALIAS_MAP,
  WINDOW_RANK_SNAKE_ALIAS_MAP,
  WINDOW_RANK_TYPE_MAP,
  coerceWindowRankType,
  preprocessWindowRankInput,
  preprocessWindowRankPreSplit,
  unwrapWindowRankCodeModeContainer,
} from "./window-rank-codemode.js";

export {
  WINDOW_RANK_ALIAS_MAP,
  WINDOW_RANK_SNAKE_ALIAS_MAP,
  WINDOW_RANK_TYPE_MAP,
  coerceWindowRankType,
  preprocessWindowRankDirectBase,
  preprocessWindowRankDirectParams,
  preprocessWindowRankInput,
  preprocessWindowRankPreSplit,
  unwrapWindowRankCodeModeContainer,
};

const WindowRankCodeModeSelectColsSchema = z.preprocess(
  coerceSelectColumns,
  z.array(z.string().trim().min(1)).min(1).optional(),
);

// [INVARIANT] Top-level `.strict()` ZodObject with no top-level z.preprocess,
// no field-level .default(...), and no Code Mode coercions for strict MCP registration.
export const WindowRankSchema = z
  .object({
    ...directTableAliasFields,
    orderBy: DirectOptString.describe("Column(s) to order by (determines rank)"),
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
    rankColumn: DirectOptString.describe("Alias for orderBy"),
    direction: DirectOptString.describe(
      "Optional sort direction modifier (e.g., 'ASC', 'DESC', 'NULLS FIRST')",
    ),
    orderDirection: DirectOptString.describe("Alias for direction"),
    sortOrder: DirectOptString.describe("Alias for direction"),
    dir: DirectOptString.describe("Alias for direction"),
    rankType: DirectRankTypeOptionalSchema.describe(
      "Rank function type: 'rank' (default), 'dense_rank', 'percent_rank', or 'cume_dist'",
    ),
    type: DirectRankTypeOptionalSchema.describe("Alias for rankType"),
    method: DirectRankTypeOptionalSchema.describe("Alias for rankType"),
    function: DirectRankTypeOptionalSchema.describe("Alias for rankType"),
    rankFunction: DirectRankTypeOptionalSchema.describe("Alias for rankType"),
    func: DirectRankTypeOptionalSchema.describe("Alias for rankType"),
    mode: DirectRankTypeOptionalSchema.describe("Alias for rankType"),
    rank: DirectRankTypeOptionalSchema.describe("Alias for rankType"),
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

export const WindowRankDirectPostPreprocessSchema = WindowRankSchema.extend({
  table: DirectWindowIdentifierSchema.describe("Table name"),
  orderBy: DirectWindowIdentifierSchema.describe(
    "Column(s) to order by (determines rank)",
  ),
  direction: DirectWindowDirectionSchema.describe(
    "Optional sort direction modifier (e.g., 'ASC', 'DESC', 'NULLS FIRST')",
  ),
  rankType: z
    .preprocess(
      statsDirectNullToUndefined,
      z
        .enum(["rank", "dense_rank", "percent_rank", "cume_dist"])
        .optional()
        .default("rank"),
    )
    .describe(
      "Rank function type: 'rank' (default), 'dense_rank', 'percent_rank', or 'cume_dist'",
    ),
  partitionBy: z
    .preprocess(
      statsDirectNullToUndefined,
      DirectWindowIdentifierSchema.optional(),
    )
    .describe("Optional column(s) to partition by"),
  selectColumns: z
    .preprocess(
      statsDirectNullToUndefined,
      z.array(DirectWindowIdentifierSchema).min(1).optional(),
    )
    .describe(
      "Columns to include in result (default: up to 10 non-long-content columns)",
    ),
  limit: z
    .preprocess(
      statsDirectNullToUndefined,
      z.number().int().min(1).max(1000).optional().default(20),
    )
    .describe("Maximum rows to return (1-1000, default: 20)"),
})
  .strict()
  .superRefine((data, ctx) => {
    rejectBlankDirectSelectColAliases(data, ctx);
  });

/** Direct MCP handler validation schema for `sqlite_window_rank` / `sqlite_stats_windowRank`. */
export const WindowRankValidationSchema = buildValidatedPreprocessSchema(
  preprocessWindowRankDirectParams,
  INVALID_STATS_INPUT,
  WindowRankDirectPostPreprocessSchema,
);

export const WindowRankCodeModePostPreprocessSchema = WindowRankSchema.extend({
  table: z
    .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
    .describe("Table name"),
  orderBy: z
    .preprocess(coerceWindowClauseField, z.string().trim().min(1))
    .describe("Column(s) to order by (determines rank)"),
  direction: DirectWindowDirectionSchema.describe(
    "Optional sort direction modifier (e.g., 'ASC', 'DESC', 'NULLS FIRST')",
  ),
  rankType: z
    .preprocess(
      coerceWindowRankType,
      z
        .enum(["rank", "dense_rank", "percent_rank", "cume_dist"])
        .optional()
        .default("rank"),
    )
    .describe(
      "Rank function type: 'rank' (default), 'dense_rank', 'percent_rank', or 'cume_dist'",
    ),
  partitionBy: z
    .preprocess(coerceWindowClauseField, z.string().trim().min(1).optional())
    .describe("Optional column(s) to partition by"),
  selectColumns: WindowRankCodeModeSelectColsSchema.describe(
    "Columns to include in result (default: up to 10 non-long-content columns)",
  ),
  limit: z
    .preprocess(
      coerceStatsNumber,
      z.number().int().min(1).max(1000).optional().default(20),
    )
    .describe("Maximum rows to return (1-1000, default: 20)"),
  offset: z
    .preprocess(coerceStatsNumber, z.number().int().min(0).optional())
    .describe("Number of rows to skip"),
  conditions: z
    .preprocess(normalizeConditions, z.array(WhereConditionSchema).optional())
    .describe("Optional WHERE conditions"),
  whereClause: CodeModeOptString.describe("Deprecated: Use conditions instead"),
}).strict();

export const WindowRankPostPreprocessSchema =
  WindowRankCodeModePostPreprocessSchema;

/** Code Mode handler validation schema for `sqlite_window_rank` / `sqlite_stats_windowRank`. */
export const WindowRankCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessWindowRankInput,
    INVALID_STATS_INPUT,
    WindowRankCodeModePostPreprocessSchema,
  );

export type WindowRankInput = z.infer<typeof WindowRankValidationSchema>;
