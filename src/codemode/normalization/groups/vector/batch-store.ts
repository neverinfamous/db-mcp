/**
 * db-mcp - Vector BatchStore Positional Normalizer
 */

import { isRecord } from "../../../../utils/type-guards.js";
import type { PositionalNormalizationState } from "../../types.js";

export function normalizeVectorBatchStore(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    (groupName === "vector" &&
      (methodName === "batchStore" || methodName === "batchInsert")) ||
    scopedKey === "vector.batchStore" ||
    scopedKey === "vector.batchInsert" ||
    methodName === "vectorBatchStore" ||
    scopedKey === "vector.vectorBatchStore"
  ) {
    const isSqliteSchemaName = (v: unknown): boolean =>
      typeof v === "string" &&
      /^(?:main|temp)$/i.test(v.trim().replace(/^["'`[]|["'`\]]$/g, ""));
    const isBatchItemsCollection = (v: unknown): boolean =>
      Array.isArray(v) ||
      v instanceof Set ||
      Object.prototype.toString.call(v) === "[object Set]" ||
      v instanceof Map ||
      Object.prototype.toString.call(v) === "[object Map]" ||
      (typeof v === "string" &&
        v.trim().startsWith("[") &&
        v.trim().endsWith("]"));
    const isVectorLikeInBatch = (v: unknown): boolean =>
      Array.isArray(v) ||
      ArrayBuffer.isView(v) ||
      v instanceof ArrayBuffer ||
      Object.prototype.toString.call(v) === "[object ArrayBuffer]" ||
      v instanceof Set ||
      Object.prototype.toString.call(v) === "[object Set]" ||
      (typeof v === "string" &&
        (v.trim().startsWith("[") || v.includes(",")));
    const isBatchTupleItem = (v: unknown): boolean =>
      Array.isArray(v) &&
      (v.length === 2 || v.length === 3) &&
      (typeof v[0] === "number" ||
        typeof v[0] === "bigint" ||
        (typeof v[0] === "string" &&
          !v[0].trim().startsWith("{") &&
          !v[0].trim().startsWith("["))) &&
      isVectorLikeInBatch(v[1]) &&
      (v.length === 2 || isRecord(v[2]) || v[2] === undefined);
    const isSingleBatchItemOrMapObj = (v: unknown): boolean => {
      if (!isRecord(v)) return false;
      const optOnlyKeys = new Set([
        "table",
        "tableName",
        "table_name",
        "tbl",
        "schema",
        "database",
        "db",
        "alias",
        "idColumn",
        "id_column",
        "idCol",
        "id_col",
        "vectorColumn",
        "vector_column",
        "vectorCol",
        "vecCol",
        "vec_col",
        "embeddingColumn",
        "embedding_column",
        "embeddingCol",
        "embedding_col",
        "vecColumn",
        "vec_column",
        "items",
        "rows",
        "vectors",
        "data",
        "records",
        "entries",
        "batch",
      ]);
      const keys = Object.keys(v);
      if (keys.length === 0 || keys.some((k) => optOnlyKeys.has(k))) {
        return false;
      }
      const hasId =
        "id" in v ||
        "rowId" in v ||
        "row_id" in v ||
        "pk" in v ||
        "primaryKey" in v ||
        "primary_key" in v ||
        "vectorId" in v ||
        "vector_id" in v ||
        "key" in v;
      const hasVec =
        "vector" in v ||
        "vec" in v ||
        "v" in v ||
        "embedding" in v ||
        "values" in v;
      if (hasId && hasVec) return true;
      return Object.values(v).every(
        (val) =>
          isVectorLikeInBatch(val) ||
          (isRecord(val) &&
            ("vector" in val ||
              "vec" in val ||
              "v" in val ||
              "embedding" in val ||
              "values" in val ||
              "id" in val)),
      );
    };
    const isIdCol = (colArg: string): boolean => {
      const colLower = colArg
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .toLowerCase();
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
    };
    const isVecCol = (colArg: string): boolean => {
      const colLower = colArg
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .toLowerCase();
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
    };
    const hasVecColKey = (optsArg: Record<string, unknown>): boolean =>
      "vectorColumn" in optsArg ||
      "vector_column" in optsArg ||
      "vectorCol" in optsArg ||
      "vecCol" in optsArg ||
      "vec_col" in optsArg ||
      "embeddingColumn" in optsArg ||
      "embedding_column" in optsArg ||
      "embeddingCol" in optsArg ||
      "embedding_col" in optsArg ||
      "vecColumn" in optsArg ||
      "vec_column" in optsArg ||
      "column" in optsArg ||
      "col" in optsArg;
    const hasIdColKey = (optsArg: Record<string, unknown>): boolean =>
      "idColumn" in optsArg ||
      "id_column" in optsArg ||
      "idCol" in optsArg ||
      "id_col" in optsArg ||
      "pk" in optsArg ||
      "primaryKey" in optsArg ||
      "primary_key" in optsArg;
    const hasBothColsInOpts = (optsArg: unknown): boolean =>
      isRecord(optsArg) && hasVecColKey(optsArg) && hasIdColKey(optsArg);
    const resolveColParam = (colArg: string, optsArg: unknown): string => {
      if (isRecord(optsArg)) {
        const hasVecColInOpts = hasVecColKey(optsArg);
        const hasIdColInOpts = hasIdColKey(optsArg);
        if (hasVecColInOpts && !hasIdColInOpts) return "idColumn";
        if (hasIdColInOpts && !hasVecColInOpts) return "vectorColumn";
      }
      return isIdCol(colArg) ? "idColumn" : "vectorColumn";
    };

    let firstItemIdx = -1;
    for (let i = 1; i < args.length; i++) {
      if (typeof args[i - 1] !== "string") break;
      if (
        isSingleBatchItemOrMapObj(args[i]) ||
        isBatchTupleItem(args[i])
      ) {
        firstItemIdx = i;
        break;
      }
    }
    if (firstItemIdx >= 1) {
      const itemObjs: unknown[] = [];
      let idx = firstItemIdx;
      while (
        idx < args.length &&
        (isSingleBatchItemOrMapObj(args[idx]) || isBatchTupleItem(args[idx]))
      ) {
        itemObjs.push(args[idx]);
        idx++;
      }
      args = [
        ...args.slice(0, firstItemIdx),
        itemObjs,
        ...args.slice(idx),
      ];
    }

    if (
      args.length === 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      isRecord(args[2]) &&
      !isBatchItemsCollection(args[2])
    ) {
      if (isSqliteSchemaName(args[0]) && !isSqliteSchemaName(args[1])) {
        effectiveParamMapping = ["schema", "table"];
      } else if (isSqliteSchemaName(args[1]) && !isSqliteSchemaName(args[0])) {
        effectiveParamMapping = ["table", "schema"];
      } else if (hasBothColsInOpts(args[2])) {
        effectiveParamMapping = ["schema", "table"];
      } else {
        effectiveParamMapping = ["table", resolveColParam(args[1], args[2])];
      }
    } else if (
      args.length === 4 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      typeof args[2] === "string" &&
      isRecord(args[3]) &&
      !isBatchItemsCollection(args[3])
    ) {
      if (isSqliteSchemaName(args[0]) && !isSqliteSchemaName(args[1])) {
        effectiveParamMapping = [
          "schema",
          "table",
          resolveColParam(args[2], args[3]),
        ];
      } else if (isSqliteSchemaName(args[1]) && !isSqliteSchemaName(args[0])) {
        effectiveParamMapping = [
          "table",
          "schema",
          resolveColParam(args[2], args[3]),
        ];
      } else {
        const swappedCols =
          isVecCol(args[1]) || (!isIdCol(args[1]) && isIdCol(args[2]));
        effectiveParamMapping = [
          "table",
          swappedCols ? "vectorColumn" : "idColumn",
          swappedCols ? "idColumn" : "vectorColumn",
        ];
      }
    } else if (
      args.length >= 2 &&
      args.length <= 3 &&
      isBatchItemsCollection(args[1])
    ) {
      effectiveParamMapping = ["table", "items"];
    } else if (
      args.length >= 3 &&
      args.length <= 4 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      isBatchItemsCollection(args[2]) &&
      isSqliteSchemaName(args[1]) &&
      !isSqliteSchemaName(args[0])
    ) {
      effectiveParamMapping = ["table", "schema", "items"];
    } else if (
      args.length >= 3 &&
      args.length <= 4 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      isBatchItemsCollection(args[2]) &&
      (isSqliteSchemaName(args[0]) || hasBothColsInOpts(args[3]))
    ) {
      effectiveParamMapping = ["schema", "table", "items"];
    } else if (
      args.length >= 4 &&
      args.length <= 5 &&
      typeof args[0] === "string" &&
      isSqliteSchemaName(args[1]) &&
      !isSqliteSchemaName(args[0]) &&
      typeof args[2] === "string" &&
      isBatchItemsCollection(args[3])
    ) {
      effectiveParamMapping = [
        "table",
        "schema",
        resolveColParam(args[2], args[4]),
        "items",
      ];
    } else if (
      args.length >= 4 &&
      args.length <= 5 &&
      (isSqliteSchemaName(args[0]) ||
        (isRecord(args[4]) && (hasVecColKey(args[4]) || hasIdColKey(args[4])))) &&
      typeof args[1] === "string" &&
      typeof args[2] === "string" &&
      isBatchItemsCollection(args[3])
    ) {
      effectiveParamMapping = [
        "schema",
        "table",
        resolveColParam(args[2], args[4]),
        "items",
      ];
    } else if (
      args.length >= 5 &&
      args.length <= 6 &&
      typeof args[1] === "string" &&
      typeof args[2] === "string" &&
      typeof args[3] === "string" &&
      isBatchItemsCollection(args[4])
    ) {
      const swappedCols =
        isVecCol(args[2]) || (!isIdCol(args[2]) && isIdCol(args[3]));
      effectiveParamMapping = [
        "schema",
        "table",
        swappedCols ? "vectorColumn" : "idColumn",
        swappedCols ? "idColumn" : "vectorColumn",
        "items",
      ];
    } else if (
      args.length >= 4 &&
      args.length <= 5 &&
      typeof args[1] === "string" &&
      typeof args[2] === "string" &&
      isBatchItemsCollection(args[3])
    ) {
      const swappedCols =
        isVecCol(args[1]) || (!isIdCol(args[1]) && isIdCol(args[2]));
      effectiveParamMapping = [
        "table",
        swappedCols ? "vectorColumn" : "idColumn",
        swappedCols ? "idColumn" : "vectorColumn",
        "items",
      ];
    } else if (
      args.length >= 3 &&
      args.length <= 4 &&
      typeof args[1] === "string" &&
      isBatchItemsCollection(args[2])
    ) {
      effectiveParamMapping = [
        "table",
        resolveColParam(args[1], args[3]),
        "items",
      ];
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
