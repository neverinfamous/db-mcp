/**
 * Dual-Schema Contract & Preprocessing for sqlite_window_moving_avg and sqlite_stats_windowMovingAvg
 *
 * - `WindowMovingAvgSchema`: top-level `.strict()` ZodObject without top-level
 *   `z.preprocess`, required fields, or field-level `.default(...)` so MCP
 *   `tools/list` exposes all properties, descriptions, and `additionalProperties: false`.
 * - `WindowMovingAvgValidationSchema`: handler-side validation schema resolving
 *   camelCase/snake_case aliases, tuple/Map/Set inputs, dotted shorthands,
 *   sliding-frame parameters (`windowSize: 7` default, `preceding`, `following`),
 *   `limit: 20` default, and rejecting non-plain JS objects.
 */

import { z } from "zod";
import { unwrapSingleStatsValue } from "./basic-count-preprocess.js";
import { coerceStatsNumber } from "./percentile-corr-coercion.js";
import { statsTableAliasFields, statsWhereFields } from "./topn-and-distinct.js";
import {
  WindowNonNegativeIntOptionalSchema,
  WindowPositiveIntOptionalSchema,
  createWindowCumulativeColumnAliasFields,
  windowDirectionModifierAliasFields,
  windowLimitAliasFields,
  windowOffsetAliasFields,
  windowOrderByAliasFields,
  windowPartitionAliasFields,
  windowSelectColumnsAliasFields,
} from "./window-common-fields.js";
import { coerceWindowClauseField } from "./window-row-number.js";
import {
  WINDOW_RUNNING_TOTAL_ALIAS_MAP,
  WINDOW_RUNNING_TOTAL_SNAKE_ALIAS_MAP,
  preprocessCumulativeWindowInput,
  preprocessCumulativeWindowPreSplit,
} from "./window-running-total.js";

export const WINDOW_MOVING_AVG_SNAKE_ALIAS_MAP: Readonly<
  Record<string, string>
> = {
  ...WINDOW_RUNNING_TOTAL_SNAKE_ALIAS_MAP,
  window_size: "windowSize",
  preceding_rows: "precedingRows",
  following_rows: "followingRows",
};

export const WINDOW_MOVING_AVG_ALIAS_MAP: Readonly<Record<string, string>> = {
  ...WINDOW_RUNNING_TOTAL_ALIAS_MAP,
  window: "windowSize",
  size: "windowSize",
  period: "windowSize",
  periods: "windowSize",
  span: "windowSize",
  k: "windowSize",
  length: "windowSize",
  precedingRows: "preceding",
  before: "preceding",
  lookback: "preceding",
  followingRows: "following",
  after: "following",
  lookahead: "following",
};

const MOVING_AVG_EXTRA_NULLABLE_KEYS = [
  "windowSize",
  "preceding",
  "following",
] as const;

export function preprocessWindowMovingAvgPreSplit(raw: unknown): unknown {
  return preprocessCumulativeWindowPreSplit(
    raw,
    "windowMovingAvg",
    WINDOW_MOVING_AVG_SNAKE_ALIAS_MAP,
    WINDOW_MOVING_AVG_ALIAS_MAP,
    MOVING_AVG_EXTRA_NULLABLE_KEYS,
  );
}

export function preprocessWindowMovingAvgInput(raw: unknown): unknown {
  return preprocessCumulativeWindowInput(
    preprocessWindowMovingAvgPreSplit(raw),
  );
}

export const WindowMovingAvgSchema = z
  .object({
    ...statsTableAliasFields,
    ...createWindowCumulativeColumnAliasFields(
      "Numeric column to calculate moving average",
    ),
    ...windowOrderByAliasFields,
    ...windowDirectionModifierAliasFields,
    windowSize: WindowPositiveIntOptionalSchema.describe(
      "Number of rows for moving average window including current row (default: 7)",
    ),
    window: WindowPositiveIntOptionalSchema.describe("Alias for windowSize"),
    size: WindowPositiveIntOptionalSchema.describe("Alias for windowSize"),
    period: WindowPositiveIntOptionalSchema.describe("Alias for windowSize"),
    periods: WindowPositiveIntOptionalSchema.describe("Alias for windowSize"),
    span: WindowPositiveIntOptionalSchema.describe("Alias for windowSize"),
    k: WindowPositiveIntOptionalSchema.describe("Alias for windowSize"),
    length: WindowPositiveIntOptionalSchema.describe("Alias for windowSize"),
    preceding: WindowNonNegativeIntOptionalSchema.describe(
      "Number of preceding rows in the moving window",
    ),
    precedingRows: WindowNonNegativeIntOptionalSchema.describe(
      "Alias for preceding",
    ),
    before: WindowNonNegativeIntOptionalSchema.describe("Alias for preceding"),
    lookback: WindowNonNegativeIntOptionalSchema.describe(
      "Alias for preceding",
    ),
    following: WindowNonNegativeIntOptionalSchema.describe(
      "Number of following rows in the moving window",
    ),
    followingRows: WindowNonNegativeIntOptionalSchema.describe(
      "Alias for following",
    ),
    after: WindowNonNegativeIntOptionalSchema.describe("Alias for following"),
    lookahead: WindowNonNegativeIntOptionalSchema.describe(
      "Alias for following",
    ),
    ...windowPartitionAliasFields,
    ...windowSelectColumnsAliasFields,
    ...windowLimitAliasFields,
    ...windowOffsetAliasFields,
    ...statsWhereFields,
  })
  .strict();

export const WindowMovingAvgPostPreprocessSchema = WindowMovingAvgSchema.extend({
  table: z
    .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
    .describe("Table name"),
  column: z
    .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
    .describe("Numeric column to calculate moving average"),
  orderBy: z
    .preprocess(coerceWindowClauseField, z.string().trim().min(1))
    .describe("Column(s) to order by (usually date/time)"),
  windowSize: z
    .preprocess(
      coerceStatsNumber,
      z.number().int().min(1).optional().default(7),
    )
    .describe(
      "Number of rows for moving average window including current row (default: 7)",
    ),
  preceding: z
    .preprocess(coerceStatsNumber, z.number().int().min(0).optional())
    .describe("Number of preceding rows in the moving window"),
  following: z
    .preprocess(coerceStatsNumber, z.number().int().min(0).optional())
    .describe("Number of following rows in the moving window"),
  partitionBy: z
    .preprocess(coerceWindowClauseField, z.string().trim().min(1).optional())
    .describe("Optional column(s) to partition by"),
  limit: z
    .preprocess(
      coerceStatsNumber,
      z.number().int().min(1).max(1000).optional().default(20),
    )
    .describe("Maximum rows to return (1-1000, default: 20)"),
}).strict();

export const WindowMovingAvgValidationSchema = z.preprocess(
  preprocessWindowMovingAvgInput,
  WindowMovingAvgPostPreprocessSchema,
);

export type WindowMovingAvgInput = z.infer<
  typeof WindowMovingAvgValidationSchema
>;
