/**
 * db-mcp - Vector Get Positional Normalizer
 */

import type { PositionalNormalizationState } from "../../types.js";
import {
  hasVectorColOpt,
  hasVectorIdColOpt,
  hasVectorIdOpt,
  isPlainVectorOptionsObj,
  isSqliteSchemaName,
  isVectorColName,
  isVectorIdColName,
} from "./helpers.js";

const isNumericOrBigIntId = (v: unknown): boolean =>
  typeof v === "number" || typeof v === "bigint";

function preprocessVectorGetArgs(initialArgs: unknown[]): unknown[] {
  let args = initialArgs;
  while (args.length > 2 && (args[args.length - 1] === undefined || args[args.length - 1] === null)) {
    args = args.slice(0, -1);
  }
  const lastArg = args[args.length - 1];
  const lastOptArg = args.length > 0 && isPlainVectorOptionsObj(lastArg) ? lastArg : undefined;
  const optProvidedCount =
    lastOptArg !== undefined
      ? (hasVectorIdOpt(lastOptArg) ? 1 : 0) +
        (hasVectorColOpt(lastOptArg) ? 1 : 0) +
        (hasVectorIdColOpt(lastOptArg) ? 1 : 0)
      : 0;
  const posArgsCount = lastOptArg !== undefined ? args.length - 1 : args.length;
  if (
    args.length >= 3 &&
    typeof args[0] === "string" &&
    typeof args[1] === "string" &&
    (isSqliteSchemaName(args[0]) || isSqliteSchemaName(args[1]) || posArgsCount + optProvidedCount >= 5)
  ) {
    const arg0Trimmed = args[0].trim();
    const arg1Trimmed = args[1].trim();
    const swappedSchema = isSqliteSchemaName(arg1Trimmed) && !isSqliteSchemaName(arg0Trimmed);
    const firstPart = swappedSchema ? arg1Trimmed : arg0Trimmed;
    const secondPart = swappedSchema ? arg0Trimmed : arg1Trimmed;
    return [`${firstPart}.${secondPart}`, ...args.slice(2)];
  }
  return args;
}

function resolveVectorGetThreeArgMapping(args: unknown[]): string[] {
  if (isPlainVectorOptionsObj(args[2])) {
    const opts = args[2];
    if (hasVectorIdOpt(opts)) {
      const colParam = hasVectorColOpt(opts)
        ? "idColumn"
        : hasVectorIdColOpt(opts)
          ? "vectorColumn"
          : isVectorIdColName(args[1])
            ? "idColumn"
            : "vectorColumn";
      return ["table", colParam];
    }
    return ["table", "id"];
  }
  if (isNumericOrBigIntId(args[1]) && typeof args[2] === "string") {
    return ["table", "id", isVectorIdColName(args[2]) ? "idColumn" : "vectorColumn"];
  }
  if (
    typeof args[1] === "string" &&
    typeof args[2] === "string" &&
    !isVectorIdColName(args[1]) &&
    !isVectorColName(args[1]) &&
    (isVectorColName(args[2]) || isVectorIdColName(args[2]))
  ) {
    return ["table", "id", isVectorIdColName(args[2]) ? "idColumn" : "vectorColumn"];
  }
  return ["table", isVectorIdColName(args[1]) ? "idColumn" : "vectorColumn", "id"];
}

function resolveVectorGetFourArgOptsMapping(
  args: unknown[],
  opts: Record<string, unknown>,
): string[] {
  const hasIdInOpts = hasVectorIdOpt(opts);
  const hasVecColInOpts = hasVectorColOpt(opts);
  const hasIdColInOpts = hasVectorIdColOpt(opts);
  if (hasIdInOpts && typeof args[1] === "string" && typeof args[2] === "string") {
    const swappedCols =
      isVectorColName(args[1]) || (!isVectorIdColName(args[1]) && isVectorIdColName(args[2]));
    return swappedCols
      ? ["table", "vectorColumn", "idColumn"]
      : ["table", "idColumn", "vectorColumn"];
  }
  if (
    (isNumericOrBigIntId(args[1]) ||
      (typeof args[1] === "string" &&
        !isVectorIdColName(args[1]) &&
        !isVectorColName(args[1]) &&
        (isVectorIdColName(args[2]) || isVectorColName(args[2])))) &&
    typeof args[2] === "string"
  ) {
    const colParam = hasVecColInOpts
      ? "idColumn"
      : hasIdColInOpts
        ? "vectorColumn"
        : isVectorIdColName(args[2])
          ? "idColumn"
          : "vectorColumn";
    return ["table", "id", colParam];
  }
  const colParam = hasVecColInOpts
    ? "idColumn"
    : hasIdColInOpts
      ? "vectorColumn"
      : isVectorIdColName(args[1])
        ? "idColumn"
        : "vectorColumn";
  return ["table", colParam, "id"];
}

function resolveVectorGetFourPlusMapping(args: unknown[]): string[] | undefined {
  if (isNumericOrBigIntId(args[1]) && typeof args[2] === "string" && typeof args[3] === "string") {
    const swappedCols =
      isVectorColName(args[2]) || (!isVectorIdColName(args[2]) && isVectorIdColName(args[3]));
    return swappedCols
      ? ["table", "id", "vectorColumn", "idColumn"]
      : ["table", "id", "idColumn", "vectorColumn"];
  }
  if (typeof args[1] === "string" && isNumericOrBigIntId(args[2]) && typeof args[3] === "string") {
    const swappedCols =
      isVectorColName(args[1]) || (!isVectorIdColName(args[1]) && isVectorIdColName(args[3]));
    return swappedCols
      ? ["table", "vectorColumn", "id", "idColumn"]
      : ["table", "idColumn", "id", "vectorColumn"];
  }
  if (
    typeof args[1] === "string" &&
    typeof args[2] === "string" &&
    typeof args[3] === "string" &&
    !isVectorIdColName(args[1]) &&
    !isVectorColName(args[1]) &&
    (isVectorIdColName(args[2]) || isVectorColName(args[2])) &&
    (isVectorIdColName(args[3]) || isVectorColName(args[3]))
  ) {
    const swappedCols =
      isVectorColName(args[2]) || (!isVectorIdColName(args[2]) && isVectorIdColName(args[3]));
    return swappedCols
      ? ["table", "id", "vectorColumn", "idColumn"]
      : ["table", "id", "idColumn", "vectorColumn"];
  }
  if (
    typeof args[1] === "string" &&
    typeof args[2] === "string" &&
    typeof args[3] === "string" &&
    !isVectorIdColName(args[2]) &&
    !isVectorColName(args[2]) &&
    (isVectorIdColName(args[1]) || isVectorColName(args[1])) &&
    (isVectorIdColName(args[3]) || isVectorColName(args[3]))
  ) {
    const swappedCols =
      isVectorColName(args[1]) || (!isVectorIdColName(args[1]) && isVectorIdColName(args[3]));
    return swappedCols
      ? ["table", "vectorColumn", "id", "idColumn"]
      : ["table", "idColumn", "id", "vectorColumn"];
  }
  if (
    typeof args[1] === "string" &&
    typeof args[2] === "string" &&
    (isVectorColName(args[1]) || (!isVectorIdColName(args[1]) && isVectorIdColName(args[2])))
  ) {
    return ["table", "vectorColumn", "idColumn", "id"];
  }
  return undefined;
}

function resolveVectorGetMapping(args: unknown[]): string[] | undefined {
  if (args.length === 2) return ["table", "id"];
  if (args.length === 3) return resolveVectorGetThreeArgMapping(args);
  if (args.length === 4 && isPlainVectorOptionsObj(args[3])) {
    return resolveVectorGetFourArgOptsMapping(args, args[3]);
  }
  if (args.length >= 4) return resolveVectorGetFourPlusMapping(args);
  return undefined;
}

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
    args = preprocessVectorGetArgs(args);
    const mapped = resolveVectorGetMapping(args);
    if (mapped !== undefined) {
      effectiveParamMapping = mapped;
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
