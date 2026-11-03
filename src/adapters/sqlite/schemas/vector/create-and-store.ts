/**
 * Vector Store & Create Table Input Schemas and Helpers
 */

import { z } from "zod";
import { resolveAliases } from "../../types.js";
import {
  coerceNumber,
  coerceNumberArray,
  stripOuterQuotes,
} from "./helpers-coercion.js";
import {
  applyVectorTableScope,
  coerceVectorId,
  coerceVectorMetadata,
} from "./helpers-id-meta.js";

export const VectorStoreSchema = z.preprocess(
  (val) =>
    applyVectorTableScope(
      resolveAliases(val, {
        tableName: "table",
        table_name: "table",
        name: "table",
        tbl: "table",
        database: "schema",
        db: "schema",
        alias: "schema",
        idCol: "idColumn",
        id_col: "idColumn",
        id_column: "idColumn",
        pk: "idColumn",
        primaryKey: "idColumn",
        primary_key: "idColumn",
        vectorCol: "vectorColumn",
        vector_column: "vectorColumn",
        vecCol: "vectorColumn",
        vec_col: "vectorColumn",
        embeddingColumn: "vectorColumn",
        embedding_column: "vectorColumn",
        embeddingCol: "vectorColumn",
        embedding_col: "vectorColumn",
        vecColumn: "vectorColumn",
        vec_column: "vectorColumn",
        column: "vectorColumn",
        col: "vectorColumn",
        rowId: "id",
        row_id: "id",
        vectorId: "id",
        vector_id: "id",
        vec: "vector",
        embedding: "vector",
        meta: "metadata",
      }),
    ),
  z.object({
    table: z.string().describe("Table name"),
    idColumn: z.preprocess(
      (val: unknown) => (val === null ? undefined : val),
      z.string().optional().default("id").describe("ID column name"),
    ),
    vectorColumn: z.preprocess(
      (val: unknown) => (val === null ? undefined : val),
      z.string().optional().default("vector").describe("Vector column name"),
    ),
    id: z.preprocess(
      coerceVectorId,
      z.union([z.string(), z.number()]).describe("Row identifier"),
    ),
    vector: z.preprocess(
      coerceNumberArray,
      z.array(z.number()).min(1).describe("Vector data as array of numbers"),
    ),
    metadata: z.preprocess(
      coerceVectorMetadata,
      z.record(z.string(), z.unknown()).optional().describe("Additional columns to store"),
    ),
  }),
);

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
const VECTOR_COLUMN_ITEM_ALL_KEYS = new Set<string>([
  ...VECTOR_COLUMN_ITEM_NAME_KEYS,
  ...VECTOR_COLUMN_ITEM_TYPE_KEYS,
]);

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

export const VectorAdditionalColumnItemSchema = z.preprocess(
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
    if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
      const record: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
      if (!("name" in record) || record["name"] === undefined) {
        for (const k of VECTOR_COLUMN_ITEM_NAME_KEYS) {
          if (k in record && record[k] !== undefined) {
            record["name"] = record[k];
            break;
          }
        }
      }
      if (!("type" in record) || record["type"] === undefined) {
        for (const k of VECTOR_COLUMN_ITEM_TYPE_KEYS) {
          if (k in record && record[k] !== undefined) {
            record["type"] = record[k];
            break;
          }
        }
      }
      if (record["type"] === null) {
        delete record["type"];
      }
      return record;
    }
    return raw;
  },
  z.object({
    name: z.string(),
    type: z.preprocess(
      (val: unknown) => (val === null ? undefined : val),
      z.string().optional().default("TEXT"),
    ),
  }),
);

export const coerceVectorAdditionalColumns = (val: unknown): unknown => {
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
        return coerceVectorAdditionalColumns(parsed);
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
      return Array.from(val as Iterable<unknown>);
    }
    if (
      val instanceof Map ||
      Object.prototype.toString.call(val) === "[object Map]"
    ) {
      return Array.from(
        (val as Map<unknown, unknown>).entries(),
        ([name, type]) => ({
          name,
          type: type ?? "TEXT",
        }),
      );
    }
    const record = val as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length === 0) return [];
    const hasNameKey = VECTOR_COLUMN_ITEM_NAME_KEYS.some(
      (k) => k in record && typeof record[k] === "string",
    );
    if (hasNameKey && keys.every((k) => VECTOR_COLUMN_ITEM_ALL_KEYS.has(k))) {
      return [record];
    }
    if (
      keys.every(
        (k) =>
          typeof record[k] === "string" ||
          record[k] === null ||
          record[k] === undefined,
      )
    ) {
      return keys.map((name) => ({
        name,
        type: record[name] ?? "TEXT",
      }));
    }
  }
  return val;
};

export const VectorCreateTableSchema = z.preprocess(
  (val) =>
    applyVectorTableScope(
      resolveAliases(val, {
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
      }),
    ),
  z.object({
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
    additionalColumns: z.preprocess(
      coerceVectorAdditionalColumns,
      z
        .array(VectorAdditionalColumnItemSchema)
        .optional()
        .default([])
        .describe("Additional columns"),
    ),
  }),
);

export type VectorStoreInput = z.infer<typeof VectorStoreSchema>;
export type VectorCreateTableInput = z.infer<typeof VectorCreateTableSchema>;
