/**
 * R-Tree & Series Virtual Table Input Schemas
 */

import { z } from "zod";
import { isRecord } from "../../../../utils/type-guards.js";
import { parseTableReference, unquoteIdentifier } from "../../../../utils/index.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  coerceNumber,
  stripNullOptionalFields,
} from "./outputs-and-helpers.js";
import {
  listVtableSchemaField,
  vtableNameField,
} from "./dbstat-and-vtable.js";

const rtreeDimensionsBase = z
  .number()
  .int()
  .min(1, "Dimensions must be at least 1")
  .max(5, "Dimensions cannot exceed 5");

const vtableColumnField = z
  .string()
  .trim()
  .min(1, "Column name cannot be empty")
  .max(100, "Column name exceeds maximum allowed length of 100 characters");

const deriveTableFromDottedCol = (
  val: unknown,
  colKey: "idColumn" | "columnName",
): unknown => {
  if (!isRecord(val) || val["tableName"] !== undefined) return val;
  const rawCol = val[colKey];
  if (typeof rawCol !== "string") return val;
  const trimmed = rawCol.trim();
  const unquoted = unquoteIdentifier(trimmed);
  const candidate =
    parseTableReference(trimmed).schema !== undefined ? trimmed : unquoted;
  const parsed = parseTableReference(candidate);
  if (
    parsed.schema !== undefined &&
    parsed.schema.trim() !== "" &&
    parsed.table.trim() !== ""
  ) {
    const innerParsed = parseTableReference(parsed.table);
    if (
      innerParsed.schema !== undefined &&
      innerParsed.schema.trim() !== "" &&
      innerParsed.table.trim() !== ""
    ) {
      return {
        ...val,
        ...(val["schema"] === undefined
          ? { schema: parsed.schema.trim() }
          : {}),
        tableName: innerParsed.schema.trim(),
        [colKey]: innerParsed.table.trim(),
      };
    }
    return {
      ...val,
      tableName: parsed.schema.trim(),
      [colKey]: parsed.table.trim(),
    };
  }
  return val;
};

export const CreateRtreeTableSchema = z.preprocess(
  (val) =>
    deriveTableFromDottedCol(
      stripNullOptionalFields(
        resolveAliasesMoved(val, {
          table_name: "tableName",
          table: "tableName",
          tbl: "tableName",
          name: "tableName",
          vtable: "tableName",
          virtualTable: "tableName",
          virtual_table: "tableName",
          target: "tableName",
          database: "schema",
          db: "schema",
          alias: "schema",
          dims: "dimensions",
          dimension: "dimensions",
          dim: "dimensions",
          id_column: "idColumn",
          idCol: "idColumn",
          id_col: "idColumn",
          id: "idColumn",
          pk: "idColumn",
          primaryKey: "idColumn",
          primary_key: "idColumn",
          column: "idColumn",
          columnName: "idColumn",
          column_name: "idColumn",
          col: "idColumn",
          colName: "idColumn",
          col_name: "idColumn",
          field: "idColumn",
        }),
        [
          "table_name",
          "table",
          "tbl",
          "name",
          "vtable",
          "virtualTable",
          "virtual_table",
          "target",
          "schema",
          "database",
          "db",
          "alias",
          "dimensions",
          "dims",
          "dimension",
          "dim",
          "idColumn",
          "id_column",
          "idCol",
          "id_col",
          "id",
          "pk",
          "primaryKey",
          "primary_key",
          "column",
          "columnName",
          "column_name",
          "col",
          "colName",
          "col_name",
          "field",
        ],
      ),
      "idColumn",
    ),
  z
    .object({
      tableName: vtableNameField.describe("Name for the R-Tree table"),
      table: vtableNameField.optional().describe("Alias for tableName"),
      tbl: vtableNameField.optional().describe("Alias for tableName"),
      name: vtableNameField.optional().describe("Alias for tableName"),
      vtable: vtableNameField.optional().describe("Alias for tableName"),
      virtualTable: vtableNameField.optional().describe("Alias for tableName"),
      target: vtableNameField.optional().describe("Alias for tableName"),
      schema: listVtableSchemaField.describe(
        "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
      ),
      database: listVtableSchemaField.describe("Alias for schema"),
      db: listVtableSchemaField.describe("Alias for schema"),
      alias: listVtableSchemaField.describe("Alias for schema"),
      dimensions: z.preprocess(
        coerceNumber,
        rtreeDimensionsBase
          .optional()
          .default(2)
          .describe("Number of dimensions (1-5)"),
      ),
      dims: z.preprocess(
        coerceNumber,
        rtreeDimensionsBase.optional().describe("Alias for dimensions"),
      ),
      dimension: z.preprocess(
        coerceNumber,
        rtreeDimensionsBase.optional().describe("Alias for dimensions"),
      ),
      dim: z.preprocess(
        coerceNumber,
        rtreeDimensionsBase.optional().describe("Alias for dimensions"),
      ),
      idColumn: vtableColumnField
        .optional()
        .default("id")
        .describe("ID column name"),
      idCol: vtableColumnField.optional().describe("Alias for idColumn"),
      id: vtableColumnField.optional().describe("Alias for idColumn"),
      pk: vtableColumnField.optional().describe("Alias for idColumn"),
      primaryKey: vtableColumnField.optional().describe("Alias for idColumn"),
      column: vtableColumnField.optional().describe("Alias for idColumn"),
      columnName: vtableColumnField.optional().describe("Alias for idColumn"),
      col: vtableColumnField.optional().describe("Alias for idColumn"),
      colName: vtableColumnField.optional().describe("Alias for idColumn"),
      field: vtableColumnField.optional().describe("Alias for idColumn"),
    })
    .strict(),
);

const seriesStepBase = z
  .number()
  .int()
  .refine((val) => val !== 0, { message: "Step cannot be zero" });

export const CreateSeriesTableSchema = z.preprocess(
  (val) =>
    deriveTableFromDottedCol(
      stripNullOptionalFields(
        resolveAliasesMoved(val, {
          table_name: "tableName",
          table: "tableName",
          tbl: "tableName",
          name: "tableName",
          vtable: "tableName",
          virtualTable: "tableName",
          virtual_table: "tableName",
          target: "tableName",
          database: "schema",
          db: "schema",
          alias: "schema",
          from: "start",
          to: "stop",
          end: "stop",
          increment: "step",
          by: "step",
          stepSize: "step",
          step_size: "step",
          column_name: "columnName",
          column: "columnName",
          col: "columnName",
          colName: "columnName",
          col_name: "columnName",
          field: "columnName",
          idColumn: "columnName",
          id_column: "columnName",
          idCol: "columnName",
          id_col: "columnName",
          id: "columnName",
          pk: "columnName",
          primaryKey: "columnName",
          primary_key: "columnName",
        }),
        [
          "table_name",
          "table",
          "tbl",
          "name",
          "vtable",
          "virtualTable",
          "virtual_table",
          "target",
          "schema",
          "database",
          "db",
          "alias",
          "from",
          "to",
          "end",
          "step",
          "increment",
          "by",
          "stepSize",
          "step_size",
          "columnName",
          "column_name",
          "column",
          "col",
          "colName",
          "col_name",
          "field",
          "idColumn",
          "id_column",
          "idCol",
          "id_col",
          "id",
          "pk",
          "primaryKey",
          "primary_key",
        ],
      ),
      "columnName",
    ),
  z
    .object({
      tableName: vtableNameField.describe("Name for the series table"),
      table: vtableNameField.optional().describe("Alias for tableName"),
      tbl: vtableNameField.optional().describe("Alias for tableName"),
      name: vtableNameField.optional().describe("Alias for tableName"),
      vtable: vtableNameField.optional().describe("Alias for tableName"),
      virtualTable: vtableNameField.optional().describe("Alias for tableName"),
      target: vtableNameField.optional().describe("Alias for tableName"),
      schema: listVtableSchemaField.describe(
        "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
      ),
      database: listVtableSchemaField.describe("Alias for schema"),
      db: listVtableSchemaField.describe("Alias for schema"),
      alias: listVtableSchemaField.describe("Alias for schema"),
      start: z.preprocess(coerceNumber, z.number().int().describe("Start value")),
      from: z.preprocess(
        coerceNumber,
        z.number().int().optional().describe("Alias for start"),
      ),
      stop: z.preprocess(coerceNumber, z.number().int().describe("Stop value")),
      to: z.preprocess(
        coerceNumber,
        z.number().int().optional().describe("Alias for stop"),
      ),
      end: z.preprocess(
        coerceNumber,
        z.number().int().optional().describe("Alias for stop"),
      ),
      step: z.preprocess(
        coerceNumber,
        seriesStepBase.optional().default(1).describe("Step value"),
      ),
      increment: z.preprocess(
        coerceNumber,
        seriesStepBase.optional().describe("Alias for step"),
      ),
      by: z.preprocess(
        coerceNumber,
        seriesStepBase.optional().describe("Alias for step"),
      ),
      stepSize: z.preprocess(
        coerceNumber,
        seriesStepBase.optional().describe("Alias for step"),
      ),
      columnName: vtableColumnField
        .optional()
        .default("value")
        .describe("Column name"),
      column: vtableColumnField.optional().describe("Alias for columnName"),
      col: vtableColumnField.optional().describe("Alias for columnName"),
      colName: vtableColumnField.optional().describe("Alias for columnName"),
      field: vtableColumnField.optional().describe("Alias for columnName"),
      idColumn: vtableColumnField.optional().describe("Alias for columnName"),
      idCol: vtableColumnField.optional().describe("Alias for columnName"),
      id: vtableColumnField.optional().describe("Alias for columnName"),
      pk: vtableColumnField.optional().describe("Alias for columnName"),
      primaryKey: vtableColumnField.optional().describe("Alias for columnName"),
    })
    .strict(),
);

export type CreateRtreeTableInput = z.infer<typeof CreateRtreeTableSchema>;
export type CreateSeriesTableInput = z.infer<typeof CreateSeriesTableSchema>;
