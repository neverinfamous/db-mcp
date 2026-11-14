/**
 * Schemas for sqlite_stats_group_by and sqlite_stats_histogram
 *
 * Dual-schema architecture:
 * - `GroupByStatsSchema` / `HistogramSchema`: top-level `.strict()` ZodObjects
 *   without top-level `z.preprocess` or field-level `.default(...)`, preserving
 *   full MCP `tools/list` JSON Schema property exposure and `additionalProperties: false`
 *   without clobbering or stripping aliases during MCP SDK pre-handler parsing.
 * - `GroupByStatsValidationSchema` / `HistogramValidationSchema`: handler-side
 *   validation schemas resolving aliases, snake_case keys, tuple/Map/Set inputs,
 *   dotted `table.column` shorthands, defaults, and non-plain object rejection.
 */

import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { WhereConditionSchema, normalizeConditions } from "../where.js";
import {
  coerceCountColumn,
  statsNullToUndefined,
  unwrapSingleStatsValue,
} from "./basic-count-preprocess.js";
import {
  coerceGroupByOrderBy,
  coerceGroupByOrderOrDirection,
  coerceGroupByValueCol,
  coerceStatsNumber,
  coerceStatsOrderDirection,
  preprocessGroupByStatsInput,
  preprocessHistogramInput,
  statsNullOrBlankToUndefined,
} from "./groupby-hist-preprocess.js";

export { preprocessGroupByStatsInput, preprocessHistogramInput };

const StatsRowRecordSchema = z.record(z.string(), z.unknown());

export const StatsGroupByOutputSchema = z
  .object({
    success: z.boolean(),
    statistic: z.string().optional(),
    rowCount: z.number().optional(),
    results: z.array(StatsRowRecordSchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const StatsHistogramOutputSchema = z
  .object({
    success: z.boolean(),
    column: z.string().optional(),
    range: z
      .object({
        min: z.number(),
        max: z.number(),
      })
      .optional(),
    bucketSize: z.number().optional(),
    buckets: z
      .array(
        z.object({
          bucket: z.number().optional(),
          min: z.number(),
          max: z.number(),
          count: z.number(),
        }),
      )
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

const statsTableAliasFields = {
  table: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Table name"),
  tableName: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for table"),
  tbl: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for table"),
  name: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for table"),
  schema: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe(
      "Optional database schema (e.g., 'main', 'temp', or attached database alias)",
    ),
  database: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for schema"),
  db: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for schema"),
  alias: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Alias for schema"),
};

const statsWhereFields = {
  conditions: z
    .preprocess(normalizeConditions, z.array(WhereConditionSchema).optional())
    .describe("Optional WHERE conditions"),
  condition: z.unknown().optional().describe("Alias for conditions"),
  filter: z.unknown().optional().describe("Alias for conditions"),
  whereClause: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Deprecated: Use conditions instead"),
  where: z
    .unknown()
    .optional()
    .describe("Alias for whereClause or conditions"),
};

const groupByLimitAliasFields = {
  limit: z
    .preprocess(coerceStatsNumber, z.number().int().min(1).max(1000).optional())
    .describe("Maximum number of groups to return (default: 100)"),
  maxGroups: z
    .preprocess(coerceStatsNumber, z.number().int().min(1).max(1000).optional())
    .describe("Alias for limit"),
  maxResults: z
    .preprocess(coerceStatsNumber, z.number().int().min(1).max(1000).optional())
    .describe("Alias for limit"),
  maxRows: z
    .preprocess(coerceStatsNumber, z.number().int().min(1).max(1000).optional())
    .describe("Alias for limit"),
  max: z
    .preprocess(coerceStatsNumber, z.number().int().min(1).max(1000).optional())
    .describe("Alias for limit"),
  n: z
    .preprocess(coerceStatsNumber, z.number().int().min(1).max(1000).optional())
    .describe("Alias for limit"),
  top: z
    .preprocess(coerceStatsNumber, z.number().int().min(1).max(1000).optional())
    .describe("Alias for limit"),
};

const histogramBucketsAliasFields = {
  buckets: z
    .preprocess(coerceStatsNumber, z.number().int().min(1).max(100).optional())
    .describe("Number of buckets (default: 10)"),
  numBuckets: z
    .preprocess(coerceStatsNumber, z.number().int().min(1).max(100).optional())
    .describe("Alias for buckets"),
  bins: z
    .preprocess(coerceStatsNumber, z.number().int().min(1).max(100).optional())
    .describe("Alias for buckets"),
  nbins: z
    .preprocess(coerceStatsNumber, z.number().int().min(1).max(100).optional())
    .describe("Alias for buckets"),
  bucketCount: z
    .preprocess(coerceStatsNumber, z.number().int().min(1).max(100).optional())
    .describe("Alias for buckets"),
  binCount: z
    .preprocess(coerceStatsNumber, z.number().int().min(1).max(100).optional())
    .describe("Alias for buckets"),
  tiles: z
    .preprocess(coerceStatsNumber, z.number().int().min(1).max(100).optional())
    .describe("Alias for buckets"),
  groups: z
    .preprocess(coerceStatsNumber, z.number().int().min(1).max(100).optional())
    .describe("Alias for buckets"),
  n: z
    .preprocess(coerceStatsNumber, z.number().int().min(1).max(100).optional())
    .describe("Alias for buckets"),
  count: z
    .preprocess(coerceStatsNumber, z.number().int().min(1).max(100).optional())
    .describe("Alias for buckets"),
};

// [INVARIANT] Keep registration schemas as top-level ZodObjects (.strict())
// without top-level z.preprocess or field-level .default(...) so MCP tools/list
// exposes all properties and additionalProperties: false without clobbering aliases.
export const GroupByStatsSchema = z
  .object({
    ...statsTableAliasFields,
    valueColumn: z
      .preprocess(coerceCountColumn, z.string().optional())
      .describe("Column for statistical value (required except for 'count')"),
    column: z
      .preprocess(coerceCountColumn, z.string().optional())
      .describe("Alias for valueColumn"),
    columnName: z
      .preprocess(coerceCountColumn, z.string().optional())
      .describe("Alias for valueColumn"),
    col: z
      .preprocess(coerceCountColumn, z.string().optional())
      .describe("Alias for valueColumn"),
    field: z
      .preprocess(coerceCountColumn, z.string().optional())
      .describe("Alias for valueColumn"),
    targetColumn: z
      .preprocess(coerceCountColumn, z.string().optional())
      .describe("Alias for valueColumn"),
    groupByColumn: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Column to group by"),
    groupBy: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Alias for groupByColumn"),
    groupColumn: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Alias for groupByColumn"),
    by: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Alias for groupByColumn"),
    group: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Alias for groupByColumn"),
    stat: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe(
        "Statistic type: 'sum', 'avg', 'min', 'max', or 'count' (default: 'count')",
      ),
    statistic: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Alias for stat"),
    agg: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Alias for stat"),
    aggregate: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Alias for stat"),
    aggregation: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Alias for stat"),
    operation: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Alias for stat"),
    fn: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Alias for stat"),
    func: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Alias for stat"),
    orderBy: z
      .preprocess(coerceGroupByOrderBy, z.enum(["value", "group"]).optional())
      .describe("Sort by 'group' name or statistical 'value' (default: 'group')"),
    sort: z
      .preprocess(
        coerceGroupByOrderOrDirection,
        z.enum(["value", "group", "asc", "desc"]).optional(),
      )
      .describe("Alias for orderBy or orderDirection"),
    sortBy: z
      .preprocess(coerceGroupByOrderBy, z.enum(["value", "group"]).optional())
      .describe("Alias for orderBy"),
    orderDirection: z
      .preprocess(coerceStatsOrderDirection, z.enum(["asc", "desc"]).optional())
      .describe("Order direction: 'asc' or 'desc' (default: 'desc')"),
    direction: z
      .preprocess(coerceStatsOrderDirection, z.enum(["asc", "desc"]).optional())
      .describe("Alias for orderDirection"),
    order: z
      .preprocess(
        coerceGroupByOrderOrDirection,
        z.enum(["value", "group", "asc", "desc"]).optional(),
      )
      .describe("Alias for orderDirection or orderBy"),
    sortOrder: z
      .preprocess(coerceStatsOrderDirection, z.enum(["asc", "desc"]).optional())
      .describe("Alias for orderDirection"),
    dir: z
      .preprocess(coerceStatsOrderDirection, z.enum(["asc", "desc"]).optional())
      .describe("Alias for orderDirection"),
    ...groupByLimitAliasFields,
    ...statsWhereFields,
  })
  .strict();

export const GroupByStatsValidationSchema = z.preprocess(
  preprocessGroupByStatsInput,
  GroupByStatsSchema.extend({
    table: z
      .preprocess(statsNullOrBlankToUndefined, z.string().trim().min(1).optional())
      .describe("Table name"),
    valueColumn: z
      .preprocess(coerceGroupByValueCol, z.string().trim().min(1).optional())
      .describe("Column for statistical value (required except for 'count')"),
    column: z
      .preprocess(coerceGroupByValueCol, z.string().trim().min(1).optional())
      .describe("Alias for valueColumn"),
    groupByColumn: z
      .preprocess(statsNullOrBlankToUndefined, z.string().trim().min(1).optional())
      .describe("Column to group by"),
    stat: z
      .preprocess(statsNullOrBlankToUndefined, z.string().optional())
      .describe(
        "Statistic type: 'sum', 'avg', 'min', 'max', or 'count' (default: 'count')",
      ),
    orderBy: z
      .preprocess(
        coerceGroupByOrderBy,
        z.enum(["value", "group"]).optional().default("group"),
      )
      .describe("Sort by 'group' name or statistical 'value' (default: 'group')"),
    orderDirection: z
      .preprocess(
        coerceStatsOrderDirection,
        z.enum(["asc", "desc"]).optional().default("desc"),
      )
      .describe("Order direction: 'asc' or 'desc' (default: 'desc')"),
    limit: z
      .preprocess(
        coerceStatsNumber,
        z.number().int().min(1).max(1000).optional().default(100),
      )
      .describe("Maximum number of groups to return (default: 100)"),
  }).strict(),
);

export const HistogramSchema = z
  .object({
    ...statsTableAliasFields,
    column: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Numeric column"),
    columnName: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Alias for column"),
    col: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Alias for column"),
    field: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Alias for column"),
    valueColumn: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Alias for column"),
    targetColumn: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Alias for column"),
    ...histogramBucketsAliasFields,
    ...statsWhereFields,
  })
  .strict();

export const HistogramValidationSchema = z.preprocess(
  preprocessHistogramInput,
  HistogramSchema.extend({
    table: z
      .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
      .describe("Table name"),
    column: z
      .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
      .describe("Numeric column"),
    buckets: z
      .preprocess(
        coerceStatsNumber,
        z.number().int().min(1).max(100).optional().default(10),
      )
      .describe("Number of buckets (default: 10)"),
  }).strict(),
);

export type GroupByStatsInput = z.infer<typeof GroupByStatsValidationSchema>;
export type HistogramInput = z.infer<typeof HistogramValidationSchema>;
