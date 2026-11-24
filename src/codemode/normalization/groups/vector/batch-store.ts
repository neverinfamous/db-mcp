/**
 * db-mcp - Vector BatchStore Positional Normalizer
 */

import { isArrayBuffer, isRecord } from "../../../../utils/type-guards.js";
import { isSetLikeValue, isSetOrMap } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";
import {
  hasVectorColOpt,
  hasVectorIdColOpt,
  isSqliteSchemaName,
  isVectorColName,
  isVectorIdColName,
} from "./helpers.js";

const BATCH_OPT_ONLY_KEYS = new Set([
  "table", "tableName", "table_name", "tbl",
  "schema", "database", "db", "alias",
  "idColumn", "id_column", "idCol", "id_col",
  "vectorColumn", "vector_column", "vectorCol", "vecCol", "vec_col",
  "embeddingColumn", "embedding_column", "embeddingCol", "embedding_col",
  "vecColumn", "vec_column",
  "items", "rows", "vectors", "data", "records", "entries", "batch",
]);

function isBatchItemsCollection(v: unknown): boolean {
  return (
    Array.isArray(v) ||
    isSetOrMap(v) ||
    (typeof v === "string" && v.trim().startsWith("[") && v.trim().endsWith("]"))
  );
}

function isVectorLikeInBatch(v: unknown): boolean {
  return (
    Array.isArray(v) ||
    ArrayBuffer.isView(v) ||
    isArrayBuffer(v) ||
    isSetLikeValue(v) ||
    (typeof v === "string" && (v.trim().startsWith("[") || v.includes(",")))
  );
}

function isBatchTupleItem(v: unknown): boolean {
  return (
    Array.isArray(v) &&
    (v.length === 2 || v.length === 3) &&
    (typeof v[0] === "number" ||
      typeof v[0] === "bigint" ||
      (typeof v[0] === "string" && !v[0].trim().startsWith("{") && !v[0].trim().startsWith("["))) &&
    isVectorLikeInBatch(v[1]) &&
    (v.length === 2 || isRecord(v[2]) || v[2] === undefined)
  );
}

function isSingleBatchItemOrMapObj(v: unknown): boolean {
  if (!isRecord(v)) return false;
  const keys = Object.keys(v);
  if (keys.length === 0 || keys.some((k) => BATCH_OPT_ONLY_KEYS.has(k))) {
    return false;
  }
  const hasId =
    "id" in v || "rowId" in v || "row_id" in v || "pk" in v ||
    "primaryKey" in v || "primary_key" in v || "vectorId" in v || "vector_id" in v || "key" in v;
  const hasVec = "vector" in v || "vec" in v || "v" in v || "embedding" in v || "values" in v;
  if (hasId && hasVec) return true;
  return Object.values(v).every(
    (val) =>
      isVectorLikeInBatch(val) ||
      (isRecord(val) &&
        ("vector" in val || "vec" in val || "v" in val || "embedding" in val || "values" in val || "id" in val)),
  );
}

function hasBothColsInBatchOpts(optsArg: unknown): boolean {
  return isRecord(optsArg) && hasVectorColOpt(optsArg) && hasVectorIdColOpt(optsArg);
}

function resolveBatchColParam(colArg: string, optsArg: unknown): string {
  if (isRecord(optsArg)) {
    const hasVecColInOpts = hasVectorColOpt(optsArg);
    const hasIdColInOpts = hasVectorIdColOpt(optsArg);
    if (hasVecColInOpts && !hasIdColInOpts) return "idColumn";
    if (hasIdColInOpts && !hasVecColInOpts) return "vectorColumn";
  }
  return isVectorIdColName(colArg) ? "idColumn" : "vectorColumn";
}

function collapseConsecutiveBatchItems(args: unknown[]): unknown[] {
  let firstItemIdx = -1;
  for (let i = 1; i < args.length; i++) {
    if (typeof args[i - 1] !== "string") break;
    if (isSingleBatchItemOrMapObj(args[i]) || isBatchTupleItem(args[i])) {
      firstItemIdx = i;
      break;
    }
  }
  if (firstItemIdx < 1) return args;
  const itemObjs: unknown[] = [];
  let idx = firstItemIdx;
  while (idx < args.length && (isSingleBatchItemOrMapObj(args[idx]) || isBatchTupleItem(args[idx]))) {
    itemObjs.push(args[idx]);
    idx++;
  }
  return [...args.slice(0, firstItemIdx), itemObjs, ...args.slice(idx)];
}

function resolveBatchOptsMapping(args: unknown[]): string[] | undefined {
  if (
    args.length === 3 &&
    typeof args[0] === "string" &&
    typeof args[1] === "string" &&
    isRecord(args[2]) &&
    !isBatchItemsCollection(args[2])
  ) {
    if (isSqliteSchemaName(args[0]) && !isSqliteSchemaName(args[1])) return ["schema", "table"];
    if (isSqliteSchemaName(args[1]) && !isSqliteSchemaName(args[0])) return ["table", "schema"];
    if (hasBothColsInBatchOpts(args[2])) return ["schema", "table"];
    return ["table", resolveBatchColParam(args[1], args[2])];
  }
  if (
    args.length === 4 &&
    typeof args[0] === "string" &&
    typeof args[1] === "string" &&
    typeof args[2] === "string" &&
    isRecord(args[3]) &&
    !isBatchItemsCollection(args[3])
  ) {
    if (isSqliteSchemaName(args[0]) && !isSqliteSchemaName(args[1])) {
      return ["schema", "table", resolveBatchColParam(args[2], args[3])];
    }
    if (isSqliteSchemaName(args[1]) && !isSqliteSchemaName(args[0])) {
      return ["table", "schema", resolveBatchColParam(args[2], args[3])];
    }
    const swappedCols =
      isVectorColName(args[1]) || (!isVectorIdColName(args[1]) && isVectorIdColName(args[2]));
    return ["table", swappedCols ? "vectorColumn" : "idColumn", swappedCols ? "idColumn" : "vectorColumn"];
  }
  return undefined;
}

function resolveBatchItemsMapping(args: unknown[]): string[] | undefined {
  if (args.length >= 2 && args.length <= 3 && isBatchItemsCollection(args[1])) {
    return ["table", "items"];
  }
  if (
    args.length >= 3 && args.length <= 4 &&
    typeof args[0] === "string" && typeof args[1] === "string" &&
    isBatchItemsCollection(args[2]) &&
    isSqliteSchemaName(args[1]) && !isSqliteSchemaName(args[0])
  ) {
    return ["table", "schema", "items"];
  }
  if (
    args.length >= 3 && args.length <= 4 &&
    typeof args[0] === "string" && typeof args[1] === "string" &&
    isBatchItemsCollection(args[2]) &&
    (isSqliteSchemaName(args[0]) || hasBothColsInBatchOpts(args[3]))
  ) {
    return ["schema", "table", "items"];
  }
  if (
    args.length >= 4 && args.length <= 5 &&
    typeof args[0] === "string" &&
    isSqliteSchemaName(args[1]) && !isSqliteSchemaName(args[0]) &&
    typeof args[2] === "string" && isBatchItemsCollection(args[3])
  ) {
    return ["table", "schema", resolveBatchColParam(args[2], args[4]), "items"];
  }
  if (
    args.length >= 4 && args.length <= 5 &&
    (isSqliteSchemaName(args[0]) ||
      (isRecord(args[4]) && (hasVectorColOpt(args[4]) || hasVectorIdColOpt(args[4])))) &&
    typeof args[1] === "string" && typeof args[2] === "string" &&
    isBatchItemsCollection(args[3])
  ) {
    return ["schema", "table", resolveBatchColParam(args[2], args[4]), "items"];
  }
  if (
    args.length >= 5 && args.length <= 6 &&
    typeof args[1] === "string" && typeof args[2] === "string" && typeof args[3] === "string" &&
    isBatchItemsCollection(args[4])
  ) {
    const swappedCols =
      isVectorColName(args[2]) || (!isVectorIdColName(args[2]) && isVectorIdColName(args[3]));
    return ["schema", "table", swappedCols ? "vectorColumn" : "idColumn", swappedCols ? "idColumn" : "vectorColumn", "items"];
  }
  if (
    args.length >= 4 && args.length <= 5 &&
    typeof args[1] === "string" && typeof args[2] === "string" &&
    isBatchItemsCollection(args[3])
  ) {
    const swappedCols =
      isVectorColName(args[1]) || (!isVectorIdColName(args[1]) && isVectorIdColName(args[2]));
    return ["table", swappedCols ? "vectorColumn" : "idColumn", swappedCols ? "idColumn" : "vectorColumn", "items"];
  }
  if (
    args.length >= 3 && args.length <= 4 &&
    typeof args[1] === "string" && isBatchItemsCollection(args[2])
  ) {
    return ["table", resolveBatchColParam(args[1], args[3]), "items"];
  }
  return undefined;
}

export function normalizeVectorBatchStore(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    (groupName === "vector" && (methodName === "batchStore" || methodName === "batchInsert")) ||
    scopedKey === "vector.batchStore" || scopedKey === "vector.batchInsert" ||
    methodName === "vectorBatchStore" || scopedKey === "vector.vectorBatchStore"
  ) {
    args = collapseConsecutiveBatchItems(args);
    const mapped = resolveBatchOptsMapping(args) ?? resolveBatchItemsMapping(args);
    if (mapped !== undefined) {
      effectiveParamMapping = mapped;
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
