/**
 * db-mcp - Shared Vector Positional Normalization Helpers
 */

import { isArrayBuffer, isRecord } from "../../../../utils/type-guards.js";
import { isBinaryOrDateValue, isSetLikeValue } from "../../primitives.js";

export function isSqliteSchemaName(v: unknown): v is string {
  return (
    typeof v === "string" &&
    /^(?:main|temp)$/i.test(v.trim().replace(/^["'`[]|["'`\]]$/g, ""))
  );
}

export function cleanVectorToken(s: string): string {
  return s
    .trim()
    .replace(/^["'`[]|["'`\]]$/g, "")
    .trim()
    .toLowerCase();
}

export function isPlainVectorOptionsObj(v: unknown): v is Record<string, unknown> {
  return isRecord(v) && !isBinaryOrDateValue(v);
}

export function isVectorIdColToken(colLower: string): boolean {
  return (
    colLower === "id" ||
    colLower === "rowid" ||
    colLower === "_rowid_" ||
    colLower === "oid" ||
    colLower === "pk" ||
    colLower === "key" ||
    colLower === "uuid" ||
    colLower.endsWith(".id") ||
    colLower.endsWith("_id") ||
    colLower.endsWith(".pk") ||
    colLower.endsWith("_pk") ||
    colLower.endsWith(".key") ||
    colLower.endsWith("_key") ||
    colLower.endsWith(".uuid") ||
    colLower.endsWith("_uuid")
  );
}

export function isVectorIdColName(v: unknown): boolean {
  if (typeof v !== "string") return false;
  return isVectorIdColToken(
    v.trim().replace(/^["'`[]|["'`\]]$/g, "").toLowerCase(),
  );
}

export function isVectorColToken(colLower: string): boolean {
  return (
    colLower === "vector" ||
    colLower === "vectors" ||
    colLower === "embedding" ||
    colLower === "embeddings" ||
    colLower === "emb" ||
    colLower === "vec" ||
    colLower.endsWith(".vector") ||
    colLower.endsWith(".embedding") ||
    colLower.endsWith(".emb") ||
    colLower.endsWith(".vec") ||
    colLower.endsWith("_vector") ||
    colLower.endsWith("_embedding") ||
    colLower.endsWith("_emb") ||
    colLower.endsWith("_vec")
  );
}

export function isVectorColName(v: unknown): boolean {
  if (typeof v !== "string") return false;
  return isVectorColToken(
    v.trim().replace(/^["'`[]|["'`\]]$/g, "").toLowerCase(),
  );
}

export function hasVectorIdOpt(opts: Record<string, unknown>): boolean {
  return (
    "id" in opts ||
    "rowId" in opts ||
    "row_id" in opts ||
    "vectorId" in opts ||
    "vector_id" in opts
  );
}

export function hasVectorColOpt(
  opts: Record<string, unknown>,
  requireMultiKeysForGeneric = false,
): boolean {
  if (
    "vectorColumn" in opts ||
    "vector_column" in opts ||
    "vectorCol" in opts ||
    "vecCol" in opts ||
    "vec_col" in opts ||
    "embeddingColumn" in opts ||
    "embedding_column" in opts ||
    "embeddingCol" in opts ||
    "embedding_col" in opts ||
    "vecColumn" in opts ||
    "vec_column" in opts
  ) {
    return true;
  }
  if ("column" in opts || "col" in opts) {
    return !requireMultiKeysForGeneric || Object.keys(opts).length > 1;
  }
  return false;
}

export function hasVectorIdColOpt(opts: Record<string, unknown>): boolean {
  return (
    "idColumn" in opts ||
    "id_column" in opts ||
    "idCol" in opts ||
    "id_col" in opts ||
    "pk" in opts ||
    "primaryKey" in opts ||
    "primary_key" in opts
  );
}

export function getRawObjTable(v: unknown): string | undefined {
  if (!isRecord(v)) return undefined;
  const raw = v["table"] ?? v["tableName"] ?? v["table_name"] ?? v["tbl"] ?? v["name"];
  return typeof raw === "string" && raw.trim() !== "" ? raw : undefined;
}

export function getRawObjVecCol(v: unknown): string | undefined {
  if (!isRecord(v)) return undefined;
  const raw =
    v["vectorColumn"] ??
    v["vector_column"] ??
    v["vectorCol"] ??
    v["vecCol"] ??
    v["vec_col"] ??
    v["embeddingColumn"] ??
    v["embedding_column"] ??
    v["embeddingCol"] ??
    v["embedding_col"] ??
    v["vecColumn"] ??
    v["vec_column"] ??
    v["column"] ??
    v["col"];
  return typeof raw === "string" && raw.trim() !== "" ? raw : undefined;
}

export function getRawObjSchema(v: unknown): string | undefined {
  if (!isRecord(v)) return undefined;
  const raw = v["schema"] ?? v["database"] ?? v["db"] ?? v["alias"];
  return typeof raw === "string" && raw.trim() !== "" ? raw : undefined;
}

export function hasObjSchemaKey(v: unknown): boolean {
  return (
    isRecord(v) &&
    ("schema" in v || "database" in v || "db" in v || "alias" in v)
  );
}

export function isExplicitIdCollection(v: unknown): boolean {
  return (
    Array.isArray(v) ||
    isSetLikeValue(v) ||
    (ArrayBuffer.isView(v) && !(v instanceof DataView))
  );
}

export function isVectorPayloadArg(v: unknown): boolean {
  return (
    Array.isArray(v) ||
    isSetLikeValue(v) ||
    ArrayBuffer.isView(v) ||
    isArrayBuffer(v) ||
    (typeof v === "string" &&
      (/^\[[\s\d.,eE+-]*\]$/.test(v.trim()) ||
        (v.includes(",") && /^[\s\d.,eE+-]+$/.test(v))))
  );
}
