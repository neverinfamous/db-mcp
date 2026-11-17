import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { unwrapSingleStatsValue } from "./basic-count-preprocess.js";
import { preprocessSummaryInput } from "./summary-preprocess.js";
import {
  coerceSelectColumns,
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
  statsWhereFields,
  TopNCodeModeValidationSchema,
  TopNPostPreprocessSchema,
  TopNSchema,
  TopNValidationSchema,
  type DistinctValuesInput,
  type TopNInput,
} from "./topn-and-distinct.js";

export {
  BasicStatsSchema,
  BasicStatsValidationSchema,
  BasicStatsCodeModeValidationSchema,
  StatsBasicOutputSchema,
  StatsCountOutputSchema,
  StatsCountSchema,
  StatsCountValidationSchema,
  StatsCountCodeModeValidationSchema,
  preprocessBasicStatsDirectParams,
  preprocessStatsCountDirectParams,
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
// without top-level z.preprocess, required fields, or field-level .default(...)
// so MCP tools/list exposes all properties and additionalProperties: false
// without rejecting or clobbering aliases during MCP SDK pre-handler parsing.
export const SummaryStatsSchema = z
  .object({
    ...statsTableAliasFields,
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
    ...statsWhereFields,
  })
  .strict();

export const SummaryPostPreprocessSchema = SummaryStatsSchema.extend({
  table: z
    .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
    .describe("Table name"),
}).strict();

export const SummaryStatsValidationSchema = z.preprocess(
  preprocessSummaryInput,
  SummaryPostPreprocessSchema,
);

export type SummaryStatsInput = z.infer<typeof SummaryStatsValidationSchema>;

