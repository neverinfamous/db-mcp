/**
 * Schemas for sqlite_stats_top_n and sqlite_stats_distinct
 *
 * Dual-schema architecture:
 * - `TopNSchema` / `DistinctValuesSchema`: top-level `.strict()` ZodObjects
 *   without top-level `z.preprocess`, field-level `.default(...)`, or Code Mode
 *   coercers, preserving full MCP `tools/list` JSON Schema property exposure
 *   and `additionalProperties: false` without clobbering aliases or accepting
 *   Code Mode coercions over direct MCP.
 * - `TopNValidationSchema` / `DistinctValuesValidationSchema`: Direct MCP
 *   handler-side validation schemas rejecting containers/non-plain/snake_case
 *   inputs and resolving documented aliases literally.
 * - `TopNCodeModeValidationSchema` / `DistinctValuesCodeModeValidationSchema`:
 *   Code Mode handler-side validation schemas resolving snake_case keys,
 *   tuple/Map/Set inputs, scalar/string/CSV coercions, and dotted
 *   `table.column` shorthands.
 */

import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { WhereConditionSchema, normalizeConditions } from "../where.js";
import {
  INVALID_STATS_INPUT,
  coerceDirectStatsRegistrationConditions,
  hasDeepDirtyStatsValue,
  statsDirectNullToUndefined,
} from "./basic-count-direct-preprocess.js";
import {
  shieldNormalizedConditions,
  shieldSymbol,
} from "./percentile-corr-dirty-guards.js";
import {
  statsNullToUndefined,
  unwrapSingleStatsValue,
} from "./basic-count-codemode-preprocess.js";
import {
  preprocessDistinctDirectParams,
  preprocessTopNDirectParams,
} from "./topn-distinct-direct-preprocess.js";
import {
  coerceSelectColumns,
  coerceStatsNumber,
  coerceTopNOrderDirection,
  preprocessDistinctCodeModeInput,
  preprocessTopNCodeModeInput,
} from "./topn-distinct-codemode-preprocess.js";

export {
  coerceSelectColumns,
  preprocessDistinctCodeModeInput,
  preprocessDistinctDirectParams,
  preprocessDistinctCodeModeInput as preprocessDistinctInput,
  preprocessTopNCodeModeInput,
  preprocessTopNDirectParams,
  preprocessTopNCodeModeInput as preprocessTopNInput,
};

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

const shieldDirectNullOrSymbol = (v: unknown): unknown =>
  shieldSymbol(statsDirectNullToUndefined(v));

const shieldCodeModeString = (v: unknown): unknown =>
  shieldSymbol(unwrapSingleStatsValue(v));

const shieldCodeModeOptString = (v: unknown): unknown =>
  shieldSymbol(statsNullToUndefined(v));

const shieldCodeModeNumber = (v: unknown): unknown =>
  shieldSymbol(coerceStatsNumber(v));

const shieldCodeModeConditions = (v: unknown): unknown =>
  shieldNormalizedConditions(v, normalizeConditions);

export const DirectOptString = z.preprocess(
  shieldDirectNullOrSymbol,
  z.string().optional(),
);
export const DirectLimitInt = z.preprocess(
  shieldDirectNullOrSymbol,
  z.number().int().min(1).max(1000).optional(),
);
const DirectOrderDirEnum = z.preprocess(
  shieldDirectNullOrSymbol,
  z.enum(["asc", "desc"]).optional(),
);
const coerceDirectSelectColsRegistration = (v: unknown): unknown => {
  if (v === null || v === undefined) {
    return undefined;
  }
  if (hasDeepDirtyStatsValue(v, false)) {
    return false;
  }
  return v;
};

export const DirectSelectColsArray = z.preprocess(
  coerceDirectSelectColsRegistration,
  z.array(z.string().trim().min(1)).min(1).max(100).optional(),
);

export const CodeModeOptString = z.preprocess(
  shieldCodeModeOptString,
  z.string().optional(),
);

export const directTableAliasFields = {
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

export const directSingleColumnAliasFields = {
  column: DirectOptString.describe("Column name"),
  columnName: DirectOptString.describe("Alias for column"),
  col: DirectOptString.describe("Alias for column"),
  field: DirectOptString.describe("Alias for column"),
  valueColumn: DirectOptString.describe("Alias for column"),
  targetColumn: DirectOptString.describe("Alias for column"),
};

export const directWhereFields = {
  conditions: z
    .preprocess(normalizeConditions, z.array(WhereConditionSchema).optional())
    .describe("Optional WHERE conditions"),
  condition: z.unknown().optional().describe("Alias for conditions"),
  filter: z.unknown().optional().describe("Alias for conditions"),
  whereClause: DirectOptString.describe("Deprecated: Use conditions instead"),
  where: z
    .unknown()
    .optional()
    .describe("Alias for whereClause or conditions"),
};

// Shared table/schema alias fields used by Code Mode post-preprocess stats/window schemas
export const statsTableAliasFields = {
  table: CodeModeOptString.describe("Table name"),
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

export const statsSingleColumnAliasFields = {
  column: CodeModeOptString.describe("Column name"),
  columnName: CodeModeOptString.describe("Alias for column"),
  col: CodeModeOptString.describe("Alias for column"),
  field: CodeModeOptString.describe("Alias for column"),
  valueColumn: CodeModeOptString.describe("Alias for column"),
  targetColumn: CodeModeOptString.describe("Alias for column"),
};

export const statsWhereFields = directWhereFields;

export const LimitIntOptionalSchema = z.preprocess(
  shieldCodeModeNumber,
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
// without top-level z.preprocess, field-level .default(...), or Code Mode
// coercers so MCP tools/list exposes all properties and additionalProperties: false.
export const TopNSchema = z
  .object({
    ...directTableAliasFields,
    ...directSingleColumnAliasFields,
    column: DirectOptString.describe("Column to rank"),
    n: DirectLimitInt.describe("Number of top values (1-1000, default: 10)"),
    limit: DirectLimitInt.describe("Alias for n"),
    top: DirectLimitInt.describe("Alias for n"),
    count: DirectLimitInt.describe("Alias for n"),
    max: DirectLimitInt.describe("Alias for n"),
    maxResults: DirectLimitInt.describe("Alias for n"),
    maxRows: DirectLimitInt.describe("Alias for n"),
    orderDirection: DirectOrderDirEnum.describe(
      "Order direction: 'asc' or 'desc' (default: 'desc')",
    ),
    direction: DirectOrderDirEnum.describe("Alias for orderDirection"),
    order: DirectOrderDirEnum.describe("Alias for orderDirection"),
    sort: DirectOrderDirEnum.describe("Alias for orderDirection"),
    sortOrder: DirectOrderDirEnum.describe("Alias for orderDirection"),
    sortDirection: DirectOrderDirEnum.describe("Alias for orderDirection"),
    dir: DirectOrderDirEnum.describe("Alias for orderDirection"),
    selectColumns: DirectSelectColsArray.describe(
      "Columns to include in result (default: all non-long-content columns)",
    ),
    columns: DirectSelectColsArray.describe("Alias for selectColumns"),
    includeColumns: DirectSelectColsArray.describe("Alias for selectColumns"),
    select: DirectSelectColsArray.describe("Alias for selectColumns"),
    returnColumns: DirectSelectColsArray.describe("Alias for selectColumns"),
    cols: DirectSelectColsArray.describe("Alias for selectColumns"),
    fields: DirectSelectColsArray.describe("Alias for selectColumns"),
    columnNames: DirectSelectColsArray.describe("Alias for selectColumns"),
    selectColumn: DirectSelectColsArray.describe("Alias for selectColumns"),
    ...directWhereFields,
    conditions: z
      .preprocess(
        coerceDirectStatsRegistrationConditions,
        z.array(WhereConditionSchema).optional(),
      )
      .describe("Optional WHERE conditions"),
  })
  .strict();

export const TopNDirectPostPreprocessSchema = TopNSchema.extend({
  table: z
    .preprocess(shieldSymbol, z.string().trim().min(1))
    .describe("Table name"),
  column: z
    .preprocess(shieldSymbol, z.string().trim().min(1))
    .describe("Column to rank"),
  n: z
    .preprocess(
      shieldDirectNullOrSymbol,
      z.number().int().min(1).max(1000).optional().default(10),
    )
    .describe("Number of top values (1-1000, default: 10)"),
  orderDirection: z
    .preprocess(
      shieldDirectNullOrSymbol,
      z.enum(["asc", "desc"]).optional().default("desc"),
    )
    .describe("Order direction: 'asc' or 'desc' (default: 'desc')"),
}).strict();

/** Direct MCP handler validation schema for `sqlite_stats_top_n`. */
export const TopNValidationSchema = buildValidatedPreprocessSchema(
  preprocessTopNDirectParams,
  INVALID_STATS_INPUT,
  TopNDirectPostPreprocessSchema,
);

export const TopNPostPreprocessSchema = TopNSchema.extend({
  ...statsTableAliasFields,
  ...statsSingleColumnAliasFields,
  table: z
    .preprocess(shieldCodeModeString, z.string().trim().min(1))
    .describe("Table name"),
  column: z
    .preprocess(shieldCodeModeString, z.string().trim().min(1))
    .describe("Column to rank"),
  n: z
    .preprocess(
      shieldCodeModeNumber,
      z.number().int().min(1).max(1000).optional().default(10),
    )
    .describe("Number of top values (1-1000, default: 10)"),
  limit: LimitIntOptionalSchema.describe("Alias for n"),
  top: LimitIntOptionalSchema.describe("Alias for n"),
  count: LimitIntOptionalSchema.describe("Alias for n"),
  max: LimitIntOptionalSchema.describe("Alias for n"),
  maxResults: LimitIntOptionalSchema.describe("Alias for n"),
  maxRows: LimitIntOptionalSchema.describe("Alias for n"),
  orderDirection: z
    .preprocess(
      coerceTopNOrderDirection,
      z.enum(["asc", "desc"]).optional().default("desc"),
    )
    .describe("Order direction: 'asc' or 'desc' (default: 'desc')"),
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
  includeColumns: SelectColsOptionalSchema.describe("Alias for selectColumns"),
  select: SelectColsOptionalSchema.describe("Alias for selectColumns"),
  returnColumns: SelectColsOptionalSchema.describe("Alias for selectColumns"),
  cols: SelectColsOptionalSchema.describe("Alias for selectColumns"),
  fields: SelectColsOptionalSchema.describe("Alias for selectColumns"),
  columnNames: SelectColsOptionalSchema.describe("Alias for selectColumns"),
  selectColumn: SelectColsOptionalSchema.describe("Alias for selectColumns"),
  conditions: z
    .preprocess(
      shieldCodeModeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: CodeModeOptString.describe("Deprecated: Use conditions instead"),
}).strict();

/** Code Mode handler validation schema for `sqlite_stats_top_n`. */
export const TopNCodeModeValidationSchema = buildValidatedPreprocessSchema(
  preprocessTopNCodeModeInput,
  INVALID_STATS_INPUT,
  TopNPostPreprocessSchema,
);

export const DistinctValuesSchema = z
  .object({
    ...directTableAliasFields,
    ...directSingleColumnAliasFields,
    column: DirectOptString.describe("Column to get distinct values"),
    limit: DirectLimitInt.describe(
      "Maximum number of distinct values to return (1-1000, default: 100)",
    ),
    n: DirectLimitInt.describe("Alias for limit"),
    top: DirectLimitInt.describe("Alias for limit"),
    count: DirectLimitInt.describe("Alias for limit"),
    max: DirectLimitInt.describe("Alias for limit"),
    maxResults: DirectLimitInt.describe("Alias for limit"),
    maxRows: DirectLimitInt.describe("Alias for limit"),
    ...directWhereFields,
    conditions: z
      .preprocess(
        coerceDirectStatsRegistrationConditions,
        z.array(WhereConditionSchema).optional(),
      )
      .describe("Optional WHERE conditions"),
  })
  .strict();

export const DistinctDirectPostPreprocessSchema = DistinctValuesSchema.extend({
  table: z
    .preprocess(shieldSymbol, z.string().trim().min(1))
    .describe("Table name"),
  column: z
    .preprocess(shieldSymbol, z.string().trim().min(1))
    .describe("Column to get distinct values"),
  limit: z
    .preprocess(
      shieldDirectNullOrSymbol,
      z.number().int().min(1).max(1000).optional().default(100),
    )
    .describe(
      "Maximum number of distinct values to return (1-1000, default: 100)",
    ),
}).strict();

/** Direct MCP handler validation schema for `sqlite_stats_distinct`. */
export const DistinctValuesValidationSchema = buildValidatedPreprocessSchema(
  preprocessDistinctDirectParams,
  INVALID_STATS_INPUT,
  DistinctDirectPostPreprocessSchema,
);

export const DistinctPostPreprocessSchema = DistinctValuesSchema.extend({
  ...statsTableAliasFields,
  ...statsSingleColumnAliasFields,
  table: z
    .preprocess(shieldCodeModeString, z.string().trim().min(1))
    .describe("Table name"),
  column: z
    .preprocess(shieldCodeModeString, z.string().trim().min(1))
    .describe("Column to get distinct values"),
  limit: z
    .preprocess(
      shieldCodeModeNumber,
      z.number().int().min(1).max(1000).optional().default(100),
    )
    .describe(
      "Maximum number of distinct values to return (1-1000, default: 100)",
    ),
  n: LimitIntOptionalSchema.describe("Alias for limit"),
  top: LimitIntOptionalSchema.describe("Alias for limit"),
  count: LimitIntOptionalSchema.describe("Alias for limit"),
  max: LimitIntOptionalSchema.describe("Alias for limit"),
  maxResults: LimitIntOptionalSchema.describe("Alias for limit"),
  maxRows: LimitIntOptionalSchema.describe("Alias for limit"),
  conditions: z
    .preprocess(
      shieldCodeModeConditions,
      z.array(WhereConditionSchema).optional(),
    )
    .describe("Optional WHERE conditions"),
  whereClause: CodeModeOptString.describe("Deprecated: Use conditions instead"),
}).strict();

/** Code Mode handler validation schema for `sqlite_stats_distinct`. */
export const DistinctValuesCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessDistinctCodeModeInput,
    INVALID_STATS_INPUT,
    DistinctPostPreprocessSchema,
  );

export type TopNInput = z.infer<typeof TopNValidationSchema>;
export type DistinctValuesInput = z.infer<typeof DistinctValuesValidationSchema>;
