/**
 * db-mcp - Vector Delete Positional Normalizer
 */

import type { PositionalNormalizationState } from "../../types.js";
import {
  hasVectorIdColOpt,
  isExplicitIdCollection,
  isPlainVectorOptionsObj,
  isSqliteSchemaName,
  isVectorIdColName,
} from "./helpers.js";

function isNumericOrListIdArg(v: unknown): boolean {
  if (typeof v === "number" || typeof v === "bigint" || isExplicitIdCollection(v)) {
    return true;
  }
  if (typeof v === "string") {
    const trimmed = v.trim();
    if (trimmed === "") return false;
    if ((trimmed.startsWith("[") && trimmed.endsWith("]")) || trimmed.includes(",")) {
      return true;
    }
    return !/^0[xbo]/i.test(trimmed) && Number.isFinite(Number(trimmed));
  }
  return false;
}

const hasIdsOpt = (opts: Record<string, unknown>): boolean =>
  "ids" in opts || "id" in opts || "rowId" in opts || "row_id" in opts ||
  "rowIds" in opts || "row_ids" in opts || "vectorId" in opts ||
  "vector_id" in opts || "vectorIds" in opts || "vector_ids" in opts || "values" in opts;

function preprocessVectorDeleteArgs(initialArgs: unknown[]): unknown[] {
  let args = initialArgs;
  while (args.length > 2 && (args[args.length - 1] === undefined || args[args.length - 1] === null)) {
    args = args.slice(0, -1);
  }
  if (
    args.length >= 3 &&
    typeof args[0] === "string" &&
    typeof args[1] === "string" &&
    (isSqliteSchemaName(args[0]) || isSqliteSchemaName(args[1]))
  ) {
    const arg0Trimmed = args[0].trim();
    const arg1Trimmed = args[1].trim();
    const swappedSchema = isSqliteSchemaName(arg1Trimmed) && !isSqliteSchemaName(arg0Trimmed);
    const firstPart = swappedSchema ? arg1Trimmed : arg0Trimmed;
    const secondPart = swappedSchema ? arg0Trimmed : arg1Trimmed;
    args = [`${firstPart}.${secondPart}`, ...args.slice(2)];
  }
  if (
    args.length === 3 &&
    typeof args[0] === "string" &&
    typeof args[1] === "string" &&
    !isNumericOrListIdArg(args[1]) &&
    isPlainVectorOptionsObj(args[2]) &&
    hasIdsOpt(args[2]) &&
    hasVectorIdColOpt(args[2])
  ) {
    return [`${args[0].trim()}.${args[1].trim()}`, args[2]];
  }
  const tailArg = args[args.length - 1];
  const tailOpts = isPlainVectorOptionsObj(tailArg) ? tailArg : undefined;
  const hasFourPlusTableSchema =
    args.length >= 4 &&
    typeof args[0] === "string" &&
    typeof args[1] === "string" &&
    !isNumericOrListIdArg(args[1]) &&
    ((typeof args[2] === "string" &&
      !isNumericOrListIdArg(args[2]) &&
      (isExplicitIdCollection(args[3]) ||
        isNumericOrListIdArg(args[3]) ||
        (isVectorIdColName(args[2]) && !isVectorIdColName(args[1])))) ||
      (isExplicitIdCollection(args[2]) && typeof args[3] === "string" && !isNumericOrListIdArg(args[3])) ||
      (tailOpts !== undefined &&
        ((hasVectorIdColOpt(tailOpts) && (isExplicitIdCollection(args[2]) || isNumericOrListIdArg(args[2]))) ||
          hasIdsOpt(tailOpts))));
  if (hasFourPlusTableSchema && typeof args[0] === "string" && typeof args[1] === "string") {
    return [`${args[0].trim()}.${args[1].trim()}`, ...args.slice(2)];
  }
  return args;
}

function resolveVectorDeleteMapping(args: unknown[]): string[] | undefined {
  if (args.length === 2) return ["table", "ids"];
  if (args.length === 3 && isPlainVectorOptionsObj(args[2])) {
    return ["table", hasIdsOpt(args[2]) ? "idColumn" : "ids"];
  }
  if (
    (args.length === 3 || (args.length === 4 && isPlainVectorOptionsObj(args[3]))) &&
    (isExplicitIdCollection(args[1]) ||
      ((typeof args[1] === "number" || typeof args[1] === "bigint") && isVectorIdColName(args[2]))) &&
    typeof args[2] === "string" &&
    !isNumericOrListIdArg(args[2])
  ) {
    return ["table", "ids", "idColumn"];
  }
  if (
    (args.length === 3 || (args.length === 4 && isPlainVectorOptionsObj(args[3]))) &&
    typeof args[1] === "string" &&
    typeof args[2] === "string" &&
    !isNumericOrListIdArg(args[1]) &&
    !isNumericOrListIdArg(args[2]) &&
    !isVectorIdColName(args[1])
  ) {
    return isVectorIdColName(args[2]) ? ["table", "ids", "idColumn"] : ["table", "ids", "ids"];
  }
  if (args.length >= 3 && isNumericOrListIdArg(args[1])) {
    return ["table", ...Array.from({ length: args.length - 1 }, () => "ids")];
  }
  if (args.length >= 4 && (args[1] === undefined || args[1] === null)) {
    return args.length === 4 && isPlainVectorOptionsObj(args[3])
      ? ["table", "idColumn", "ids"]
      : ["table", "idColumn", ...Array.from({ length: args.length - 2 }, () => "ids")];
  }
  if (args.length >= 4 && typeof args[1] === "string") {
    const lastArg = args[args.length - 1];
    const lastOpts = isPlainVectorOptionsObj(lastArg) ? lastArg : undefined;
    const idArgsSlice = args.slice(2, lastOpts !== undefined ? -1 : undefined);
    if (lastOpts !== undefined && hasVectorIdColOpt(lastOpts)) {
      return ["table", ...Array.from({ length: args.length - 1 }, () => "ids")];
    }
    if (isExplicitIdCollection(args[2]) || (args.length === 4 && isPlainVectorOptionsObj(args[3]))) {
      return ["table", "idColumn", "ids"];
    }
    if (
      isVectorIdColName(args[1]) ||
      (!isNumericOrListIdArg(args[1]) && idArgsSlice.length > 0 && idArgsSlice.every(isNumericOrListIdArg))
    ) {
      return ["table", "idColumn", ...Array.from({ length: args.length - 2 }, () => "ids")];
    }
    return ["table", ...Array.from({ length: args.length - 1 }, () => "ids")];
  }
  return undefined;
}

export function normalizeVectorDelete(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    (groupName === "vector" && (methodName === "delete" || methodName === "remove")) ||
    scopedKey === "vector.delete" ||
    scopedKey === "vector.remove" ||
    methodName === "vectorDelete" ||
    scopedKey === "vector.vectorDelete"
  ) {
    args = preprocessVectorDeleteArgs(args);
    const mapped = resolveVectorDeleteMapping(args);
    if (mapped !== undefined) {
      effectiveParamMapping = mapped;
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
