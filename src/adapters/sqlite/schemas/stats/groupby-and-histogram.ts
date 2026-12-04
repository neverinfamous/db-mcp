/**
 * Schemas for sqlite_stats_group_by and sqlite_stats_histogram
 *
 * Dual-schema architecture:
 * - `GroupByStatsSchema` / `HistogramSchema`: top-level `.strict()` ZodObjects
 *   without top-level `z.preprocess`, field-level `.default(...)`, or Code Mode
 *   coercers, preserving full MCP `tools/list` JSON Schema property exposure
 *   and `additionalProperties: false` without clobbering aliases or accepting
 *   Code Mode coercions over direct MCP.
 * - `GroupByStatsValidationSchema` / `HistogramValidationSchema`: Direct MCP
 *   handler-side validation schemas rejecting containers/non-plain/snake_case
 *   inputs and resolving documented aliases literally.
 * - `GroupByStatsCodeModeValidationSchema` / `HistogramCodeModeValidationSchema`:
 *   Code Mode handler-side validation schemas resolving snake_case keys,
 *   tuple/Map/Set inputs, scalar coercions, and dotted `table.column` shorthands.
 */

import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { WhereConditionSchema, normalizeConditions } from "../where.js";
import {
  INVALID_STATS_INPUT,
  coerceDirectStatsRegistrationConditions,
  statsDirectNullToUndefined,
} from "./basic-count-direct-preprocess.js";
import {
  statsNullToUndefined,
  unwrapSingleStatsValue,
} from "./basic-count-codemode-preprocess.js";
import {
  preprocessGroupByStatsDirectBase,
  preprocessGroupByStatsDirectParams,
  preprocessHistogramDirectBase,
  preprocessHistogramDirectParams,
} from "./groupby-hist-direct-preprocess.js";
import {
  coerceGroupByOrderBy,
  coerceGroupByOrderOrDirection,
  coerceGroupByValueCol,
  coerceStatsNumber,
  coerceStatsOrderDirection,
  preprocessGroupByStatsCodeModeInput,
  preprocessGroupByStatsInput,
  preprocessHistogramCodeModeInput,
  preprocessHistogramInput,
  statsNullOrBlankToUndefined,
} from "./groupby-hist-preprocess.js";

export {
  preprocessGroupByStatsDirectBase,
  preprocessGroupByStatsDirectParams,
  preprocessGroupByStatsCodeModeInput,
  preprocessGroupByStatsInput,
  preprocessHistogramDirectBase,
  preprocessHistogramDirectParams,
  preprocessHistogramCodeModeInput,
  preprocessHistogramInput,
};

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

const DirectOptString = z.preprocess(
  statsDirectNullToUndefined,
  z.string().optional(),
);
const DirectLimitInt = z.preprocess(
  statsDirectNullToUndefined,
  z.number().int().min(1).max(1000).optional(),
);
const DirectBucketsInt = z.preprocess(
  statsDirectNullToUndefined,
  z.number().int().min(1).max(100).optional(),
);
const DirectOrderByEnum = z.preprocess(
  statsDirectNullToUndefined,
  z.enum(["value", "group"]).optional(),
);
const DirectDirectionEnum = z.preprocess(
  statsDirectNullToUndefined,
  z.enum(["asc", "desc"]).optional(),
);
const DirectOrderOrDirEnum = z.preprocess(
  statsDirectNullToUndefined,
  z.enum(["value", "group", "asc", "desc"]).optional(),
);

const CodeModeOptString = z.preprocess(
  statsNullToUndefined,
  z.string().optional(),
);
const CodeModeValueCol = z.preprocess(
  coerceGroupByValueCol,
  z.string().trim().min(1).optional(),
);
const CodeModeGroupIdent = z.preprocess(
  statsNullOrBlankToUndefined,
  z.string().trim().min(1).optional(),
);
const CodeModeLimitInt = z.preprocess(
  coerceStatsNumber,
  z.number().int().min(1).max(1000).optional(),
);
const CodeModeBucketsInt = z.preprocess(
  coerceStatsNumber,
  z.number().int().min(1).max(100).optional(),
);
const CodeModeOrderByEnum = z.preprocess(
  coerceGroupByOrderBy,
  z.enum(["value", "group"]).optional(),
);
const CodeModeDirectionEnum = z.preprocess(
  coerceStatsOrderDirection,
  z.enum(["asc", "desc"]).optional(),
);
const CodeModeOrderOrDirEnum = z.preprocess(
  coerceGroupByOrderOrDirection,
  z.enum(["value", "group", "asc", "desc"]).optional(),
);

const statsTableAliasFields = {
  table: DirectOptString.describe("Table name"),
  tableName: DirectOptString.describe("Alias for table"),
  tbl: DirectOptString.describe("Alias for table"),
  name: DirectOptString.describe("Alias for table"),
  schema: DirectOptString.describe(
    "Optional database schema (e.g., 'main', 'temp', or attached database alias)",
  ),
  database: DirectOptString.describe("Alias for schema"),
  db: DirectOptString.describe("Alias for schema"),
  alias: DirectOptString.describe("Alias for schema"),
};

const codeModeTableAliasFields = {
  tableName: CodeModeOptString.describe("Alias for table"),
  tbl: CodeModeOptString.describe("Alias for table"),
  name: CodeModeOptString.describe("Alias for table"),
  schema: CodeModeOptString.describe(
    "Optional database schema (e.g., 'main', 'temp', or attached database alias)",
  ),
  database: CodeModeOptString.describe("Alias for schema"),
  db: CodeModeOptString.describe("Alias for schema"),
  alias: CodeModeOptString.describe("Alias for schema"),
};

const statsWhereFields = {
  conditions: z
    .preprocess(
      coerceDirectStatsRegistrationConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE conditions"),
  condition: z.unknown().optional().describe("Alias for conditions"),
  filter: z.unknown().optional().describe("Alias for conditions"),
  whereClause: DirectOptString.describe("Deprecated: Use conditions instead"),
  where: z
    .unknown()
    .optional()
    .describe("Alias for whereClause or conditions"),
};

// [INVARIANT] Keep registration schemas as top-level ZodObjects (.strict())
// without top-level z.preprocess, field-level .default(...), or Code Mode
// coercers so MCP tools/list exposes all properties and additionalProperties: false.
export const GroupByStatsSchema = z
  .object({
    ...statsTableAliasFields,
    valueColumn: DirectOptString.describe(
      "Column for statistical value (required except for 'count')",
    ),
    column: DirectOptString.describe("Alias for valueColumn"),
    columnName: DirectOptString.describe("Alias for valueColumn"),
    col: DirectOptString.describe("Alias for valueColumn"),
    field: DirectOptString.describe("Alias for valueColumn"),
    targetColumn: DirectOptString.describe("Alias for valueColumn"),
    groupByColumn: DirectOptString.describe("Column to group by"),
    groupBy: DirectOptString.describe("Alias for groupByColumn"),
    groupColumn: DirectOptString.describe("Alias for groupByColumn"),
    by: DirectOptString.describe("Alias for groupByColumn"),
    group: DirectOptString.describe("Alias for groupByColumn"),
    stat: DirectOptString.describe(
      "Statistic type: 'sum', 'avg', 'min', 'max', or 'count' (default: 'count')",
    ),
    statistic: DirectOptString.describe("Alias for stat"),
    agg: DirectOptString.describe("Alias for stat"),
    aggregate: DirectOptString.describe("Alias for stat"),
    aggregation: DirectOptString.describe("Alias for stat"),
    operation: DirectOptString.describe("Alias for stat"),
    fn: DirectOptString.describe("Alias for stat"),
    func: DirectOptString.describe("Alias for stat"),
    orderBy: DirectOrderByEnum.describe(
      "Sort by 'group' name or statistical 'value' (default: 'group')",
    ),
    sort: DirectOrderOrDirEnum.describe("Alias for orderBy or orderDirection"),
    sortBy: DirectOrderByEnum.describe("Alias for orderBy"),
    orderDirection: DirectDirectionEnum.describe(
      "Order direction: 'asc' or 'desc' (default: 'desc')",
    ),
    direction: DirectDirectionEnum.describe("Alias for orderDirection"),
    order: DirectOrderOrDirEnum.describe("Alias for orderDirection or orderBy"),
    sortOrder: DirectDirectionEnum.describe("Alias for orderDirection"),
    dir: DirectDirectionEnum.describe("Alias for orderDirection"),
    limit: DirectLimitInt.describe(
      "Maximum number of groups to return (default: 100)",
    ),
    maxGroups: DirectLimitInt.describe("Alias for limit"),
    maxResults: DirectLimitInt.describe("Alias for limit"),
    maxRows: DirectLimitInt.describe("Alias for limit"),
    max: DirectLimitInt.describe("Alias for limit"),
    n: DirectLimitInt.describe("Alias for limit"),
    top: DirectLimitInt.describe("Alias for limit"),
    ...statsWhereFields,
  })
  .strict();

export const GroupByStatsDirectPostPreprocessSchema = GroupByStatsSchema.extend({
  table: z
    .preprocess(statsDirectNullToUndefined, z.string().trim().min(1).optional())
    .describe("Table name"),
  valueColumn: z
    .preprocess(statsDirectNullToUndefined, z.string().trim().min(1).optional())
    .describe("Column for statistical value (required except for 'count')"),
  column: z
    .preprocess(statsDirectNullToUndefined, z.string().trim().min(1).optional())
    .describe("Alias for valueColumn"),
  groupByColumn: z
    .preprocess(statsDirectNullToUndefined, z.string().trim().min(1).optional())
    .describe("Column to group by"),
  orderBy: z
    .preprocess(
      statsDirectNullToUndefined,
      z.enum(["value", "group"]).optional().default("group"),
    )
    .describe(
      "Sort by 'group' name or statistical 'value' (default: 'group')",
    ),
  orderDirection: z
    .preprocess(
      statsDirectNullToUndefined,
      z.enum(["asc", "desc"]).optional().default("desc"),
    )
    .describe("Order direction: 'asc' or 'desc' (default: 'desc')"),
  limit: z
    .preprocess(
      statsDirectNullToUndefined,
      z.number().int().min(1).max(1000).optional().default(100),
    )
    .describe("Maximum number of groups to return (default: 100)"),
}).strict();

/** Direct MCP handler validation schema for `sqlite_stats_group_by`. */
export const GroupByStatsValidationSchema = buildValidatedPreprocessSchema(
  preprocessGroupByStatsDirectParams,
  INVALID_STATS_INPUT,
  GroupByStatsDirectPostPreprocessSchema,
);

export const GroupByStatsCodeModePostPreprocessSchema = GroupByStatsSchema.extend({
  ...codeModeTableAliasFields,
  table: CodeModeGroupIdent.describe("Table name"),
  valueColumn: CodeModeValueCol.describe(
    "Column for statistical value (required except for 'count')",
  ),
  column: CodeModeValueCol.describe("Alias for valueColumn"),
  columnName: CodeModeValueCol.describe("Alias for valueColumn"),
  col: CodeModeValueCol.describe("Alias for valueColumn"),
  field: CodeModeValueCol.describe("Alias for valueColumn"),
  targetColumn: CodeModeValueCol.describe("Alias for valueColumn"),
  groupByColumn: CodeModeGroupIdent.describe("Column to group by"),
  groupBy: CodeModeGroupIdent.describe("Alias for groupByColumn"),
  groupColumn: CodeModeGroupIdent.describe("Alias for groupByColumn"),
  by: CodeModeGroupIdent.describe("Alias for groupByColumn"),
  group: CodeModeGroupIdent.describe("Alias for groupByColumn"),
  stat: z
    .preprocess(statsNullOrBlankToUndefined, z.string().optional())
    .describe(
      "Statistic type: 'sum', 'avg', 'min', 'max', or 'count' (default: 'count')",
    ),
  statistic: CodeModeOptString.describe("Alias for stat"),
  agg: CodeModeOptString.describe("Alias for stat"),
  aggregate: CodeModeOptString.describe("Alias for stat"),
  aggregation: CodeModeOptString.describe("Alias for stat"),
  operation: CodeModeOptString.describe("Alias for stat"),
  fn: CodeModeOptString.describe("Alias for stat"),
  func: CodeModeOptString.describe("Alias for stat"),
  orderBy: z
    .preprocess(
      coerceGroupByOrderBy,
      z.enum(["value", "group"]).optional().default("group"),
    )
    .describe(
      "Sort by 'group' name or statistical 'value' (default: 'group')",
    ),
  sort: CodeModeOrderOrDirEnum.describe("Alias for orderBy or orderDirection"),
  sortBy: CodeModeOrderByEnum.describe("Alias for orderBy"),
  orderDirection: z
    .preprocess(
      coerceStatsOrderDirection,
      z.enum(["asc", "desc"]).optional().default("desc"),
    )
    .describe("Order direction: 'asc' or 'desc' (default: 'desc')"),
  direction: CodeModeDirectionEnum.describe("Alias for orderDirection"),
  order: CodeModeOrderOrDirEnum.describe("Alias for orderDirection or orderBy"),
  sortOrder: CodeModeDirectionEnum.describe("Alias for orderDirection"),
  dir: CodeModeDirectionEnum.describe("Alias for orderDirection"),
  limit: z
    .preprocess(
      coerceStatsNumber,
      z.number().int().min(1).max(1000).optional().default(100),
    )
    .describe("Maximum number of groups to return (default: 100)"),
  maxGroups: CodeModeLimitInt.describe("Alias for limit"),
  maxResults: CodeModeLimitInt.describe("Alias for limit"),
  maxRows: CodeModeLimitInt.describe("Alias for limit"),
  max: CodeModeLimitInt.describe("Alias for limit"),
  n: CodeModeLimitInt.describe("Alias for limit"),
  top: CodeModeLimitInt.describe("Alias for limit"),
  conditions: z
    .preprocess(normalizeConditions, z.array(WhereConditionSchema).optional())
    .describe("Optional WHERE conditions"),
  whereClause: CodeModeOptString.describe("Deprecated: Use conditions instead"),
}).strict();

/** Code Mode handler validation schema for `sqlite_stats_group_by`. */
export const GroupByStatsCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessGroupByStatsCodeModeInput,
    INVALID_STATS_INPUT,
    GroupByStatsCodeModePostPreprocessSchema,
  );

export const HistogramSchema = z
  .object({
    ...statsTableAliasFields,
    column: DirectOptString.describe("Numeric column"),
    columnName: DirectOptString.describe("Alias for column"),
    col: DirectOptString.describe("Alias for column"),
    field: DirectOptString.describe("Alias for column"),
    valueColumn: DirectOptString.describe("Alias for column"),
    targetColumn: DirectOptString.describe("Alias for column"),
    buckets: DirectBucketsInt.describe("Number of buckets (default: 10)"),
    numBuckets: DirectBucketsInt.describe("Alias for buckets"),
    bins: DirectBucketsInt.describe("Alias for buckets"),
    nbins: DirectBucketsInt.describe("Alias for buckets"),
    bucketCount: DirectBucketsInt.describe("Alias for buckets"),
    binCount: DirectBucketsInt.describe("Alias for buckets"),
    tiles: DirectBucketsInt.describe("Alias for buckets"),
    groups: DirectBucketsInt.describe("Alias for buckets"),
    n: DirectBucketsInt.describe("Alias for buckets"),
    count: DirectBucketsInt.describe("Alias for buckets"),
    ...statsWhereFields,
  })
  .strict();

export const HistogramDirectPostPreprocessSchema = HistogramSchema.extend({
  table: z.string().trim().min(1).describe("Table name"),
  column: z.string().trim().min(1).describe("Numeric column"),
  buckets: z
    .preprocess(
      statsDirectNullToUndefined,
      z.number().int().min(1).max(100).optional().default(10),
    )
    .describe("Number of buckets (default: 10)"),
}).strict();

/** Direct MCP handler validation schema for `sqlite_stats_histogram`. */
export const HistogramValidationSchema = buildValidatedPreprocessSchema(
  preprocessHistogramDirectParams,
  INVALID_STATS_INPUT,
  HistogramDirectPostPreprocessSchema,
);

export const HistogramCodeModePostPreprocessSchema = HistogramSchema.extend({
  ...codeModeTableAliasFields,
  table: z
    .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
    .describe("Table name"),
  column: z
    .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
    .describe("Numeric column"),
  columnName: CodeModeOptString.describe("Alias for column"),
  col: CodeModeOptString.describe("Alias for column"),
  field: CodeModeOptString.describe("Alias for column"),
  valueColumn: CodeModeOptString.describe("Alias for column"),
  targetColumn: CodeModeOptString.describe("Alias for column"),
  buckets: z
    .preprocess(
      coerceStatsNumber,
      z.number().int().min(1).max(100).optional().default(10),
    )
    .describe("Number of buckets (default: 10)"),
  numBuckets: CodeModeBucketsInt.describe("Alias for buckets"),
  bins: CodeModeBucketsInt.describe("Alias for buckets"),
  nbins: CodeModeBucketsInt.describe("Alias for buckets"),
  bucketCount: CodeModeBucketsInt.describe("Alias for buckets"),
  binCount: CodeModeBucketsInt.describe("Alias for buckets"),
  tiles: CodeModeBucketsInt.describe("Alias for buckets"),
  groups: CodeModeBucketsInt.describe("Alias for buckets"),
  n: CodeModeBucketsInt.describe("Alias for buckets"),
  count: CodeModeBucketsInt.describe("Alias for buckets"),
  conditions: z
    .preprocess(normalizeConditions, z.array(WhereConditionSchema).optional())
    .describe("Optional WHERE conditions"),
  whereClause: CodeModeOptString.describe("Deprecated: Use conditions instead"),
}).strict();

/** Code Mode handler validation schema for `sqlite_stats_histogram`. */
export const HistogramCodeModeValidationSchema = buildValidatedPreprocessSchema(
  preprocessHistogramCodeModeInput,
  INVALID_STATS_INPUT,
  HistogramCodeModePostPreprocessSchema,
);

export type GroupByStatsInput = z.infer<typeof GroupByStatsValidationSchema>;
export type HistogramInput = z.infer<typeof HistogramValidationSchema>;
