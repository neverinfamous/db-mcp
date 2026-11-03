/**
 * Core OCC / Versioning Input & Output Schemas
 */

import { z } from "zod";
import { OptionalWhereConditionsSchema } from "../where.js";
import { RowRecordSchema } from "../common.js";
import { ErrorFieldsMixin } from "../error-mixin.js";
import { resolveAliases } from "../../types.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { coerceBoolean, coerceNumber } from "./queries.js";
import {
  applySchemaToTable,
  coerceRowRecord,
  coerceSetToArray,
  unwrapSingleStringIdentifiers,
} from "./upsert-and-batch.js";
import { preprocessFilterParams } from "./convenience.js";
import { inferTableFromQualifiedColumns } from "./datetime.js";

export const EnableVersioningSchema = z.preprocess(
  (val) => {
    const resolved = resolveAliases(val, {
      tableName: "table",
      table_name: "table",
      name: "table",
      tbl: "table",
      database: "schema",
      db: "schema",
      alias: "schema",
    });
    if (isRecord(resolved)) {
      const target: Record<string, unknown> = { ...resolved };
      const unpackedTable = coerceSetToArray(target["table"]);
      if (
        target["schema"] === undefined &&
        Array.isArray(unpackedTable) &&
        unpackedTable.length === 2 &&
        typeof unpackedTable[0] === "string" &&
        typeof unpackedTable[1] === "string"
      ) {
        target["schema"] = unpackedTable[0];
        target["table"] = unpackedTable[1];
      }
      unwrapSingleStringIdentifiers(target, ["table", "tableName", "schema"]);
      if (target["tableName"] !== undefined && typeof target["tableName"] !== "string") {
        delete target["tableName"];
      }
      if (target["schema"] === null) delete target["schema"];
      if (target["tableName"] === null) delete target["tableName"];
      applySchemaToTable(target);
      return target;
    }
    return resolved;
  },
  z.object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Name of the table to enable versioning for"),
    tableName: z.string().optional().describe("Alias for table"),
  }),
);

export const EnableVersioningOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    sql: z.string().optional(),
    alreadyEnabled: z.boolean().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const DisableVersioningSchema = z.preprocess(
  (val) => {
    const resolved = resolveAliases(val, {
      tableName: "table",
      table_name: "table",
      name: "table",
      tbl: "table",
      database: "schema",
      db: "schema",
      alias: "schema",
      if_exists: "ifExists",
      ignoreMissing: "ifExists",
    });
    if (isRecord(resolved)) {
      const target: Record<string, unknown> = { ...resolved };
      const unpackedTable = coerceSetToArray(target["table"]);
      if (
        target["schema"] === undefined &&
        Array.isArray(unpackedTable) &&
        unpackedTable.length === 2 &&
        typeof unpackedTable[0] === "string" &&
        typeof unpackedTable[1] === "string"
      ) {
        target["schema"] = unpackedTable[0];
        target["table"] = unpackedTable[1];
      }
      unwrapSingleStringIdentifiers(target, ["table", "tableName", "schema"]);
      if (target["tableName"] !== undefined && typeof target["tableName"] !== "string") {
        delete target["tableName"];
      }
      if (target["ifExists"] === null) delete target["ifExists"];
      if (target["if_exists"] === null) delete target["if_exists"];
      if (target["ignoreMissing"] === null) delete target["ignoreMissing"];
      if (target["schema"] === null) delete target["schema"];
      if (target["tableName"] === null) delete target["tableName"];
      applySchemaToTable(target);
      return target;
    }
    return resolved;
  },
  z.object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Name of the table to disable versioning for"),
    tableName: z.string().optional().describe("Alias for table"),
    ifExists: z.preprocess(coerceBoolean, z.boolean().optional().default(false)),
  }),
);

export const DisableVersioningOutputSchema = z
  .object({
    success: z.boolean(),
    message: z.string().optional(),
    sql: z.string().optional(),
  })
  .extend(ErrorFieldsMixin.shape);

export const CheckVersionSchema = z.preprocess(
  (val) => {
    const resolved = preprocessFilterParams(val, {
      id: "rowId",
      row_id: "rowId",
      id_column: "idColumn",
      column: "idColumn",
      columnName: "idColumn",
      pk: "idColumn",
      primaryKey: "idColumn",
    });
    if (!isRecord(resolved)) return resolved;
    const copy = { ...resolved };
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
    ),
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

export type EnableVersioningInput = z.infer<typeof EnableVersioningSchema>;
export type DisableVersioningInput = z.infer<typeof DisableVersioningSchema>;
export type CheckVersionInput = z.infer<typeof CheckVersionSchema>;
export type ConditionalUpdateInput = z.infer<typeof ConditionalUpdateSchema>;
