/**
 * db-mcp - Window RowNumber Positional Normalizer
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isBinaryOrDateValue } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";
import {
  canAppendWindowOrderDirection,
  extractWindowStringList,
  hasWindowOrderModifier,
  isWindowDirectionOnly,
  isWindowNumericArg,
  isWindowStringArray,
  isWindowWhereString,
  splitUnquotedDottedWindowTarget,
} from "./helpers.js";

const stripCleanToken = (s: string): string =>
  s.replace(/^["'`[]|["'`\]]$/g, "").trim();

const isBuiltinWindowSchema = (s: string): boolean => {
  const lower = stripCleanToken(s).toLowerCase();
  return lower === "main" || lower === "temp";
};

function canSplitRowNumberTarget(nextArg: unknown, colPart: string, noNext: boolean): boolean {
  return (
    noNext ||
    isWindowDirectionOnly(nextArg) ||
    isWindowNumericArg(nextArg) ||
    isWindowStringArray(nextArg) ||
    isWindowWhereString(nextArg) ||
    isRecord(nextArg) ||
    hasWindowOrderModifier(colPart)
  );
}

function preprocessRowNumberDotted(args: unknown[]): unknown[] {
  if (isWindowStringArray(args[0])) {
    const arr0 = extractWindowStringList(args[0]);
    const firstColOnly = (arr0[0] ?? "")
      .trim()
      .replace(/\s+(?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST))\s*$/i, "");
    const splitArr0 = splitUnquotedDottedWindowTarget(firstColOnly, true);
    if (splitArr0 !== null) {
      const cleanArg1 = typeof args[1] === "string" ? stripCleanToken(args[1]) : "";
      return isBuiltinWindowSchema(cleanArg1)
        ? [`${cleanArg1}.${splitArr0.table}`, args[0], ...args.slice(2)]
        : [splitArr0.table, ...args];
    }
    return args;
  }
  if (typeof args[0] === "string" && isBuiltinWindowSchema(args[0]) && isWindowStringArray(args[1])) {
    const arr1 = extractWindowStringList(args[1]);
    const firstColOnly = (arr1[0] ?? "")
      .trim()
      .replace(/\s+(?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST))\s*$/i, "");
    const splitArr1 = splitUnquotedDottedWindowTarget(firstColOnly, true);
    if (splitArr1 !== null) {
      return [`${stripCleanToken(args[0])}.${splitArr1.table}`, ...args.slice(1)];
    }
    return args;
  }
  if (args.length >= 1 && typeof args[0] === "string") {
    const split0 = splitUnquotedDottedWindowTarget(args[0], true);
    const cleanArg0 = stripCleanToken(args[0]);
    const cleanArg1 = typeof args[1] === "string" ? stripCleanToken(args[1]) : "";
    if (split0 !== null && !isBuiltinWindowSchema(split0.table)) {
      if (isBuiltinWindowSchema(cleanArg1)) {
        return [`${cleanArg1}.${split0.table}`, split0.column, ...args.slice(2)];
      }
      if (canSplitRowNumberTarget(args[1], split0.column, args.length === 1)) {
        return [split0.table, split0.column, ...args.slice(1)];
      }
    } else if (isBuiltinWindowSchema(cleanArg0) && typeof args[1] === "string") {
      const split1 = splitUnquotedDottedWindowTarget(args[1], true);
      if (
        split1 !== null &&
        !isBuiltinWindowSchema(split1.table) &&
        canSplitRowNumberTarget(args[2], split1.column, args.length === 2)
      ) {
        return [`${cleanArg0}.${split1.table}`, split1.column, ...args.slice(2)];
      }
    }
  }
  return args;
}

const hasRowNumberOrderOpt = (v: unknown): boolean =>
  isRecord(v) &&
  ("orderBy" in v || "order_by" in v || "order" in v || "sort" in v ||
    "sortBy" in v || "sort_by" in v || "orderColumn" in v || "order_column" in v);

const isPlainRowNumberIdent = (v: unknown, clean: string): boolean =>
  clean !== "" &&
  !hasWindowOrderModifier(v) &&
  !isWindowDirectionOnly(v) &&
  !isWindowWhereString(v) &&
  !isWindowNumericArg(v);

function combineWindowIdent(schemaClean: string, rawTbl: string): string {
  const useDirect =
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
    /^["'`[].*["'`\]]$/.test(rawTbl);
  return useDirect
    ? `${schemaClean}.${rawTbl}`
    : `"${schemaClean}"."${rawTbl.replace(/"/g, '""')}"`;
}

function combineRowNumberSchemaTable(args: unknown[]): unknown[] {
  if (args.length < 3 || typeof args[0] !== "string" || typeof args[1] !== "string") {
    return args;
  }
  const rawArg0 = args[0].trim();
  const cleanArg0 = stripCleanToken(rawArg0);
  const rawTbl = args[1].trim();
  const cleanArg1 = stripCleanToken(rawTbl);
  const isMainOrTemp = isBuiltinWindowSchema(cleanArg0);
  const isSwappedMainOrTemp = !isMainOrTemp && isBuiltinWindowSchema(cleanArg1) && !cleanArg0.includes(".");
  const isSchemaId = cleanArg0 !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0);
  const hasOrderAt2 = typeof args[2] === "string" || isWindowStringArray(args[2]) || hasRowNumberOrderOpt(args[2]);
  const isCustomSchemaWithOrderAndPartition =
    isSchemaId &&
    args.length >= 4 &&
    typeof args[2] === "string" &&
    typeof args[3] === "string" &&
    ((hasWindowOrderModifier(args[2]) &&
      !isWindowDirectionOnly(args[3]) && !isWindowNumericArg(args[3]) && !isWindowWhereString(args[3]) &&
      !args[3].includes(",") && !args[3].trim().startsWith("[")) ||
      (hasWindowOrderModifier(args[3]) &&
        !isWindowDirectionOnly(args[2]) && !isWindowNumericArg(args[2]) && !isWindowWhereString(args[2])));

  if (
    (isMainOrTemp || isCustomSchemaWithOrderAndPartition) &&
    isPlainRowNumberIdent(args[1], cleanArg1) &&
    !isBuiltinWindowSchema(cleanArg1) &&
    hasOrderAt2
  ) {
    return [combineWindowIdent(cleanArg0, rawTbl), ...args.slice(2)];
  }
  if (isSwappedMainOrTemp && isPlainRowNumberIdent(args[0], cleanArg0) && hasOrderAt2) {
    return [combineWindowIdent(cleanArg1, rawArg0), ...args.slice(2)];
  }
  return args;
}

function assignRowNumberTailArg(
  dynamicMapping: string[],
  arg: unknown,
  hasLaterStrArr: boolean,
  orderArg: unknown,
  restKeys: readonly string[],
): void {
  if (isWindowNumericArg(arg)) {
    if (!dynamicMapping.includes("limit")) dynamicMapping.push("limit");
    else if (!dynamicMapping.includes("offset")) dynamicMapping.push("offset");
  } else if (isWindowStringArray(arg) && hasLaterStrArr && !dynamicMapping.includes("partitionBy")) {
    dynamicMapping.push("partitionBy");
  } else if (isWindowStringArray(arg) && !dynamicMapping.includes("selectColumns")) {
    dynamicMapping.push("selectColumns");
  } else if (
    (Array.isArray(arg) || (isRecord(arg) && !isBinaryOrDateValue(arg)) || isWindowWhereString(arg)) &&
    !dynamicMapping.includes("conditions")
  ) {
    dynamicMapping.push("conditions");
  } else if (canAppendWindowOrderDirection(orderArg, arg) && !dynamicMapping.includes("direction")) {
    dynamicMapping.push("direction");
  } else if (typeof arg === "string" && !dynamicMapping.includes("partitionBy")) {
    dynamicMapping.push("partitionBy");
  } else if (typeof arg === "string" && !dynamicMapping.includes("selectColumns")) {
    dynamicMapping.push("selectColumns");
  } else if (!dynamicMapping.includes("conditions")) {
    dynamicMapping.push("conditions");
  } else {
    const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
    if (fallback !== undefined) dynamicMapping.push(fallback);
  }
}

export function normalizeWindowRowNumber(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "windowRowNumber" || scopedKey === "stats.windowRowNumber" ||
    methodName === "rowNumber" || scopedKey === "stats.rowNumber"
  ) {
    args = combineRowNumberSchemaTable(preprocessRowNumberDotted(args));
    const hasOrderByOption =
      hasRowNumberOrderOpt(args[2]) &&
      isRecord(args[2]) &&
      !("partitionBy" in args[2] || "partition_by" in args[2] || "partition" in args[2] ||
        "partitionColumn" in args[2] || "partition_column" in args[2] ||
        "groupBy" in args[2] || "group_by" in args[2] || "groupColumn" in args[2] || "group_column" in args[2]);
    const isSwappedPartitionOrder =
      args.length >= 3 &&
      typeof args[1] === "string" &&
      !hasWindowOrderModifier(args[1]) &&
      !isWindowDirectionOnly(args[1]) &&
      (hasWindowOrderModifier(args[2]) || (args.length === 3 && hasOrderByOption));
    const dynamicMapping: string[] = isSwappedPartitionOrder
      ? ["table", "partitionBy", "orderBy"]
      : ["table", "orderBy"];
    const startIdx = isSwappedPartitionOrder ? 3 : 2;
    const orderArg = args[isSwappedPartitionOrder ? 2 : 1];
    const restKeys = ["partitionBy", "selectColumns", "limit", "offset", "conditions"];
    for (let i = startIdx; i < args.length; i++) {
      assignRowNumberTailArg(
        dynamicMapping, args[i], args.slice(i + 1).some((later) => isWindowStringArray(later)), orderArg, restKeys,
      );
    }
    effectiveParamMapping = dynamicMapping;
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
