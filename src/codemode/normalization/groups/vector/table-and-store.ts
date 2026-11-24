/**
 * db-mcp - Vector CreateTable and Store Positional Normalizers
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isBinaryOrDateValue } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";
import {
  cleanVectorToken,
  isVectorColToken,
  isVectorIdColToken,
} from "./helpers.js";

const isColSpecString = (s: string): boolean => /[\s,[\]{}:]/.test(s.trim());
const stripCreateTableQuotes = (s: string): string =>
  s.trim().replace(/^["'`]+|["'`]+$/g, "").trim();

function resolveVectorCreateTableMapping(args: unknown[]): string[] | undefined {
  if (
    args.length >= 3 &&
    typeof args[0] === "string" &&
    typeof args[1] === "string" &&
    !/^(?:integer|int|text|any)$/i.test(stripCreateTableQuotes(args[1])) &&
    isNaN(Number(stripCreateTableQuotes(args[1])))
  ) {
    const firstLower = cleanVectorToken(args[0]);
    const secondLower = cleanVectorToken(args[1]);
    const firstKeys: [string, string] =
      (secondLower === "main" || secondLower === "temp") &&
      firstLower !== "main" &&
      firstLower !== "temp"
        ? ["tableName", "schema"]
        : ["schema", "tableName"];
    if (
      args.length >= 4 &&
      typeof args[2] === "string" &&
      /^(?:integer|int|text|any)$/i.test(stripCreateTableQuotes(args[2])) &&
      (typeof args[3] === "number" ||
        typeof args[3] === "bigint" ||
        (typeof args[3] === "string" && /^\d+$/.test(stripCreateTableQuotes(args[3]))))
    ) {
      return [...firstKeys, "idType", "dimensions", "additionalColumns"];
    }
    if (args.length >= 4 && typeof args[3] === "string" && !isColSpecString(args[3])) {
      return [...firstKeys, "dimensions", "idType", "additionalColumns"];
    }
    return [...firstKeys, "dimensions", "additionalColumns", "idType"];
  }
  if (
    args.length >= 3 &&
    typeof args[1] === "string" &&
    /^(?:integer|int|text|any)$/i.test(stripCreateTableQuotes(args[1])) &&
    (typeof args[2] === "number" ||
      typeof args[2] === "bigint" ||
      (typeof args[2] === "string" && /^\d+$/.test(stripCreateTableQuotes(args[2]))))
  ) {
    return ["tableName", "idType", "dimensions", "additionalColumns"];
  }
  if (args.length >= 3 && typeof args[2] === "string" && !isColSpecString(args[2])) {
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

function isStoreVectorLikeArg(v: unknown, isBinOrDate: (v: unknown) => boolean): boolean {
  return (
    Array.isArray(v) ||
    isBinOrDate(v) ||
    (typeof v === "string" &&
      (/^\[[\s\d.,eE+-]*\]$/.test(v.trim()) || (v.includes(",") && /^[\s\d.,eE+-]+$/.test(v))))
  );
}

const normColStr = (s: string): string =>
  s.trim().replace(/^["'`[]|["'`\]]$/g, "").toLowerCase();

const hasIdInObj = (v: unknown): boolean =>
  isRecord(v) && ("id" in v || "rowId" in v || "row_id" in v || "vectorId" in v || "vector_id" in v);

const isSwappedStoreCols = (raw1: string, raw2: string): boolean => {
  const c1 = normColStr(raw1);
  const c2 = normColStr(raw2);
  return isVectorColToken(c1) || (!isVectorIdColToken(c1) && isVectorIdColToken(c2));
};

function resolveBuiltinSchemaStoreMapping(
  args: unknown[],
  schemaTablePrefix: [string, string],
  hasBuiltinSchema: boolean,
  isBinOrDate: (v: unknown) => boolean,
): string[] | undefined {
  if (
    hasBuiltinSchema &&
    args.length >= 4 && args.length <= 5 &&
    (typeof args[2] === "number" ||
      typeof args[2] === "bigint" ||
      isStoreVectorLikeArg(args[3], isBinOrDate) ||
      (args.length === 4 && !hasIdInObj(args[3])))
  ) {
    return [...schemaTablePrefix, "id", "vector", "metadata"];
  }
  if (
    args.length >= 6 && args.length <= 7 &&
    typeof args[0] === "string" && typeof args[1] === "string" &&
    isStoreVectorLikeArg(args[3], isBinOrDate) &&
    typeof args[4] === "string" && typeof args[5] === "string"
  ) {
    const swapped = isSwappedStoreCols(args[4], args[5]);
    return [...schemaTablePrefix, "id", "vector", swapped ? "vectorColumn" : "idColumn", swapped ? "idColumn" : "vectorColumn", "metadata"];
  }
  if (
    args.length >= 6 && args.length <= 7 &&
    typeof args[0] === "string" && typeof args[1] === "string" &&
    typeof args[2] === "string" && typeof args[3] === "string" &&
    !isStoreVectorLikeArg(args[3], isBinOrDate) &&
    !isStoreVectorLikeArg(args[4], isBinOrDate) &&
    isStoreVectorLikeArg(args[5], isBinOrDate)
  ) {
    const swapped = isSwappedStoreCols(args[2], args[3]);
    return [...schemaTablePrefix, swapped ? "vectorColumn" : "idColumn", swapped ? "idColumn" : "vectorColumn", "id", "vector", "metadata"];
  }
  if (
    hasBuiltinSchema &&
    args.length >= 4 && args.length <= 6 &&
    typeof args[2] === "string" &&
    ((args.length === 4 && isRecord(args[3]) && hasIdInObj(args[3])) ||
      (args.length >= 5 && !isStoreVectorLikeArg(args[3], isBinOrDate) && isStoreVectorLikeArg(args[4], isBinOrDate)))
  ) {
    return isVectorIdColToken(normColStr(args[2]))
      ? [...schemaTablePrefix, "idColumn", "id", "vector", "metadata"]
      : [...schemaTablePrefix, "vectorColumn", "id", "vector", "metadata"];
  }
  return undefined;
}

function resolvePlainStoreMapping(
  args: unknown[],
  isBinOrDate: (v: unknown) => boolean,
): string[] | undefined {
  if (
    args.length >= 3 && args.length <= 4 &&
    (typeof args[1] === "number" || typeof args[1] === "bigint" || isStoreVectorLikeArg(args[2], isBinOrDate) || args.length === 3)
  ) {
    return ["table", "id", "vector", "metadata"];
  }
  if (
    args.length >= 5 && args.length <= 6 &&
    isStoreVectorLikeArg(args[2], isBinOrDate) &&
    typeof args[3] === "string" && typeof args[4] === "string"
  ) {
    const swapped = isSwappedStoreCols(args[3], args[4]);
    return ["table", "id", "vector", swapped ? "vectorColumn" : "idColumn", swapped ? "idColumn" : "vectorColumn", "metadata"];
  }
  if (
    args.length >= 5 && args.length <= 6 &&
    typeof args[1] === "string" && typeof args[2] === "string" &&
    !isStoreVectorLikeArg(args[2], isBinOrDate) &&
    !isStoreVectorLikeArg(args[3], isBinOrDate) &&
    isStoreVectorLikeArg(args[4], isBinOrDate)
  ) {
    const swapped = isSwappedStoreCols(args[1], args[2]);
    return ["table", swapped ? "vectorColumn" : "idColumn", swapped ? "idColumn" : "vectorColumn", "id", "vector", "metadata"];
  }
  if (
    args.length >= 4 && args.length <= 5 &&
    typeof args[1] === "string" &&
    !isStoreVectorLikeArg(args[2], isBinOrDate) &&
    isStoreVectorLikeArg(args[3], isBinOrDate)
  ) {
    return isVectorIdColToken(normColStr(args[1]))
      ? ["table", "idColumn", "id", "vector", "metadata"]
      : ["table", "vectorColumn", "id", "vector", "metadata"];
  }
  return undefined;
}

function resolveVectorStoreMapping(
  args: unknown[],
  isBinOrDate: (v: unknown) => boolean,
): string[] | undefined {
  const firstArgNorm = typeof args[0] === "string" ? cleanVectorToken(args[0]) : "";
  const secondArgNorm = typeof args[1] === "string" ? cleanVectorToken(args[1]) : "";
  const hasLeadingBuiltinSchema =
    (firstArgNorm === "main" || firstArgNorm === "temp") &&
    typeof args[1] === "string" && secondArgNorm !== "" &&
    secondArgNorm !== "main" && secondArgNorm !== "temp" &&
    !isStoreVectorLikeArg(args[1], isBinOrDate);
  const hasSwappedBuiltinSchema =
    (secondArgNorm === "main" || secondArgNorm === "temp") &&
    typeof args[0] === "string" && firstArgNorm !== "" &&
    firstArgNorm !== "main" && firstArgNorm !== "temp" &&
    !isStoreVectorLikeArg(args[0], isBinOrDate);
  const schemaTablePrefix: [string, string] = hasSwappedBuiltinSchema ? ["table", "schema"] : ["schema", "table"];

  if (
    args.length === 3 &&
    typeof args[0] === "string" && typeof args[1] === "string" &&
    isRecord(args[2]) && !Array.isArray(args[2]) && !ArrayBuffer.isView(args[2]) && !isBinOrDate(args[2]) &&
    hasIdInObj(args[2])
  ) {
    if (hasLeadingBuiltinSchema || hasSwappedBuiltinSchema) return [...schemaTablePrefix];
    const isIdColArg =
      isVectorIdColToken(secondArgNorm) ||
      "vectorColumn" in args[2] || "vector_column" in args[2] || "vectorCol" in args[2] ||
      "vecCol" in args[2] || "vec_col" in args[2] || "embeddingColumn" in args[2] ||
      "embedding_column" in args[2] || "embeddingCol" in args[2] || "embedding_col" in args[2] ||
      "vecColumn" in args[2] || "vec_column" in args[2];
    return isIdColArg ? ["table", "idColumn"] : ["table", "vectorColumn"];
  }

  const hasBuiltin = hasLeadingBuiltinSchema || hasSwappedBuiltinSchema;
  return (
    resolveBuiltinSchemaStoreMapping(args, schemaTablePrefix, hasBuiltin, isBinOrDate) ??
    resolvePlainStoreMapping(args, isBinOrDate)
  );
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
    if (mapped !== undefined) effectiveParamMapping = mapped;
  }

  if (
    (groupName === "vector" && (methodName === "store" || methodName === "insert")) ||
    scopedKey === "vector.store" ||
    scopedKey === "vector.insert" ||
    methodName === "vectorStore" ||
    scopedKey === "vector.vectorStore"
  ) {
    const mapped = resolveVectorStoreMapping(args, isBinaryOrDateValue);
    if (mapped !== undefined) effectiveParamMapping = mapped;
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
