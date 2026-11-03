/**
 * db-mcp - Vector CreateTable and Store Positional Normalizers
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isBinaryOrDateValue } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";

function resolveVectorCreateTableMapping(
  args: unknown[],
): string[] | undefined {
  const isColSpecString = (s: string): boolean => /[\s,[\]{}:]/.test(s.trim());
  const stripQuotes = (s: string): string =>
    s
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim();
  if (
    args.length >= 3 &&
    typeof args[0] === "string" &&
    typeof args[1] === "string" &&
    !/^(?:integer|int|text|any)$/i.test(stripQuotes(args[1])) &&
    isNaN(Number(stripQuotes(args[1])))
  ) {
    const firstLower = args[0]
      .trim()
      .replace(/^["'`[]|["'`\]]$/g, "")
      .trim()
      .toLowerCase();
    const secondLower = args[1]
      .trim()
      .replace(/^["'`[]|["'`\]]$/g, "")
      .trim()
      .toLowerCase();
    const firstKeys: [string, string] =
      (secondLower === "main" || secondLower === "temp") &&
      firstLower !== "main" &&
      firstLower !== "temp"
        ? ["tableName", "schema"]
        : ["schema", "tableName"];
    if (
      args.length >= 4 &&
      typeof args[2] === "string" &&
      /^(?:integer|int|text|any)$/i.test(stripQuotes(args[2])) &&
      (typeof args[3] === "number" ||
        typeof args[3] === "bigint" ||
        (typeof args[3] === "string" && /^\d+$/.test(stripQuotes(args[3]))))
    ) {
      return [...firstKeys, "idType", "dimensions", "additionalColumns"];
    }
    if (
      args.length >= 4 &&
      typeof args[3] === "string" &&
      !isColSpecString(args[3])
    ) {
      return [...firstKeys, "dimensions", "idType", "additionalColumns"];
    }
    return [...firstKeys, "dimensions", "additionalColumns", "idType"];
  }
  if (
    args.length >= 3 &&
    typeof args[1] === "string" &&
    /^(?:integer|int|text|any)$/i.test(stripQuotes(args[1])) &&
    (typeof args[2] === "number" ||
      typeof args[2] === "bigint" ||
      (typeof args[2] === "string" && /^\d+$/.test(stripQuotes(args[2]))))
  ) {
    return ["tableName", "idType", "dimensions", "additionalColumns"];
  }
  if (
    args.length >= 3 &&
    typeof args[2] === "string" &&
    !isColSpecString(args[2])
  ) {
    return ["tableName", "dimensions", "idType", "additionalColumns"];
  }
  if (
    args.length >= 4 &&
    (Array.isArray(args[2]) ||
      (typeof args[2] === "object" && args[2] !== null) ||
      (typeof args[2] === "string" && isColSpecString(args[2]))) &&
    typeof args[3] === "string"
  ) {
    return ["tableName", "dimensions", "additionalColumns", "idType"];
  }
  return undefined;
}

function resolveVectorStoreMapping(
  args: unknown[],
  isBinOrDate: (v: unknown) => boolean,
): string[] | undefined {
  const isVectorLikeArg = (v: unknown): boolean =>
    Array.isArray(v) ||
    isBinOrDate(v) ||
    (typeof v === "string" &&
      (/^\[[\s\d.,eE+-]*\]$/.test(v.trim()) ||
        (v.includes(",") && /^[\s\d.,eE+-]+$/.test(v))));
  const firstArgNorm =
    typeof args[0] === "string"
      ? args[0]
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim()
          .toLowerCase()
      : "";
  const secondArgNorm =
    typeof args[1] === "string"
      ? args[1]
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim()
          .toLowerCase()
      : "";
  const hasLeadingBuiltinSchema =
    (firstArgNorm === "main" || firstArgNorm === "temp") &&
    typeof args[1] === "string" &&
    secondArgNorm !== "" &&
    secondArgNorm !== "main" &&
    secondArgNorm !== "temp" &&
    !isVectorLikeArg(args[1]);
  const hasSwappedBuiltinSchema =
    (secondArgNorm === "main" || secondArgNorm === "temp") &&
    typeof args[0] === "string" &&
    firstArgNorm !== "" &&
    firstArgNorm !== "main" &&
    firstArgNorm !== "temp" &&
    !isVectorLikeArg(args[0]);
  const schemaTablePrefix: [string, string] = hasSwappedBuiltinSchema
    ? ["table", "schema"]
    : ["schema", "table"];
  const isIdColName = (colLower: string): boolean =>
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
    colLower.endsWith("_uuid");
  const isVecColName = (colLower: string): boolean =>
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
    colLower.endsWith("_vec");
  const normColStr = (s: string): string =>
    s
      .trim()
      .replace(/^["'`[]|["'`\]]$/g, "")
      .toLowerCase();
  const hasIdInObj = (v: unknown): boolean =>
    isRecord(v) &&
    ("id" in v ||
      "rowId" in v ||
      "row_id" in v ||
      "vectorId" in v ||
      "vector_id" in v);
  if (
    args.length === 3 &&
    typeof args[0] === "string" &&
    typeof args[1] === "string" &&
    isRecord(args[2]) &&
    !Array.isArray(args[2]) &&
    !ArrayBuffer.isView(args[2]) &&
    !isBinOrDate(args[2]) &&
    hasIdInObj(args[2])
  ) {
    if (hasLeadingBuiltinSchema || hasSwappedBuiltinSchema) {
      return [...schemaTablePrefix];
    }
    const isIdColArg =
      isIdColName(secondArgNorm) ||
      "vectorColumn" in args[2] ||
      "vector_column" in args[2] ||
      "vectorCol" in args[2] ||
      "vecCol" in args[2] ||
      "vec_col" in args[2] ||
      "embeddingColumn" in args[2] ||
      "embedding_column" in args[2] ||
      "embeddingCol" in args[2] ||
      "embedding_col" in args[2] ||
      "vecColumn" in args[2] ||
      "vec_column" in args[2];
    return isIdColArg ? ["table", "idColumn"] : ["table", "vectorColumn"];
  }
  if (
    (hasLeadingBuiltinSchema || hasSwappedBuiltinSchema) &&
    args.length >= 4 &&
    args.length <= 5 &&
    (typeof args[2] === "number" ||
      typeof args[2] === "bigint" ||
      isVectorLikeArg(args[3]) ||
      (args.length === 4 && !hasIdInObj(args[3])))
  ) {
    return [...schemaTablePrefix, "id", "vector", "metadata"];
  }
  if (
    args.length >= 6 &&
    args.length <= 7 &&
    typeof args[0] === "string" &&
    typeof args[1] === "string" &&
    isVectorLikeArg(args[3]) &&
    typeof args[4] === "string" &&
    typeof args[5] === "string"
  ) {
    const c1 = normColStr(args[4]);
    const c2 = normColStr(args[5]);
    const swapped = isVecColName(c1) || (!isIdColName(c1) && isIdColName(c2));
    return [
      ...schemaTablePrefix,
      "id",
      "vector",
      swapped ? "vectorColumn" : "idColumn",
      swapped ? "idColumn" : "vectorColumn",
      "metadata",
    ];
  }
  if (
    args.length >= 6 &&
    args.length <= 7 &&
    typeof args[0] === "string" &&
    typeof args[1] === "string" &&
    typeof args[2] === "string" &&
    typeof args[3] === "string" &&
    !isVectorLikeArg(args[3]) &&
    !isVectorLikeArg(args[4]) &&
    isVectorLikeArg(args[5])
  ) {
    const c1 = normColStr(args[2]);
    const c2 = normColStr(args[3]);
    const swapped = isVecColName(c1) || (!isIdColName(c1) && isIdColName(c2));
    return [
      ...schemaTablePrefix,
      swapped ? "vectorColumn" : "idColumn",
      swapped ? "idColumn" : "vectorColumn",
      "id",
      "vector",
      "metadata",
    ];
  }
  if (
    (hasLeadingBuiltinSchema || hasSwappedBuiltinSchema) &&
    args.length >= 4 &&
    args.length <= 6 &&
    typeof args[2] === "string" &&
    ((args.length === 4 && isRecord(args[3]) && hasIdInObj(args[3])) ||
      (args.length >= 5 &&
        !isVectorLikeArg(args[3]) &&
        isVectorLikeArg(args[4])))
  ) {
    const colLower = normColStr(args[2]);
    return isIdColName(colLower)
      ? [...schemaTablePrefix, "idColumn", "id", "vector", "metadata"]
      : [...schemaTablePrefix, "vectorColumn", "id", "vector", "metadata"];
  }
  if (
    args.length >= 3 &&
    args.length <= 4 &&
    (typeof args[1] === "number" ||
      typeof args[1] === "bigint" ||
      isVectorLikeArg(args[2]) ||
      args.length === 3)
  ) {
    return ["table", "id", "vector", "metadata"];
  }
  if (
    args.length >= 5 &&
    args.length <= 6 &&
    isVectorLikeArg(args[2]) &&
    typeof args[3] === "string" &&
    typeof args[4] === "string"
  ) {
    const c1 = normColStr(args[3]);
    const c2 = normColStr(args[4]);
    const swapped = isVecColName(c1) || (!isIdColName(c1) && isIdColName(c2));
    return [
      "table",
      "id",
      "vector",
      swapped ? "vectorColumn" : "idColumn",
      swapped ? "idColumn" : "vectorColumn",
      "metadata",
    ];
  }
  if (
    args.length >= 5 &&
    args.length <= 6 &&
    typeof args[1] === "string" &&
    typeof args[2] === "string" &&
    !isVectorLikeArg(args[2]) &&
    !isVectorLikeArg(args[3]) &&
    isVectorLikeArg(args[4])
  ) {
    const c1 = normColStr(args[1]);
    const c2 = normColStr(args[2]);
    const swapped = isVecColName(c1) || (!isIdColName(c1) && isIdColName(c2));
    return [
      "table",
      swapped ? "vectorColumn" : "idColumn",
      swapped ? "idColumn" : "vectorColumn",
      "id",
      "vector",
      "metadata",
    ];
  }
  if (
    args.length >= 4 &&
    args.length <= 5 &&
    typeof args[1] === "string" &&
    !isVectorLikeArg(args[2]) &&
    isVectorLikeArg(args[3])
  ) {
    const colLower = normColStr(args[1]);
    return isIdColName(colLower)
      ? ["table", "idColumn", "id", "vector", "metadata"]
      : ["table", "vectorColumn", "id", "vector", "metadata"];
  }
  return undefined;
}

export function normalizeVectorTableAndStore(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;

  if (
    (groupName === "vector" && methodName === "createTable") ||
    scopedKey === "vector.createTable" ||
    methodName === "vectorCreateTable" ||
    scopedKey === "vector.vectorCreateTable"
  ) {
    const mapped = resolveVectorCreateTableMapping(args);
    if (mapped !== undefined) {
      effectiveParamMapping = mapped;
    }
  }

  if (
    (groupName === "vector" &&
      (methodName === "store" || methodName === "insert")) ||
    scopedKey === "vector.store" ||
    scopedKey === "vector.insert" ||
    methodName === "vectorStore" ||
    scopedKey === "vector.vectorStore"
  ) {
    const mapped = resolveVectorStoreMapping(args, isBinaryOrDateValue);
    if (mapped !== undefined) {
      effectiveParamMapping = mapped;
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
