/**
 * Dual-Schema Contract & Preprocessing for sqlite_window_lag_lead and sqlite_stats_windowLagLead
 *
 * - `WindowLagLeadSchema`: top-level `.strict()` ZodObject without top-level
 *   `z.preprocess`, required fields, field-level `.default(...)`, or Code Mode
 *   coercions so MCP `tools/list` exposes all 67 properties, descriptions,
 *   and `additionalProperties: false`.
 * - `WindowLagLeadValidationSchema`: Direct MCP validation schema resolving
 *   documented camelCase aliases literally without Code Mode coercions or containers.
 * - `WindowLagLeadCodeModeValidationSchema`: Code Mode validation schema
 *   resolving snake_case aliases, tuple/Map/Set inputs, dotted shorthands,
 *   and `direction` vs `orderDirection` disambiguation.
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
  DirectLagLeadDefaultValueSchema,
  DirectLagLeadDirectionSchema,
  DirectLagLeadOperationSchema,
  preprocessWindowLagLeadDirectBase,
  preprocessWindowLagLeadDirectParams,
} from "./window-lag-lead-direct-preprocess.js";
import {
  WINDOW_LAG_LEAD_ALIAS_MAP,
  WINDOW_LAG_LEAD_SNAKE_ALIAS_MAP,
  coerceLagLeadDefaultValue,
  coerceLagLeadOperation,
  isLagLeadOrderModifier,
  wasLagLeadSelectColumnsSingleString,
} from "./window-lag-lead-coercion.js";
import {
  preprocessWindowLagLeadInput,
  preprocessWindowLagLeadPreSplit,
  unwrapWindowLagLeadCodeModeContainer,
} from "./window-lag-lead-codemode.js";

export {
  WINDOW_LAG_LEAD_ALIAS_MAP,
  WINDOW_LAG_LEAD_SNAKE_ALIAS_MAP,
  coerceLagLeadDefaultValue,
  coerceLagLeadOperation,
  isLagLeadOrderModifier,
  preprocessWindowLagLeadDirectBase,
  preprocessWindowLagLeadDirectParams,
  preprocessWindowLagLeadInput,
  preprocessWindowLagLeadPreSplit,
  unwrapWindowLagLeadCodeModeContainer,
  wasLagLeadSelectColumnsSingleString,
};

const WindowLagLeadCodeModeSelectColsSchema = z.preprocess(
  coerceSelectColumns,
  z.array(z.string().trim().min(1)).min(1).optional(),
);

// [INVARIANT] Top-level `.strict()` ZodObject with no top-level z.preprocess,
// no field-level .default(...), and no Code Mode coercions for strict MCP registration.
export const WindowLagLeadSchema = z
  .object({
    ...directTableAliasFields,
    column: DirectOptString.describe(
      "Column to retrieve LAG (previous) or LEAD (next) value from",
    ),
    col: DirectOptString.describe("Alias for column"),
    columnName: DirectOptString.describe("Alias for column"),
    targetColumn: DirectOptString.describe("Alias for column"),
    valueColumn: DirectOptString.describe("Alias for column"),
    field: DirectOptString.describe("Alias for column"),
    orderBy: DirectOptString.describe("Column(s) to order by"),
    order: DirectOptString.describe("Alias for orderBy"),
    sort: DirectOptString.describe("Alias for orderBy"),
    sortBy: DirectOptString.describe("Alias for orderBy"),
    orderColumn: DirectOptString.describe("Alias for orderBy"),
    sortColumn: DirectOptString.describe("Alias for orderBy"),
    direction: DirectLagLeadDirectionSchema.describe(
      "Window offset direction: 'lag' (previous row, default) or 'lead' (next row)",
    ),
    operation: DirectLagLeadOperationSchema.describe("Alias for direction"),
    type: DirectLagLeadOperationSchema.describe("Alias for direction"),
    method: DirectLagLeadOperationSchema.describe("Alias for direction"),
    function: DirectLagLeadOperationSchema.describe("Alias for direction"),
    func: DirectLagLeadOperationSchema.describe("Alias for direction"),
    mode: DirectLagLeadOperationSchema.describe("Alias for direction"),
    orderDirection: DirectOptString.describe(
      "Optional sort direction modifier for orderBy (e.g., 'ASC', 'DESC')",
    ),
    sortOrder: DirectOptString.describe("Alias for orderDirection"),
    dir: DirectLagLeadDirectionSchema.describe(
      "Alias for direction or orderDirection",
    ),
    offset: DirectRowNumberOffsetInt.describe(
      "Number of rows to look back or ahead (default: 1)",
    ),
    lagOffset: DirectRowNumberOffsetInt.describe("Alias for offset"),
    leadOffset: DirectRowNumberOffsetInt.describe("Alias for offset"),
    step: DirectRowNumberOffsetInt.describe("Alias for offset"),
    shift: DirectRowNumberOffsetInt.describe("Alias for offset"),
    defaultValue: DirectLagLeadDefaultValueSchema.describe(
      "Default value if no previous/next row exists (default: NULL)",
    ),
    default: DirectLagLeadDefaultValueSchema.describe(
      "Alias for defaultValue",
    ),
    fallback: DirectLagLeadDefaultValueSchema.describe(
      "Alias for defaultValue",
    ),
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
    pageOffset: DirectRowNumberOffsetInt.describe(
      "Number of rows to skip for pagination",
    ),
    skip: DirectRowNumberOffsetInt.describe("Alias for pageOffset"),
    ...directWhereFields,
    conditions: z
      .preprocess(
        coerceDirectStatsRegistrationConditions,
        z.array(WhereConditionSchema).optional(),
      )
      .describe("Optional WHERE conditions"),
  })
  .strict();

export const WindowLagLeadDirectPostPreprocessSchema =
  WindowLagLeadSchema.extend({
    table: DirectWindowIdentifierSchema.describe("Table name"),
    column: DirectWindowIdentifierSchema.describe(
      "Column to retrieve LAG (previous) or LEAD (next) value from",
    ),
    orderBy: DirectWindowIdentifierSchema.describe("Column(s) to order by"),
    direction: z
      .preprocess(
        statsDirectNullToUndefined,
        z.enum(["lag", "lead"]).optional().default("lag"),
      )
      .describe(
        "Window offset direction: 'lag' (previous row, default) or 'lead' (next row)",
      ),
    orderDirection: DirectWindowDirectionSchema.describe(
      "Optional sort direction modifier for orderBy (e.g., 'ASC', 'DESC')",
    ),
    offset: z
      .preprocess(
        statsDirectNullToUndefined,
        z.number().int().min(0).optional().default(1),
      )
      .describe("Number of rows to look back or ahead (default: 1)"),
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

/** Direct MCP handler validation schema for `sqlite_window_lag_lead` / `sqlite_stats_windowLagLead`. */
export const WindowLagLeadValidationSchema = buildValidatedPreprocessSchema(
  preprocessWindowLagLeadDirectParams,
  INVALID_STATS_INPUT,
  WindowLagLeadDirectPostPreprocessSchema,
);

export const WindowLagLeadCodeModePostPreprocessSchema =
  WindowLagLeadSchema.extend({
    table: z
      .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
      .describe("Table name"),
    column: z
      .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
      .describe("Column to retrieve LAG (previous) or LEAD (next) value from"),
    orderBy: z
      .preprocess(coerceWindowClauseField, z.string().trim().min(1))
      .describe("Column(s) to order by"),
    direction: z
      .preprocess(
        coerceLagLeadOperation,
        z.enum(["lag", "lead"]).optional().default("lag"),
      )
      .describe(
        "Window offset direction: 'lag' (previous row, default) or 'lead' (next row)",
      ),
    orderDirection: DirectWindowDirectionSchema.describe(
      "Optional sort direction modifier for orderBy (e.g., 'ASC', 'DESC')",
    ),
    offset: z
      .preprocess(
        coerceStatsNumber,
        z.number().int().min(0).optional().default(1),
      )
      .describe("Number of rows to look back or ahead (default: 1)"),
    defaultValue: z
      .preprocess(
        coerceLagLeadDefaultValue,
        z.union([z.string(), z.number(), z.boolean(), z.null()]).optional(),
      )
      .describe(
        "Default value if no previous/next row exists (default: NULL)",
      ),
    partitionBy: z
      .preprocess(coerceWindowClauseField, z.string().trim().min(1).optional())
      .describe("Optional column(s) to partition by"),
    selectColumns: WindowLagLeadCodeModeSelectColsSchema.describe(
      "Columns to include in result (default: up to 10 non-long-content columns)",
    ),
    limit: z
      .preprocess(
        coerceStatsNumber,
        z.number().int().min(1).max(1000).optional().default(20),
      )
      .describe("Maximum rows to return (1-1000, default: 20)"),
    pageOffset: z
      .preprocess(coerceStatsNumber, z.number().int().min(0).optional())
      .describe("Number of rows to skip for pagination"),
    conditions: z
      .preprocess(normalizeConditions, z.array(WhereConditionSchema).optional())
      .describe("Optional WHERE conditions"),
    whereClause: CodeModeOptString.describe("Deprecated: Use conditions instead"),
  }).strict();

export const WindowLagLeadPostPreprocessSchema =
  WindowLagLeadCodeModePostPreprocessSchema;

/** Code Mode handler validation schema for `sqlite_window_lag_lead` / `sqlite_stats_windowLagLead`. */
export const WindowLagLeadCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessWindowLagLeadInput,
    INVALID_STATS_INPUT,
    WindowLagLeadCodeModePostPreprocessSchema,
  );

export type WindowLagLeadInput = z.infer<typeof WindowLagLeadValidationSchema>;
