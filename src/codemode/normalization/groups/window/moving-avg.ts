/**
 * db-mcp - Window MovingAvg Positional Normalizer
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
  isWindowSingleColArg,
  isWindowStringArray,
  isWindowWhereString,
  splitUnquotedDottedWindowTarget,
} from "./helpers.js";

const cleanMovingAvgToken = (s: string): string =>
  s.replace(/^["'`[]|["'`\]]$/g, "").trim();

const isBuiltinMovingAvgSchema = (s: string): boolean => {
  const lower = cleanMovingAvgToken(s).toLowerCase();
  return lower === "main" || lower === "temp";
};

function combineMovingAvgIdent(schemaClean: string, rawTbl: string): string {
  const useDirect =
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) || /^["'`[].*["'`\]]$/.test(rawTbl);
  return useDirect ? `${schemaClean}.${rawTbl}` : `"${schemaClean}"."${rawTbl.replace(/"/g, '""')}"`;
}

const hasMovingAvgColKey = (v: unknown): boolean =>
  isRecord(v) &&
  ("column" in v || "valueColumn" in v || "value_column" in v || "targetColumn" in v ||
    "target_column" in v || "col" in v || "columnName" in v || "column_name" in v ||
    "field" in v || "sumColumn" in v || "totalColumn" in v || "avgColumn" in v || "averageColumn" in v);

const hasMovingAvgOrderKey = (v: unknown): boolean =>
  isRecord(v) &&
  ("orderBy" in v || "order_by" in v || "order" in v || "sort" in v || "sortBy" in v ||
    "sort_by" in v || "orderColumn" in v || "order_column" in v || "sortColumn" in v || "sort_column" in v);

const hasMovingAvgPartitionKey = (v: unknown): boolean =>
  isRecord(v) &&
  ("partitionBy" in v || "partition_by" in v || "partition" in v || "partitionColumn" in v ||
    "partition_column" in v || "groupBy" in v || "group_by" in v || "groupColumn" in v || "group_column" in v);

function canSplitMovingAvgNextTail(args: unknown[], startIdx: number): boolean {
  return (
    isWindowDirectionOnly(args[startIdx]) ||
    (isWindowNumericArg(args[startIdx]) &&
      (args.length === startIdx + 1 ||
        (!isWindowSingleColArg(args[startIdx + 1]) && !hasWindowOrderModifier(args[startIdx + 1])))) ||
    isWindowWhereString(args[startIdx]) ||
    isWindowStringArray(args[startIdx]) ||
    (isRecord(args[startIdx]) && !hasMovingAvgOrderKey(args[startIdx]))
  );
}

function preprocessMovingAvgDot0(
  args: unknown[],
  rawArg0: string,
  split0: { table: string; column: string },
  cleanArg1: string,
): { args: unknown[]; didSplit: boolean } {
  const cleanSplit0Table = cleanMovingAvgToken(split0.table).toLowerCase();
  const isThreePart =
    splitUnquotedDottedWindowTarget(rawArg0, false) !== null &&
    splitUnquotedDottedWindowTarget(split0.table, false) !== null;
  if (cleanSplit0Table !== "main" && cleanSplit0Table !== "temp" && isBuiltinMovingAvgSchema(cleanArg1) && args.length >= 3) {
    return {
      args: [combineMovingAvgIdent(cleanArg1, split0.table.trim()), split0.column, ...args.slice(2)],
      didSplit: true,
    };
  }
  const canSplitUnqualified =
    isThreePart ||
    (cleanSplit0Table !== "main" && cleanSplit0Table !== "temp" &&
      (args.length === 1 ||
        (args.length === 2 && !hasMovingAvgColKey(args[1])) ||
        (args.length >= 3 &&
          (isWindowNumericArg(args[1]) || hasWindowOrderModifier(args[1]) || canSplitMovingAvgNextTail(args, 2)))));
  if (canSplitUnqualified) {
    return { args: [split0.table, split0.column, ...args.slice(1)], didSplit: true };
  }
  return { args, didSplit: false };
}

function preprocessMovingAvgDot1(
  args: unknown[],
  cleanArg0: string,
): { args: unknown[]; didSplit: boolean } {
  const arg1 = args[1];
  if (typeof arg1 !== "string") return { args, didSplit: false };
  const split1 = splitUnquotedDottedWindowTarget(arg1, true);
  if (split1 !== null) {
    const cleanSplit1Table = cleanMovingAvgToken(split1.table);
    const isArg1TableOrderBy =
      !isBuiltinMovingAvgSchema(cleanArg0) &&
      (hasWindowOrderModifier(split1.column) || args.length === 2 || (args.length >= 3 && canSplitMovingAvgNextTail(args, 2)));
    if (isArg1TableOrderBy) {
      return { args: [split1.table, args[0], split1.column, ...args.slice(2)], didSplit: true };
    }
    if (
      cleanArg0 !== "" &&
      /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
      cleanArg0.toLowerCase() !== cleanSplit1Table.toLowerCase() &&
      !isWindowDirectionOnly(args[0]) && !isWindowNumericArg(args[0]) &&
      !isWindowWhereString(args[0]) && !hasWindowOrderModifier(args[0]) &&
      (isBuiltinMovingAvgSchema(cleanArg0) || (args.length >= 3 && !hasWindowOrderModifier(split1.column)))
    ) {
      return {
        args: [combineMovingAvgIdent(cleanArg0, split1.table.trim()), split1.column, ...args.slice(2)],
        didSplit: true,
      };
    }
    return { args, didSplit: false };
  }
  if (args.length >= 3 && isBuiltinMovingAvgSchema(cleanArg0) && typeof args[2] === "string") {
    const split2 = splitUnquotedDottedWindowTarget(args[2], true);
    if (split2 !== null && hasWindowOrderModifier(split2.column)) {
      return {
        args: [`${cleanArg0}.${split2.table}`, args[1], split2.column, ...args.slice(3)],
        didSplit: true,
      };
    }
  }
  return { args, didSplit: false };
}

function preprocessMovingAvgDottedArgs(initialArgs: unknown[]): {
  args: unknown[];
  didSplit: boolean;
} {
  if (initialArgs.length < 1 || typeof initialArgs[0] !== "string") {
    return { args: initialArgs, didSplit: false };
  }
  const split0 = splitUnquotedDottedWindowTarget(initialArgs[0], true);
  const cleanArg0 = cleanMovingAvgToken(initialArgs[0]);
  const cleanArg1 = typeof initialArgs[1] === "string" ? cleanMovingAvgToken(initialArgs[1]) : "";
  if (split0 !== null) {
    return preprocessMovingAvgDot0(initialArgs, initialArgs[0], split0, cleanArg1);
  }
  if (typeof initialArgs[1] === "string") {
    return preprocessMovingAvgDot1(initialArgs, cleanArg0);
  }
  if (initialArgs.length >= 2 && isWindowStringArray(initialArgs[1])) {
    const arr1 = extractWindowStringList(initialArgs[1]);
    const rawFirst = (arr1[0] ?? "").trim();
    const firstColOnly = rawFirst.replace(
      /\s+(?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST))\s*$/i,
      "",
    );
    const splitArr1 =
      splitUnquotedDottedWindowTarget(firstColOnly, true) ??
      splitUnquotedDottedWindowTarget(rawFirst, true);
    if (splitArr1 !== null) {
      const splitRawWithUnwrap = splitUnquotedDottedWindowTarget(rawFirst, true);
      const normalizedArr1 =
        splitRawWithUnwrap !== null ? [splitRawWithUnwrap.column, ...arr1.slice(1)] : initialArgs[1];
      return {
        args: [splitArr1.table, initialArgs[0], normalizedArr1, ...initialArgs.slice(2)],
        didSplit: true,
      };
    }
  }
  return { args: initialArgs, didSplit: false };
}

const isNonSpecMovingAvgToken = (v: unknown, clean: string): boolean =>
  clean !== "" &&
  !hasWindowOrderModifier(v) &&
  !isWindowDirectionOnly(v) &&
  !isWindowWhereString(v) &&
  !isWindowNumericArg(v);

function combineMovingAvgSchemaTable(args: unknown[], didSplit: boolean): unknown[] {
  if (didSplit || args.length < 3 || typeof args[0] !== "string" || typeof args[1] !== "string") {
    return args;
  }
  const rawArg0 = args[0].trim();
  const cleanArg0 = cleanMovingAvgToken(rawArg0);
  const rawTbl = args[1].trim();
  const cleanArg1 = cleanMovingAvgToken(rawTbl);
  const isMainOrTemp = isBuiltinMovingAvgSchema(cleanArg0);
  const isSwappedMainOrTemp = !isMainOrTemp && isBuiltinMovingAvgSchema(cleanArg1) && !cleanArg0.includes(".");
  const isSchemaId = cleanArg0 !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0);
  const hasColInOptsAt2 = args.length === 3 && hasMovingAvgColKey(args[2]);
  const hasOrderInOptsAt3 =
    args.length === 4 && typeof args[2] === "string" && hasMovingAvgOrderKey(args[3]) && hasMovingAvgPartitionKey(args[3]);
  const hasCustomSchemaWithOrderAndPartition =
    isSchemaId &&
    args.length >= 5 &&
    typeof args[2] === "string" &&
    ((hasWindowOrderModifier(args[3]) && isWindowSingleColArg(args[4])) ||
      (isWindowSingleColArg(args[3]) && hasWindowOrderModifier(args[4])) ||
      (isWindowSingleColArg(args[3]) && isWindowSingleColArg(args[4])) ||
      (args.length >= 6 &&
        [args[3], args[4], args[5]].some((x) => isWindowNumericArg(x)) &&
        ([args[3], args[4], args[5]].some((x) => hasWindowOrderModifier(x)) ||
          [args[3], args[4], args[5]].filter((x) => isWindowSingleColArg(x)).length >= 2) &&
        [args[3], args[4], args[5]].some((x) => isWindowSingleColArg(x))));
  const hasColOrOptsAt2 = (args.length >= 4 && typeof args[2] === "string") || isRecord(args[2]);

  if (
    (isMainOrTemp || (isSchemaId && (hasColInOptsAt2 || hasOrderInOptsAt3)) || hasCustomSchemaWithOrderAndPartition) &&
    isNonSpecMovingAvgToken(args[1], cleanArg1) &&
    !isBuiltinMovingAvgSchema(cleanArg1) &&
    hasColOrOptsAt2
  ) {
    return [combineMovingAvgIdent(cleanArg0, rawTbl), ...args.slice(2)];
  }
  if (isSwappedMainOrTemp && isNonSpecMovingAvgToken(args[0], cleanArg0) && hasColOrOptsAt2) {
    return [combineMovingAvgIdent(cleanArg1, rawArg0), ...args.slice(2)];
  }
  return args;
}

const isOrderSlotMatch = (
  args: unknown[],
  orderIdx: number,
  optsIdx: number,
  totalLenRequired: number,
): boolean => {
  const hasOrderOptOnly = hasMovingAvgOrderKey(args[optsIdx]) && !hasMovingAvgPartitionKey(args[optsIdx]);
  return (
    (typeof args[orderIdx] === "string" &&
      !isWindowNumericArg(args[orderIdx]) &&
      !isWindowWhereString(args[orderIdx]) &&
      (hasWindowOrderModifier(args[orderIdx]) ||
        (isWindowSingleColArg(args[orderIdx]) && isWindowDirectionOnly(args[orderIdx + 1])))) ||
    (args.length === totalLenRequired && hasOrderOptOnly)
  );
};

function resolveMovingAvgDynamicPrefix(args: unknown[]): string[] {
  if (args.length >= 3 && isWindowNumericArg(args[2])) {
    const isSwappedAfterWindowSize =
      args.length >= 5 &&
      typeof args[3] === "string" &&
      !isWindowNumericArg(args[3]) && !isWindowWhereString(args[3]) && !hasWindowOrderModifier(args[3]) &&
      isOrderSlotMatch(args, 4, 4, 5);
    return isSwappedAfterWindowSize
      ? ["table", "column", "windowSize", "partitionBy", "orderBy"]
      : ["table", "column", "windowSize", "orderBy"];
  }
  const hasNonOrderPartitionAt2 =
    typeof args[2] === "string" &&
    !isWindowNumericArg(args[2]) && !isWindowWhereString(args[2]) && !hasWindowOrderModifier(args[2]);
  if (args.length >= 5 && hasNonOrderPartitionAt2 && isWindowNumericArg(args[3]) && isOrderSlotMatch(args, 4, 4, 5)) {
    return ["table", "column", "partitionBy", "windowSize", "orderBy"];
  }
  if (args.length >= 4 && hasNonOrderPartitionAt2 && isOrderSlotMatch(args, 3, 3, 4)) {
    return ["table", "column", "partitionBy", "orderBy"];
  }
  return ["table", "column", "orderBy"];
}

function assignMovingAvgTailArg(
  dynamicMapping: string[],
  arg: unknown,
  hasLaterStrArr: boolean,
  orderArg: unknown,
  restKeys: readonly string[],
): void {
  if (isWindowNumericArg(arg)) {
    if (!dynamicMapping.includes("windowSize")) dynamicMapping.push("windowSize");
    else if (!dynamicMapping.includes("limit")) dynamicMapping.push("limit");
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

export function normalizeWindowMovingAvg(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "windowMovingAvg" || scopedKey === "stats.windowMovingAvg" ||
    methodName === "windowMovingAverage" || scopedKey === "stats.windowMovingAverage" ||
    methodName === "movingAvg" || scopedKey === "stats.movingAvg" ||
    methodName === "movingAverage" || scopedKey === "stats.movingAverage" ||
    methodName === "rollingAvg" || scopedKey === "stats.rollingAvg" ||
    methodName === "rollingAverage" || scopedKey === "stats.rollingAverage"
  ) {
    const dotted = preprocessMovingAvgDottedArgs(args);
    args = combineMovingAvgSchemaTable(dotted.args, dotted.didSplit);
    const dynamicMapping = resolveMovingAvgDynamicPrefix(args);
    const startIdx = dynamicMapping.length;
    const orderIdx = dynamicMapping.indexOf("orderBy");
    const orderArg = orderIdx >= 0 ? args[orderIdx] : undefined;
    const restKeys = ["windowSize", "partitionBy", "selectColumns", "limit", "offset", "conditions"];
    for (let i = startIdx; i < args.length; i++) {
      assignMovingAvgTailArg(
        dynamicMapping, args[i], args.slice(i + 1).some((later) => isWindowStringArray(later)), orderArg, restKeys,
      );
    }
    effectiveParamMapping = dynamicMapping;
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
