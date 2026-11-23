/**
 * Virtual Table Info & Drop Schemas (Dual-Schema Architecture)
 *
 * Separates pure top-level `.strict()` registration schemas (`VirtualTableInfoSchema`,
 * `DropVirtualTableSchema`) from strict Direct MCP validation (`*ValidationSchema`)
 * and permissive Code Mode normalization (`*CodeModeValidationSchema`).
 */

import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import {
  INVALID_ADMIN_INPUT,
  OptionalAdminString,
} from "../admin/backup-analyze-preprocess.js";
import { OptionalAdminBoolean } from "../admin/integrity-optimize-direct-preprocess.js";
import { rejectConflictingPragmaAliases } from "../admin/pragma-preprocess.js";
import { listVtableValidatedSchemaField } from "./vtable-list-preprocess.js";
import { listVtableDirectSchemaField } from "./vtable-list-direct-preprocess.js";
import {
  preprocessDropVirtualTableDirectInput,
  preprocessVirtualTableInfoDirectInput,
  VTABLE_DROP_DIRECT_CONFLICT_GROUPS,
  VTABLE_INFO_DIRECT_CONFLICT_GROUPS,
  vtableInfoDropDirectTableField,
} from "./vtable-info-drop-direct-preprocess.js";
import {
  DropIfExistsField,
  DropIgnoreMissingField,
  preprocessDropVirtualTableInput,
  preprocessVirtualTableInfoInput,
  VTABLE_DROP_CONFLICT_GROUPS,
  VTABLE_INFO_CONFLICT_GROUPS,
  vtableInfoDropTableField,
} from "./vtable-info-drop-preprocess.js";

const VTABLE_SCHEMA_DESC =
  "Optional database schema name (e.g., 'main', 'temp', or attached database alias)";

export const VirtualTableInfoSchema = z
  .object({
    tableName: OptionalAdminString.describe("Name of the virtual table"),
    table: OptionalAdminString.describe("Alias for tableName"),
    tbl: OptionalAdminString.describe("Alias for tableName"),
    name: OptionalAdminString.describe("Alias for tableName"),
    vtable: OptionalAdminString.describe("Alias for tableName"),
    virtualTable: OptionalAdminString.describe("Alias for tableName"),
    target: OptionalAdminString.describe("Alias for tableName"),
    schema: OptionalAdminString.describe(VTABLE_SCHEMA_DESC),
    database: OptionalAdminString.describe("Alias for schema"),
    db: OptionalAdminString.describe("Alias for schema"),
    alias: OptionalAdminString.describe("Alias for schema"),
  })
  .strict();

export const VirtualTableInfoDirectPostPreprocessSchema = z
  .object({
    tableName: vtableInfoDropDirectTableField.describe(
      "Name of the virtual table",
    ),
    table: vtableInfoDropDirectTableField
      .optional()
      .describe("Alias for tableName"),
    tbl: vtableInfoDropDirectTableField
      .optional()
      .describe("Alias for tableName"),
    name: vtableInfoDropDirectTableField
      .optional()
      .describe("Alias for tableName"),
    vtable: vtableInfoDropDirectTableField
      .optional()
      .describe("Alias for tableName"),
    virtualTable: vtableInfoDropDirectTableField
      .optional()
      .describe("Alias for tableName"),
    target: vtableInfoDropDirectTableField
      .optional()
      .describe("Alias for tableName"),
    schema: listVtableDirectSchemaField.optional().describe(VTABLE_SCHEMA_DESC),
    database: listVtableDirectSchemaField
      .optional()
      .describe("Alias for schema"),
    db: listVtableDirectSchemaField.optional().describe("Alias for schema"),
    alias: listVtableDirectSchemaField.optional().describe("Alias for schema"),
  })
  .strict()
  .superRefine((data, ctx) => {
    rejectConflictingPragmaAliases(
      data,
      ctx,
      VTABLE_INFO_DIRECT_CONFLICT_GROUPS,
    );
  });

/** Direct MCP handler validation schema for `sqlite_virtual_table_info`. */
export const VirtualTableInfoValidationSchema = buildValidatedPreprocessSchema(
  preprocessVirtualTableInfoDirectInput,
  INVALID_ADMIN_INPUT,
  VirtualTableInfoDirectPostPreprocessSchema,
);

export const VirtualTableInfoPostPreprocessSchema = z
  .object({
    tableName: vtableInfoDropTableField.describe("Name of the virtual table"),
    table: vtableInfoDropTableField.optional().describe("Alias for tableName"),
    table_name: vtableInfoDropTableField
      .optional()
      .describe("Alias for tableName"),
    tbl: vtableInfoDropTableField.optional().describe("Alias for tableName"),
    name: vtableInfoDropTableField.optional().describe("Alias for tableName"),
    vtable: vtableInfoDropTableField.optional().describe("Alias for tableName"),
    virtualTable: vtableInfoDropTableField
      .optional()
      .describe("Alias for tableName"),
    virtual_table: vtableInfoDropTableField
      .optional()
      .describe("Alias for tableName"),
    target: vtableInfoDropTableField.optional().describe("Alias for tableName"),
    schema: listVtableValidatedSchemaField.describe(VTABLE_SCHEMA_DESC),
    database: listVtableValidatedSchemaField.describe("Alias for schema"),
    db: listVtableValidatedSchemaField.describe("Alias for schema"),
    alias: listVtableValidatedSchemaField.describe("Alias for schema"),
  })
  .strict()
  .superRefine((data, ctx) => {
    rejectConflictingPragmaAliases(data, ctx, VTABLE_INFO_CONFLICT_GROUPS);
  });

/** Code Mode handler validation schema for `sqlite_virtual_table_info`. */
export const VirtualTableInfoCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessVirtualTableInfoInput,
    INVALID_ADMIN_INPUT,
    VirtualTableInfoPostPreprocessSchema,
  );

export const DropVirtualTableSchema = z
  .object({
    tableName: OptionalAdminString.describe(
      "Name of the virtual table to drop",
    ),
    table: OptionalAdminString.describe("Alias for tableName"),
    tbl: OptionalAdminString.describe("Alias for tableName"),
    name: OptionalAdminString.describe("Alias for tableName"),
    vtable: OptionalAdminString.describe("Alias for tableName"),
    virtualTable: OptionalAdminString.describe("Alias for tableName"),
    target: OptionalAdminString.describe("Alias for tableName"),
    schema: OptionalAdminString.describe(VTABLE_SCHEMA_DESC),
    database: OptionalAdminString.describe("Alias for schema"),
    db: OptionalAdminString.describe("Alias for schema"),
    alias: OptionalAdminString.describe("Alias for schema"),
    ifExists: OptionalAdminBoolean.describe(
      "If true, do not error if the virtual table does not exist",
    ),
    ignoreMissing: OptionalAdminBoolean.describe("Alias for ifExists"),
  })
  .strict();

export const DropVirtualTableDirectPostPreprocessSchema = z
  .object({
    tableName: vtableInfoDropDirectTableField.describe(
      "Name of the virtual table to drop",
    ),
    table: vtableInfoDropDirectTableField
      .optional()
      .describe("Alias for tableName"),
    tbl: vtableInfoDropDirectTableField
      .optional()
      .describe("Alias for tableName"),
    name: vtableInfoDropDirectTableField
      .optional()
      .describe("Alias for tableName"),
    vtable: vtableInfoDropDirectTableField
      .optional()
      .describe("Alias for tableName"),
    virtualTable: vtableInfoDropDirectTableField
      .optional()
      .describe("Alias for tableName"),
    target: vtableInfoDropDirectTableField
      .optional()
      .describe("Alias for tableName"),
    schema: listVtableDirectSchemaField.optional().describe(VTABLE_SCHEMA_DESC),
    database: listVtableDirectSchemaField
      .optional()
      .describe("Alias for schema"),
    db: listVtableDirectSchemaField.optional().describe("Alias for schema"),
    alias: listVtableDirectSchemaField.optional().describe("Alias for schema"),
    ifExists: z
      .boolean()
      .default(false)
      .describe("If true, do not error if the virtual table does not exist"),
    ignoreMissing: z.boolean().optional().describe("Alias for ifExists"),
  })
  .strict()
  .superRefine((data, ctx) => {
    rejectConflictingPragmaAliases(
      data,
      ctx,
      VTABLE_DROP_DIRECT_CONFLICT_GROUPS,
    );
  });

/** Direct MCP handler validation schema for `sqlite_drop_virtual_table`. */
export const DropVirtualTableValidationSchema = buildValidatedPreprocessSchema(
  preprocessDropVirtualTableDirectInput,
  INVALID_ADMIN_INPUT,
  DropVirtualTableDirectPostPreprocessSchema,
);

export const DropVirtualTablePostPreprocessSchema = z
  .object({
    tableName: vtableInfoDropTableField.describe(
      "Name of the virtual table to drop",
    ),
    table: vtableInfoDropTableField.optional().describe("Alias for tableName"),
    table_name: vtableInfoDropTableField
      .optional()
      .describe("Alias for tableName"),
    tbl: vtableInfoDropTableField.optional().describe("Alias for tableName"),
    name: vtableInfoDropTableField.optional().describe("Alias for tableName"),
    vtable: vtableInfoDropTableField.optional().describe("Alias for tableName"),
    virtualTable: vtableInfoDropTableField
      .optional()
      .describe("Alias for tableName"),
    virtual_table: vtableInfoDropTableField
      .optional()
      .describe("Alias for tableName"),
    target: vtableInfoDropTableField.optional().describe("Alias for tableName"),
    schema: listVtableValidatedSchemaField.describe(VTABLE_SCHEMA_DESC),
    database: listVtableValidatedSchemaField.describe("Alias for schema"),
    db: listVtableValidatedSchemaField.describe("Alias for schema"),
    alias: listVtableValidatedSchemaField.describe("Alias for schema"),
    ifExists: DropIfExistsField.describe(
      "If true, do not error if the virtual table does not exist",
    ),
    if_exists: DropIgnoreMissingField.describe("Alias for ifExists"),
    ignoreMissing: DropIgnoreMissingField.describe("Alias for ifExists"),
    ignore_missing: DropIgnoreMissingField.describe("Alias for ifExists"),
  })
  .strict()
  .superRefine((data, ctx) => {
    rejectConflictingPragmaAliases(data, ctx, VTABLE_DROP_CONFLICT_GROUPS);
  });

/** Code Mode handler validation schema for `sqlite_drop_virtual_table`. */
export const DropVirtualTableCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessDropVirtualTableInput,
    INVALID_ADMIN_INPUT,
    DropVirtualTablePostPreprocessSchema,
  );

export type VirtualTableInfoInput = z.infer<
  typeof VirtualTableInfoValidationSchema
>;
export type DropVirtualTableInput = z.infer<
  typeof DropVirtualTableValidationSchema
>;
