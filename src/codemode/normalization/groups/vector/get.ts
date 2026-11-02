/**
 * db-mcp - Vector Get Positional Normalizer
 */

import { isBinaryOrDateValue } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";

export function normalizeVectorGet(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    (groupName === "vector" && methodName === "get") ||
    scopedKey === "vector.get" ||
    methodName === "vectorGet" ||
    scopedKey === "vector.vectorGet"
  ) {
    const isSqliteSchemaName = (v: unknown): v is string =>
      typeof v === "string" &&
      /^(?:main|temp)$/i.test(v.trim().replace(/^["'`[]|["'`\]]$/g, ""));
    const isPlainOptionsObj = (v: unknown): v is Record<string, unknown> =>
      typeof v === "object" &&
      v !== null &&
      !Array.isArray(v) &&
      !ArrayBuffer.isView(v) &&
      !isBinaryOrDateValue(v);
    const hasIdOpt = (opts: Record<string, unknown>): boolean =>
      "id" in opts ||
      "rowId" in opts ||
      "row_id" in opts ||
      "vectorId" in opts ||
      "vector_id" in opts;
    const hasVecColOpt = (opts: Record<string, unknown>): boolean =>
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
      "vec_column" in opts ||
      "column" in opts ||
      "col" in opts;
    const hasIdColOpt = (opts: Record<string, unknown>): boolean =>
      "idColumn" in opts ||
      "id_column" in opts ||
      "idCol" in opts ||
      "id_col" in opts ||
      "pk" in opts ||
      "primaryKey" in opts ||
      "primary_key" in opts;
    while (
      args.length > 2 &&
      (args[args.length - 1] === undefined || args[args.length - 1] === null)
    ) {
      args = args.slice(0, -1);
    }
    const lastOptArg =
      args.length > 0 && isPlainOptionsObj(args[args.length - 1])
        ? (args[args.length - 1] as Record<string, unknown>)
        : undefined;
    const optProvidedCount =
      lastOptArg !== undefined
        ? (hasIdOpt(lastOptArg) ? 1 : 0) +
          (hasVecColOpt(lastOptArg) ? 1 : 0) +
          (hasIdColOpt(lastOptArg) ? 1 : 0)
        : 0;
    const posArgsCount =
      lastOptArg !== undefined ? args.length - 1 : args.length;
    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      (isSqliteSchemaName(args[0]) ||
        isSqliteSchemaName(args[1]) ||
        posArgsCount + optProvidedCount >= 5)
    ) {
      const arg0Trimmed = args[0].trim();
      const arg1Trimmed = args[1].trim();
      const swappedSchema =
        isSqliteSchemaName(arg1Trimmed) && !isSqliteSchemaName(arg0Trimmed);
      const firstPart = swappedSchema ? arg1Trimmed : arg0Trimmed;
      const secondPart = swappedSchema ? arg0Trimmed : arg1Trimmed;
      args = [`${firstPart}.${secondPart}`, ...args.slice(2)];
    }

    const isIdColName = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const colLower = v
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
    const isVecColName = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const colLower = v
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
    const isNumericOrBigIntId = (v: unknown): boolean =>
      typeof v === "number" || typeof v === "bigint";

    if (args.length === 2) {
      effectiveParamMapping = ["table", "id"];
    } else if (args.length === 3) {
      if (isPlainOptionsObj(args[2])) {
        const opts = args[2];
        const hasIdInOpts = hasIdOpt(opts);
        if (hasIdInOpts) {
          const hasVecColInOpts = hasVecColOpt(opts);
          const hasIdColInOpts = hasIdColOpt(opts);
          const colParam = hasVecColInOpts
            ? "idColumn"
            : hasIdColInOpts
              ? "vectorColumn"
              : isIdColName(args[1])
                ? "idColumn"
                : "vectorColumn";
          effectiveParamMapping = ["table", colParam];
        } else {
          effectiveParamMapping = ["table", "id"];
        }
      } else if (isNumericOrBigIntId(args[1]) && typeof args[2] === "string") {
        effectiveParamMapping = [
          "table",
          "id",
          isIdColName(args[2]) ? "idColumn" : "vectorColumn",
        ];
      } else if (
        typeof args[1] === "string" &&
        typeof args[2] === "string" &&
        !isIdColName(args[1]) &&
        !isVecColName(args[1]) &&
        (isVecColName(args[2]) || isIdColName(args[2]))
      ) {
        effectiveParamMapping = [
          "table",
          "id",
          isIdColName(args[2]) ? "idColumn" : "vectorColumn",
        ];
      } else {
        effectiveParamMapping = [
          "table",
          isIdColName(args[1]) ? "idColumn" : "vectorColumn",
          "id",
        ];
      }
    } else if (args.length === 4 && isPlainOptionsObj(args[3])) {
      const opts = args[3];
      const hasIdInOpts = hasIdOpt(opts);
      const hasVecColInOpts = hasVecColOpt(opts);
      const hasIdColInOpts = hasIdColOpt(opts);
      if (
        hasIdInOpts &&
        typeof args[1] === "string" &&
        typeof args[2] === "string"
      ) {
        const swappedCols =
          isVecColName(args[1]) ||
          (!isIdColName(args[1]) && isIdColName(args[2]));
        effectiveParamMapping = swappedCols
          ? ["table", "vectorColumn", "idColumn"]
          : ["table", "idColumn", "vectorColumn"];
      } else if (
        (isNumericOrBigIntId(args[1]) ||
          (typeof args[1] === "string" &&
            !isIdColName(args[1]) &&
            !isVecColName(args[1]) &&
            (isIdColName(args[2]) || isVecColName(args[2])))) &&
        typeof args[2] === "string"
      ) {
        const colParam = hasVecColInOpts
          ? "idColumn"
          : hasIdColInOpts
            ? "vectorColumn"
            : isIdColName(args[2])
              ? "idColumn"
              : "vectorColumn";
        effectiveParamMapping = ["table", "id", colParam];
      } else {
        const colParam = hasVecColInOpts
          ? "idColumn"
          : hasIdColInOpts
            ? "vectorColumn"
            : isIdColName(args[1])
              ? "idColumn"
              : "vectorColumn";
        effectiveParamMapping = ["table", colParam, "id"];
      }
    } else if (args.length >= 4) {
      if (
        isNumericOrBigIntId(args[1]) &&
        typeof args[2] === "string" &&
        typeof args[3] === "string"
      ) {
        const swappedCols =
          isVecColName(args[2]) ||
          (!isIdColName(args[2]) && isIdColName(args[3]));
        effectiveParamMapping = swappedCols
          ? ["table", "id", "vectorColumn", "idColumn"]
          : ["table", "id", "idColumn", "vectorColumn"];
      } else if (
        typeof args[1] === "string" &&
        isNumericOrBigIntId(args[2]) &&
        typeof args[3] === "string"
      ) {
        const swappedCols =
          isVecColName(args[1]) ||
          (!isIdColName(args[1]) && isIdColName(args[3]));
        effectiveParamMapping = swappedCols
          ? ["table", "vectorColumn", "id", "idColumn"]
          : ["table", "idColumn", "id", "vectorColumn"];
      } else if (
        typeof args[1] === "string" &&
        typeof args[2] === "string" &&
        typeof args[3] === "string" &&
        !isIdColName(args[1]) &&
        !isVecColName(args[1]) &&
        (isIdColName(args[2]) || isVecColName(args[2])) &&
        (isIdColName(args[3]) || isVecColName(args[3]))
      ) {
        const swappedCols =
          isVecColName(args[2]) ||
          (!isIdColName(args[2]) && isIdColName(args[3]));
        effectiveParamMapping = swappedCols
          ? ["table", "id", "vectorColumn", "idColumn"]
          : ["table", "id", "idColumn", "vectorColumn"];
      } else if (
        typeof args[1] === "string" &&
        typeof args[2] === "string" &&
        typeof args[3] === "string" &&
        !isIdColName(args[2]) &&
        !isVecColName(args[2]) &&
        (isIdColName(args[1]) || isVecColName(args[1])) &&
        (isIdColName(args[3]) || isVecColName(args[3]))
      ) {
        const swappedCols =
          isVecColName(args[1]) ||
          (!isIdColName(args[1]) && isIdColName(args[3]));
        effectiveParamMapping = swappedCols
          ? ["table", "vectorColumn", "id", "idColumn"]
          : ["table", "idColumn", "id", "vectorColumn"];
      } else if (
        typeof args[1] === "string" &&
        typeof args[2] === "string" &&
        (isVecColName(args[1]) ||
          (!isIdColName(args[1]) && isIdColName(args[2])))
      ) {
        effectiveParamMapping = ["table", "vectorColumn", "idColumn", "id"];
      }
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
