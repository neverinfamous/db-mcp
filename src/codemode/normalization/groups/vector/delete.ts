/**
 * db-mcp - Vector Delete Positional Normalizer
 */

import { isBinaryOrDateValue } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";

export function normalizeVectorDelete(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    (groupName === "vector" &&
      (methodName === "delete" || methodName === "remove")) ||
    scopedKey === "vector.delete" ||
    scopedKey === "vector.remove" ||
    methodName === "vectorDelete" ||
    scopedKey === "vector.vectorDelete"
  ) {
    while (
      args.length > 2 &&
      (args[args.length - 1] === undefined || args[args.length - 1] === null)
    ) {
      args = args.slice(0, -1);
    }
    const isSqliteSchemaName = (v: unknown): v is string =>
      typeof v === "string" &&
      /^(?:main|temp)$/i.test(v.trim().replace(/^["'`[]|["'`\]]$/g, ""));
    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      (isSqliteSchemaName(args[0]) || isSqliteSchemaName(args[1]))
    ) {
      const arg0Trimmed = args[0].trim();
      const arg1Trimmed = args[1].trim();
      const swappedSchema =
        isSqliteSchemaName(arg1Trimmed) && !isSqliteSchemaName(arg0Trimmed);
      const firstPart = swappedSchema ? arg1Trimmed : arg0Trimmed;
      const secondPart = swappedSchema ? arg0Trimmed : arg1Trimmed;
      args = [`${firstPart}.${secondPart}`, ...args.slice(2)];
    }

    const isPlainOptionsObj = (v: unknown): v is Record<string, unknown> =>
      typeof v === "object" &&
      v !== null &&
      !Array.isArray(v) &&
      !ArrayBuffer.isView(v) &&
      !isBinaryOrDateValue(v);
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
    const isExplicitIdCollection = (v: unknown): boolean =>
      Array.isArray(v) ||
      v instanceof Set ||
      Object.prototype.toString.call(v) === "[object Set]" ||
      (ArrayBuffer.isView(v) && !(v instanceof DataView));
    const isNumericOrListIdArg = (v: unknown): boolean => {
      if (
        typeof v === "number" ||
        typeof v === "bigint" ||
        isExplicitIdCollection(v)
      ) {
        return true;
      }
      if (typeof v === "string") {
        const trimmed = v.trim();
        if (trimmed === "") return false;
        if (
          (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
          trimmed.includes(",")
        ) {
          return true;
        }
        return !/^0[xbo]/i.test(trimmed) && Number.isFinite(Number(trimmed));
      }
      return false;
    };

    const hasIdsOpt = (opts: Record<string, unknown>): boolean =>
      "ids" in opts ||
      "id" in opts ||
      "rowId" in opts ||
      "row_id" in opts ||
      "rowIds" in opts ||
      "row_ids" in opts ||
      "vectorId" in opts ||
      "vector_id" in opts ||
      "vectorIds" in opts ||
      "vector_ids" in opts ||
      "values" in opts;
    const hasIdColOpt = (opts: Record<string, unknown>): boolean =>
      "idColumn" in opts ||
      "id_column" in opts ||
      "idCol" in opts ||
      "id_col" in opts ||
      "pk" in opts ||
      "primaryKey" in opts ||
      "primary_key" in opts;

    if (
      args.length === 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      !isNumericOrListIdArg(args[1]) &&
      isPlainOptionsObj(args[2]) &&
      hasIdsOpt(args[2]) &&
      hasIdColOpt(args[2])
    ) {
      args = [`${args[0].trim()}.${args[1].trim()}`, args[2]];
    } else if (
      args.length >= 4 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      !isNumericOrListIdArg(args[1]) &&
      ((typeof args[2] === "string" &&
        !isNumericOrListIdArg(args[2]) &&
        (isExplicitIdCollection(args[3]) ||
          isNumericOrListIdArg(args[3]) ||
          (isIdColName(args[2]) && !isIdColName(args[1])))) ||
        (isExplicitIdCollection(args[2]) &&
          typeof args[3] === "string" &&
          !isNumericOrListIdArg(args[3])) ||
        (isPlainOptionsObj(args[args.length - 1]) &&
          ((hasIdColOpt(args[args.length - 1] as Record<string, unknown>) &&
            (isExplicitIdCollection(args[2]) ||
              isNumericOrListIdArg(args[2]))) ||
            hasIdsOpt(args[args.length - 1] as Record<string, unknown>))))
    ) {
      args = [`${args[0].trim()}.${args[1].trim()}`, ...args.slice(2)];
    }

    if (args.length === 2) {
      effectiveParamMapping = ["table", "ids"];
    } else if (args.length === 3 && isPlainOptionsObj(args[2])) {
      const opts = args[2];
      const hasIdsInOpts = hasIdsOpt(opts);
      effectiveParamMapping = [
        "table",
        hasIdsInOpts ? "idColumn" : "ids",
      ];
    } else if (
      (args.length === 3 || (args.length === 4 && isPlainOptionsObj(args[3]))) &&
      (isExplicitIdCollection(args[1]) ||
        ((typeof args[1] === "number" || typeof args[1] === "bigint") &&
          isIdColName(args[2]))) &&
      typeof args[2] === "string" &&
      !isNumericOrListIdArg(args[2])
    ) {
      effectiveParamMapping = ["table", "ids", "idColumn"];
    } else if (
      (args.length === 3 || (args.length === 4 && isPlainOptionsObj(args[3]))) &&
      typeof args[1] === "string" &&
      typeof args[2] === "string" &&
      !isNumericOrListIdArg(args[1]) &&
      !isNumericOrListIdArg(args[2]) &&
      !isIdColName(args[1])
    ) {
      effectiveParamMapping = isIdColName(args[2])
        ? ["table", "ids", "idColumn"]
        : ["table", "ids", "ids"];
    } else if (args.length >= 3 && isNumericOrListIdArg(args[1])) {
      effectiveParamMapping = [
        "table",
        ...Array.from({ length: args.length - 1 }, () => "ids"),
      ];
    } else if (
      args.length >= 4 &&
      (args[1] === undefined || args[1] === null)
    ) {
      effectiveParamMapping =
        args.length === 4 && isPlainOptionsObj(args[3])
          ? ["table", "idColumn", "ids"]
          : [
              "table",
              "idColumn",
              ...Array.from({ length: args.length - 2 }, () => "ids"),
            ];
    } else if (args.length >= 4 && typeof args[1] === "string") {
      const lastArg = args[args.length - 1];
      const lastOpts = isPlainOptionsObj(lastArg) ? lastArg : undefined;
      const hasIdColInOpts =
        lastOpts !== undefined && hasIdColOpt(lastOpts);
      const idArgsSlice = args.slice(2, lastOpts !== undefined ? -1 : undefined);
      if (hasIdColInOpts) {
        effectiveParamMapping = [
          "table",
          ...Array.from({ length: args.length - 1 }, () => "ids"),
        ];
      } else if (
        isExplicitIdCollection(args[2]) ||
        (args.length === 4 && isPlainOptionsObj(args[3]))
      ) {
        effectiveParamMapping = ["table", "idColumn", "ids"];
      } else if (
        isIdColName(args[1]) ||
        (!isNumericOrListIdArg(args[1]) &&
          idArgsSlice.length > 0 &&
          idArgsSlice.every(isNumericOrListIdArg))
      ) {
        effectiveParamMapping = [
          "table",
          "idColumn",
          ...Array.from({ length: args.length - 2 }, () => "ids"),
        ];
      } else {
        effectiveParamMapping = [
          "table",
          ...Array.from({ length: args.length - 1 }, () => "ids"),
        ];
      }
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
