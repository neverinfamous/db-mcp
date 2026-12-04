/**
 * Core OCC / Versioning Input & Output Schemas
 */

import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { RowRecordSchema } from "../common.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { INVALID_CORE_CONVENIENCE_INPUT } from "./convenience-preprocess.js";
import { INVALID_CORE_UPSERT_BATCH_INPUT } from "./upsert-and-batch-coercion.js";
import {
  coerceDirectRequiredRowRecord,
  isSafeDirectRowRecord,
  isSafeDirectTopLevelObject,
  normalizeDirectRegistrationNumber,
  preprocessRegistrationRowRecord,
} from "./upsert-and-batch-direct-preprocess.js";
import {
  DirectOptionalSchemaField,
  directConvenienceFilterFields,
  directConvenienceTableFields,
} from "./count-exists.js";
import { preprocessEnableVersioningDirectInput } from "./date-diff-enable-versioning-direct-preprocess.js";
import {
  preprocessCheckVersionDirectInput,
  preprocessConditionalUpdateDirectInput,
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
  directVersionRowTargetFields,
  hasValidRowTargetXor,
  sharedVersionRowTargetPostFields,
  type CheckVersionInput,
  type DisableVersioningInput,
} from "./versioning-disable-check.js";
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
  preprocessConditionalUpdateDirectInput,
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
export const EnableVersioningValidationSchema = buildValidatedPreprocessSchema(
  preprocessEnableVersioningDirectInput,
  INVALID_CORE_CONVENIENCE_INPUT,
  EnableVersioningDirectPostPreprocessSchema,
  "Invalid parameters: expected a clean plain object with valid enable_versioning parameters",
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
export const EnableVersioningCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessEnableVersioningInput,
    INVALID_CORE_CONVENIENCE_INPUT,
    EnableVersioningPostPreprocessSchema,
    "Invalid parameters: expected a clean plain object with valid enable_versioning parameters",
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

const ConditionalExpectedVersionNumber = z
  .number()
  .int("Must be an integer")
  .refine((n) => Number.isSafeInteger(n) && n < Number.MAX_SAFE_INTEGER, {
    message:
      "expectedVersion must be a safe integer less than MAX_SAFE_INTEGER",
  });

const registrationOptionalConditionalExpectedVersion = z.preprocess(
  normalizeDirectRegistrationNumber,
  ConditionalExpectedVersionNumber.optional(),
);

const registrationOptionalConditionalUpdateData = z.preprocess(
  preprocessRegistrationRowRecord,
  z
    .record(z.string(), z.unknown())
    .refine((val) => isSafeDirectRowRecord(val, new WeakSet()), {
      message:
        "Row record must be a clean plain object of bindable SQLite values",
    })
    .optional(),
);

const checkTopLevelRegistrationObject = (
  val: Record<string, unknown>,
  ctx: z.RefinementCtx,
): void => {
  if (!isSafeDirectTopLevelObject(val)) {
    ctx.addIssue({
      code: "custom",
      message: "Expected a clean plain object without forbidden keys",
    });
  }
};

const conditionalUpdateDataPostField = z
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
  .describe("Column-value pairs to update");

const directRequiredConditionalUpdateData = buildValidatedPreprocessSchema(
  coerceDirectRequiredRowRecord,
  INVALID_CORE_UPSERT_BATCH_INPUT,
  conditionalUpdateDataPostField,
  "Invalid row data: expected a clean plain object of bindable SQLite values",
).describe("Column-value pairs to update");

/** MCP registration schema for `sqlite_conditional_update`. */
export const ConditionalUpdateSchema = z
  .object({
    ...directConvenienceTableFields,
    ...directConvenienceFilterFields,
    ...directVersionRowTargetFields,
    data: registrationOptionalConditionalUpdateData.describe(
      "Column-value pairs to update",
    ),
    values: registrationOptionalConditionalUpdateData.describe("Alias for data"),
    set: registrationOptionalConditionalUpdateData.describe("Alias for data"),
    updates: registrationOptionalConditionalUpdateData.describe("Alias for data"),
    expectedVersion: registrationOptionalConditionalExpectedVersion.describe(
      "The _version value expected to be currently in the database",
    ),
    expected_version: registrationOptionalConditionalExpectedVersion.describe(
      "Alias for expectedVersion",
    ),
    version: registrationOptionalConditionalExpectedVersion.describe(
      "Alias for expectedVersion",
    ),
  })
  .strict()
  .superRefine(checkTopLevelRegistrationObject);

/** Strict Direct MCP post-preprocessing schema for `sqlite_conditional_update`. */
export const ConditionalUpdateDirectPostPreprocessSchema = z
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
    data: directRequiredConditionalUpdateData,
    expectedVersion: ConditionalExpectedVersionNumber.describe(
      "The _version value expected to be currently in the database",
    ),
  })
  .strict()
  .refine(hasValidRowTargetXor, {
    message:
      "Conditions are required to identify the row (provide non-empty 'conditions', 'whereClause', or 'rowId', but do not combine 'rowId' with 'conditions'/'whereClause')",
  });

/** Direct MCP handler-side validation schema for `sqlite_conditional_update`. */
export const ConditionalUpdateValidationSchema = buildValidatedPreprocessSchema(
  preprocessConditionalUpdateDirectInput,
  INVALID_CORE_CONVENIENCE_INPUT,
  ConditionalUpdateDirectPostPreprocessSchema,
  "Invalid parameters: expected a clean plain object with valid conditional_update parameters",
);

/** Canonical Code Mode post-preprocessing schema for `sqlite_conditional_update`. */
export const ConditionalUpdatePostPreprocessSchema = z
  .object({
    ...sharedVersionRowTargetPostFields,
    data: conditionalUpdateDataPostField,
    expectedVersion: ConditionalExpectedVersionNumber.describe(
      "The _version value expected to be currently in the database",
    ),
  })
  .strict()
  .refine(hasValidRowTargetXor, {
    message:
      "Conditions are required to identify the row (provide non-empty 'conditions', 'whereClause', or 'rowId', but do not combine 'rowId' with 'conditions'/'whereClause')",
  });

/** Code Mode handler-side validation schema for `sqlite_conditional_update` with alias/container preprocessing. */
export const ConditionalUpdateCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessConditionalUpdateInput,
    INVALID_CORE_CONVENIENCE_INPUT,
    ConditionalUpdatePostPreprocessSchema,
    "Invalid parameters: expected a plain object with valid conditional_update parameters",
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
