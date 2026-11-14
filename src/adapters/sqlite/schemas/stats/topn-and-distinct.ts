/**
 * Schemas for sqlite_stats_top_n and sqlite_stats_distinct
 *
 * Dual-schema architecture:
 * - `TopNSchema` / `DistinctValuesSchema`: top-level `.strict()` ZodObjects
 *   without top-level `z.preprocess`, required fields, or field-level `.default(...)`,
 *   preserving full MCP `tools/list` JSON Schema property exposure and
 *   `additionalProperties: false` without clobbering or stripping aliases during
 *   MCP SDK pre-handler parsing.
 * - `TopNValidationSchema` / `DistinctValuesValidationSchema`: handler-side
 *   validation schemas resolving aliases, snake_case keys, tuple/Map/Set inputs,
 *   dotted `table.column` shorthands, defaults, and non-plain object rejection.
 */

import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { WhereConditionSchema, normalizeConditions } from "../where.js";
import {
  statsNullToUndefined,
  unwrapSingleStatsValue,
} from "./basic-count-preprocess.js";
import {
  coerceSelectColumns,
  coerceStatsNumber,
  coerceTopNOrderDirection,
  preprocessDistinctInput,
  preprocessTopNInput,
} from "./topn-distinct-preprocess.js";

export { coerceSelectColumns, preprocessDistinctInput, preprocessTopNInput };

const StatsRowRecordSchema = z.record(z.string(), z.unknown());

export const StatsTopNOutputSchema = z
  .object({
    success: z.boolean(),
    column: z.string().optional(),
    direction: z.string().optional(),
    count: z.number().optional(),
    rows: z.array(StatsRowRecordSchema).optional(),
    hint: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const StatsDistinctOutputSchema = z
  .object({
    success: z.boolean(),
    column: z.string().optional(),
    distinctCount: z.number().optional(),
    values: z.array(z.unknown()).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const statsTableAliasFields = {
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

export const statsSingleColumnAliasFields = {
  column: z
    .preprocess(statsNullToUndefined, z.string().optional())
    .describe("Column name"),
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
};

export const statsWhereFields = {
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

export const LimitIntOptionalSchema = z.preprocess(
  coerceStatsNumber,
  z.number().int().min(1).max(1000).optional(),
);

const OrderDirOptionalSchema = z.preprocess(
  coerceTopNOrderDirection,
  z.enum(["asc", "desc"]).optional(),
);

export const SelectColsOptionalSchema = z.preprocess(
  coerceSelectColumns,
  z.array(z.string().trim().min(1)).min(1).max(100).optional(),
);

// [INVARIANT] Keep registration schemas as top-level ZodObjects (.strict())
// without top-level z.preprocess or field-level .default(...) so MCP tools/list
// exposes all properties and additionalProperties: false without clobbering aliases.
export const TopNSchema = z
  .object({
    ...statsTableAliasFields,
    ...statsSingleColumnAliasFields,
    column: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Column to rank"),
    n: LimitIntOptionalSchema.describe(
      "Number of top values (1-1000, default: 10)",
    ),
    limit: LimitIntOptionalSchema.describe("Alias for n"),
    top: LimitIntOptionalSchema.describe("Alias for n"),
    count: LimitIntOptionalSchema.describe("Alias for n"),
    max: LimitIntOptionalSchema.describe("Alias for n"),
    maxResults: LimitIntOptionalSchema.describe("Alias for n"),
    maxRows: LimitIntOptionalSchema.describe("Alias for n"),
    orderDirection: OrderDirOptionalSchema.describe(
      "Order direction: 'asc' or 'desc' (default: 'desc')",
    ),
    direction: OrderDirOptionalSchema.describe("Alias for orderDirection"),
    order: OrderDirOptionalSchema.describe("Alias for orderDirection"),
    sort: OrderDirOptionalSchema.describe("Alias for orderDirection"),
    sortOrder: OrderDirOptionalSchema.describe("Alias for orderDirection"),
    sortDirection: OrderDirOptionalSchema.describe("Alias for orderDirection"),
    dir: OrderDirOptionalSchema.describe("Alias for orderDirection"),
    selectColumns: SelectColsOptionalSchema.describe(
      "Columns to include in result (default: all non-long-content columns)",
    ),
    columns: SelectColsOptionalSchema.describe("Alias for selectColumns"),
    includeColumns: SelectColsOptionalSchema.describe(
      "Alias for selectColumns",
    ),
    select: SelectColsOptionalSchema.describe("Alias for selectColumns"),
    returnColumns: SelectColsOptionalSchema.describe("Alias for selectColumns"),
    cols: SelectColsOptionalSchema.describe("Alias for selectColumns"),
    fields: SelectColsOptionalSchema.describe("Alias for selectColumns"),
    columnNames: SelectColsOptionalSchema.describe("Alias for selectColumns"),
    selectColumn: SelectColsOptionalSchema.describe("Alias for selectColumns"),
    ...statsWhereFields,
  })
  .strict();

export const TopNPostPreprocessSchema = TopNSchema.extend({
  table: z
    .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
    .describe("Table name"),
  column: z
    .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
    .describe("Column to rank"),
  n: z
    .preprocess(
      coerceStatsNumber,
      z.number().int().min(1).max(1000).optional().default(10),
    )
    .describe("Number of top values (1-1000, default: 10)"),
  orderDirection: z
    .preprocess(
      coerceTopNOrderDirection,
      z.enum(["asc", "desc"]).optional().default("desc"),
    )
    .describe("Order direction: 'asc' or 'desc' (default: 'desc')"),
}).strict();

export const TopNValidationSchema = z.preprocess(
  preprocessTopNInput,
  TopNPostPreprocessSchema,
);

export const DistinctValuesSchema = z
  .object({
    ...statsTableAliasFields,
    ...statsSingleColumnAliasFields,
    column: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Column to get distinct values"),
    limit: LimitIntOptionalSchema.describe(
      "Maximum number of distinct values to return (1-1000, default: 100)",
    ),
    n: LimitIntOptionalSchema.describe("Alias for limit"),
    top: LimitIntOptionalSchema.describe("Alias for limit"),
    count: LimitIntOptionalSchema.describe("Alias for limit"),
    max: LimitIntOptionalSchema.describe("Alias for limit"),
    maxResults: LimitIntOptionalSchema.describe("Alias for limit"),
    maxRows: LimitIntOptionalSchema.describe("Alias for limit"),
    ...statsWhereFields,
  })
  .strict();

export const DistinctPostPreprocessSchema = DistinctValuesSchema.extend({
  table: z
    .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
    .describe("Table name"),
  column: z
    .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
    .describe("Column to get distinct values"),
  limit: z
    .preprocess(
      coerceStatsNumber,
      z.number().int().min(1).max(1000).optional().default(100),
    )
    .describe(
      "Maximum number of distinct values to return (1-1000, default: 100)",
    ),
}).strict();

export const DistinctValuesValidationSchema = z.preprocess(
  preprocessDistinctInput,
  DistinctPostPreprocessSchema,
);

export type TopNInput = z.infer<typeof TopNValidationSchema>;
export type DistinctValuesInput = z.infer<typeof DistinctValuesValidationSchema>;
