/**
 * Dual-Schema Contract & Preprocessing for sqlite_window_moving_avg and sqlite_stats_windowMovingAvg
 *
 * - `WindowMovingAvgSchema`: top-level `.strict()` ZodObject without top-level
 *   `z.preprocess`, required fields, field-level `.default(...)`, or Code Mode
 *   coercions so MCP `tools/list` exposes all 74 properties, descriptions,
 *   and `additionalProperties: false`.
 * - `WindowMovingAvgValidationSchema`: Direct MCP validation schema resolving
 *   documented camelCase aliases literally without Code Mode coercions or containers.
 * - `WindowMovingAvgCodeModeValidationSchema`: Code Mode validation schema resolving
 *   snake_case aliases, tuple/Map/Set inputs, dotted shorthands, and CSV/JSON lists.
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
import { coerceStatsNumber } from "./percentile-corr-coercion.js";
import { coerceSelectColumns } from "./topn-distinct-coercion.js";
import {
  CodeModeOptString,
  directTableAliasFields,
  directWhereFields,
} from "./topn-and-distinct.js";
import {
  DirectWindowDirectionSchema,
  DirectWindowIdentifierSchema,
  rejectBlankDirectSelectColAliases,
} from "./window-row-number-direct-preprocess.js";
import { coerceWindowClauseField } from "./window-row-number-codemode.js";
import {
  DirectNonNegativeIntOptional,
  DirectPositiveIntOptional,
  WINDOW_MOVING_AVG_DIRECT_ALIAS_MAP,
  preprocessWindowMovingAvgDirectBase,
  preprocessWindowMovingAvgDirectParams,
} from "./window-cumulative-direct-preprocess.js";
import {
  WINDOW_MOVING_AVG_ALIAS_MAP,
  WINDOW_MOVING_AVG_SNAKE_ALIAS_MAP,
  preprocessWindowMovingAvgInput,
  preprocessWindowMovingAvgPreSplit,
} from "./window-cumulative-codemode.js";
import {
  createDirectCumulativeColumnAliasFields,
  directCumulativeSharedFields,
} from "./window-running-total.js";

export {
  WINDOW_MOVING_AVG_ALIAS_MAP,
  WINDOW_MOVING_AVG_DIRECT_ALIAS_MAP,
  WINDOW_MOVING_AVG_SNAKE_ALIAS_MAP,
  preprocessWindowMovingAvgDirectBase,
  preprocessWindowMovingAvgDirectParams,
  preprocessWindowMovingAvgInput,
  preprocessWindowMovingAvgPreSplit,
};

const MovingAvgCodeModeSelectColsSchema = z.preprocess(
  coerceSelectColumns,
  z.array(z.string().trim().min(1)).min(1).optional(),
);

// [INVARIANT] Top-level `.strict()` ZodObject with no top-level z.preprocess,
// no field-level .default(...), and no Code Mode coercions for strict MCP registration.
export const WindowMovingAvgSchema = z
  .object({
    ...directTableAliasFields,
    ...createDirectCumulativeColumnAliasFields(
      "Numeric column to calculate moving average",
    ),
    orderBy: directCumulativeSharedFields.orderBy,
    order: directCumulativeSharedFields.order,
    sort: directCumulativeSharedFields.sort,
    sortBy: directCumulativeSharedFields.sortBy,
    orderColumn: directCumulativeSharedFields.orderColumn,
    sortColumn: directCumulativeSharedFields.sortColumn,
    direction: directCumulativeSharedFields.direction,
    orderDirection: directCumulativeSharedFields.orderDirection,
    sortOrder: directCumulativeSharedFields.sortOrder,
    dir: directCumulativeSharedFields.dir,
    windowSize: DirectPositiveIntOptional.describe(
      "Number of rows for moving average window including current row (default: 7)",
    ),
    window: DirectPositiveIntOptional.describe("Alias for windowSize"),
    size: DirectPositiveIntOptional.describe("Alias for windowSize"),
    period: DirectPositiveIntOptional.describe("Alias for windowSize"),
    periods: DirectPositiveIntOptional.describe("Alias for windowSize"),
    span: DirectPositiveIntOptional.describe("Alias for windowSize"),
    k: DirectPositiveIntOptional.describe("Alias for windowSize"),
    length: DirectPositiveIntOptional.describe("Alias for windowSize"),
    preceding: DirectNonNegativeIntOptional.describe(
      "Number of preceding rows in the moving window",
    ),
    precedingRows: DirectNonNegativeIntOptional.describe("Alias for preceding"),
    before: DirectNonNegativeIntOptional.describe("Alias for preceding"),
    lookback: DirectNonNegativeIntOptional.describe("Alias for preceding"),
    following: DirectNonNegativeIntOptional.describe(
      "Number of following rows in the moving window",
    ),
    followingRows: DirectNonNegativeIntOptional.describe("Alias for following"),
    after: DirectNonNegativeIntOptional.describe("Alias for following"),
    lookahead: DirectNonNegativeIntOptional.describe("Alias for following"),
    partitionBy: directCumulativeSharedFields.partitionBy,
    partition: directCumulativeSharedFields.partition,
    partitionColumn: directCumulativeSharedFields.partitionColumn,
    groupBy: directCumulativeSharedFields.groupBy,
    groupByColumn: directCumulativeSharedFields.groupByColumn,
    groupColumn: directCumulativeSharedFields.groupColumn,
    selectColumns: directCumulativeSharedFields.selectColumns,
    columns: directCumulativeSharedFields.columns,
    includeColumns: directCumulativeSharedFields.includeColumns,
    select: directCumulativeSharedFields.select,
    returnColumns: directCumulativeSharedFields.returnColumns,
    cols: directCumulativeSharedFields.cols,
    fields: directCumulativeSharedFields.fields,
    columnNames: directCumulativeSharedFields.columnNames,
    selectColumn: directCumulativeSharedFields.selectColumn,
    limit: directCumulativeSharedFields.limit,
    n: directCumulativeSharedFields.n,
    top: directCumulativeSharedFields.top,
    max: directCumulativeSharedFields.max,
    count: directCumulativeSharedFields.count,
    maxResults: directCumulativeSharedFields.maxResults,
    maxRows: directCumulativeSharedFields.maxRows,
    offset: directCumulativeSharedFields.offset,
    pageOffset: directCumulativeSharedFields.pageOffset,
    skip: directCumulativeSharedFields.skip,
    ...directWhereFields,
    conditions: z
      .preprocess(
        coerceDirectStatsRegistrationConditions,
        z.array(WhereConditionSchema).optional(),
      )
      .describe("Optional WHERE conditions"),
  })
  .strict();

export const WindowMovingAvgDirectPostPreprocessSchema =
  WindowMovingAvgSchema.extend({
    table: DirectWindowIdentifierSchema.describe("Table name"),
    column: DirectWindowIdentifierSchema.describe(
      "Numeric column to calculate moving average",
    ),
    orderBy: DirectWindowIdentifierSchema.describe(
      "Column(s) to order by (usually date/time)",
    ),
    direction: DirectWindowDirectionSchema.describe(
      "Optional sort direction modifier (e.g., 'ASC', 'DESC', 'NULLS FIRST')",
    ),
    orderDirection: DirectWindowDirectionSchema.describe("Alias for direction"),
    sortOrder: DirectWindowDirectionSchema.describe("Alias for direction"),
    dir: DirectWindowDirectionSchema.describe("Alias for direction"),
    windowSize: z
      .preprocess(
        statsDirectNullToUndefined,
        z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional().default(7),
      )
      .describe(
        "Number of rows for moving average window including current row (default: 7)",
      ),
    preceding: z
      .preprocess(
        statsDirectNullToUndefined,
        z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
      )
      .describe(
        "Number of preceding rows in the moving window",
      ),
    following: z
      .preprocess(
        statsDirectNullToUndefined,
        z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
      )
      .describe(
        "Number of following rows in the moving window",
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

/** Direct MCP handler validation schema for `sqlite_window_moving_avg` / `sqlite_stats_windowMovingAvg`. */
export const WindowMovingAvgValidationSchema = buildValidatedPreprocessSchema(
  preprocessWindowMovingAvgDirectParams,
  INVALID_STATS_INPUT,
  WindowMovingAvgDirectPostPreprocessSchema,
);

export const WindowMovingAvgCodeModePostPreprocessSchema =
  WindowMovingAvgSchema.extend({
    table: z
      .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
      .describe("Table name"),
    column: z
      .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
      .describe("Numeric column to calculate moving average"),
    orderBy: z
      .preprocess(coerceWindowClauseField, z.string().trim().min(1))
      .describe("Column(s) to order by (usually date/time)"),
    direction: DirectWindowDirectionSchema.describe(
      "Optional sort direction modifier (e.g., 'ASC', 'DESC', 'NULLS FIRST')",
    ),
    windowSize: z
      .preprocess(
        coerceStatsNumber,
        z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional().default(7),
      )
      .describe(
        "Number of rows for moving average window including current row (default: 7)",
      ),
    preceding: z
      .preprocess(coerceStatsNumber, z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional())
      .describe("Number of preceding rows in the moving window"),
    following: z
      .preprocess(coerceStatsNumber, z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional())
      .describe("Number of following rows in the moving window"),
    partitionBy: z
      .preprocess(coerceWindowClauseField, z.string().trim().min(1).optional())
      .describe("Optional column(s) to partition by"),
    selectColumns: MovingAvgCodeModeSelectColsSchema.describe(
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

export const WindowMovingAvgPostPreprocessSchema =
  WindowMovingAvgCodeModePostPreprocessSchema;

/** Code Mode handler validation schema for `sqlite_window_moving_avg` / `sqlite_stats_windowMovingAvg`. */
export const WindowMovingAvgCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessWindowMovingAvgInput,
    INVALID_STATS_INPUT,
    WindowMovingAvgCodeModePostPreprocessSchema,
  );

export type WindowMovingAvgInput = z.infer<
  typeof WindowMovingAvgValidationSchema
>;
