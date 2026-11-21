/**
 * Dual-Schema Registration & Handler Validation Schemas for
 * `sqlite_disable_versioning` and `sqlite_check_version`.
 *
 * Registration schemas (`DisableVersioningSchema`, `CheckVersionSchema`) remain
 * pure top-level `.strict()` `ZodObject` definitions without top-level
 * `z.preprocess`, field-level `.default(...)`, or Code Mode coercers so
 * `tools/list` preserves full JSON Schema metadata and Direct MCP validates
 * literal inputs deterministically.
 */

import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { OptionalWhereConditionsSchema } from "../where.js";
import { RowRecordSchema } from "../common.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { INVALID_CORE_CONVENIENCE_INPUT } from "./convenience-preprocess.js";
import {
  DirectOptionalSchemaField,
  directConvenienceFilterFields,
  directConvenienceTableFields,
} from "./count-exists.js";
import { directNullToUndefined } from "./direct-dirty-guards.js";
import {
  coerceDirectOptionalRowId,
  preprocessCheckVersionDirectInput,
  preprocessDisableVersioningDirectInput,
} from "./versioning-direct-preprocess.js";
import {
  preprocessCheckVersionInput,
  preprocessDisableVersioningInput,
} from "./versioning-preprocess.js";

// [INVARIANT] Dual-schema MCP registration: keep top-level .strict() ZodObjects
// without top-level z.preprocess or field-level .default(...) so tools/list
// preserves full JSON Schema metadata and additionalProperties: false.

const optionalDisableVersioningDirectIfExists = z.preprocess(
  directNullToUndefined,
  z.boolean().optional(),
);

/** MCP registration schema for `sqlite_disable_versioning`. */
export const DisableVersioningSchema = z
  .object({
    ...directConvenienceTableFields,
    table: z
      .preprocess(directNullToUndefined, z.string().optional())
      .describe("Name of the table to disable versioning for"),
    ifExists: optionalDisableVersioningDirectIfExists.describe(
      "Ignore error if table or versioning does not exist (default: false)",
    ),
    if_exists: optionalDisableVersioningDirectIfExists.describe(
      "Alias for ifExists",
    ),
    ignoreMissing: optionalDisableVersioningDirectIfExists.describe(
      "Alias for ifExists",
    ),
    ignore_missing: optionalDisableVersioningDirectIfExists.describe(
      "Alias for ifExists",
    ),
  })
  .strict();

/** Strict Direct MCP post-preprocessing schema for `sqlite_disable_versioning`. */
export const DisableVersioningDirectPostPreprocessSchema = z
  .object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Name of the table to disable versioning for"),
    schema: DirectOptionalSchemaField.describe(
      "Optional database schema (e.g., 'main', 'temp', or attached database alias)",
    ),
    ifExists: z
      .boolean()
      .optional()
      .default(false)
      .describe(
        "Ignore error if table or versioning does not exist (default: false)",
      ),
  })
  .strict();

/** Direct MCP handler-side validation schema for `sqlite_disable_versioning`. */
export const DisableVersioningValidationSchema = buildValidatedPreprocessSchema(
  preprocessDisableVersioningDirectInput,
  INVALID_CORE_CONVENIENCE_INPUT,
  DisableVersioningDirectPostPreprocessSchema,
  "Invalid parameters: expected a clean plain object with valid disable_versioning parameters",
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_disable_versioning`. */
export const DisableVersioningPostPreprocessSchema = z
  .object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Name of the table to disable versioning for"),
    ifExists: z
      .boolean()
      .optional()
      .default(false)
      .describe(
        "Ignore error if table or versioning does not exist (default: false)",
      ),
  })
  .strict();

/** Code Mode handler-side validation schema for `sqlite_disable_versioning` with alias/container preprocessing. */
export const DisableVersioningCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessDisableVersioningInput,
    INVALID_CORE_CONVENIENCE_INPUT,
    DisableVersioningPostPreprocessSchema,
    "Invalid parameters: expected a clean plain object with valid disable_versioning parameters",
  );

/** Validated `sqlite_disable_versioning` input shape. */
export type DisableVersioningInput = z.infer<
  typeof DisableVersioningPostPreprocessSchema
>;

export const DisableVersioningOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    sql: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

const optionalDirectCheckVersionRowId = z.preprocess(
  coerceDirectOptionalRowId,
  z
    .union([
      z.number().refine((n) => Number.isFinite(n), {
        message: "rowId must be a finite number",
      }),
      z.string(),
    ])
    .optional(),
);

const optionalDirectCheckVersionIdColumn = z.preprocess(
  directNullToUndefined,
  z.string().optional(),
);

export const directVersionRowTargetFields = {
  rowId: optionalDirectCheckVersionRowId.describe(
    "Primary key or rowid value of the row",
  ),
  id: optionalDirectCheckVersionRowId.describe("Alias for rowId"),
  row_id: optionalDirectCheckVersionRowId.describe("Alias for rowId"),
  idColumn: optionalDirectCheckVersionIdColumn.describe(
    "Name of the primary key column (default: 'rowid')",
  ),
  id_column: optionalDirectCheckVersionIdColumn.describe("Alias for idColumn"),
  column: optionalDirectCheckVersionIdColumn.describe("Alias for idColumn"),
  columnName: optionalDirectCheckVersionIdColumn.describe("Alias for idColumn"),
  pk: optionalDirectCheckVersionIdColumn.describe("Alias for idColumn"),
  primaryKey: optionalDirectCheckVersionIdColumn.describe("Alias for idColumn"),
};

export const sharedVersionRowTargetPostFields = {
  table: z
    .string()
    .min(1, "Table name is required")
    .refine((t) => t.trim().length > 0, {
      message: "Table name cannot be empty",
    })
    .describe("Table name"),
  conditions: OptionalWhereConditionsSchema.describe(
    "WHERE conditions to locate the row (e.g. for composite keys)",
  ),
  whereClause: z
    .string()
    .refine((w) => w.trim().length > 0, {
      message: "WHERE clause cannot be empty",
    })
    .optional()
    .describe(
      "Optional WHERE clause string (use conditions for structured filters)",
    ),
  rowId: z
    .union([
      z.number().refine((n) => Number.isFinite(n), {
        message: "rowId must be a finite number",
      }),
      z.string(),
      z.bigint(),
    ])
    .optional()
    .describe("Primary key or rowid value of the row"),
  idColumn: z
    .string()
    .min(1, "idColumn cannot be empty")
    .refine((c) => c.trim().length > 0, {
      message: "idColumn cannot be empty",
    })
    .optional()
    .describe("Name of the primary key column (default: 'rowid')"),
};

export const hasValidRowTargetXor = (data: {
  conditions?: unknown[] | undefined;
  whereClause?: string | undefined;
  rowId?: unknown;
}): boolean => {
  const hasConditions =
    (data.conditions?.length ?? 0) > 0 ||
    (data.whereClause !== undefined && data.whereClause.trim().length > 0);
  const hasRowId = data.rowId !== undefined;
  return (hasConditions && !hasRowId) || (!hasConditions && hasRowId);
};

/** MCP registration schema for `sqlite_check_version`. */
export const CheckVersionSchema = z
  .object({
    ...directConvenienceTableFields,
    ...directConvenienceFilterFields,
    ...directVersionRowTargetFields,
  })
  .strict();

/** Strict Direct MCP post-preprocessing schema for `sqlite_check_version`. */
export const CheckVersionDirectPostPreprocessSchema = z
  .object({
    table: sharedVersionRowTargetPostFields.table,
    schema: DirectOptionalSchemaField.describe(
      "Optional database schema (e.g., 'main', 'temp', or attached database alias)",
    ),
    conditions: sharedVersionRowTargetPostFields.conditions,
    whereClause: sharedVersionRowTargetPostFields.whereClause,
    rowId: z
      .union([
        z.number().refine((n) => Number.isFinite(n), {
          message: "rowId must be a finite number",
        }),
        z.string(),
      ])
      .optional()
      .describe("Primary key or rowid value of the row"),
    idColumn: sharedVersionRowTargetPostFields.idColumn,
  })
  .strict()
  .refine(hasValidRowTargetXor, {
    message:
      "Provide exactly one of non-empty 'conditions' or 'rowId' to identify the row, but not both",
  });

/** Direct MCP handler-side validation schema for `sqlite_check_version`. */
export const CheckVersionValidationSchema = buildValidatedPreprocessSchema(
  preprocessCheckVersionDirectInput,
  INVALID_CORE_CONVENIENCE_INPUT,
  CheckVersionDirectPostPreprocessSchema,
  "Invalid parameters: expected a clean plain object with valid check_version parameters",
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_check_version`. */
export const CheckVersionPostPreprocessSchema = z
  .object({
    ...sharedVersionRowTargetPostFields,
  })
  .strict()
  .refine(hasValidRowTargetXor, {
    message:
      "Provide exactly one of non-empty 'conditions' or 'rowId' to identify the row, but not both",
  });

/** Code Mode handler-side validation schema for `sqlite_check_version` with alias/container preprocessing. */
export const CheckVersionCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessCheckVersionInput,
    INVALID_CORE_CONVENIENCE_INPUT,
    CheckVersionPostPreprocessSchema,
    "Invalid parameters: expected a clean plain object with valid check_version parameters",
  );

/** Validated `sqlite_check_version` input shape. */
export type CheckVersionInput = z.infer<typeof CheckVersionPostPreprocessSchema>;

export const CheckVersionOutputSchema = z
  .object({
    success: z.boolean(),
    version: z.number().optional(),
    row: RowRecordSchema.optional(),
  })
  .extend(ErrorFieldsMixin.shape);
