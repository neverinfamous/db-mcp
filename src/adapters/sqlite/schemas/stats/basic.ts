import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { unwrapSingleStatsValue } from "./basic-count-codemode-preprocess.js";
import { preprocessSummaryDirectParams } from "./summary-direct-preprocess.js";
import {
  preprocessSummaryCodeModeInput,
  preprocessSummaryInput,
} from "./summary-preprocess.js";
import {
  CodeModeOptString,
  coerceSelectColumns,
  DirectSelectColsArray,
  directTableAliasFields,
  directWhereFields,
  DistinctPostPreprocessSchema,
  DistinctValuesCodeModeValidationSchema,
  DistinctValuesSchema,
  DistinctValuesValidationSchema,
  preprocessDistinctCodeModeInput,
  preprocessDistinctDirectParams,
  preprocessDistinctInput,
  preprocessTopNCodeModeInput,
  preprocessTopNDirectParams,
  preprocessTopNInput,
  SelectColsOptionalSchema,
  StatsDistinctOutputSchema,
  StatsTopNOutputSchema,
  statsTableAliasFields,
  TopNCodeModeValidationSchema,
  TopNPostPreprocessSchema,
  TopNSchema,
  TopNValidationSchema,
  type DistinctValuesInput,
  type TopNInput,
} from "./topn-and-distinct.js";

export {
  BasicStatsSchema,
  BasicStatsDirectPostPreprocessSchema,
  BasicStatsValidationSchema,
  BasicStatsCodeModePostPreprocessSchema,
  BasicStatsCodeModeValidationSchema,
  StatsBasicOutputSchema,
  StatsCountOutputSchema,
  StatsCountSchema,
  StatsCountDirectPostPreprocessSchema,
  StatsCountValidationSchema,
  StatsCountCodeModePostPreprocessSchema,
  StatsCountCodeModeValidationSchema,
  preprocessBasicStatsDirectParams,
  preprocessStatsCountDirectParams,
  preprocessStatsDirectBase,
  preprocessBasicStatsInput,
  preprocessStatsCountInput,
  type BasicStatsInput,
  type StatsCountInput,
} from "./basic-and-count.js";

export {
  GroupByStatsSchema,
  GroupByStatsValidationSchema,
  GroupByStatsCodeModeValidationSchema,
  StatsGroupByOutputSchema,
  preprocessGroupByStatsDirectParams,
  preprocessGroupByStatsCodeModeInput,
  preprocessGroupByStatsInput,
  type GroupByStatsInput,
} from "./groupby-and-histogram.js";

export {
  coerceSelectColumns,
  DistinctPostPreprocessSchema,
  DistinctValuesCodeModeValidationSchema,
  DistinctValuesSchema,
  DistinctValuesValidationSchema,
  preprocessDistinctCodeModeInput,
  preprocessDistinctDirectParams,
  preprocessDistinctInput,
  preprocessSummaryCodeModeInput,
  preprocessSummaryDirectParams,
  preprocessSummaryInput,
  preprocessTopNCodeModeInput,
  preprocessTopNDirectParams,
  preprocessTopNInput,
  StatsDistinctOutputSchema,
  StatsTopNOutputSchema,
  TopNCodeModeValidationSchema,
  TopNPostPreprocessSchema,
  TopNSchema,
  TopNValidationSchema,
  type DistinctValuesInput,
  type TopNInput,
};

/**
 * Integer aggregates outside ±(2^53 - 1) are returned as exact decimal strings
 * to avoid IEEE-754 precision loss; all other values are plain numbers.
 */
const ExactNumericSchema = z.union([z.number(), z.string()]);

export const StatsSummaryOutputSchema = z
  .object({
    success: z.boolean(),
    table: z.string().optional(),
    summaries: z
      .array(
        z.object({
          column: z.string(),
          count: z.number().optional(),
          avg: z.number().nullable().optional(),
          min: ExactNumericSchema.nullable().optional(),
          max: ExactNumericSchema.nullable().optional(),
          error: z.string().optional(),
        }),
      )
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

// [INVARIANT] Keep registration schema as a top-level ZodObject (.strict())
// without top-level z.preprocess, required fields, field-level .default(...),
// or Code Mode coercers so MCP tools/list exposes all properties and
// additionalProperties: false without rejecting or clobbering aliases.
export const SummaryStatsSchema = z
  .object({
    ...directTableAliasFields,
    columns: DirectSelectColsArray.describe(
      "Columns to summarize (default: all numeric)",
    ),
    column: DirectSelectColsArray.describe("Alias for columns"),
    columnName: DirectSelectColsArray.describe("Alias for columns"),
    col: DirectSelectColsArray.describe("Alias for columns"),
    cols: DirectSelectColsArray.describe("Alias for columns"),
    columnNames: DirectSelectColsArray.describe("Alias for columns"),
    fields: DirectSelectColsArray.describe("Alias for columns"),
    field: DirectSelectColsArray.describe("Alias for columns"),
    selectColumns: DirectSelectColsArray.describe("Alias for columns"),
    selectColumn: DirectSelectColsArray.describe("Alias for columns"),
    returnColumns: DirectSelectColsArray.describe("Alias for columns"),
    select: DirectSelectColsArray.describe("Alias for columns"),
    includeColumns: DirectSelectColsArray.describe("Alias for columns"),
    ...directWhereFields,
  })
  .strict();

/** Direct MCP handler validation schema for `sqlite_stats_summary`. */
export const SummaryStatsValidationSchema = z.preprocess(
  preprocessSummaryDirectParams,
  SummaryStatsSchema.extend({
    table: z.string().trim().min(1).describe("Table name"),
  }).strict(),
);

export const SummaryPostPreprocessSchema = SummaryStatsSchema.extend({
  ...statsTableAliasFields,
  table: z
    .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
    .describe("Table name"),
  columns: SelectColsOptionalSchema.describe(
    "Columns to summarize (default: all numeric)",
  ),
  column: SelectColsOptionalSchema.describe("Alias for columns"),
  columnName: SelectColsOptionalSchema.describe("Alias for columns"),
  col: SelectColsOptionalSchema.describe("Alias for columns"),
  cols: SelectColsOptionalSchema.describe("Alias for columns"),
  columnNames: SelectColsOptionalSchema.describe("Alias for columns"),
  fields: SelectColsOptionalSchema.describe("Alias for columns"),
  field: SelectColsOptionalSchema.describe("Alias for columns"),
  selectColumns: SelectColsOptionalSchema.describe("Alias for columns"),
  selectColumn: SelectColsOptionalSchema.describe("Alias for columns"),
  returnColumns: SelectColsOptionalSchema.describe("Alias for columns"),
  select: SelectColsOptionalSchema.describe("Alias for columns"),
  includeColumns: SelectColsOptionalSchema.describe("Alias for columns"),
  whereClause: CodeModeOptString.describe("Deprecated: Use conditions instead"),
}).strict();

/** Code Mode handler validation schema for `sqlite_stats_summary`. */
export const SummaryStatsCodeModeValidationSchema = z.preprocess(
  preprocessSummaryCodeModeInput,
  SummaryPostPreprocessSchema,
);

export type SummaryStatsInput = z.infer<typeof SummaryStatsValidationSchema>;

