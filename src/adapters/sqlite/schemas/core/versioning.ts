/**
 * Core OCC / Versioning Input & Output Schemas
 */

import { z } from "zod";
import { RowRecordSchema } from "../common.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import {
  coerceOptionalExpectedVersion,
  coerceOptionalRowRecord,
} from "./upsert-and-batch-coercion.js";
import {
  convenienceFilterFields,
  convenienceTableFields,
} from "./convenience.js";
import {
  DirectOptionalSchemaField,
  directConvenienceTableFields,
} from "./count-exists.js";
import { preprocessEnableVersioningDirectInput } from "./date-diff-enable-versioning-direct-preprocess.js";
import {
  preprocessCheckVersionDirectInput,
  preprocessDisableVersioningDirectInput,
} from "./versioning-direct-preprocess.js";
import {
  CheckVersionCodeModeValidationSchema,
  CheckVersionDirectPostPreprocessSchema,
  CheckVersionOutputSchema,
  CheckVersionPostPreprocessSchema,
  CheckVersionSchema,
  CheckVersionValidationSchema,
  DisableVersioningCodeModeValidationSchema,
  DisableVersioningDirectPostPreprocessSchema,
  DisableVersioningOutputSchema,
  DisableVersioningPostPreprocessSchema,
  DisableVersioningSchema,
  DisableVersioningValidationSchema,
  hasValidRowTargetXor,
  sharedVersionRowTargetPostFields,
  type CheckVersionInput,
  type DisableVersioningInput,
} from "./versioning-disable-check.js";
import {
  INVALID_CORE_CONVENIENCE_INPUT,
  coerceOptionalRegistrationString,
  isDisallowedValueObject,
} from "./convenience-preprocess.js";
import {
  CHECK_VERSION_ALIAS_MAP,
  CONDITIONAL_UPDATE_ALIAS_MAP,
  DISABLE_VERSIONING_ALIAS_MAP,
  ENABLE_VERSIONING_ALIAS_MAP,
  preprocessCheckVersionInput,
  preprocessConditionalUpdateInput,
  preprocessDisableVersioningInput,
  preprocessEnableVersioningInput,
} from "./versioning-preprocess.js";

export {
  CHECK_VERSION_ALIAS_MAP,
  CONDITIONAL_UPDATE_ALIAS_MAP,
  CheckVersionCodeModeValidationSchema,
  CheckVersionDirectPostPreprocessSchema,
  CheckVersionOutputSchema,
  CheckVersionPostPreprocessSchema,
  CheckVersionSchema,
  CheckVersionValidationSchema,
  DISABLE_VERSIONING_ALIAS_MAP,
  DisableVersioningCodeModeValidationSchema,
  DisableVersioningDirectPostPreprocessSchema,
  DisableVersioningOutputSchema,
  DisableVersioningPostPreprocessSchema,
  DisableVersioningSchema,
  DisableVersioningValidationSchema,
  ENABLE_VERSIONING_ALIAS_MAP,
  preprocessCheckVersionDirectInput,
  preprocessCheckVersionInput,
  preprocessConditionalUpdateInput,
  preprocessDisableVersioningDirectInput,
  preprocessDisableVersioningInput,
  preprocessEnableVersioningDirectInput,
  preprocessEnableVersioningInput,
  type CheckVersionInput,
  type DisableVersioningInput,
};

// [INVARIANT] Dual-schema MCP registration: keep top-level .strict() ZodObjects
// without top-level z.preprocess or field-level .default(...) so tools/list
// preserves full JSON Schema metadata and additionalProperties: false.

/** MCP registration schema for `sqlite_enable_versioning`. */
export const EnableVersioningSchema = z
  .object({
    ...directConvenienceTableFields,
  })
  .strict();

/** Strict Direct MCP post-preprocessing schema for `sqlite_enable_versioning`. */
export const EnableVersioningDirectPostPreprocessSchema = z
  .object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Name of the table to enable versioning for"),
    schema: DirectOptionalSchemaField.describe(
      "Optional database schema (e.g., 'main', 'temp', or attached database alias)",
    ),
  })
  .strict();

/** Direct MCP handler-side validation schema for `sqlite_enable_versioning`. */
export const EnableVersioningValidationSchema = z.preprocess(
  preprocessEnableVersioningDirectInput,
  EnableVersioningDirectPostPreprocessSchema,
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_enable_versioning`. */
export const EnableVersioningPostPreprocessSchema = z
  .object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Name of the table to enable versioning for"),
  })
  .strict();

/** Code Mode handler-side validation schema for `sqlite_enable_versioning` with alias/container preprocessing. */
export const EnableVersioningCodeModeValidationSchema = z.preprocess(
  preprocessEnableVersioningInput,
  EnableVersioningPostPreprocessSchema,
);

/** Validated `sqlite_enable_versioning` input shape. */
export type EnableVersioningInput = z.infer<
  typeof EnableVersioningPostPreprocessSchema
>;

export const EnableVersioningOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    sql: z.string().optional(),
    alreadyEnabled: z.boolean().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

const coerceOptionalRegistrationRowId = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (isDisallowedValueObject(val)) {
    return INVALID_CORE_CONVENIENCE_INPUT;
  }
  if (typeof val === "bigint") {
    return val.toString();
  }
  return val;
};

const optionalCheckVersionRowId = z.preprocess(
  coerceOptionalRegistrationRowId,
  z
    .union([
      z.number().refine((n) => Number.isFinite(n), {
        message: "rowId must be a finite number",
      }),
      z.string(),
    ])
    .optional(),
);

const optionalCheckVersionIdColumn = z.preprocess(
  coerceOptionalRegistrationString,
  z.string().optional(),
);

const sharedVersionRowTargetFields = {
  rowId: optionalCheckVersionRowId.describe(
    "Primary key or rowid value of the row",
  ),
  id: optionalCheckVersionRowId.describe("Alias for rowId"),
  row_id: optionalCheckVersionRowId.describe("Alias for rowId"),
  idColumn: optionalCheckVersionIdColumn.describe(
    "Name of the primary key column (default: 'rowid')",
  ),
  id_column: optionalCheckVersionIdColumn.describe("Alias for idColumn"),
  column: optionalCheckVersionIdColumn.describe("Alias for idColumn"),
  columnName: optionalCheckVersionIdColumn.describe("Alias for idColumn"),
  pk: optionalCheckVersionIdColumn.describe("Alias for idColumn"),
  primaryKey: optionalCheckVersionIdColumn.describe("Alias for idColumn"),
};

const ConditionalExpectedVersionNumber = z
  .number()
  .int("Must be an integer")
  .refine((n) => Number.isSafeInteger(n) && n < Number.MAX_SAFE_INTEGER, {
    message:
      "expectedVersion must be a safe integer less than MAX_SAFE_INTEGER",
  });

const optionalConditionalExpectedVersion = z.preprocess(
  coerceOptionalExpectedVersion,
  ConditionalExpectedVersionNumber.optional(),
);

const optionalConditionalUpdateData = z.preprocess(
  coerceOptionalRowRecord,
  z.record(z.string(), z.unknown()).optional(),
);

/** MCP registration schema for `sqlite_conditional_update`. */
export const ConditionalUpdateSchema = z
  .object({
    ...convenienceTableFields,
    ...convenienceFilterFields,
    ...sharedVersionRowTargetFields,
    data: optionalConditionalUpdateData.describe("Column-value pairs to update"),
    values: optionalConditionalUpdateData.describe("Alias for data"),
    set: optionalConditionalUpdateData.describe("Alias for data"),
    updates: optionalConditionalUpdateData.describe("Alias for data"),
    expectedVersion: optionalConditionalExpectedVersion.describe(
      "The _version value expected to be currently in the database",
    ),
    expected_version: optionalConditionalExpectedVersion.describe(
      "Alias for expectedVersion",
    ),
    version: optionalConditionalExpectedVersion.describe(
      "Alias for expectedVersion",
    ),
  })
  .strict();

/** Canonical post-preprocessing schema for `sqlite_conditional_update`. */
export const ConditionalUpdatePostPreprocessSchema = z
  .object({
    ...sharedVersionRowTargetPostFields,
    data: z
      .record(z.string(), z.unknown())
      .refine(
        (d) =>
          !Object.keys(d).some(
            (k) => unquoteIdentifier(k).trim().toLowerCase() === "_version",
          ),
        {
          message:
            "Cannot manually update _version column. It is managed automatically by OCC triggers.",
        },
      )
      .refine((d) => Object.values(d).some((v) => v !== undefined), {
        message: "Update data cannot be empty",
      })
      .describe("Column-value pairs to update"),
    expectedVersion: ConditionalExpectedVersionNumber.describe(
      "The _version value expected to be currently in the database",
    ),
  })
  .strict()
  .refine(hasValidRowTargetXor, {
    message:
      "Conditions are required to identify the row (provide non-empty 'conditions', 'whereClause', or 'rowId', but do not combine 'rowId' with 'conditions'/'whereClause')",
  });

/** Handler-side validation schema for `sqlite_conditional_update` with alias/container preprocessing. */
export const ConditionalUpdateValidationSchema = z.preprocess(
  preprocessConditionalUpdateInput,
  ConditionalUpdatePostPreprocessSchema,
);

export const ConditionalUpdateOutputSchema = z
  .object({
    success: z.boolean(),
    rowsAffected: z.number().optional(),
    currentVersion: z.number().optional(),
    newVersion: z.number().optional(),
    rows: z.array(RowRecordSchema).optional(),
  })
  .extend(ErrorFieldsMixin.shape);

/** Validated `sqlite_conditional_update` input shape. */
export type ConditionalUpdateInput = z.infer<
  typeof ConditionalUpdatePostPreprocessSchema
>;
