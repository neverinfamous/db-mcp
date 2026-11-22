/**
 * Dual-Schema Contract & Preprocessing for sqlite_window_running_total and sqlite_stats_windowRunningTotal
 *
 * - `WindowRunningTotalSchema`: top-level `.strict()` ZodObject without top-level
 *   `z.preprocess`, required fields, field-level `.default(...)`, or Code Mode
 *   coercions so MCP `tools/list` exposes all 58 properties, descriptions,
 *   and `additionalProperties: false`.
 * - `WindowRunningTotalValidationSchema`: Direct MCP validation schema resolving
 *   documented camelCase aliases literally without Code Mode coercions or containers.
 * - `WindowRunningTotalCodeModeValidationSchema`: Code Mode validation schema resolving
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
  rejectBlankDirectSelectColAliases,
} from "./window-row-number-direct-preprocess.js";
import { coerceWindowClauseField } from "./window-row-number-codemode.js";
import {
  WINDOW_RUNNING_TOTAL_DIRECT_ALIAS_MAP,
  preprocessWindowRunningTotalDirectBase,
  preprocessWindowRunningTotalDirectParams,
} from "./window-cumulative-direct-preprocess.js";
import {
  WINDOW_RUNNING_TOTAL_ALIAS_MAP,
  WINDOW_RUNNING_TOTAL_SNAKE_ALIAS_MAP,
  preprocessCumulativeWindowInput,
  preprocessCumulativeWindowPreSplit,
  preprocessWindowRunningTotalInput,
  preprocessWindowRunningTotalPreSplit,
  unwrapCumulativeCodeModeContainer,
  wasCumulativeSelectColumnsSingleString,
} from "./window-cumulative-codemode.js";

export {
  WINDOW_RUNNING_TOTAL_ALIAS_MAP,
  WINDOW_RUNNING_TOTAL_DIRECT_ALIAS_MAP,
  WINDOW_RUNNING_TOTAL_SNAKE_ALIAS_MAP,
  preprocessCumulativeWindowInput,
  preprocessCumulativeWindowPreSplit,
  preprocessWindowRunningTotalDirectBase,
  preprocessWindowRunningTotalDirectParams,
  preprocessWindowRunningTotalInput,
  preprocessWindowRunningTotalPreSplit,
  unwrapCumulativeCodeModeContainer,
  wasCumulativeSelectColumnsSingleString,
};

export interface DirectCumulativeColumnFields {
  column: typeof DirectOptString;
  col: typeof DirectOptString;
  columnName: typeof DirectOptString;
  targetColumn: typeof DirectOptString;
  valueColumn: typeof DirectOptString;
  field: typeof DirectOptString;
  sumColumn: typeof DirectOptString;
  totalColumn: typeof DirectOptString;
  avgColumn: typeof DirectOptString;
  averageColumn: typeof DirectOptString;
}

export function createDirectCumulativeColumnAliasFields(
  columnDescription: string,
): DirectCumulativeColumnFields {
  return {
    column: DirectOptString.describe(columnDescription),
    col: DirectOptString.describe("Alias for column"),
    columnName: DirectOptString.describe("Alias for column"),
    targetColumn: DirectOptString.describe("Alias for column"),
    valueColumn: DirectOptString.describe("Alias for column"),
    field: DirectOptString.describe("Alias for column"),
    sumColumn: DirectOptString.describe("Alias for column"),
    totalColumn: DirectOptString.describe("Alias for column"),
    avgColumn: DirectOptString.describe("Alias for column"),
    averageColumn: DirectOptString.describe("Alias for column"),
  };
}

export const directCumulativeSharedFields = {
  orderBy: DirectOptString.describe("Column(s) to order by"),
  order: DirectOptString.describe("Alias for orderBy"),
  sort: DirectOptString.describe("Alias for orderBy"),
  sortBy: DirectOptString.describe("Alias for orderBy"),
  orderColumn: DirectOptString.describe("Alias for orderBy"),
  sortColumn: DirectOptString.describe("Alias for orderBy"),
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
  n: DirectLimitInt.describe("Alias for limit"),
  top: DirectLimitInt.describe("Alias for limit"),
  max: DirectLimitInt.describe("Alias for limit"),
  count: DirectLimitInt.describe("Alias for limit"),
  maxResults: DirectLimitInt.describe("Alias for limit"),
  maxRows: DirectLimitInt.describe("Alias for limit"),
  offset: DirectRowNumberOffsetInt.describe("Number of rows to skip"),
  pageOffset: DirectRowNumberOffsetInt.describe("Alias for offset"),
  skip: DirectRowNumberOffsetInt.describe("Alias for offset"),
};

const CumulativeCodeModeSelectColsSchema = z.preprocess(
  coerceSelectColumns,
  z.array(z.string().trim().min(1)).min(1).optional(),
);

// [INVARIANT] Top-level `.strict()` ZodObject with no top-level z.preprocess,
// no field-level .default(...), and no Code Mode coercions for strict MCP registration.
export const WindowRunningTotalSchema = z
  .object({
    ...directTableAliasFields,
    ...createDirectCumulativeColumnAliasFields(
      "Numeric column to calculate running total",
    ),
    ...directCumulativeSharedFields,
    ...directWhereFields,
    conditions: z
      .preprocess(
        coerceDirectStatsRegistrationConditions,
        z.array(WhereConditionSchema).optional(),
      )
      .describe("Optional WHERE conditions"),
  })
  .strict();

export const WindowRunningTotalDirectPostPreprocessSchema =
  WindowRunningTotalSchema.extend({
    table: DirectWindowIdentifierSchema.describe("Table name"),
    column: DirectWindowIdentifierSchema.describe(
      "Numeric column to calculate running total",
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

/** Direct MCP handler validation schema for `sqlite_window_running_total` / `sqlite_stats_windowRunningTotal`. */
export const WindowRunningTotalValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessWindowRunningTotalDirectParams,
    INVALID_STATS_INPUT,
    WindowRunningTotalDirectPostPreprocessSchema,
  );

export const WindowRunningTotalCodeModePostPreprocessSchema =
  WindowRunningTotalSchema.extend({
    table: z
      .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
      .describe("Table name"),
    column: z
      .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
      .describe("Numeric column to calculate running total"),
    orderBy: z
      .preprocess(coerceWindowClauseField, z.string().trim().min(1))
      .describe("Column(s) to order by (usually date/time)"),
    direction: DirectWindowDirectionSchema.describe(
      "Optional sort direction modifier (e.g., 'ASC', 'DESC', 'NULLS FIRST')",
    ),
    partitionBy: z
      .preprocess(coerceWindowClauseField, z.string().trim().min(1).optional())
      .describe("Optional column(s) to partition by"),
    selectColumns: CumulativeCodeModeSelectColsSchema.describe(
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

export const WindowRunningTotalPostPreprocessSchema =
  WindowRunningTotalCodeModePostPreprocessSchema;

/** Code Mode handler validation schema for `sqlite_window_running_total` / `sqlite_stats_windowRunningTotal`. */
export const WindowRunningTotalCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessWindowRunningTotalInput,
    INVALID_STATS_INPUT,
    WindowRunningTotalCodeModePostPreprocessSchema,
  );

export type WindowRunningTotalInput = z.infer<
  typeof WindowRunningTotalValidationSchema
>;
