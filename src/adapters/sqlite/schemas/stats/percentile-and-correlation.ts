/**
 * Schemas for sqlite_stats_percentile and sqlite_stats_correlation
 *
 * Dual-schema architecture:
 * - `PercentileSchema` / `CorrelationSchema`: top-level `.strict()` ZodObjects
 *   without top-level `z.preprocess`, field-level `.default(...)`, or Code Mode
 *   coercers, preserving full MCP `tools/list` JSON Schema property exposure
 *   and `additionalProperties: false` without clobbering aliases or accepting
 *   Code Mode coercions over direct MCP.
 * - `PercentileValidationSchema` / `CorrelationValidationSchema`: Direct MCP
 *   handler-side validation schemas rejecting containers/non-plain/snake_case
 *   inputs and resolving documented aliases literally.
 * - `PercentileCodeModeValidationSchema` / `CorrelationCodeModeValidationSchema`:
 *   Code Mode handler-side validation schemas resolving snake_case keys,
 *   tuple/Map/Set/TypedArray inputs, scalar coercions, and dotted `table.column`
 *   shorthands.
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
  preprocessCorrelationDirectBase,
  preprocessCorrelationDirectParams,
  preprocessPercentileDirectBase,
  preprocessPercentileDirectParams,
} from "./percentile-corr-direct-preprocess.js";
import {
  shieldArraySymbols,
  shieldNormalizedConditions,
  shieldSymbol,
} from "./percentile-corr-dirty-guards.js";
import {
  coerceCorrelationColumnsField,
  coercePercentilesOptional,
  coerceStatsNumber,
  preprocessCorrelationCodeModeInput,
  preprocessCorrelationCodeModePreSplit,
  preprocessCorrelationInput,
  preprocessCorrelationPreSplit,
  preprocessPercentileCodeModeInput,
  preprocessPercentileInput,
} from "./percentile-corr-preprocess.js";

export {
  preprocessCorrelationCodeModeInput,
  preprocessCorrelationCodeModePreSplit,
  preprocessCorrelationDirectBase,
  preprocessCorrelationDirectParams,
  preprocessCorrelationInput,
  preprocessCorrelationPreSplit,
  preprocessPercentileCodeModeInput,
  preprocessPercentileDirectBase,
  preprocessPercentileDirectParams,
  preprocessPercentileInput,
};

export const StatsPercentileOutputSchema = z
  .object({
    success: z.boolean(),
    column: z.string().optional(),
    count: z.number().optional(),
    percentiles: z
      .array(
        z.object({
          percentile: z.number(),
          value: z.number().nullable(),
        }),
      )
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const StatsCorrelationOutputSchema = z
  .object({
    success: z.boolean(),
    column1: z.string().optional(),
    column2: z.string().optional(),
    n: z.number().optional(),
    sampleSize: z.number().optional(),
    correlation: z.number().nullable().optional(),
    strength: z.string().optional(),
    direction: z.string().optional(),
    message: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

const shieldDirectNullOrSymbol = (v: unknown): unknown =>
  shieldSymbol(statsDirectNullToUndefined(v));

const shieldDirectArraySymbols = (v: unknown): unknown =>
  shieldArraySymbols(statsDirectNullToUndefined(v));

const shieldCodeModeString = (v: unknown): unknown =>
  shieldSymbol(unwrapSingleStatsValue(v));

const shieldCodeModeOptString = (v: unknown): unknown =>
  shieldSymbol(statsNullToUndefined(v));

const shieldCodeModePercentiles = (v: unknown): unknown =>
  shieldArraySymbols(coercePercentilesOptional(v));

const shieldCodeModeNumber = (v: unknown): unknown =>
  shieldSymbol(coerceStatsNumber(v));

const shieldCodeModeCorrelationColumns = (v: unknown): unknown =>
  shieldArraySymbols(coerceCorrelationColumnsField(v));

const shieldCodeModeConditions = (v: unknown): unknown =>
  shieldNormalizedConditions(v, normalizeConditions);

const DirectOptString = z.preprocess(
  shieldDirectNullOrSymbol,
  z.string().optional(),
);
const DirectPercentilesArray = z.preprocess(
  shieldDirectArraySymbols,
  z.array(z.number().min(0).max(100)).min(1).max(100).optional(),
);
const DirectColumnsArray = z.preprocess(
  shieldDirectArraySymbols,
  z.array(z.string()).optional(),
);

const CodeModeOptString = z.preprocess(
  shieldCodeModeOptString,
  z.string().optional(),
);
const CodeModePercentilesArray = z.preprocess(
  shieldCodeModePercentiles,
  z
    .array(z.preprocess(shieldCodeModeNumber, z.number().min(0).max(100)))
    .min(1)
    .max(100)
    .optional(),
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

const percentileAliasFields = {
  percentiles: DirectPercentilesArray.describe(
    "Percentiles to compute (0-100, default: [25, 50, 75])",
  ),
  percentile: DirectPercentilesArray.describe("Alias for percentiles"),
  p: DirectPercentilesArray.describe("Alias for percentiles"),
  pct: DirectPercentilesArray.describe("Alias for percentiles"),
  pcts: DirectPercentilesArray.describe("Alias for percentiles"),
  pts: DirectPercentilesArray.describe("Alias for percentiles"),
  q: DirectPercentilesArray.describe("Alias for percentiles"),
  quantile: DirectPercentilesArray.describe("Alias for percentiles"),
  quantiles: DirectPercentilesArray.describe("Alias for percentiles"),
};

const codeModePercentileAliasFields = {
  percentile: CodeModePercentilesArray.describe("Alias for percentiles"),
  p: CodeModePercentilesArray.describe("Alias for percentiles"),
  pct: CodeModePercentilesArray.describe("Alias for percentiles"),
  pcts: CodeModePercentilesArray.describe("Alias for percentiles"),
  pts: CodeModePercentilesArray.describe("Alias for percentiles"),
  q: CodeModePercentilesArray.describe("Alias for percentiles"),
  quantile: CodeModePercentilesArray.describe("Alias for percentiles"),
  quantiles: CodeModePercentilesArray.describe("Alias for percentiles"),
};

const correlationCol1Fields = {
  column1: DirectOptString.describe("First numeric column"),
  col1: DirectOptString.describe("Alias for column1"),
  columnName1: DirectOptString.describe("Alias for column1"),
  column1Name: DirectOptString.describe("Alias for column1"),
  field1: DirectOptString.describe("Alias for column1"),
  targetColumn1: DirectOptString.describe("Alias for column1"),
  xColumn: DirectOptString.describe("Alias for column1"),
  xColumnName: DirectOptString.describe("Alias for column1"),
  columnX: DirectOptString.describe("Alias for column1"),
  colX: DirectOptString.describe("Alias for column1"),
  x: DirectOptString.describe("Alias for column1"),
};

const correlationCol2Fields = {
  column2: DirectOptString.describe("Second numeric column"),
  col2: DirectOptString.describe("Alias for column2"),
  columnName2: DirectOptString.describe("Alias for column2"),
  column2Name: DirectOptString.describe("Alias for column2"),
  field2: DirectOptString.describe("Alias for column2"),
  targetColumn2: DirectOptString.describe("Alias for column2"),
  yColumn: DirectOptString.describe("Alias for column2"),
  yColumnName: DirectOptString.describe("Alias for column2"),
  columnY: DirectOptString.describe("Alias for column2"),
  colY: DirectOptString.describe("Alias for column2"),
  y: DirectOptString.describe("Alias for column2"),
};

const codeModeCorrelationCol1AliasFields = {
  col1: CodeModeOptString.describe("Alias for column1"),
  columnName1: CodeModeOptString.describe("Alias for column1"),
  column1Name: CodeModeOptString.describe("Alias for column1"),
  field1: CodeModeOptString.describe("Alias for column1"),
  targetColumn1: CodeModeOptString.describe("Alias for column1"),
  xColumn: CodeModeOptString.describe("Alias for column1"),
  xColumnName: CodeModeOptString.describe("Alias for column1"),
  columnX: CodeModeOptString.describe("Alias for column1"),
  colX: CodeModeOptString.describe("Alias for column1"),
  x: CodeModeOptString.describe("Alias for column1"),
};

const codeModeCorrelationCol2AliasFields = {
  col2: CodeModeOptString.describe("Alias for column2"),
  columnName2: CodeModeOptString.describe("Alias for column2"),
  column2Name: CodeModeOptString.describe("Alias for column2"),
  field2: CodeModeOptString.describe("Alias for column2"),
  targetColumn2: CodeModeOptString.describe("Alias for column2"),
  yColumn: CodeModeOptString.describe("Alias for column2"),
  yColumnName: CodeModeOptString.describe("Alias for column2"),
  columnY: CodeModeOptString.describe("Alias for column2"),
  colY: CodeModeOptString.describe("Alias for column2"),
  y: CodeModeOptString.describe("Alias for column2"),
};

// [INVARIANT] Keep registration schemas as top-level ZodObjects (.strict())
// without top-level z.preprocess, field-level .default(...), or Code Mode
// coercers so MCP tools/list exposes all properties and additionalProperties: false.
export const PercentileSchema = z
  .object({
    ...statsTableAliasFields,
    column: DirectOptString.describe("Numeric column"),
    columnName: DirectOptString.describe("Alias for column"),
    col: DirectOptString.describe("Alias for column"),
    field: DirectOptString.describe("Alias for column"),
    valueColumn: DirectOptString.describe("Alias for column"),
    targetColumn: DirectOptString.describe("Alias for column"),
    ...percentileAliasFields,
    ...statsWhereFields,
  })
  .strict();

export const PercentileDirectPostPreprocessSchema = PercentileSchema.extend({
  table: z.preprocess(shieldSymbol, z.string().trim().min(1)).describe("Table name"),
  column: z.preprocess(shieldSymbol, z.string().trim().min(1)).describe("Numeric column"),
  percentiles: z
    .preprocess(
      shieldDirectArraySymbols,
      z
        .array(z.number().min(0).max(100))
        .min(1)
        .max(100)
        .optional()
        .default([25, 50, 75]),
    )
    .describe("Percentiles to compute (0-100, default: [25, 50, 75])"),
}).strict();

/** Direct MCP handler validation schema for `sqlite_stats_percentile`. */
export const PercentileValidationSchema = buildValidatedPreprocessSchema(
  preprocessPercentileDirectParams,
  INVALID_STATS_INPUT,
  PercentileDirectPostPreprocessSchema,
);

export const PercentileCodeModePostPreprocessSchema = PercentileSchema.extend({
  ...codeModeTableAliasFields,
  table: z
    .preprocess(shieldCodeModeString, z.string().trim().min(1))
    .describe("Table name"),
  column: z
    .preprocess(shieldCodeModeString, z.string().trim().min(1))
    .describe("Numeric column"),
  columnName: CodeModeOptString.describe("Alias for column"),
  col: CodeModeOptString.describe("Alias for column"),
  field: CodeModeOptString.describe("Alias for column"),
  valueColumn: CodeModeOptString.describe("Alias for column"),
  targetColumn: CodeModeOptString.describe("Alias for column"),
  ...codeModePercentileAliasFields,
  percentiles: z
    .preprocess(
      shieldCodeModePercentiles,
      z
        .array(z.preprocess(shieldCodeModeNumber, z.number().min(0).max(100)))
        .min(1)
        .max(100)
        .optional()
        .default([25, 50, 75]),
    )
    .describe("Percentiles to compute (0-100, default: [25, 50, 75])"),
  conditions: z
    .preprocess(
      shieldCodeModeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: CodeModeOptString.describe("Deprecated: Use conditions instead"),
}).strict();

/** Code Mode handler validation schema for `sqlite_stats_percentile`. */
export const PercentileCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessPercentileCodeModeInput,
    INVALID_STATS_INPUT,
    PercentileCodeModePostPreprocessSchema,
  );

export const CorrelationSchema = z
  .object({
    ...statsTableAliasFields,
    ...correlationCol1Fields,
    ...correlationCol2Fields,
    columns: DirectColumnsArray.describe(
      "Two-column tuple shorthand [column1, column2]",
    ),
    cols: DirectColumnsArray.describe("Alias for columns"),
    ...statsWhereFields,
  })
  .strict();

export const CorrelationDirectPostPreprocessSchema = CorrelationSchema.extend({
  table: z.preprocess(shieldSymbol, z.string().trim().min(1)).describe("Table name"),
  column1: z.preprocess(shieldSymbol, z.string().trim().min(1)).describe("First numeric column"),
  column2: z.preprocess(shieldSymbol, z.string().trim().min(1)).describe("Second numeric column"),
  columns: z
    .preprocess(
      shieldDirectArraySymbols,
      z.array(z.string().trim().min(1)).length(2).optional(),
    )
    .describe("Two-column tuple shorthand [column1, column2]"),
  cols: z
    .preprocess(
      shieldDirectArraySymbols,
      z.array(z.string().trim().min(1)).length(2).optional(),
    )
    .describe("Alias for columns"),
}).strict();

/** Direct MCP handler validation schema for `sqlite_stats_correlation`. */
export const CorrelationValidationSchema = buildValidatedPreprocessSchema(
  preprocessCorrelationDirectParams,
  INVALID_STATS_INPUT,
  CorrelationDirectPostPreprocessSchema,
);

export const CorrelationCodeModePostPreprocessSchema =
  CorrelationSchema.extend({
    ...codeModeTableAliasFields,
    ...codeModeCorrelationCol1AliasFields,
    ...codeModeCorrelationCol2AliasFields,
    table: z
      .preprocess(shieldCodeModeString, z.string().trim().min(1))
      .describe("Table name"),
    column1: z
      .preprocess(shieldCodeModeString, z.string().trim().min(1))
      .describe("First numeric column"),
    column2: z
      .preprocess(shieldCodeModeString, z.string().trim().min(1))
      .describe("Second numeric column"),
    columns: z
      .preprocess(
        shieldCodeModeCorrelationColumns,
        z.array(z.string().trim().min(1)).length(2).optional(),
      )
      .describe("Two-column tuple shorthand [column1, column2]"),
    cols: z
      .preprocess(
        shieldCodeModeCorrelationColumns,
        z.array(z.string().trim().min(1)).length(2).optional(),
      )
      .describe("Alias for columns"),
    conditions: z
      .preprocess(
        shieldCodeModeConditions,
        z.array(WhereConditionSchema).optional(),
      )
      .describe("Optional WHERE conditions"),
    whereClause: CodeModeOptString.describe(
      "Deprecated: Use conditions instead",
    ),
  }).strict();

/** Code Mode handler validation schema for `sqlite_stats_correlation`. */
export const CorrelationCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessCorrelationCodeModeInput,
    INVALID_STATS_INPUT,
    CorrelationCodeModePostPreprocessSchema,
  );

export type PercentileInput = z.infer<typeof PercentileValidationSchema>;
export type CorrelationInput = z.infer<typeof CorrelationValidationSchema>;
