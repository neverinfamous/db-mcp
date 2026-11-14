/**
 * Schemas for sqlite_stats_basic and sqlite_stats_count
 *
 * Dual-schema architecture:
 * - `BasicStatsSchema` / `StatsCountSchema`: top-level `.strict()` ZodObjects
 *   without top-level `z.preprocess` or field-level `.default(...)`, preserving
 *   full MCP `tools/list` JSON Schema property exposure and `additionalProperties: false`
 *   without clobbering or stripping aliases during MCP SDK pre-handler parsing.
 * - `BasicStatsValidationSchema` / `StatsCountValidationSchema`: handler-side
 *   validation schemas resolving aliases, snake_case keys, tuple/Map/Set inputs,
 *   dotted `table.column` shorthands, defaults, and non-plain object rejection.
 */

import { z } from "zod";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { WhereConditionSchema, normalizeConditions } from "../where.js";
import {
  coerceCountColumn,
  coerceStatsBoolean,
  preprocessBasicStatsInput,
  preprocessStatsCountInput,
  statsNullToUndefined,
  unwrapSingleStatsValue,
} from "./basic-count-preprocess.js";

export { preprocessBasicStatsInput, preprocessStatsCountInput };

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

const statsColumnAliasFields = {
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

// [INVARIANT] Keep registration schemas as top-level ZodObjects (.strict())
// without top-level z.preprocess or field-level .default(...) so MCP tools/list
// exposes all properties and additionalProperties: false without clobbering aliases.
export const BasicStatsSchema = z
  .object({
    ...statsTableAliasFields,
    column: z
      .preprocess(statsNullToUndefined, z.string().optional())
      .describe("Numeric column for statistics"),
    ...statsColumnAliasFields,
    ...statsWhereFields,
  })
  .strict();

export const BasicStatsValidationSchema = z.preprocess(
  preprocessBasicStatsInput,
  BasicStatsSchema.extend({
    table: z
      .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
      .describe("Table name"),
    column: z
      .preprocess(unwrapSingleStatsValue, z.string().trim().min(1))
      .describe("Numeric column for statistics"),
  }).strict(),
);

export const StatsCountSchema = z
  .object({
    ...statsTableAliasFields,
    column: z
      .preprocess(coerceCountColumn, z.string().optional())
      .describe("Column to count (default: *)"),
    ...statsColumnAliasFields,
    distinct: z
      .preprocess(coerceStatsBoolean, z.boolean().optional())
      .describe("Whether to count only distinct values (default: false)"),
    ...statsWhereFields,
  })
  .strict();

export const StatsCountValidationSchema = z.preprocess(
  preprocessStatsCountInput,
  StatsCountSchema.extend({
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
  }).strict(),
);

export type BasicStatsInput = z.infer<typeof BasicStatsValidationSchema>;
export type StatsCountInput = z.infer<typeof StatsCountValidationSchema>;
