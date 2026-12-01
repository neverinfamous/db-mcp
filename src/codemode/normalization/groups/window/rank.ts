/**
 * db-mcp - Window Rank Positional Normalizer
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
  isWindowStringArray,
  isWindowWhereString,
  splitUnquotedDottedWindowTarget,
} from "./helpers.js";

const KNOWN_RANK_TYPES = new Set([
  "rank", "dense_rank", "dense-rank", "denserank", "dense",
  "percent_rank", "percent-rank", "percentrank", "percent",
  "pct_rank", "pct-rank", "pctrank", "pct",
  "cume_dist", "cume-dist", "cumedist", "cumulative_distribution",
  "cumulative-distribution", "cumulativedistribution", "cumulative_dist",
  "cumulative-dist", "cumulativedist", "cumulative", "cume",
]);

const SPECIFIC_RANK_ALIASES = new Set([
  "denseRank", "windowDenseRank", "percentRank", "windowPercentRank", "cumeDist", "windowCumeDist",
]);

const RANK_EARLY_ALIASES = new Set([
  "windowRowNumber", "rowNumber", "windowDenseRank", "denseRank",
  "windowPercentRank", "percentRank", "windowCumeDist", "cumeDist",
]);

const isRankTypeArg = (v: unknown): boolean =>
  typeof v === "string" &&
  KNOWN_RANK_TYPES.has(v.trim().replace(/^["'`]|["'`]$/g, "").trim().toLowerCase());

const stripRankCleanToken = (s: string): string =>
  s.replace(/^["'`[]|["'`\]]$/g, "").trim();

const isBuiltinRankSchema = (s: string): boolean => {
  const lower = stripRankCleanToken(s).toLowerCase();
  return lower === "main" || lower === "temp";
};

function combineRankWindowIdent(schemaClean: string, rawTbl: string): string {
  const useDirect =
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) || /^["'`[].*["'`\]]$/.test(rawTbl);
  return useDirect ? `${schemaClean}.${rawTbl}` : `"${schemaClean}"."${rawTbl.replace(/"/g, '""')}"`;
}

function normalizeDottedListFirstCol(listArg: unknown): {
  splitCol: { table: string; column: string };
  normalizedList: unknown;
} | null {
  const arr = extractWindowStringList(listArg);
  const rawFirst = (arr[0] ?? "").trim();
  const firstColOnly = stripTrailingOrderByModifier(rawFirst);
  const splitCol =
    splitUnquotedDottedWindowTarget(firstColOnly, true) ??
    splitUnquotedDottedWindowTarget(rawFirst, true);
  if (splitCol === null) return null;
  const splitRawWithUnwrap = splitUnquotedDottedWindowTarget(rawFirst, true);
  const normalizedList =
    splitUnquotedDottedWindowTarget(rawFirst, false) === null && splitRawWithUnwrap !== null
      ? [splitRawWithUnwrap.column, ...arr.slice(1)]
      : listArg;
  return { splitCol, normalizedList };
}

function canSplitDottedRankScalar(nextArg: unknown, colPart: string, isEndOfArgs: boolean): boolean {
  return (
    isEndOfArgs ||
    isRankTypeArg(nextArg) ||
    isWindowDirectionOnly(nextArg) ||
    isWindowNumericArg(nextArg) ||
    isWindowStringArray(nextArg) ||
    isWindowWhereString(nextArg) ||
    isRecord(nextArg) ||
    hasWindowOrderModifier(colPart)
  );
}

function preprocessRankDottedArgs(initialArgs: unknown[]): {
  args: unknown[];
  didSplit: boolean;
} {
  if (isWindowStringArray(initialArgs[0])) {
    const res = normalizeDottedListFirstCol(initialArgs[0]);
    if (res === null) return { args: initialArgs, didSplit: false };
    const cleanArg1 = typeof initialArgs[1] === "string" ? stripRankCleanToken(initialArgs[1]) : "";
    const nextArgs = isBuiltinRankSchema(cleanArg1)
      ? [`${cleanArg1}.${res.splitCol.table}`, res.normalizedList, ...initialArgs.slice(2)]
      : [res.splitCol.table, res.normalizedList, ...initialArgs.slice(1)];
    return { args: nextArgs, didSplit: true };
  }
  if (typeof initialArgs[0] === "string" && isBuiltinRankSchema(initialArgs[0]) && isWindowStringArray(initialArgs[1])) {
    const res = normalizeDottedListFirstCol(initialArgs[1]);
    if (res === null) return { args: initialArgs, didSplit: false };
    const cleanSchema = stripRankCleanToken(initialArgs[0]);
    return {
      args: [`${cleanSchema}.${res.splitCol.table}`, res.normalizedList, ...initialArgs.slice(2)],
      didSplit: true,
    };
  }
  if (initialArgs.length < 1 || typeof initialArgs[0] !== "string") {
    return { args: initialArgs, didSplit: false };
  }
  const split0 = splitUnquotedDottedWindowTarget(initialArgs[0], true);
  const cleanArg0 = stripRankCleanToken(initialArgs[0]);
  const cleanArg1 = typeof initialArgs[1] === "string" ? stripRankCleanToken(initialArgs[1]) : "";
  if (split0 !== null && !isBuiltinRankSchema(split0.table)) {
    if (isBuiltinRankSchema(cleanArg1)) {
      return { args: [`${cleanArg1}.${split0.table}`, split0.column, ...initialArgs.slice(2)], didSplit: true };
    }
    if (canSplitDottedRankScalar(initialArgs[1], split0.column, initialArgs.length === 1)) {
      return { args: [split0.table, split0.column, ...initialArgs.slice(1)], didSplit: true };
    }
    return { args: initialArgs, didSplit: false };
  }
  if (split0 === null && typeof initialArgs[1] === "string") {
    const split1 = splitUnquotedDottedWindowTarget(initialArgs[1], true);
    const hasSeparateOrderAfterArg1 =
      initialArgs.length >= 3 &&
      (hasWindowOrderModifier(initialArgs[2]) ||
        (initialArgs.length >= 4 &&
          typeof initialArgs[2] === "string" &&
          typeof initialArgs[3] === "string" &&
          !isRankTypeArg(initialArgs[2]) && !isWindowDirectionOnly(initialArgs[2]) &&
          !isWindowNumericArg(initialArgs[2]) && !isWindowWhereString(initialArgs[2]) &&
          !isRankTypeArg(initialArgs[3]) && !isWindowDirectionOnly(initialArgs[3]) &&
          !isWindowNumericArg(initialArgs[3]) && !isWindowWhereString(initialArgs[3]) &&
          !initialArgs[3].includes(",") && !initialArgs[3].trim().startsWith("[")));
    if (
      split1 !== null &&
      !hasSeparateOrderAfterArg1 &&
      cleanArg0 !== "" &&
      /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
      cleanArg0.toLowerCase() !== stripRankCleanToken(split1.table).toLowerCase() &&
      !isRankTypeArg(initialArgs[0]) && !isWindowDirectionOnly(initialArgs[0]) &&
      !isWindowNumericArg(initialArgs[0]) && !isWindowWhereString(initialArgs[0]) &&
      (isBuiltinRankSchema(cleanArg0) || canSplitDottedRankScalar(initialArgs[2], split1.column, initialArgs.length === 2))
    ) {
      return {
        args: [combineRankWindowIdent(cleanArg0, split1.table.trim()), split1.column, ...initialArgs.slice(2)],
        didSplit: true,
      };
    }
  }
  return { args: initialArgs, didSplit: false };
}

const hasRankOrderOptKey = (v: unknown): boolean =>
  isRecord(v) &&
  ("orderBy" in v || "order_by" in v || "order" in v || "sort" in v ||
    "sortBy" in v || "sort_by" in v || "orderColumn" in v || "order_column" in v ||
    "sortColumn" in v || "sort_column" in v || "rankColumn" in v || "rank_column" in v ||
    "valueColumn" in v || "value_column" in v || "targetColumn" in v || "target_column" in v);

const isNonSpecRankToken = (v: unknown, clean: string): boolean =>
  clean !== "" &&
  !hasWindowOrderModifier(v) &&
  !isWindowDirectionOnly(v) &&
  !isWindowWhereString(v) &&
  !isWindowNumericArg(v) &&
  !isRankTypeArg(v);

function combineRankSchemaTable(args: unknown[], didSplit: boolean): unknown[] {
  if (didSplit || args.length < 3 || typeof args[0] !== "string" || typeof args[1] !== "string") {
    return args;
  }
  const rawArg0 = args[0].trim();
  const cleanArg0 = stripRankCleanToken(rawArg0);
  const rawTbl = args[1].trim();
  const cleanArg1 = stripRankCleanToken(rawTbl);
  const isMainOrTemp = isBuiltinRankSchema(cleanArg0);
  const isSwappedMainOrTemp = !isMainOrTemp && isBuiltinRankSchema(cleanArg1) && !cleanArg0.includes(".");
  const isSchemaId = cleanArg0 !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0);
  const isSchemaId1 = cleanArg1 !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1);
  const hasOrderAt2 = typeof args[2] === "string" || isWindowStringArray(args[2]) || hasRankOrderOptKey(args[2]);
  const hasOrderAndPartitionAt2And3 =
    args.length >= 4 &&
    typeof args[2] === "string" &&
    typeof args[3] === "string" &&
    !isRankTypeArg(args[2]) && !isWindowDirectionOnly(args[2]) &&
    !isWindowNumericArg(args[2]) && !isWindowWhereString(args[2]) &&
    !isRankTypeArg(args[3]) && !isWindowDirectionOnly(args[3]) &&
    !isWindowNumericArg(args[3]) && !isWindowWhereString(args[3]) &&
    !args[3].includes(",") && !args[3].trim().startsWith("[");

  if (
    (isMainOrTemp || (isSchemaId && hasOrderAndPartitionAt2And3)) &&
    isNonSpecRankToken(args[1], cleanArg1) &&
    !isBuiltinRankSchema(cleanArg1) &&
    hasOrderAt2
  ) {
    return [combineRankWindowIdent(cleanArg0, rawTbl), ...args.slice(2)];
  }
  if (
    (isSwappedMainOrTemp || (!isSchemaId && isSchemaId1 && hasOrderAndPartitionAt2And3)) &&
    isNonSpecRankToken(args[0], cleanArg0) &&
    hasOrderAt2
  ) {
    return [combineRankWindowIdent(cleanArg1, rawArg0), ...args.slice(2)];
  }
  return args;
}

function assignRankTailArg(
  dynamicMapping: string[],
  arg: unknown,
  hasLaterStrArr: boolean,
  orderArg: unknown,
  isSpecificRankAlias: boolean,
  restKeys: readonly string[],
): void {
  if (isWindowNumericArg(arg)) {
    if (!dynamicMapping.includes("limit")) dynamicMapping.push("limit");
    else if (!dynamicMapping.includes("offset")) dynamicMapping.push("offset");
  } else if (isRankTypeArg(arg) && !dynamicMapping.includes("rankType")) {
    dynamicMapping.push("rankType");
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
  } else if (
    typeof arg === "string" &&
    !isSpecificRankAlias &&
    !(arg.includes(",") || arg.trim().startsWith("[")) &&
    !dynamicMapping.includes("rankType")
  ) {
    dynamicMapping.push("rankType");
  } else if (typeof arg === "string" && !dynamicMapping.includes("selectColumns")) {
    dynamicMapping.push("selectColumns");
  } else if (!dynamicMapping.includes("conditions")) {
    dynamicMapping.push("conditions");
  } else {
    const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
    if (fallback !== undefined) dynamicMapping.push(fallback);
  }
}

export function normalizeWindowRank(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (RANK_EARLY_ALIASES.has(methodName)) {
    if (args.length >= 3 && typeof args[2] === "number") {
      effectiveParamMapping = ["table", "orderBy", "limit", "offset"];
    } else if (
      args.length >= 3 && typeof args[2] === "string" && /\b(asc|desc)\b/i.test(args[2]) &&
      typeof args[1] === "string" && !/\b(asc|desc)\b/i.test(args[1])
    ) {
      effectiveParamMapping = ["table", "partitionBy", "orderBy", "limit", "offset"];
    } else {
      effectiveParamMapping = ["table", "orderBy", "partitionBy", "limit", "offset"];
    }
  }

  if (
    methodName === "windowRank" || scopedKey === "stats.windowRank" ||
    methodName === "rank" || scopedKey === "stats.rank" ||
    methodName === "denseRank" || scopedKey === "stats.denseRank" ||
    methodName === "windowDenseRank" || scopedKey === "stats.windowDenseRank" ||
    methodName === "percentRank" || scopedKey === "stats.percentRank" ||
    methodName === "windowPercentRank" || scopedKey === "stats.windowPercentRank" ||
    methodName === "cumeDist" || scopedKey === "stats.cumeDist" ||
    methodName === "windowCumeDist" || scopedKey === "stats.windowCumeDist"
  ) {
    const isSpecificRankAlias = SPECIFIC_RANK_ALIASES.has(methodName);
    const dotted = preprocessRankDottedArgs(args);
    args = combineRankSchemaTable(dotted.args, dotted.didSplit);
    const hasOrderByOption =
      hasRankOrderOptKey(args[2]) &&
      isRecord(args[2]) &&
      !("partitionBy" in args[2] || "partition_by" in args[2] || "partition" in args[2] ||
        "partitionColumn" in args[2] || "partition_column" in args[2] ||
        "groupBy" in args[2] || "group_by" in args[2] || "groupColumn" in args[2] || "group_column" in args[2]);
    const isSwappedPartitionOrder =
      args.length >= 3 &&
      typeof args[1] === "string" &&
      !isWindowNumericArg(args[1]) && !isWindowWhereString(args[1]) &&
      !hasWindowOrderModifier(args[1]) && !isWindowDirectionOnly(args[1]) &&
      ((typeof args[2] === "string" && !isWindowNumericArg(args[2]) && !isWindowWhereString(args[2]) &&
        hasWindowOrderModifier(args[2])) ||
        (args.length === 3 && hasOrderByOption));

    const dynamicMapping: string[] = isSwappedPartitionOrder ? ["table", "partitionBy", "orderBy"] : ["table", "orderBy"];
    const startIdx = isSwappedPartitionOrder ? 3 : 2;
    const orderArg = args[isSwappedPartitionOrder ? 2 : 1];
    const restKeys = ["partitionBy", "rankType", "selectColumns", "limit", "offset", "conditions"];
    for (let i = startIdx; i < args.length; i++) {
      assignRankTailArg(
        dynamicMapping, args[i], args.slice(i + 1).some((later) => isWindowStringArray(later)),
        orderArg, isSpecificRankAlias, restKeys,
      );
    }
    effectiveParamMapping = dynamicMapping;
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
