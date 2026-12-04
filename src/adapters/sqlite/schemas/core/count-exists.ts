/**
 * Dual-Schema Registration & Handler Validation Schemas for `sqlite_count` and `sqlite_exists`.
 *
 * Registration schemas (`CountSchema`, `ExistsSchema`) remain pure top-level
 * `.strict()` `ZodObject` definitions without top-level `z.preprocess`,
 * field-level `.default(...)`, or Code Mode coercers so `tools/list` exposes
 * complete JSON Schema metadata and Direct MCP validates literal inputs.
 */

import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import {
  OptionalWhereConditionsSchema,
  WhereConditionSchema,
} from "../where.js";
import {
  coerceDirectOptionalRegistrationConditions,
  directNullToUndefined,
  preprocessCountDirectInput,
  preprocessExistsDirectInput,
} from "./convenience-direct-preprocess.js";
import {
  INVALID_CORE_CONVENIENCE_INPUT,
  preprocessCountInput,
  preprocessExistsInput,
} from "./convenience-preprocess.js";

export const DirectOptionalSchemaField = z
  .string()
  .refine((s) => s.trim().length > 0, {
    message: "Schema cannot be empty",
  })
  .optional();

export const directConvenienceTableFields = {
  table: z
    .preprocess(directNullToUndefined, z.string().optional())
    .describe("Table name"),
  tableName: z
    .preprocess(directNullToUndefined, z.string().optional())
    .describe("Alias for table"),
  table_name: z
    .preprocess(directNullToUndefined, z.string().optional())
    .describe("Alias for table"),
  name: z
    .preprocess(directNullToUndefined, z.string().optional())
    .describe("Alias for table"),
  tbl: z
    .preprocess(directNullToUndefined, z.string().optional())
    .describe("Alias for table"),
  schema: z
    .preprocess(directNullToUndefined, z.string().optional())
    .describe(
      "Optional database schema (e.g., 'main', 'temp', or attached database alias)",
    ),
  database: z
    .preprocess(directNullToUndefined, z.string().optional())
    .describe("Alias for schema"),
  db: z
    .preprocess(directNullToUndefined, z.string().optional())
    .describe("Alias for schema"),
  alias: z
    .preprocess(directNullToUndefined, z.string().optional())
    .describe("Alias for schema"),
};

export const directConvenienceFilterFields = {
  conditions: z
    .preprocess(
      coerceDirectOptionalRegistrationConditions,
      z.union([z.array(WhereConditionSchema), z.string()]).optional(),
    )
    .describe("Optional WHERE conditions"),
  condition: z.unknown().optional().describe("Alias for conditions"),
  filter: z.unknown().optional().describe("Alias for conditions"),
  whereClause: z
    .preprocess(directNullToUndefined, z.string().optional())
    .describe("Deprecated: Use conditions instead"),
  where_clause: z
    .preprocess(directNullToUndefined, z.string().optional())
    .describe("Alias for whereClause"),
  where: z
    .unknown()
    .optional()
    .describe("Alias for whereClause or conditions"),
};

const directConvenienceCountColumnFields = {
  column: z
    .preprocess(directNullToUndefined, z.string().optional())
    .describe("Column to count (default: * for all rows)"),
  columnName: z
    .preprocess(directNullToUndefined, z.string().optional())
    .describe("Alias for column"),
  column_name: z
    .preprocess(directNullToUndefined, z.string().optional())
    .describe("Alias for column"),
  col: z
    .preprocess(directNullToUndefined, z.string().optional())
    .describe("Alias for column"),
  field: z
    .preprocess(directNullToUndefined, z.string().optional())
    .describe("Alias for column"),
  valueColumn: z
    .preprocess(directNullToUndefined, z.string().optional())
    .describe("Alias for column"),
  value_column: z
    .preprocess(directNullToUndefined, z.string().optional())
    .describe("Alias for column"),
  targetColumn: z
    .preprocess(directNullToUndefined, z.string().optional())
    .describe("Alias for column"),
  target_column: z
    .preprocess(directNullToUndefined, z.string().optional())
    .describe("Alias for column"),
  distinct: z
    .preprocess(directNullToUndefined, z.boolean().optional())
    .describe("Count distinct values of the specified column"),
};

// [INVARIANT] Dual-schema MCP registration: keep top-level .strict() ZodObjects
// without top-level z.preprocess or field-level .default(...) so tools/list
// preserves full JSON Schema metadata and additionalProperties: false.

/** MCP registration schema for `sqlite_count`. */
export const CountSchema = z
  .object({
    ...directConvenienceTableFields,
    ...directConvenienceFilterFields,
    ...directConvenienceCountColumnFields,
  })
  .strict();

/** Strict Direct MCP post-preprocessing schema for `sqlite_count`. */
export const CountDirectPostPreprocessSchema = z
  .object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Table name"),
    schema: DirectOptionalSchemaField.describe(
      "Optional database schema (e.g., 'main', 'temp', or attached database alias)",
    ),
    conditions: OptionalWhereConditionsSchema.describe(
      "Optional WHERE conditions",
    ),
    whereClause: z
      .string()
      .optional()
      .describe("Deprecated: Use conditions instead"),
    column: z
      .string()
      .refine((c) => c.trim().length > 0, {
        message: "Column name cannot be empty",
      })
      .optional()
      .describe("Column to count (default: * for all rows)"),
    distinct: z
      .boolean()
      .optional()
      .describe("Count distinct values of the specified column"),
  })
  .strict();

/** Direct MCP handler-side validation schema for `sqlite_count`. */
export const CountValidationSchema = buildValidatedPreprocessSchema(
  preprocessCountDirectInput,
  INVALID_CORE_CONVENIENCE_INPUT,
  CountDirectPostPreprocessSchema,
  "Invalid parameters: expected a clean plain object with valid count parameters",
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_count`. */
export const CountPostPreprocessSchema = z
  .object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Table name"),
    conditions: OptionalWhereConditionsSchema.describe(
      "Optional WHERE conditions",
    ),
    whereClause: z
      .string()
      .optional()
      .describe("Deprecated: Use conditions instead"),
    column: z
      .string()
      .refine((c) => c.trim().length > 0, {
        message: "Column name cannot be empty",
      })
      .optional()
      .describe("Column to count (default: * for all rows)"),
    distinct: z
      .boolean()
      .optional()
      .describe("Count distinct values of the specified column"),
  })
  .strict();

/** Code Mode handler-side validation schema for `sqlite_count` with alias/container coercions. */
export const CountCodeModeValidationSchema = buildValidatedPreprocessSchema(
  preprocessCountInput,
  INVALID_CORE_CONVENIENCE_INPUT,
  CountPostPreprocessSchema,
  "Invalid parameters: expected a plain object with valid count parameters",
);

/** Validated `sqlite_count` input shape. */
export type CountInput = z.infer<typeof CountPostPreprocessSchema>;

/** MCP registration schema for `sqlite_exists`. */
export const ExistsSchema = z
  .object({
    ...directConvenienceTableFields,
    ...directConvenienceFilterFields,
  })
  .strict();

/** Strict Direct MCP post-preprocessing schema for `sqlite_exists`. */
export const ExistsDirectPostPreprocessSchema = z
  .object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Table name"),
    schema: DirectOptionalSchemaField.describe(
      "Optional database schema (e.g., 'main', 'temp', or attached database alias)",
    ),
    conditions: OptionalWhereConditionsSchema.describe(
      "Optional WHERE conditions",
    ),
    whereClause: z
      .string()
      .optional()
      .describe("Deprecated: Use conditions instead"),
  })
  .strict();

/** Direct MCP handler-side validation schema for `sqlite_exists`. */
export const ExistsValidationSchema = buildValidatedPreprocessSchema(
  preprocessExistsDirectInput,
  INVALID_CORE_CONVENIENCE_INPUT,
  ExistsDirectPostPreprocessSchema,
  "Invalid parameters: expected a clean plain object with valid exists parameters",
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_exists`. */
export const ExistsPostPreprocessSchema = z
  .object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Table name"),
    conditions: OptionalWhereConditionsSchema.describe(
      "Optional WHERE conditions",
    ),
    whereClause: z
      .string()
      .optional()
      .describe("Deprecated: Use conditions instead"),
  })
  .strict();

/** Code Mode handler-side validation schema for `sqlite_exists` with alias/container coercions. */
export const ExistsCodeModeValidationSchema = buildValidatedPreprocessSchema(
  preprocessExistsInput,
  INVALID_CORE_CONVENIENCE_INPUT,
  ExistsPostPreprocessSchema,
  "Invalid parameters: expected a plain object with valid exists parameters",
);

/** Validated `sqlite_exists` input shape. */
export type ExistsInput = z.infer<typeof ExistsPostPreprocessSchema>;
