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
  unwrapSingleCollectionItem,
  vtableTableAliasKeys,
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

const vtableColumnField = z.preprocess(
  unwrapSingleCollectionItem,
  z
    .string()
    .trim()
    .min(1, "Column name cannot be empty")
    .max(100, "Column name exceeds maximum allowed length of 100 characters"),
);

const schemaAliasKeys = ["database", "db", "alias"] as const;
const rtreeDimAliasKeys = ["dims", "dimension", "dim"] as const;
const rtreeColAliasKeys = [
  "id_column", "idCol", "id_col", "id", "pk", "primaryKey", "primary_key",
  "column", "columnName", "column_name", "col", "colName", "col_name", "field",
] as const;
const rtreeOptionalKeys = [
  ...vtableTableAliasKeys, "schema", ...schemaAliasKeys,
  "dimensions", ...rtreeDimAliasKeys, "idColumn", ...rtreeColAliasKeys,
] as const;

const seriesStepAliasKeys = ["increment", "by", "stepSize", "step_size"] as const;
const seriesColAliasKeys = [
  "column_name", "column", "col", "colName", "col_name", "field",
  "idColumn", "id_column", "idCol", "id_col", "id", "pk", "primaryKey", "primary_key",
] as const;
const seriesOptionalKeys = [
  ...vtableTableAliasKeys, "schema", ...schemaAliasKeys,
  "from", "to", "end", "step", ...seriesStepAliasKeys, "columnName", ...seriesColAliasKeys,
] as const;

const unwrapRtreeOrSeriesCollectionInput = (
  val: unknown,
  mode: "rtree" | "series",
): unknown => {
  if (val instanceof Map || Object.prototype.toString.call(val) === "[object Map]") {
    return Object.fromEntries(val as Iterable<[unknown, unknown]>);
  }
  if (
    isRecord(val) &&
    Object.keys(val).length === 1 &&
    (val["tableName"] instanceof Map ||
      Object.prototype.toString.call(val["tableName"]) === "[object Map]")
  ) {
    return Object.fromEntries(val["tableName"] as Iterable<[unknown, unknown]>);
  }
  const listVal =
    val instanceof Set || Object.prototype.toString.call(val) === "[object Set]"
      ? Array.from(val as Iterable<unknown>)
      : Array.isArray(val)
        ? (val as unknown[])
        : undefined;
  if (listVal === undefined) return val;
  const filtered = listVal.some((a) => a !== undefined && a !== null)
    ? listVal.filter((a) => a !== undefined && a !== null)
    : listVal;
  if (filtered.length === 0) return {};
  if (filtered.length === 1) {
    return isRecord(filtered[0]) ? filtered[0] : { tableName: filtered[0] };
  }
  if (mode === "rtree") {
    return {
      tableName: filtered[0],
      ...(filtered[1] !== undefined ? { dimensions: filtered[1] } : {}),
      ...(filtered[2] !== undefined ? { idColumn: filtered[2] } : {}),
      ...(filtered[3] !== undefined ? { schema: filtered[3] } : {}),
    };
  }
  return {
    tableName: filtered[0],
    ...(filtered[1] !== undefined ? { start: filtered[1] } : {}),
    ...(filtered[2] !== undefined ? { stop: filtered[2] } : {}),
    ...(filtered[3] !== undefined ? { step: filtered[3] } : {}),
    ...(filtered[4] !== undefined ? { columnName: filtered[4] } : {}),
    ...(filtered[5] !== undefined ? { schema: filtered[5] } : {}),
  };
};

const stripBlankRtreeOrSeriesAliases = (
  val: unknown,
  groups: readonly {
    canonical: string;
    aliases: readonly string[];
    stripWhenCanonicalUndefined?: boolean;
  }[],
): unknown => {
  if (!isRecord(val)) return val;
  const copy: Record<string, unknown> = { ...val };
  const isNonBlank = (v: unknown): boolean => {
    const unwrapped = unwrapSingleCollectionItem(v);
    return (
      (typeof unwrapped === "string" && unwrapped.trim() !== "") ||
      typeof unwrapped === "boolean" ||
      typeof unwrapped === "number" ||
      typeof unwrapped === "bigint"
    );
  };
  const isBlankString = (v: unknown): boolean => {
    const unwrapped = unwrapSingleCollectionItem(v);
    return typeof unwrapped === "string" && unwrapped.trim() === "";
  };

  for (const { canonical, aliases, stripWhenCanonicalUndefined } of groups) {
    const allKeys = [canonical, ...aliases];
    const hasValid = allKeys.some((k) => isNonBlank(copy[k]));
    if (hasValid) {
      if (isBlankString(copy[canonical])) Reflect.deleteProperty(copy, canonical);
      for (const alias of aliases) {
        if (isBlankString(copy[alias])) Reflect.deleteProperty(copy, alias);
      }
    } else if (
      stripWhenCanonicalUndefined === true &&
      (copy[canonical] === undefined || copy[canonical] === null)
    ) {
      for (const alias of aliases) {
        if (isBlankString(copy[alias])) Reflect.deleteProperty(copy, alias);
      }
    }
  }
  return copy;
};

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
  (rawVal) => {
    const val = unwrapRtreeOrSeriesCollectionInput(rawVal, "rtree");
    return deriveTableFromDottedCol(
      stripNullOptionalFields(
        resolveAliasesMoved(
          stripBlankRtreeOrSeriesAliases(
            stripNullOptionalFields(val, rtreeOptionalKeys),
            [
              { canonical: "tableName", aliases: vtableTableAliasKeys },
              { canonical: "schema", aliases: schemaAliasKeys, stripWhenCanonicalUndefined: true },
              { canonical: "dimensions", aliases: rtreeDimAliasKeys, stripWhenCanonicalUndefined: true },
              { canonical: "idColumn", aliases: rtreeColAliasKeys, stripWhenCanonicalUndefined: true },
            ],
          ),
          {
            table_name: "tableName", table: "tableName", tbl: "tableName", name: "tableName",
            vtable: "tableName", virtualTable: "tableName", virtual_table: "tableName", target: "tableName",
            database: "schema", db: "schema", alias: "schema",
            dims: "dimensions", dimension: "dimensions", dim: "dimensions",
            id_column: "idColumn", idCol: "idColumn", id_col: "idColumn", id: "idColumn",
            pk: "idColumn", primaryKey: "idColumn", primary_key: "idColumn",
            column: "idColumn", columnName: "idColumn", column_name: "idColumn",
            col: "idColumn", colName: "idColumn", col_name: "idColumn", field: "idColumn",
          },
        ),
        rtreeOptionalKeys,
      ),
      "idColumn",
    );
  },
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
  (rawVal) => {
    const val = unwrapRtreeOrSeriesCollectionInput(rawVal, "series");
    return deriveTableFromDottedCol(
      stripNullOptionalFields(
        resolveAliasesMoved(
          stripBlankRtreeOrSeriesAliases(
            stripNullOptionalFields(val, seriesOptionalKeys),
            [
              { canonical: "tableName", aliases: vtableTableAliasKeys },
              { canonical: "schema", aliases: schemaAliasKeys, stripWhenCanonicalUndefined: true },
              { canonical: "start", aliases: ["from"] },
              { canonical: "stop", aliases: ["to", "end"] },
              { canonical: "step", aliases: seriesStepAliasKeys, stripWhenCanonicalUndefined: true },
              { canonical: "columnName", aliases: seriesColAliasKeys, stripWhenCanonicalUndefined: true },
            ],
          ),
          {
            table_name: "tableName", table: "tableName", tbl: "tableName", name: "tableName",
            vtable: "tableName", virtualTable: "tableName", virtual_table: "tableName", target: "tableName",
            database: "schema", db: "schema", alias: "schema",
            from: "start", to: "stop", end: "stop",
            increment: "step", by: "step", stepSize: "step", step_size: "step",
            column_name: "columnName", column: "columnName", col: "columnName",
            colName: "columnName", col_name: "columnName", field: "columnName",
            idColumn: "columnName", id_column: "columnName", idCol: "columnName", id_col: "columnName",
            id: "columnName", pk: "columnName", primaryKey: "columnName", primary_key: "columnName",
          },
        ),
        seriesOptionalKeys,
      ),
      "columnName",
    );
  },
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
