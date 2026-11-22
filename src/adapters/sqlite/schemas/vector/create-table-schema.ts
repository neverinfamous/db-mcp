/**
 * Vector Create Table Input Schemas (Dual-Schema Architecture)
 */

import { z } from "zod";
import { isPlainZeroArgObject } from "../../../../utils/type-guards.js";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { nullToUndefined } from "../text/search-helpers.js";
import { coerceNumber, stripOuterQuotes } from "./helpers-coercion.js";
import {
  hasInvalidVectorInputValue,
  INVALID_VECTOR_INPUT,
  preprocessStrictVectorParams,
} from "./helpers-strict.js";
import { unwrapVectorTupleOrMapParams } from "./helpers-unwrap.js";

const VECTOR_COLUMN_ITEM_NAME_KEYS = [
  "name",
  "column",
  "col",
  "field",
  "columnName",
  "column_name",
  "colName",
  "col_name",
] as const;

const VECTOR_COLUMN_ITEM_TYPE_KEYS = [
  "type",
  "dataType",
  "data_type",
  "colType",
  "col_type",
  "columnType",
  "column_type",
] as const;

export const VECTOR_CREATE_TABLE_ALIASES: Record<string, string> = {
  table: "tableName",
  table_name: "tableName",
  name: "tableName",
  tbl: "tableName",
  database: "schema",
  db: "schema",
  alias: "schema",
  dims: "dimensions",
  dimension: "dimensions",
  dim: "dimensions",
  id_type: "idType",
  columns: "additionalColumns",
  extraColumns: "additionalColumns",
  extra_columns: "additionalColumns",
  additional_columns: "additionalColumns",
  fields: "additionalColumns",
};

function splitVectorColumnDefStrings(input: string): string[] {
  const parts: string[] = [];
  let current = "";
  let depth = 0;
  for (const ch of input) {
    if (ch === "(") {
      depth++;
      current += ch;
    } else if (ch === ")" && depth > 0) {
      depth--;
      current += ch;
    } else if (ch === "," && depth === 0) {
      const trimmed = current.trim();
      if (trimmed.length > 0) parts.push(trimmed);
      current = "";
    } else {
      current += ch;
    }
  }
  const finalTrimmed = current.trim();
  if (finalTrimmed.length > 0) parts.push(finalTrimmed);
  return parts;
}

function moveColumnItemAliases(
  record: Record<string, unknown>,
  canonical: "name" | "type",
  keys: readonly string[],
): void {
  if (!(canonical in record) || record[canonical] === undefined) {
    for (const k of keys) {
      if (k === canonical) continue;
      if (k in record && record[k] !== undefined) {
        record[canonical] = record[k];
        Reflect.deleteProperty(record, k);
        break;
      }
    }
  }
  for (const k of keys) {
    if (k === canonical || !(k in record)) continue;
    if (
      record[k] === undefined ||
      Object.is(record[k], record[canonical]) ||
      (record[k] === null &&
        record[canonical] !== undefined &&
        record[canonical] !== null)
    ) {
      Reflect.deleteProperty(record, k);
    }
  }
}

export const VectorAdditionalColumnItemSchema = buildValidatedPreprocessSchema(
  (raw: unknown) => {
    if (typeof raw === "string") {
      const trimmed = raw.trim();
      const spaceIdx = trimmed.search(/\s/);
      if (spaceIdx > 0) {
        return {
          name: trimmed.slice(0, spaceIdx).trim(),
          type: trimmed.slice(spaceIdx + 1).trim(),
        };
      }
      return { name: trimmed, type: "TEXT" };
    }
    if (
      Array.isArray(raw) &&
      raw.length >= 1 &&
      raw.length <= 2 &&
      typeof raw[0] === "string"
    ) {
      const firstElem = raw[0];
      const secondElem: unknown = raw.length > 1 ? raw[1] : undefined;
      if (
        secondElem === undefined ||
        secondElem === null ||
        typeof secondElem === "string"
      ) {
        return {
          name: firstElem,
          ...(typeof secondElem === "string" ? { type: secondElem } : {}),
        };
      }
    }
    if (isPlainZeroArgObject(raw)) {
      if (hasInvalidVectorInputValue(raw)) {
        return INVALID_VECTOR_INPUT;
      }
      const record = Object.fromEntries(Object.entries(raw));
      moveColumnItemAliases(record, "name", VECTOR_COLUMN_ITEM_NAME_KEYS);
      moveColumnItemAliases(record, "type", VECTOR_COLUMN_ITEM_TYPE_KEYS);
      if (record["type"] === null) {
        Reflect.deleteProperty(record, "type");
      }
      return record;
    }
    return raw;
  },
  INVALID_VECTOR_INPUT,
  z
    .object({
      name: z.string(),
      type: z.preprocess(
        (val: unknown) => (val === null ? undefined : val),
        z.string().optional().default("TEXT"),
      ),
    })
    .strict(),
  "Invalid additionalColumns entry: expected a column definition object, 'name TYPE' string, or [name, type] tuple",
);

export const coerceVectorAdditionalColumns = (
  val: unknown,
  rejectCollections = false,
): unknown => {
  if (val === null) return undefined;
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return [];
    if (
      (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
      (trimmed.startsWith("{") && trimmed.endsWith("}"))
    ) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (hasInvalidVectorInputValue(parsed)) {
          return INVALID_VECTOR_INPUT;
        }
        return coerceVectorAdditionalColumns(parsed, rejectCollections);
      } catch {
        // Fall through to comma-split
      }
    }
    return splitVectorColumnDefStrings(trimmed);
  }
  if (typeof val === "object" && !Array.isArray(val)) {
    if (
      val instanceof Set ||
      Object.prototype.toString.call(val) === "[object Set]"
    ) {
      return rejectCollections
        ? INVALID_VECTOR_INPUT
        : Array.from(val as Iterable<unknown>);
    }
    if (
      val instanceof Map ||
      Object.prototype.toString.call(val) === "[object Map]"
    ) {
      return rejectCollections
        ? INVALID_VECTOR_INPUT
        : Array.from(
            (val as Map<unknown, unknown>).entries(),
            ([name, type]) => ({
              name,
              type: type ?? "TEXT",
            }),
          );
    }
    if (!isPlainZeroArgObject(val) || hasInvalidVectorInputValue(val)) {
      return INVALID_VECTOR_INPUT;
    }
    const keys = Object.keys(val);
    if (keys.length === 0) return [];
    const hasNameKey = VECTOR_COLUMN_ITEM_NAME_KEYS.some(
      (k) => k in val && typeof val[k] === "string",
    );
    if (hasNameKey) {
      return [val];
    }
    if (
      keys.every(
        (k) =>
          typeof val[k] === "string" ||
          val[k] === null ||
          val[k] === undefined,
      )
    ) {
      return keys.map((name) => ({
        name,
        type: val[name] ?? "TEXT",
      }));
    }
  }
  return val;
};

const RegistrationAdditionalColumnsSchema = z.union([
  z.array(
    z.union([
      z.record(z.string(), z.unknown()),
      z.string(),
      z.array(z.string()),
    ]),
  ),
  z.record(z.string(), z.unknown()),
  z.string(),
]);

const DimensionsFieldSchema = z.union([
  z.number().int().min(1),
  z.string(),
]);

const NullableOptionalString = z.preprocess(
  nullToUndefined,
  z.string().optional(),
);

const NullableOptionalAdditionalColumns = z.preprocess(
  nullToUndefined,
  RegistrationAdditionalColumnsSchema.optional(),
);

/**
 * Pure registration schema for `sqlite_vector_create_table` (`tools/list`).
 * Exposes all canonical fields and aliases as optional with `.strict()` so
 * `additionalProperties: false` is advertised without breaking alias calls.
 */
export const VectorCreateTableSchema = z
  .object({
    tableName: z
      .string()
      .optional()
      .describe(
        "Name of the vector table (required unless provided via an alias)",
      ),
    table: z.string().optional().describe("Alias for tableName"),
    table_name: z.string().optional().describe("Alias for tableName"),
    name: z.string().optional().describe("Alias for tableName"),
    tbl: z.string().optional().describe("Alias for tableName"),
    schema: NullableOptionalString.describe(
      "Database schema name (default: 'main', or 'temp'/attached alias)",
    ),
    database: NullableOptionalString.describe("Alias for schema"),
    db: NullableOptionalString.describe("Alias for schema"),
    alias: NullableOptionalString.describe("Alias for schema"),
    dimensions: DimensionsFieldSchema.optional().describe(
      "Number of vector dimensions (positive integer; required unless provided via an alias)",
    ),
    dims: DimensionsFieldSchema.optional().describe("Alias for dimensions"),
    dimension: DimensionsFieldSchema.optional().describe("Alias for dimensions"),
    dim: DimensionsFieldSchema.optional().describe("Alias for dimensions"),
    idType: NullableOptionalString.describe(
      "Type of the ID column: INTEGER, TEXT, or ANY (default: INTEGER)",
    ),
    id_type: NullableOptionalString.describe("Alias for idType"),
    additionalColumns: NullableOptionalAdditionalColumns.describe(
      "Additional metadata columns as {name, type} objects, 'name TYPE' strings, tuples, or column-type map",
    ),
    columns: NullableOptionalAdditionalColumns.describe(
      "Alias for additionalColumns",
    ),
    extraColumns: NullableOptionalAdditionalColumns.describe(
      "Alias for additionalColumns",
    ),
    extra_columns: NullableOptionalAdditionalColumns.describe(
      "Alias for additionalColumns",
    ),
    additional_columns: NullableOptionalAdditionalColumns.describe(
      "Alias for additionalColumns",
    ),
    fields: NullableOptionalAdditionalColumns.describe(
      "Alias for additionalColumns",
    ),
  })
  .strict();

export const VectorCreateTablePostPreprocessSchema = z
  .object({
    tableName: z.string().describe("Name of the vector table"),
    dimensions: z.preprocess(
      coerceNumber,
      z.number().int().min(1).describe("Number of dimensions for vectors"),
    ),
    idType: z
      .preprocess(
        (val: unknown) => {
          if (val === null) return undefined;
          if (typeof val === "string") {
            const upper = stripOuterQuotes(val).toUpperCase();
            return upper === "INT" ? "INTEGER" : upper;
          }
          return val;
        },
        z.enum(["INTEGER", "TEXT", "ANY"]).optional().default("INTEGER"),
      )
      .describe("Type of the ID column (INTEGER, TEXT, ANY)"),
    additionalColumns: buildValidatedPreprocessSchema(
      coerceVectorAdditionalColumns,
      INVALID_VECTOR_INPUT,
      z
        .array(VectorAdditionalColumnItemSchema)
        .optional()
        .default([])
        .describe("Additional columns"),
      "Invalid additionalColumns: expected an array of column definitions or column-type map",
    )
      .optional()
      .default([]),
  })
  .strict();

function createVectorCreateTableValidationSchema(
  isCodeMode: boolean,
): z.ZodType<z.infer<typeof VectorCreateTablePostPreprocessSchema>> {
  return buildValidatedPreprocessSchema(
    (val) =>
      preprocessStrictVectorParams(val, {
        aliasMap: VECTOR_CREATE_TABLE_ALIASES,
        unwrap: (input) =>
          unwrapVectorTupleOrMapParams(input, "createTable", "tableName"),
        isCodeMode,
      }),
    INVALID_VECTOR_INPUT,
    VectorCreateTablePostPreprocessSchema,
  );
}

export const VectorCreateTableValidationSchema =
  createVectorCreateTableValidationSchema(true);

export type VectorCreateTableInput = z.infer<
  typeof VectorCreateTablePostPreprocessSchema
>;
