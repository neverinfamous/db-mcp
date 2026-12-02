/**
 * Core Upsert & BatchInsert Dual-Schemas
 *
 * Registration schemas (`UpsertSchema`, `BatchInsertSchema`) remain pure
 * top-level `.strict()` `ZodObject` definitions without `.default(...)` injectors
 * so MCP `tools/list` exports complete property types/descriptions with
 * `additionalProperties: false`. Direct MCP validation (`UpsertValidationSchema`,
 * `BatchInsertValidationSchema`) validates documented inputs literally, while
 * Code Mode validation (`UpsertCodeModeValidationSchema`,
 * `BatchInsertCodeModeValidationSchema`) preserves flexible container/string
 * coercions behind `context.isCodeMode === true`.
 */

import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import {
  makeBatchOptionFields,
  makeBatchRowsFields,
  makeTableSchemaFields,
  makeUpsertDataFields,
  makeUpsertOptionFields,
} from "./upsert-and-batch-fields.js";
import {
  coerceDirectOptionalColumnList,
  coerceDirectOptionalExpectedVersion,
  coerceDirectOptionalReturning,
  coerceDirectRequiredBatchRows,
  coerceDirectRequiredRowRecord,
  isSafeDirectRowRecord,
  isSafeDirectTopLevelObject,
  normalizeDirectRegistrationNumber,
  preprocessBatchInsertDirectInput,
  preprocessRegistrationArrayOption,
  preprocessRegistrationBatchRows,
  preprocessRegistrationRowRecord,
  preprocessUpsertDirectInput,
} from "./upsert-and-batch-direct-preprocess.js";
import {
  INVALID_CORE_UPSERT_BATCH_INPUT,
  applySchemaToTable,
  coerceBatchRows,
  coerceCodeModeBatchRows,
  coerceCodeModeRowRecord,
  coerceColumnList,
  coerceOptionalColumnList,
  coerceOptionalExpectedVersion,
  coerceOptionalOnConflict,
  coerceOptionalReturning,
  coerceReturning,
  coerceRowRecord,
  coerceSetToArray,
  parseColumnListString,
  preprocessBatchInsertInput,
  preprocessUpsertInput,
  unwrapSingleStringIdentifiers,
} from "./upsert-and-batch-preprocess.js";

export {
  INVALID_CORE_UPSERT_BATCH_INPUT,
  applySchemaToTable,
  coerceBatchRows,
  coerceColumnList,
  coerceReturning,
  coerceRowRecord,
  coerceSetToArray,
  parseColumnListString,
  preprocessBatchInsertDirectInput,
  preprocessBatchInsertInput,
  preprocessUpsertDirectInput,
  preprocessUpsertInput,
  unwrapSingleStringIdentifiers,
};

const nullToUndefined = (val: unknown): unknown =>
  val === null
    ? undefined
    : typeof val === "symbol"
      ? Object.freeze({})
      : val;

const OptionalCoreString = z.preprocess(nullToUndefined, z.string().optional());

const DirectOptionalSchemaField = z
  .string()
  .refine((s) => s.trim().length > 0, {
    message: "Schema cannot be empty",
  })
  .optional();

const CoreRequiredTableField = z
  .string()
  .min(1, "Table name is required")
  .refine((t) => t.trim().length > 0, {
    message: "Table name cannot be empty",
  });

const CoreExpectedVersionNumber = z
  .number()
  .int("Must be an integer")
  .min(0, "expectedVersion must be at least 0")
  .refine(
    (n) => Number.isSafeInteger(n) && n < Number.MAX_SAFE_INTEGER,
    {
      message:
        "expectedVersion must be a safe integer less than MAX_SAFE_INTEGER",
    },
  );

const rowRecordSchema = z.record(z.string(), z.unknown());
const batchRowsSchema = z.array(rowRecordSchema);
const columnListSchema = z.union([z.array(z.string()), z.string()]);
const returningSchema = z.union([z.boolean(), z.array(z.string())]);

const buildRequiredCoreField = <TSchema extends z.ZodType>(
  fn: (raw: unknown) => unknown,
  inner: TSchema,
  msg: string,
): z.ZodType<z.output<TSchema>> =>
  buildValidatedPreprocessSchema(
    fn,
    INVALID_CORE_UPSERT_BATCH_INPUT,
    inner,
    msg,
  );

const buildOptionalCoreField = <TSchema extends z.ZodType>(
  fn: (raw: unknown) => unknown,
  inner: TSchema,
  msg: string,
): z.ZodOptional<z.ZodType<z.output<TSchema> | undefined>> =>
  buildValidatedPreprocessSchema(
    fn,
    INVALID_CORE_UPSERT_BATCH_INPUT,
    inner.optional(),
    msg,
  ).optional();

const RegistrationDirectOptionalRowRecord = z.preprocess(
  preprocessRegistrationRowRecord,
  rowRecordSchema
    .refine((val) => isSafeDirectRowRecord(val, new WeakSet()), {
      message:
        "Row record must be a clean plain object of bindable SQLite values",
    })
    .optional(),
);

const RegistrationDirectOptionalBatchRows = z.preprocess(
  preprocessRegistrationBatchRows,
  z
    .array(
      rowRecordSchema.refine((val) => isSafeDirectRowRecord(val, new WeakSet()), {
        message:
          "Each row must be a clean plain object of bindable SQLite values",
      }),
    )
    .optional(),
);

const RegistrationDirectOptionalColumnList = z.preprocess(
  preprocessRegistrationArrayOption,
  columnListSchema.optional(),
);

const RegistrationDirectOptionalReturning = z.preprocess(
  preprocessRegistrationArrayOption,
  returningSchema.optional(),
);

const RegistrationDirectOptionalExpectedVersion = z.preprocess(
  normalizeDirectRegistrationNumber,
  CoreExpectedVersionNumber.optional(),
);

const DIRECT_ROW_MSG = "Invalid row data: expected a clean plain object of bindable SQLite values";
const CM_ROW_MSG = "Invalid row data: expected a clean plain object, Map, or JSON object string";
const DIRECT_ROWS_MSG = "Invalid rows: expected a clean array of plain row objects";
const CM_ROWS_MSG = "Invalid rows: expected an array, Set, single row object, or JSON string of row objects";

const CoreDirectRequiredRowRecord = buildRequiredCoreField(coerceDirectRequiredRowRecord, rowRecordSchema, DIRECT_ROW_MSG);
const CoreRequiredRowRecord = buildRequiredCoreField(coerceCodeModeRowRecord, rowRecordSchema, CM_ROW_MSG);
const CoreDirectRequiredBatchRows = buildRequiredCoreField(coerceDirectRequiredBatchRows, batchRowsSchema, DIRECT_ROWS_MSG);
const CoreRequiredBatchRows = buildRequiredCoreField(coerceCodeModeBatchRows, batchRowsSchema, CM_ROWS_MSG);
const CoreDirectOptionalColumnList = buildOptionalCoreField(
  coerceDirectOptionalColumnList,
  columnListSchema,
  "Invalid column list: expected a column name string or clean array of strings",
);
const CoreOptionalColumnList = buildOptionalCoreField(
  coerceOptionalColumnList,
  columnListSchema,
  "Invalid column list: expected a column name string, array, or Set of strings",
);
const CoreDirectOptionalReturning = buildOptionalCoreField(
  coerceDirectOptionalReturning,
  returningSchema,
  "Invalid returning: expected a boolean or clean array of column names",
);
const CoreOptionalReturning = buildOptionalCoreField(
  coerceOptionalReturning,
  returningSchema,
  "Invalid returning: expected a boolean, column list string, array, or Set",
);
const CoreDirectOptionalExpectedVersion = buildOptionalCoreField(
  coerceDirectOptionalExpectedVersion,
  CoreExpectedVersionNumber,
  "Invalid expectedVersion: expected a non-negative safe integer",
);
const CoreOptionalExpectedVersion = buildOptionalCoreField(
  coerceOptionalExpectedVersion,
  CoreExpectedVersionNumber,
  "Invalid expectedVersion: expected a non-negative safe integer",
);

const CoreDirectOptionalOnConflict = z.preprocess(
  nullToUndefined,
  z.enum(["ABORT", "FAIL", "IGNORE", "REPLACE", "ROLLBACK"]).optional(),
);

const CoreOptionalOnConflict = z.preprocess(
  coerceOptionalOnConflict,
  z.enum(["ABORT", "FAIL", "IGNORE", "REPLACE", "ROLLBACK"]).optional(),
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

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_upsert`.
 * Top-level `.strict()` ZodObject with optional fields and no `.default(...)`
 * injectors or sentinel leaks so `tools/list` exposes full JSON Schema and
 * Direct MCP validates literal types deterministically.
 */
export const UpsertSchema = z
  .object({
    ...makeTableSchemaFields(
      OptionalCoreString,
      OptionalCoreString,
      OptionalCoreString,
    ),
    ...makeUpsertDataFields(
      RegistrationDirectOptionalRowRecord,
      RegistrationDirectOptionalRowRecord,
    ),
    ...makeUpsertOptionFields(
      RegistrationDirectOptionalColumnList,
      RegistrationDirectOptionalReturning,
      RegistrationDirectOptionalExpectedVersion,
    ),
  })
  .strict()
  .superRefine(checkTopLevelRegistrationObject);

/** Strict Direct MCP post-preprocess schema for `sqlite_upsert`. */
export const UpsertDirectPostPreprocessSchema = z
  .object({
    table: CoreRequiredTableField.describe("Table name"),
    schema: DirectOptionalSchemaField.describe(
      "Optional database schema (e.g., 'main', 'temp', or attached database alias)",
    ),
    data: CoreDirectRequiredRowRecord.describe("Column-value pairs to insert"),
    conflictColumns: CoreDirectOptionalColumnList.describe(
      "Columns that form the unique constraint (ON CONFLICT). If omitted, falls back to INSERT OR REPLACE.",
    ),
    updateColumns: CoreDirectOptionalColumnList.describe(
      "Columns to update on conflict (default: all except conflict columns). Only used if conflictColumns is provided.",
    ),
    returning: CoreDirectOptionalReturning.describe(
      "Columns to return, or true for all columns",
    ),
    expectedVersion: CoreDirectOptionalExpectedVersion.describe(
      "Expected _version value for optimistic concurrency control (0 expects a new row insert). Requires conflictColumns and a versioned table.",
    ),
  })
  .strict();

/** Direct MCP handler-side validation schema for `sqlite_upsert`. */
export const UpsertValidationSchema = buildValidatedPreprocessSchema(
  preprocessUpsertDirectInput,
  INVALID_CORE_UPSERT_BATCH_INPUT,
  UpsertDirectPostPreprocessSchema,
  "Invalid parameters: expected a clean plain object with valid upsert parameters",
);

/** Strict Code Mode post-preprocess schema for `sqlite_upsert`. */
export const UpsertPostPreprocessSchema = z
  .object({
    table: CoreRequiredTableField.describe("Table name"),
    data: CoreRequiredRowRecord.describe("Column-value pairs to insert"),
    conflictColumns: CoreOptionalColumnList.describe(
      "Columns that form the unique constraint (ON CONFLICT). If omitted, falls back to INSERT OR REPLACE.",
    ),
    updateColumns: CoreOptionalColumnList.describe(
      "Columns to update on conflict (default: all except conflict columns). Only used if conflictColumns is provided.",
    ),
    returning: CoreOptionalReturning.describe(
      "Columns to return, or true for all columns",
    ),
    expectedVersion: CoreOptionalExpectedVersion.describe(
      "Expected _version value for optimistic concurrency control (0 expects a new row insert). Requires conflictColumns and a versioned table.",
    ),
  })
  .strict();

/** Code Mode handler-side validation schema for `sqlite_upsert`. */
export const UpsertCodeModeValidationSchema = buildValidatedPreprocessSchema(
  preprocessUpsertInput,
  INVALID_CORE_UPSERT_BATCH_INPUT,
  UpsertPostPreprocessSchema,
  "Invalid parameters: expected a plain object with valid upsert parameters",
);

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_batch_insert`.
 * Top-level `.strict()` ZodObject with optional fields and no `.default(...)`
 * injectors or sentinel leaks so `tools/list` exposes full JSON Schema and
 * Direct MCP validates literal types deterministically.
 */
export const BatchInsertSchema = z
  .object({
    ...makeTableSchemaFields(
      OptionalCoreString,
      OptionalCoreString,
      OptionalCoreString,
    ),
    ...makeBatchRowsFields(
      RegistrationDirectOptionalBatchRows,
      RegistrationDirectOptionalBatchRows,
    ),
    ...makeBatchOptionFields(
      CoreDirectOptionalOnConflict,
      RegistrationDirectOptionalReturning,
    ),
  })
  .strict()
  .superRefine(checkTopLevelRegistrationObject);

/** Strict Direct MCP post-preprocess schema for `sqlite_batch_insert`. */
export const BatchInsertDirectPostPreprocessSchema = z
  .object({
    table: CoreRequiredTableField.describe("Table name"),
    schema: DirectOptionalSchemaField.describe(
      "Optional database schema (e.g., 'main', 'temp', or attached database alias)",
    ),
    rows: CoreDirectRequiredBatchRows.describe(
      "Array of row objects to insert",
    ),
    onConflict: CoreDirectOptionalOnConflict.describe(
      "Conflict resolution strategy (ABORT, FAIL, IGNORE, REPLACE, or ROLLBACK)",
    ),
    returning: CoreDirectOptionalReturning.describe(
      "Columns to return, or true for all columns",
    ),
  })
  .strict();

/** Direct MCP handler-side validation schema for `sqlite_batch_insert`. */
export const BatchInsertValidationSchema = buildValidatedPreprocessSchema(
  preprocessBatchInsertDirectInput,
  INVALID_CORE_UPSERT_BATCH_INPUT,
  BatchInsertDirectPostPreprocessSchema,
  "Invalid parameters: expected a clean plain object with valid batch insert parameters",
);

/** Strict Code Mode post-preprocess schema for `sqlite_batch_insert`. */
export const BatchInsertPostPreprocessSchema = z
  .object({
    table: CoreRequiredTableField.describe("Table name"),
    rows: CoreRequiredBatchRows.describe("Array of row objects to insert"),
    onConflict: CoreOptionalOnConflict.describe(
      "Conflict resolution strategy (ABORT, FAIL, IGNORE, REPLACE, or ROLLBACK)",
    ),
    returning: CoreOptionalReturning.describe(
      "Columns to return, or true for all columns",
    ),
  })
  .strict();

/** Code Mode handler-side validation schema for `sqlite_batch_insert`. */
export const BatchInsertCodeModeValidationSchema = buildValidatedPreprocessSchema(
  preprocessBatchInsertInput,
  INVALID_CORE_UPSERT_BATCH_INPUT,
  BatchInsertPostPreprocessSchema,
  "Invalid parameters: expected a plain object with valid batch insert parameters",
);

export type UpsertInput = z.infer<typeof UpsertValidationSchema>;
export type BatchInsertInput = z.infer<typeof BatchInsertValidationSchema>;
