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
import {
  coerceDirectOptionalBatchRows,
  coerceDirectOptionalColumnList,
  coerceDirectOptionalExpectedVersion,
  coerceDirectOptionalReturning,
  coerceDirectOptionalRowRecord,
  coerceDirectRequiredBatchRows,
  coerceDirectRequiredRowRecord,
  preprocessBatchInsertDirectInput,
  preprocessUpsertDirectInput,
} from "./upsert-and-batch-direct-preprocess.js";
import {
  INVALID_CORE_UPSERT_BATCH_INPUT,
  applySchemaToTable,
  coerceBatchRows,
  coerceColumnList,
  coerceOptionalBatchRows,
  coerceOptionalColumnList,
  coerceOptionalExpectedVersion,
  coerceOptionalOnConflict,
  coerceOptionalReturning,
  coerceOptionalRowRecord,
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
  val === null ? undefined : val;

const OptionalCoreString = z.preprocess(nullToUndefined, z.string().optional());

const DirectOptionalSchemaField = z
  .string()
  .refine((s) => s.trim().length > 0, {
    message: "Schema cannot be empty",
  })
  .optional();

const rejectNonScalarObject = (val: unknown): unknown =>
  typeof val === "object" && val !== null ? INVALID_CORE_UPSERT_BATCH_INPUT : val;

const CoreRequiredTableField = z.preprocess(
  rejectNonScalarObject,
  z
    .string()
    .min(1, "Table name is required")
    .refine((t) => t.trim().length > 0, {
      message: "Table name cannot be empty",
    }),
);

const CoreOptionalTableAliasField = z.preprocess(
  rejectNonScalarObject,
  z
    .string()
    .min(1, "Table name is required")
    .refine((t) => t.trim().length > 0, {
      message: "Table name cannot be empty",
    })
    .optional(),
);

const CoreDirectOptionalRowRecord = z.preprocess(
  coerceDirectOptionalRowRecord,
  z.record(z.string(), z.unknown()).optional(),
);

const CoreDirectRequiredRowRecord = z.preprocess(
  coerceDirectRequiredRowRecord,
  z.record(z.string(), z.unknown()),
);

const CoreOptionalRowRecord = z.preprocess(
  coerceOptionalRowRecord,
  z.record(z.string(), z.unknown()).optional(),
);

const CoreRequiredRowRecord = z.preprocess(
  coerceRowRecord,
  z.record(z.string(), z.unknown()),
);

const CoreDirectOptionalBatchRows = z.preprocess(
  coerceDirectOptionalBatchRows,
  z.array(z.record(z.string(), z.unknown())).optional(),
);

const CoreDirectRequiredBatchRows = z.preprocess(
  coerceDirectRequiredBatchRows,
  z.array(z.record(z.string(), z.unknown())),
);

const CoreOptionalBatchRows = z.preprocess(
  coerceOptionalBatchRows,
  z.array(z.record(z.string(), z.unknown())).optional(),
);

const CoreRequiredBatchRows = z.preprocess(
  coerceBatchRows,
  z.array(z.record(z.string(), z.unknown())),
);

const CoreDirectOptionalColumnList = z.preprocess(
  coerceDirectOptionalColumnList,
  z.union([z.array(z.string()), z.string()]).optional(),
);

const CoreOptionalColumnList = z.preprocess(
  coerceOptionalColumnList,
  z.union([z.array(z.string()), z.string()]).optional(),
);

const CoreDirectOptionalReturning = z.preprocess(
  coerceDirectOptionalReturning,
  z.union([z.boolean(), z.array(z.string())]).optional(),
);

const CoreOptionalReturning = z.preprocess(
  coerceOptionalReturning,
  z.union([z.boolean(), z.array(z.string())]).optional(),
);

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

const CoreDirectOptionalExpectedVersion = z.preprocess(
  coerceDirectOptionalExpectedVersion,
  CoreExpectedVersionNumber.optional(),
);

const CoreOptionalExpectedVersion = z.preprocess(
  coerceOptionalExpectedVersion,
  CoreExpectedVersionNumber.optional(),
);

const CoreDirectOptionalOnConflict = z.preprocess(
  nullToUndefined,
  z.enum(["ABORT", "FAIL", "IGNORE", "REPLACE", "ROLLBACK"]).optional(),
);

const CoreOptionalOnConflict = z.preprocess(
  coerceOptionalOnConflict,
  z.enum(["ABORT", "FAIL", "IGNORE", "REPLACE", "ROLLBACK"]).optional(),
);

const sharedCoreTableAndSchemaRegistrationFields = {
  table: OptionalCoreString.describe("Table name"),
  tableName: OptionalCoreString.describe("Alias for table"),
  table_name: OptionalCoreString.describe("Alias for table"),
  name: OptionalCoreString.describe("Alias for table"),
  tbl: OptionalCoreString.describe("Alias for table"),
  schema: OptionalCoreString.describe(
    "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
  ),
  database: OptionalCoreString.describe("Alias for schema"),
  db: OptionalCoreString.describe("Alias for schema"),
  alias: OptionalCoreString.describe("Alias for schema"),
};

const sharedCoreTableAndSchemaDirectPostFields = {
  table: CoreRequiredTableField.describe("Table name"),
  tableName: CoreOptionalTableAliasField.describe("Alias for table"),
  table_name: CoreOptionalTableAliasField.describe("Alias for table"),
  name: CoreOptionalTableAliasField.describe("Alias for table"),
  tbl: CoreOptionalTableAliasField.describe("Alias for table"),
  schema: DirectOptionalSchemaField.describe(
    "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
  ),
  database: DirectOptionalSchemaField.describe("Alias for schema"),
  db: DirectOptionalSchemaField.describe("Alias for schema"),
  alias: DirectOptionalSchemaField.describe("Alias for schema"),
};

const sharedCoreTableAndSchemaPostFields = {
  table: CoreRequiredTableField.describe("Table name"),
  tableName: CoreOptionalTableAliasField.describe("Alias for table"),
  table_name: CoreOptionalTableAliasField.describe("Alias for table"),
  name: CoreOptionalTableAliasField.describe("Alias for table"),
  tbl: CoreOptionalTableAliasField.describe("Alias for table"),
  schema: OptionalCoreString.describe(
    "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
  ),
  database: OptionalCoreString.describe("Alias for schema"),
  db: OptionalCoreString.describe("Alias for schema"),
  alias: OptionalCoreString.describe("Alias for schema"),
};

const sharedDirectUpsertOptionFields = {
  conflictColumns: CoreDirectOptionalColumnList.describe(
    "Columns that form the unique constraint (ON CONFLICT). If omitted, falls back to INSERT OR REPLACE.",
  ),
  conflict_columns: CoreDirectOptionalColumnList.describe(
    "Alias for conflictColumns",
  ),
  conflictColumn: CoreDirectOptionalColumnList.describe(
    "Alias for conflictColumns",
  ),
  conflict_column: CoreDirectOptionalColumnList.describe(
    "Alias for conflictColumns",
  ),
  onConflict: CoreDirectOptionalColumnList.describe(
    "Alias for conflictColumns",
  ),
  on_conflict: CoreDirectOptionalColumnList.describe(
    "Alias for conflictColumns",
  ),
  updateColumns: CoreDirectOptionalColumnList.describe(
    "Columns to update on conflict (default: all except conflict columns). Only used if conflictColumns is provided.",
  ),
  update_columns: CoreDirectOptionalColumnList.describe(
    "Alias for updateColumns",
  ),
  updateColumn: CoreDirectOptionalColumnList.describe(
    "Alias for updateColumns",
  ),
  update_column: CoreDirectOptionalColumnList.describe(
    "Alias for updateColumns",
  ),
  returning: CoreDirectOptionalReturning.describe(
    "Columns to return, or true for all columns",
  ),
  expectedVersion: CoreDirectOptionalExpectedVersion.describe(
    "Expected _version value for optimistic concurrency control (0 expects a new row insert). Requires conflictColumns and a versioned table.",
  ),
  expected_version: CoreDirectOptionalExpectedVersion.describe(
    "Alias for expectedVersion",
  ),
  version: CoreDirectOptionalExpectedVersion.describe(
    "Alias for expectedVersion",
  ),
};

const sharedUpsertOptionFields = {
  conflictColumns: CoreOptionalColumnList.describe(
    "Columns that form the unique constraint (ON CONFLICT). If omitted, falls back to INSERT OR REPLACE.",
  ),
  conflict_columns: CoreOptionalColumnList.describe("Alias for conflictColumns"),
  conflictColumn: CoreOptionalColumnList.describe("Alias for conflictColumns"),
  conflict_column: CoreOptionalColumnList.describe("Alias for conflictColumns"),
  onConflict: CoreOptionalColumnList.describe("Alias for conflictColumns"),
  on_conflict: CoreOptionalColumnList.describe("Alias for conflictColumns"),
  updateColumns: CoreOptionalColumnList.describe(
    "Columns to update on conflict (default: all except conflict columns). Only used if conflictColumns is provided.",
  ),
  update_columns: CoreOptionalColumnList.describe("Alias for updateColumns"),
  updateColumn: CoreOptionalColumnList.describe("Alias for updateColumns"),
  update_column: CoreOptionalColumnList.describe("Alias for updateColumns"),
  returning: CoreOptionalReturning.describe(
    "Columns to return, or true for all columns",
  ),
  expectedVersion: CoreOptionalExpectedVersion.describe(
    "Expected _version value for optimistic concurrency control (0 expects a new row insert). Requires conflictColumns and a versioned table.",
  ),
  expected_version: CoreOptionalExpectedVersion.describe(
    "Alias for expectedVersion",
  ),
  version: CoreOptionalExpectedVersion.describe("Alias for expectedVersion"),
};

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_upsert`.
 * Top-level `.strict()` ZodObject with optional fields and no `.default(...)`
 * injectors so `tools/list` exposes full JSON Schema and Direct MCP calls
 * validate literal types deterministically without Code Mode coercions.
 */
export const UpsertSchema = z
  .object({
    ...sharedCoreTableAndSchemaRegistrationFields,
    data: CoreDirectOptionalRowRecord.describe("Column-value pairs to insert"),
    values: CoreDirectOptionalRowRecord.describe("Alias for data"),
    row: CoreDirectOptionalRowRecord.describe("Alias for data"),
    record: CoreDirectOptionalRowRecord.describe("Alias for data"),
    item: CoreDirectOptionalRowRecord.describe("Alias for data"),
    ...sharedDirectUpsertOptionFields,
  })
  .strict();

/** Strict Direct MCP post-preprocess schema for `sqlite_upsert`. */
export const UpsertDirectPostPreprocessSchema = z
  .object({
    ...sharedCoreTableAndSchemaDirectPostFields,
    data: CoreDirectRequiredRowRecord.describe("Column-value pairs to insert"),
    values: CoreDirectOptionalRowRecord.describe("Alias for data"),
    row: CoreDirectOptionalRowRecord.describe("Alias for data"),
    record: CoreDirectOptionalRowRecord.describe("Alias for data"),
    item: CoreDirectOptionalRowRecord.describe("Alias for data"),
    ...sharedDirectUpsertOptionFields,
  })
  .strict();

/** Direct MCP handler-side validation schema for `sqlite_upsert`. */
export const UpsertValidationSchema = z.preprocess(
  preprocessUpsertDirectInput,
  UpsertDirectPostPreprocessSchema,
);

/** Strict Code Mode post-preprocess schema for `sqlite_upsert`. */
export const UpsertPostPreprocessSchema = z
  .object({
    ...sharedCoreTableAndSchemaPostFields,
    data: CoreRequiredRowRecord.describe("Column-value pairs to insert"),
    values: CoreOptionalRowRecord.describe("Alias for data"),
    row: CoreOptionalRowRecord.describe("Alias for data"),
    record: CoreOptionalRowRecord.describe("Alias for data"),
    item: CoreOptionalRowRecord.describe("Alias for data"),
    ...sharedUpsertOptionFields,
  })
  .strict();

/** Code Mode handler-side validation schema for `sqlite_upsert`. */
export const UpsertCodeModeValidationSchema = z.preprocess(
  preprocessUpsertInput,
  UpsertPostPreprocessSchema,
);

const sharedDirectBatchInsertOptionFields = {
  onConflict: CoreDirectOptionalOnConflict.describe(
    "Conflict resolution strategy (ABORT, FAIL, IGNORE, REPLACE, or ROLLBACK)",
  ),
  on_conflict: CoreDirectOptionalOnConflict.describe("Alias for onConflict"),
  conflictAction: CoreDirectOptionalOnConflict.describe("Alias for onConflict"),
  conflict_action: CoreDirectOptionalOnConflict.describe(
    "Alias for onConflict",
  ),
  returning: CoreDirectOptionalReturning.describe(
    "Columns to return, or true for all columns",
  ),
};

const sharedBatchInsertOptionFields = {
  onConflict: CoreOptionalOnConflict.describe(
    "Conflict resolution strategy (ABORT, FAIL, IGNORE, REPLACE, or ROLLBACK)",
  ),
  on_conflict: CoreOptionalOnConflict.describe("Alias for onConflict"),
  conflictAction: CoreOptionalOnConflict.describe("Alias for onConflict"),
  conflict_action: CoreOptionalOnConflict.describe("Alias for onConflict"),
  returning: CoreOptionalReturning.describe(
    "Columns to return, or true for all columns",
  ),
};

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_batch_insert`.
 * Top-level `.strict()` ZodObject with optional fields and no `.default(...)`
 * injectors so `tools/list` exposes full JSON Schema and Direct MCP calls
 * validate literal types deterministically without Code Mode coercions.
 */
export const BatchInsertSchema = z
  .object({
    ...sharedCoreTableAndSchemaRegistrationFields,
    rows: CoreDirectOptionalBatchRows.describe("Array of row objects to insert"),
    data: CoreDirectOptionalBatchRows.describe("Alias for rows"),
    values: CoreDirectOptionalBatchRows.describe("Alias for rows"),
    items: CoreDirectOptionalBatchRows.describe("Alias for rows"),
    records: CoreDirectOptionalBatchRows.describe("Alias for rows"),
    ...sharedDirectBatchInsertOptionFields,
  })
  .strict();

/** Strict Direct MCP post-preprocess schema for `sqlite_batch_insert`. */
export const BatchInsertDirectPostPreprocessSchema = z
  .object({
    ...sharedCoreTableAndSchemaDirectPostFields,
    rows: CoreDirectRequiredBatchRows.describe("Array of row objects to insert"),
    data: CoreDirectOptionalBatchRows.describe("Alias for rows"),
    values: CoreDirectOptionalBatchRows.describe("Alias for rows"),
    items: CoreDirectOptionalBatchRows.describe("Alias for rows"),
    records: CoreDirectOptionalBatchRows.describe("Alias for rows"),
    ...sharedDirectBatchInsertOptionFields,
  })
  .strict();

/** Direct MCP handler-side validation schema for `sqlite_batch_insert`. */
export const BatchInsertValidationSchema = z.preprocess(
  preprocessBatchInsertDirectInput,
  BatchInsertDirectPostPreprocessSchema,
);

/** Strict Code Mode post-preprocess schema for `sqlite_batch_insert`. */
export const BatchInsertPostPreprocessSchema = z
  .object({
    ...sharedCoreTableAndSchemaPostFields,
    rows: CoreRequiredBatchRows.describe("Array of row objects to insert"),
    data: CoreOptionalBatchRows.describe("Alias for rows"),
    values: CoreOptionalBatchRows.describe("Alias for rows"),
    items: CoreOptionalBatchRows.describe("Alias for rows"),
    records: CoreOptionalBatchRows.describe("Alias for rows"),
    ...sharedBatchInsertOptionFields,
  })
  .strict();

/** Code Mode handler-side validation schema for `sqlite_batch_insert`. */
export const BatchInsertCodeModeValidationSchema = z.preprocess(
  preprocessBatchInsertInput,
  BatchInsertPostPreprocessSchema,
);

export type UpsertInput = z.infer<typeof UpsertValidationSchema>;
export type BatchInsertInput = z.infer<typeof BatchInsertValidationSchema>;
