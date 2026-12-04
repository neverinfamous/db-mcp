/**
 * db-mcp - Window RunningTotal Positional Normalizer
 */

import { stripTrailingOrderByModifier } from "../../../../utils/sql-comments.js";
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

const cleanRunningTotalToken = (s: string): string =>
  s.replace(/^["'`[]|["'`\]]$/g, "").trim();

const isBuiltinRunningTotalSchema = (s: string): boolean => {
  const lower = cleanRunningTotalToken(s).toLowerCase();
  return lower === "main" || lower === "temp";
};

function combineRunningTotalIdent(schemaClean: string, rawTbl: string): string {
  const useDirect =
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) || /^["'`[].*["'`\]]$/.test(rawTbl);
  return useDirect ? `${schemaClean}.${rawTbl}` : `"${schemaClean}"."${rawTbl.replace(/"/g, '""')}"`;
}

const hasRunningTotalColKey = (v: unknown): boolean =>
  isRecord(v) &&
  ("column" in v || "valueColumn" in v || "value_column" in v || "targetColumn" in v ||
    "target_column" in v || "col" in v || "columnName" in v || "column_name" in v ||
    "field" in v || "sumColumn" in v || "totalColumn" in v || "avgColumn" in v || "averageColumn" in v);

const hasRunningTotalOrderKey = (v: unknown): boolean =>
  isRecord(v) &&
  ("orderBy" in v || "order_by" in v || "order" in v || "sort" in v || "sortBy" in v ||
    "sort_by" in v || "orderColumn" in v || "order_column" in v || "sortColumn" in v || "sort_column" in v);

const hasRunningTotalPartitionKey = (v: unknown): boolean =>
  isRecord(v) &&
  ("partitionBy" in v || "partition_by" in v || "partition" in v || "partitionColumn" in v ||
    "partition_column" in v || "groupBy" in v || "group_by" in v || "groupColumn" in v || "group_column" in v);

function canSplitRunningTotalTail(arg: unknown): boolean {
  return (
    isWindowDirectionOnly(arg) ||
    isWindowNumericArg(arg) ||
    isWindowWhereString(arg) ||
    isWindowStringArray(arg) ||
    (isRecord(arg) && !hasRunningTotalOrderKey(arg))
  );
}

function preprocessRunningTotalDot0(
  args: unknown[],
  rawArg0: string,
  split0: { table: string; column: string },
  cleanArg1: string,
): { args: unknown[]; didSplit: boolean } {
  const cleanSplit0Table = cleanRunningTotalToken(split0.table).toLowerCase();
  const isThreePart =
    splitUnquotedDottedWindowTarget(rawArg0, false) !== null &&
    splitUnquotedDottedWindowTarget(split0.table, false) !== null;
  if (cleanSplit0Table !== "main" && cleanSplit0Table !== "temp" && isBuiltinRunningTotalSchema(cleanArg1) && args.length >= 3) {
    return {
      args: [combineRunningTotalIdent(cleanArg1, split0.table.trim()), split0.column, ...args.slice(2)],
      didSplit: true,
    };
  }
  const canSplitUnqualified =
    isThreePart ||
    (cleanSplit0Table !== "main" && cleanSplit0Table !== "temp" &&
      (args.length === 1 ||
        (args.length === 2 && !hasRunningTotalColKey(args[1])) ||
        (args.length >= 3 && (hasWindowOrderModifier(args[1]) || canSplitRunningTotalTail(args[2])))));
  if (canSplitUnqualified) {
    return { args: [split0.table, split0.column, ...args.slice(1)], didSplit: true };
  }
  return { args, didSplit: false };
}

function preprocessRunningTotalDot1(
  args: unknown[],
  cleanArg0: string,
): { args: unknown[]; didSplit: boolean } {
  const arg1 = args[1];
  if (typeof arg1 !== "string") return { args, didSplit: false };
  const split1 = splitUnquotedDottedWindowTarget(arg1, true);
  if (split1 !== null) {
    const cleanSplit1Table = cleanRunningTotalToken(split1.table);
    const isArg1TableOrderBy =
      !isBuiltinRunningTotalSchema(cleanArg0) &&
      (hasWindowOrderModifier(split1.column) || args.length === 2 || (args.length >= 3 && canSplitRunningTotalTail(args[2])));
    if (isArg1TableOrderBy) {
      return { args: [split1.table, args[0], split1.column, ...args.slice(2)], didSplit: true };
    }
    if (
      cleanArg0 !== "" &&
      /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
      cleanArg0.toLowerCase() !== cleanSplit1Table.toLowerCase() &&
      !isWindowDirectionOnly(args[0]) && !isWindowNumericArg(args[0]) &&
      !isWindowWhereString(args[0]) && !hasWindowOrderModifier(args[0]) &&
      (isBuiltinRunningTotalSchema(cleanArg0) || (args.length >= 3 && !hasWindowOrderModifier(split1.column)))
    ) {
      return {
        args: [combineRunningTotalIdent(cleanArg0, split1.table.trim()), split1.column, ...args.slice(2)],
        didSplit: true,
      };
    }
    return { args, didSplit: false };
  }
  if (args.length >= 3 && isBuiltinRunningTotalSchema(cleanArg0) && typeof args[2] === "string") {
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

function preprocessRunningTotalDottedArgs(initialArgs: unknown[]): {
  args: unknown[];
  didSplit: boolean;
} {
  if (initialArgs.length < 1 || typeof initialArgs[0] !== "string") {
    return { args: initialArgs, didSplit: false };
  }
  const split0 = splitUnquotedDottedWindowTarget(initialArgs[0], true);
  const cleanArg0 = cleanRunningTotalToken(initialArgs[0]);
  const cleanArg1 = typeof initialArgs[1] === "string" ? cleanRunningTotalToken(initialArgs[1]) : "";
  if (split0 !== null) {
    return preprocessRunningTotalDot0(initialArgs, initialArgs[0], split0, cleanArg1);
  }
  if (typeof initialArgs[1] === "string") {
    return preprocessRunningTotalDot1(initialArgs, cleanArg0);
  }
  if (initialArgs.length >= 2 && isWindowStringArray(initialArgs[1])) {
    const arr1 = extractWindowStringList(initialArgs[1]);
    const rawFirst = (arr1[0] ?? "").trim();
    const firstColOnly = stripTrailingOrderByModifier(rawFirst);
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

const isNonSpecRunningTotalToken = (v: unknown, clean: string): boolean =>
  clean !== "" &&
  !hasWindowOrderModifier(v) &&
  !isWindowDirectionOnly(v) &&
  !isWindowWhereString(v) &&
  !isWindowNumericArg(v);

function combineRunningTotalSchemaTable(args: unknown[], didSplit: boolean): unknown[] {
  if (didSplit || args.length < 3 || typeof args[0] !== "string" || typeof args[1] !== "string") {
    return args;
  }
  const rawArg0 = args[0].trim();
  const cleanArg0 = cleanRunningTotalToken(rawArg0);
  const rawTbl = args[1].trim();
  const cleanArg1 = cleanRunningTotalToken(rawTbl);
  const isMainOrTemp = isBuiltinRunningTotalSchema(cleanArg0);
  const isSwappedMainOrTemp = !isMainOrTemp && isBuiltinRunningTotalSchema(cleanArg1) && !cleanArg0.includes(".");
  const isSchemaId = cleanArg0 !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0);
  const hasColInOptsAt2 = args.length === 3 && hasRunningTotalColKey(args[2]);
  const hasOrderInOptsAt3 =
    args.length === 4 && typeof args[2] === "string" && hasRunningTotalOrderKey(args[3]) && hasRunningTotalPartitionKey(args[3]);
  const isCustomSchemaWithOrderAndPartition =
    isSchemaId &&
    args.length >= 5 &&
    typeof args[2] === "string" &&
    ((hasWindowOrderModifier(args[3]) && isWindowSingleColArg(args[4])) ||
      (isWindowSingleColArg(args[3]) && hasWindowOrderModifier(args[4])) ||
      (isWindowSingleColArg(args[3]) && isWindowSingleColArg(args[4])));
  const hasColOrOptsAt2 = (args.length >= 4 && typeof args[2] === "string") || isRecord(args[2]);

  if (
    (isMainOrTemp || (isSchemaId && (hasColInOptsAt2 || hasOrderInOptsAt3)) || isCustomSchemaWithOrderAndPartition) &&
    isNonSpecRunningTotalToken(args[1], cleanArg1) &&
    !isBuiltinRunningTotalSchema(cleanArg1) &&
    hasColOrOptsAt2
  ) {
    return [combineRunningTotalIdent(cleanArg0, rawTbl), ...args.slice(2)];
  }
  if (isSwappedMainOrTemp && isNonSpecRunningTotalToken(args[0], cleanArg0) && hasColOrOptsAt2) {
    return [combineRunningTotalIdent(cleanArg1, rawArg0), ...args.slice(2)];
  }
  return args;
}

function assignRunningTotalTailArg(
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

export function normalizeWindowRunningTotal(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "windowRunningTotal" || scopedKey === "stats.windowRunningTotal" ||
    methodName === "runningTotal" || scopedKey === "stats.runningTotal" ||
    methodName === "cumulativeSum" || scopedKey === "stats.cumulativeSum" ||
    methodName === "cumsum" || scopedKey === "stats.cumsum" ||
    methodName === "runningSum" || scopedKey === "stats.runningSum"
  ) {
    const dotted = preprocessRunningTotalDottedArgs(args);
    args = combineRunningTotalSchemaTable(dotted.args, dotted.didSplit);
    const hasOrderByOption = hasRunningTotalOrderKey(args[3]) && !hasRunningTotalPartitionKey(args[3]);
    const isSwappedPartitionOrder =
      args.length >= 4 &&
      typeof args[2] === "string" &&
      !isWindowNumericArg(args[2]) && !isWindowWhereString(args[2]) && !hasWindowOrderModifier(args[2]) &&
      ((typeof args[3] === "string" &&
        !isWindowNumericArg(args[3]) && !isWindowWhereString(args[3]) &&
        (hasWindowOrderModifier(args[3]) || (isWindowSingleColArg(args[3]) && isWindowDirectionOnly(args[4])))) ||
        (args.length === 4 && hasOrderByOption));

    const dynamicMapping: string[] = isSwappedPartitionOrder
      ? ["table", "column", "partitionBy", "orderBy"]
      : ["table", "column", "orderBy"];
    const startIdx = isSwappedPartitionOrder ? 4 : 3;
    const orderArg = args[isSwappedPartitionOrder ? 3 : 2];
    const restKeys = ["partitionBy", "selectColumns", "limit", "offset", "conditions"];
    for (let i = startIdx; i < args.length; i++) {
      assignRunningTotalTailArg(
        dynamicMapping, args[i], args.slice(i + 1).some((later) => isWindowStringArray(later)), orderArg, restKeys,
      );
    }
    effectiveParamMapping = dynamicMapping;
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
