/**
 * Core OCC / Versioning Input & Output Schemas
 */

import { z } from "zod";
import { OptionalWhereConditionsSchema } from "../where.js";
import { RowRecordSchema } from "../common.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { coerceNumber } from "./queries.js";
import { coerceRowRecord } from "./upsert-and-batch.js";
import {
  convenienceFilterFields,
  convenienceTableFields,
  preprocessFilterParams,
} from "./convenience.js";
import {
  INVALID_CORE_CONVENIENCE_INPUT,
  coerceOptionalCountBoolean,
  coerceOptionalRegistrationString,
  isDisallowedValueObject,
} from "./convenience-preprocess.js";
import { inferTableFromQualifiedColumns } from "./datetime.js";
import {
  CHECK_VERSION_ALIAS_MAP,
  DISABLE_VERSIONING_ALIAS_MAP,
  ENABLE_VERSIONING_ALIAS_MAP,
  preprocessCheckVersionInput,
  preprocessDisableVersioningInput,
  preprocessEnableVersioningInput,
} from "./versioning-preprocess.js";

export {
  CHECK_VERSION_ALIAS_MAP,
  DISABLE_VERSIONING_ALIAS_MAP,
  ENABLE_VERSIONING_ALIAS_MAP,
  preprocessCheckVersionInput,
  preprocessDisableVersioningInput,
  preprocessEnableVersioningInput,
};

// [INVARIANT] Dual-schema MCP registration: keep top-level .strict() ZodObjects
// without top-level z.preprocess or field-level .default(...) so tools/list
// preserves full JSON Schema metadata and additionalProperties: false.

/** MCP registration schema for `sqlite_enable_versioning`. */
export const EnableVersioningSchema = z
  .object({
    ...convenienceTableFields,
  })
  .strict();

/** Canonical post-preprocessing schema for `sqlite_enable_versioning`. */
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

/** Handler-side validation schema for `sqlite_enable_versioning` with alias/container preprocessing. */
export const EnableVersioningValidationSchema = z.preprocess(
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

const optionalDisableVersioningIfExists = z.preprocess(
  coerceOptionalCountBoolean,
  z.boolean().optional(),
);

/** MCP registration schema for `sqlite_disable_versioning`. */
export const DisableVersioningSchema = z
  .object({
    ...convenienceTableFields,
    table: z
      .preprocess(coerceOptionalRegistrationString, z.string().optional())
      .describe("Name of the table to disable versioning for"),
    ifExists: optionalDisableVersioningIfExists.describe(
      "Ignore error if table or versioning does not exist (default: false)",
    ),
    if_exists: optionalDisableVersioningIfExists.describe("Alias for ifExists"),
    ignoreMissing:
      optionalDisableVersioningIfExists.describe("Alias for ifExists"),
    ignore_missing:
      optionalDisableVersioningIfExists.describe("Alias for ifExists"),
  })
  .strict();

/** Canonical post-preprocessing schema for `sqlite_disable_versioning`. */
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

/** Handler-side validation schema for `sqlite_disable_versioning` with alias/container preprocessing. */
export const DisableVersioningValidationSchema = z.preprocess(
  preprocessDisableVersioningInput,
  DisableVersioningPostPreprocessSchema,
);

export const DisableVersioningOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    sql: z.string().optional(),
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

/** MCP registration schema for `sqlite_check_version`. */
export const CheckVersionSchema = z
  .object({
    ...convenienceTableFields,
    ...convenienceFilterFields,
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
  })
  .strict();

/** Canonical post-preprocessing schema for `sqlite_check_version`. */
export const CheckVersionPostPreprocessSchema = z
  .object({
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
  })
  .strict()
  .refine(
    (data) => {
      const hasConditions =
        (data.conditions?.length ?? 0) > 0 ||
        (data.whereClause !== undefined && data.whereClause.trim().length > 0);
      const hasRowId = data.rowId !== undefined;
      return (hasConditions && !hasRowId) || (!hasConditions && hasRowId);
    },
    {
      message:
        "Provide exactly one of non-empty 'conditions' or 'rowId' to identify the row, but not both",
    },
  );

/** Handler-side validation schema for `sqlite_check_version` with alias/container preprocessing. */
export const CheckVersionValidationSchema = z.preprocess(
  preprocessCheckVersionInput,
  CheckVersionPostPreprocessSchema,
);

export const CheckVersionOutputSchema = z
  .object({
    success: z.boolean(),
    version: z.number().optional(),
    row: RowRecordSchema.optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const ConditionalUpdateSchema = z.preprocess(
  (val) => {
    const resolved = preprocessFilterParams(val, {
      values: "data",
      set: "data",
      updates: "data",
      version: "expectedVersion",
      expected_version: "expectedVersion",
      id: "rowId",
      row_id: "rowId",
      id_column: "idColumn",
      column: "idColumn",
      columnName: "idColumn",
      pk: "idColumn",
      primaryKey: "idColumn",
    });
    if (!isRecord(resolved)) return resolved;
    const copy: Record<string, unknown> = { ...resolved };
    if (copy["data"] !== undefined) {
      copy["data"] = coerceRowRecord(copy["data"]);
    }
    if (copy["expectedVersion"] === undefined && isRecord(copy["data"])) {
      const dataObj = { ...copy["data"] };
      if ("expectedVersion" in dataObj && Object.keys(dataObj).length > 1) {
        copy["expectedVersion"] = dataObj["expectedVersion"];
        delete dataObj["expectedVersion"];
        copy["data"] = dataObj;
      } else if (
        "expected_version" in dataObj &&
        Object.keys(dataObj).length > 1
      ) {
        copy["expectedVersion"] = dataObj["expected_version"];
        delete dataObj["expected_version"];
        copy["data"] = dataObj;
      }
    }
    inferTableFromQualifiedColumns(copy, ["idColumn"]);
    return copy;
  },
  z
    .object({
      table: z
        .string()
        .min(1, "Table name is required")
        .refine((t) => t.trim().length > 0, {
          message: "Table name cannot be empty",
        })
        .describe("Table name"),
      tableName: z.string().optional().describe("Alias for table"),
      data: z
        .preprocess(
          coerceRowRecord,
          z
            .record(z.string(), z.unknown())
            .refine(
              (d) =>
                !Object.keys(d).some(
                  (k) =>
                    unquoteIdentifier(k).trim().toLowerCase() === "_version",
                ),
              {
                message:
                  "Cannot manually update _version column. It is managed automatically by OCC triggers.",
              },
            )
            .refine((d) => Object.values(d).some((v) => v !== undefined), {
              message: "Update data cannot be empty",
            }),
        )
        .describe("Column-value pairs to update"),
      conditions: OptionalWhereConditionsSchema.describe(
        "WHERE conditions to locate the row (e.g. id = 1)",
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
      expectedVersion: z
        .preprocess(
          coerceNumber,
          z
            .number()
            .refine((n) => Number.isInteger(n), {
              message: "Must be an integer",
            })
            .refine(
              (n) => Number.isSafeInteger(n) && n < Number.MAX_SAFE_INTEGER,
              {
                message:
                  "expectedVersion must be a safe integer less than MAX_SAFE_INTEGER",
              },
            ),
        )
        .describe(
          "The _version value expected to be currently in the database",
        ),
    })
    .refine(
      (data) => {
        const hasConditions =
          (data.conditions?.length ?? 0) > 0 ||
          (data.whereClause !== undefined && data.whereClause.trim().length > 0);
        const hasRowId = data.rowId !== undefined;
        return (hasConditions && !hasRowId) || (!hasConditions && hasRowId);
      },
      {
        message:
          "Conditions are required to identify the row (provide non-empty 'conditions', 'whereClause', or 'rowId', but do not combine 'rowId' with 'conditions'/'whereClause')",
      },
    ),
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

/** Validated `sqlite_disable_versioning` input shape. */
export type DisableVersioningInput = z.infer<
  typeof DisableVersioningPostPreprocessSchema
>;
/** Validated `sqlite_check_version` input shape. */
export type CheckVersionInput = z.infer<
  typeof CheckVersionPostPreprocessSchema
>;
export type ConditionalUpdateInput = z.infer<typeof ConditionalUpdateSchema>;
