/**
 * Schemas for sqlite_stats_basic and sqlite_stats_count
 *
 * Dual-schema architecture:
 * - `BasicStatsSchema` / `StatsCountSchema`: top-level `.strict()` ZodObjects
 *   without top-level `z.preprocess`, field-level `.default(...)`, or Code Mode
 *   coercers, preserving full MCP `tools/list` JSON Schema property exposure
 *   and `additionalProperties: false` without clobbering aliases or accepting
 *   Code Mode coercions over direct MCP.
 * - `BasicStatsValidationSchema` / `StatsCountValidationSchema`: Direct MCP
 *   handler-side validation schemas rejecting containers/non-plain/snake_case
 *   inputs and resolving documented aliases literally.
 * - `BasicStatsCodeModeValidationSchema` / `StatsCountCodeModeValidationSchema`:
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
  preprocessBasicStatsDirectParams,
  preprocessStatsCountDirectParams,
  preprocessStatsDirectBase,
  statsDirectNullToUndefined,
} from "./basic-count-direct-preprocess.js";
import {
  coerceCountColumn,
  coerceStatsBoolean,
  preprocessBasicStatsCodeModeInput,
  preprocessStatsCountCodeModeInput,
  unwrapSingleStatsValue,
} from "./basic-count-codemode-preprocess.js";

export {
  preprocessBasicStatsDirectParams,
  preprocessStatsCountDirectParams,
  preprocessStatsDirectBase,
  preprocessBasicStatsCodeModeInput as preprocessBasicStatsInput,
  preprocessStatsCountCodeModeInput as preprocessStatsCountInput,
};

/**
 * Integer aggregates outside ±(2^53 - 1) are returned as exact decimal strings
 * to avoid IEEE-754 precision loss; all other values are plain numbers.
 */
const ExactNumericSchema = z.union([z.number(), z.string()]);

export const StatsBasicOutputSchema = z
  .object({
    success: z.boolean(),
    column: z.string().optional(),
    stats: z
      .object({
        count: z.number(),
        sum: ExactNumericSchema.nullable(),
        avg: z.number().nullable(),
        min: ExactNumericSchema.nullable(),
        max: ExactNumericSchema.nullable(),
        range: ExactNumericSchema.nullable(),
      })
      .optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const StatsCountOutputSchema = z
  .object({
    success: z.boolean(),
    count: z.number().optional(),
    distinct: z.boolean().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

const statsTableAliasFields = {
  table: z
    .preprocess(statsDirectNullToUndefined, z.string().optional())
    .describe("Table name"),
  tableName: z
    .preprocess(statsDirectNullToUndefined, z.string().optional())
    .describe("Alias for table"),
  tbl: z
    .preprocess(statsDirectNullToUndefined, z.string().optional())
    .describe("Alias for table"),
  name: z
    .preprocess(statsDirectNullToUndefined, z.string().optional())
    .describe("Alias for table"),
  schema: z
    .preprocess(statsDirectNullToUndefined, z.string().optional())
    .describe(
      "Optional database schema (e.g., 'main', 'temp', or attached database alias)",
    ),
  database: z
    .preprocess(statsDirectNullToUndefined, z.string().optional())
    .describe("Alias for schema"),
  db: z
    .preprocess(statsDirectNullToUndefined, z.string().optional())
    .describe("Alias for schema"),
  alias: z
    .preprocess(statsDirectNullToUndefined, z.string().optional())
    .describe("Alias for schema"),
};

const statsColumnAliasFields = {
  columnName: z
    .preprocess(statsDirectNullToUndefined, z.string().optional())
    .describe("Alias for column"),
  col: z
    .preprocess(statsDirectNullToUndefined, z.string().optional())
    .describe("Alias for column"),
  field: z
    .preprocess(statsDirectNullToUndefined, z.string().optional())
    .describe("Alias for column"),
  valueColumn: z
    .preprocess(statsDirectNullToUndefined, z.string().optional())
    .describe("Alias for column"),
  targetColumn: z
    .preprocess(statsDirectNullToUndefined, z.string().optional())
    .describe("Alias for column"),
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
  whereClause: z
    .preprocess(statsDirectNullToUndefined, z.string().optional())
    .describe("Deprecated: Use conditions instead"),
  where: z
    .unknown()
    .optional()
    .describe("Alias for whereClause or conditions"),
};

// [INVARIANT] Keep registration schemas as top-level ZodObjects (.strict())
// without top-level z.preprocess, field-level .default(...), or Code Mode
// coercers so MCP tools/list exposes all properties and additionalProperties: false.
export const BasicStatsSchema = z
  .object({
    ...statsTableAliasFields,
    column: z
      .preprocess(statsDirectNullToUndefined, z.string().optional())
      .describe("Numeric column for statistics"),
    ...statsColumnAliasFields,
    ...statsWhereFields,
  })
  .strict();

export const BasicStatsDirectPostPreprocessSchema = BasicStatsSchema.extend({
  table: z.string().trim().min(1).describe("Table name"),
  column: z.string().trim().min(1).describe("Numeric column for statistics"),
}).strict();

/** Direct MCP handler validation schema for `sqlite_stats_basic`. */
export const BasicStatsValidationSchema = buildValidatedPreprocessSchema(
  preprocessBasicStatsDirectParams,
  INVALID_STATS_INPUT,
  BasicStatsDirectPostPreprocessSchema,
);

export const BasicStatsCodeModePostPreprocessSchema = BasicStatsSchema.extend({
  table: z
    .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
    .describe("Table name"),
  column: z
    .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
    .describe("Numeric column for statistics"),
  conditions: z
    .preprocess(normalizeConditions, z.array(WhereConditionSchema).optional())
    .describe("Optional WHERE conditions"),
}).strict();

/** Code Mode handler validation schema for `sqlite_stats_basic`. */
export const BasicStatsCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessBasicStatsCodeModeInput,
    INVALID_STATS_INPUT,
    BasicStatsCodeModePostPreprocessSchema,
  );

export const StatsCountSchema = z
  .object({
    ...statsTableAliasFields,
    column: z
      .preprocess(statsDirectNullToUndefined, z.string().optional())
      .describe("Column to count (default: *)"),
    ...statsColumnAliasFields,
    distinct: z
      .preprocess(statsDirectNullToUndefined, z.boolean().optional())
      .describe("Whether to count only distinct values (default: false)"),
    ...statsWhereFields,
  })
  .strict();

export const StatsCountDirectPostPreprocessSchema = StatsCountSchema.extend({
  table: z.string().trim().min(1).describe("Table name"),
  column: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Column to count (default: *)"),
  distinct: z
    .preprocess(
      statsDirectNullToUndefined,
      z.boolean().optional().default(false),
    )
    .describe("Whether to count only distinct values (default: false)"),
}).strict();

/** Direct MCP handler validation schema for `sqlite_stats_count`. */
export const StatsCountValidationSchema = buildValidatedPreprocessSchema(
  preprocessStatsCountDirectParams,
  INVALID_STATS_INPUT,
  StatsCountDirectPostPreprocessSchema,
);

export const StatsCountCodeModePostPreprocessSchema = StatsCountSchema.extend({
  table: z
    .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
    .describe("Table name"),
  column: z
    .preprocess(coerceCountColumn, z.string().trim().min(1).optional())
    .describe("Column to count (default: *)"),
  distinct: z
    .preprocess(
      coerceStatsBoolean,
      z.boolean().optional().default(false),
    )
    .describe("Whether to count only distinct values (default: false)"),
  conditions: z
    .preprocess(normalizeConditions, z.array(WhereConditionSchema).optional())
    .describe("Optional WHERE conditions"),
}).strict();

/** Code Mode handler validation schema for `sqlite_stats_count`. */
export const StatsCountCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessStatsCountCodeModeInput,
    INVALID_STATS_INPUT,
    StatsCountCodeModePostPreprocessSchema,
  );

export type BasicStatsInput = z.infer<typeof BasicStatsValidationSchema>;
export type StatsCountInput = z.infer<typeof StatsCountValidationSchema>;
