/**
 * db-mcp - Window Ntile Positional Normalizer
 */

import { stripTrailingOrderByModifier } from "../../../../utils/sql-comments.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { isBinaryOrDateValue } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";
import {
  canAppendWindowOrderDirection,
  extractWindowStringList,
  hasWindowNtileBucketsProp,
  hasWindowOrderByProp,
  hasWindowOrderModifier,
  hasWindowPartitionByProp,
  isWindowDirectionWithNulls,
  isWindowNumericArg,
  isWindowStringArray,
  isWindowWhereString,
  splitUnquotedDottedWindowTarget,
} from "./helpers.js";

export function normalizeWindowNtilePrePass(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey?: string,
): void {
  const { args } = state;
  if (
    (methodName === "windowNtile" || scopedKey === "stats.windowNtile") &&
    args.length >= 4 &&
    typeof args[2] === "string" &&
    typeof args[3] === "string" &&
    !/\b(asc|desc)\b/i.test(args[2]) &&
    !isWindowDirectionWithNulls(args[3])
  ) {
    state.effectiveParamMapping = ["table", "buckets", "partitionBy", "orderBy"];
  }
}

const cleanNtileToken = (s: string): string =>
  s.replace(/^["'`[]|["'`\]]$/g, "").trim();

const isBuiltinNtileSchema = (s: string): boolean => {
  const lower = cleanNtileToken(s).toLowerCase();
  return lower === "main" || lower === "temp";
};

function combineNtileIdent(schemaClean: string, rawTbl: string): string {
  const useDirect =
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) || /^["'`[].*["'`\]]$/.test(rawTbl);
  return useDirect ? `${schemaClean}.${rawTbl}` : `"${schemaClean}"."${rawTbl.replace(/"/g, '""')}"`;
}

function preprocessNtileLeadingBuckets(args: unknown[]): unknown[] {
  if (args.length < 2 || !isWindowNumericArg(args[0])) return args;
  if (args.length === 2 && isRecord(args[1]) && !isBinaryOrDateValue(args[1])) {
    return [{ buckets: args[0], ...args[1] }];
  }
  if (
    args.length >= 3 &&
    typeof args[1] === "string" && !isWindowNumericArg(args[1]) &&
    typeof args[2] === "string" && !isWindowNumericArg(args[2]) &&
    !isWindowWhereString(args[2]) && !isWindowDirectionWithNulls(args[2])
  ) {
    return [args[1], args[2], args[0], ...args.slice(3)];
  }
  if (typeof args[1] === "string" || isWindowStringArray(args[1])) {
    return [args[1], args[0], ...args.slice(2)];
  }
  return args;
}

function trySplitNtileArrayTarget(
  arrVal: unknown,
): { table: string; normalizedArr: unknown } | null {
  if (!isWindowStringArray(arrVal)) return null;
  const arr = extractWindowStringList(arrVal);
  const rawFirst = (arr[0] ?? "").trim();
  const firstColOnly = stripTrailingOrderByModifier(rawFirst);
  const splitArr =
    splitUnquotedDottedWindowTarget(firstColOnly, true) ??
    splitUnquotedDottedWindowTarget(rawFirst, true);
  if (splitArr === null) return null;
  const splitRawWithUnwrap = splitUnquotedDottedWindowTarget(rawFirst, true);
  const normalizedArr =
    splitUnquotedDottedWindowTarget(rawFirst, false) === null && splitRawWithUnwrap !== null
      ? [splitRawWithUnwrap.column, ...arr.slice(1)]
      : arrVal;
  return { table: splitArr.table, normalizedArr };
}

const isNtileSchemaIdToken = (raw: string, clean: string): boolean =>
  isBuiltinNtileSchema(clean) ||
  (!raw.includes(".") &&
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(clean) &&
    !isWindowDirectionWithNulls(raw) &&
    !isWindowWhereString(raw) &&
    !isWindowNumericArg(raw));

function trySplitNtileSchemaPair(
  args: unknown[],
  didSplitInitial: boolean,
): { args: unknown[]; didSplit: boolean } {
  if (args.length < 2 || typeof args[0] !== "string" || typeof args[1] !== "string") {
    return { args, didSplit: didSplitInitial };
  }
  const clean0 = cleanNtileToken(args[0]);
  const clean1 = cleanNtileToken(args[1]);
  const hasSeparateColArgAt2 =
    args.length >= 4 &&
    typeof args[2] === "string" &&
    !isWindowNumericArg(args[2]) &&
    !isWindowDirectionWithNulls(args[2]) &&
    !isWindowWhereString(args[2]);

  if (isNtileSchemaIdToken(args[0], clean0)) {
    const split1 = splitUnquotedDottedWindowTarget(args[1], !hasSeparateColArgAt2);
    if (split1 !== null && !isBuiltinNtileSchema(split1.table)) {
      return { args: [`${clean0}.${split1.table}`, split1.column, ...args.slice(2)], didSplit: true };
    }
  } else if (isNtileSchemaIdToken(args[1], clean1)) {
    const split0 = splitUnquotedDottedWindowTarget(args[0], !hasSeparateColArgAt2);
    if (split0 !== null && !isBuiltinNtileSchema(split0.table)) {
      return { args: [`${clean1}.${split0.table}`, split0.column, ...args.slice(2)], didSplit: true };
    }
  }
  return { args, didSplit: didSplitInitial };
}

function preprocessNtileDottedArgs(initialArgs: unknown[]): {
  args: unknown[];
  didSplit: boolean;
} {
  let args = initialArgs;
  let didSplit = false;

  const splitArr0 = trySplitNtileArrayTarget(args[0]);
  if (splitArr0 !== null) {
    const cleanArg1 = typeof args[1] === "string" ? cleanNtileToken(args[1]) : "";
    args = isBuiltinNtileSchema(cleanArg1)
      ? [`${cleanArg1}.${splitArr0.table}`, splitArr0.normalizedArr, ...args.slice(2)]
      : [splitArr0.table, splitArr0.normalizedArr, ...args.slice(1)];
    didSplit = true;
  } else if (typeof args[0] === "string" && isBuiltinNtileSchema(args[0])) {
    const splitArr1 = trySplitNtileArrayTarget(args[1]);
    if (splitArr1 !== null) {
      args = [`${cleanNtileToken(args[0])}.${splitArr1.table}`, splitArr1.normalizedArr, ...args.slice(2)];
      didSplit = true;
    }
  }

  const pairRes = trySplitNtileSchemaPair(args, didSplit);
  args = pairRes.args;
  didSplit = pairRes.didSplit;

  if (args.length >= 1 && typeof args[0] === "string") {
    const split0 = splitUnquotedDottedWindowTarget(args[0], true);
    const canSplitScalar =
      split0 !== null &&
      !isBuiltinNtileSchema(split0.table) &&
      (hasWindowOrderModifier(split0.column) ||
        args.length === 1 ||
        (args.length === 2 &&
          (isWindowNumericArg(args[1]) || (isRecord(args[1]) && !hasWindowOrderByProp(args[1])))) ||
        (args.length >= 3 &&
          isWindowNumericArg(args[1]) &&
          (isWindowDirectionWithNulls(args[2]) || isWindowNumericArg(args[2]) ||
            isWindowStringArray(args[2]) || isWindowWhereString(args[2]) ||
            (isRecord(args[2]) && !hasWindowOrderByProp(args[2])))) ||
        (args.length >= 2 && isWindowDirectionWithNulls(args[1])));
    if (canSplitScalar) {
      return { args: [split0.table, split0.column, ...args.slice(1)], didSplit: true };
    }
  }
  return { args, didSplit };
}

function combineNtileSchemaTable(args: unknown[]): unknown[] {
  if (args.length < 3 || typeof args[0] !== "string" || typeof args[1] !== "string") {
    return args;
  }
  const rawArg0 = args[0].trim();
  const cleanArg0 = cleanNtileToken(rawArg0);
  const rawTbl = args[1].trim();
  const cleanArg1 = cleanNtileToken(rawTbl);
  const hasColOrOptsAt2 =
    typeof args[2] === "string" || isWindowNumericArg(args[2]) || isWindowStringArray(args[2]) || isRecord(args[2]);
  const isKnownSchema = isBuiltinNtileSchema(cleanArg0);
  const isSwappedMainOrTemp = !isKnownSchema && isBuiltinNtileSchema(cleanArg1) && !cleanArg0.includes(".");
  const isCustomSchemaWithFullNtile =
    cleanArg0 !== "" &&
    !isWindowWhereString(args[0]) && !isWindowNumericArg(args[0]) && !/\b(asc|desc|nulls)\b/i.test(args[0]) &&
    ((args.length === 3 && isRecord(args[2]) && hasWindowOrderByProp(args[2]) && hasWindowNtileBucketsProp(args[2])) ||
      (args.length >= 5 && isWindowNumericArg(args[2]) && typeof args[3] === "string" && !isWindowNumericArg(args[3]) &&
        typeof args[4] === "string" && !isWindowNumericArg(args[4]) && !isWindowWhereString(args[4])) ||
      (args.length >= 5 && ((typeof args[2] === "string" && !isWindowNumericArg(args[2])) || isWindowStringArray(args[2])) &&
        ((typeof args[3] === "string" && !isWindowNumericArg(args[3]) &&
          !isWindowDirectionWithNulls(args[2]) && !isWindowDirectionWithNulls(args[3]) && isWindowNumericArg(args[4])) ||
          (isWindowNumericArg(args[3]) && typeof args[4] === "string" && !isWindowNumericArg(args[4]) &&
            !isWindowWhereString(args[4]) && !isWindowDirectionWithNulls(args[4])))));

  if (
    (isKnownSchema || isCustomSchemaWithFullNtile) &&
    cleanArg1 !== "" && !isBuiltinNtileSchema(cleanArg1) &&
    !/\b(asc|desc|nulls)\b/i.test(args[1]) && !isWindowWhereString(args[1]) && !isWindowNumericArg(args[1]) &&
    hasColOrOptsAt2
  ) {
    return [combineNtileIdent(cleanArg0, rawTbl), ...args.slice(2)];
  }
  if (
    isSwappedMainOrTemp &&
    cleanArg0 !== "" && !/\b(asc|desc|nulls)\b/i.test(args[0]) &&
    !isWindowWhereString(args[0]) && !isWindowNumericArg(args[0]) && hasColOrOptsAt2
  ) {
    return [combineNtileIdent(cleanArg1, rawArg0), ...args.slice(2)];
  }
  return args;
}

const hasNtileOrderByOptOnly = (v: unknown): boolean =>
  isRecord(v) && hasWindowOrderByProp(v) && !hasWindowPartitionByProp(v);

function resolveNtileThreeStringOrderPrefix(
  arg1: string,
  arg2: string,
  arg3: string,
): { dynamicMapping: string[]; startIdx: number } {
  if (isWindowDirectionWithNulls(arg2) && !hasWindowOrderModifier(arg1)) {
    return { dynamicMapping: ["table", "orderBy", "direction", "partitionBy", "buckets"], startIdx: 5 };
  }
  if (isWindowDirectionWithNulls(arg3) && !hasWindowOrderModifier(arg2)) {
    return { dynamicMapping: ["table", "partitionBy", "orderBy", "direction", "buckets"], startIdx: 5 };
  }
  return { dynamicMapping: ["table", "orderBy", "partitionBy", "buckets"], startIdx: 5 };
}

function resolveNtileTrailingRecordPrefix(
  args: unknown[],
): { dynamicMapping: string[]; startIdx: number } | undefined {
  if (
    args.length === 3 &&
    ((typeof args[1] === "string" && !isWindowNumericArg(args[1])) || isWindowStringArray(args[1])) &&
    isRecord(args[2])
  ) {
    return { dynamicMapping: ["table", "orderBy"], startIdx: 2 };
  }
  if (
    args.length === 4 && typeof args[1] === "string" && !isWindowNumericArg(args[1]) &&
    typeof args[2] === "string" && !isWindowNumericArg(args[2]) && isRecord(args[3])
  ) {
    if (isWindowDirectionWithNulls(args[2]) && !hasWindowOrderModifier(args[1])) {
      return { dynamicMapping: ["table", "orderBy", "direction"], startIdx: 3 };
    }
    const isSwappedStrings =
      !hasWindowOrderModifier(args[1]) && !isWindowDirectionWithNulls(args[1]) && hasWindowOrderModifier(args[2]);
    return {
      dynamicMapping: isSwappedStrings ? ["table", "partitionBy", "orderBy"] : ["table", "orderBy", "partitionBy"],
      startIdx: 3,
    };
  }
  if (args.length === 3 && isWindowNumericArg(args[1]) && isRecord(args[2])) {
    return { dynamicMapping: ["table", "buckets"], startIdx: 2 };
  }
  if (
    args.length >= 4 && isWindowNumericArg(args[1]) &&
    typeof args[2] === "string" && !isWindowNumericArg(args[2]) &&
    !hasWindowOrderModifier(args[2]) && !isWindowDirectionWithNulls(args[2]) &&
    ((typeof args[3] === "string" && !isWindowNumericArg(args[3]) && hasWindowOrderModifier(args[3])) ||
      (args.length === 4 && hasNtileOrderByOptOnly(args[3])))
  ) {
    return { dynamicMapping: ["table", "buckets", "partitionBy", "orderBy"], startIdx: 4 };
  }
  return undefined;
}

function resolveNtileDynamicPrefix(
  args: unknown[],
  didSplitDottedOrderArg: boolean,
): { dynamicMapping: string[]; startIdx: number } {
  if (
    args.length >= 3 &&
    ((typeof args[1] === "string" && !isWindowNumericArg(args[1])) || isWindowStringArray(args[1])) &&
    isWindowNumericArg(args[2])
  ) {
    if (
      args.length >= 4 && typeof args[1] === "string" && typeof args[3] === "string" &&
      !isWindowNumericArg(args[3]) && hasWindowOrderModifier(args[3]) &&
      !hasWindowOrderModifier(args[1]) && !isWindowDirectionWithNulls(args[1])
    ) {
      return { dynamicMapping: ["table", "partitionBy", "buckets", "orderBy"], startIdx: 4 };
    }
    return { dynamicMapping: ["table", "orderBy", "buckets"], startIdx: 3 };
  }
  if (
    args.length >= 4 && typeof args[1] === "string" && !isWindowNumericArg(args[1]) &&
    isWindowDirectionWithNulls(args[2]) && !hasWindowOrderModifier(args[1]) && isWindowNumericArg(args[3])
  ) {
    return { dynamicMapping: ["table", "orderBy", "direction", "buckets"], startIdx: 4 };
  }
  if (
    args.length >= 4 && typeof args[1] === "string" && !isWindowNumericArg(args[1]) &&
    ((typeof args[2] === "string" && !isWindowNumericArg(args[2])) || isWindowStringArray(args[2])) &&
    isWindowNumericArg(args[3])
  ) {
    const isOrderFirst =
      (didSplitDottedOrderArg && !(hasWindowOrderModifier(args[2]) && !hasWindowOrderModifier(args[1]))) ||
      (hasWindowOrderModifier(args[1]) && !hasWindowOrderModifier(args[2]));
    return {
      dynamicMapping: isOrderFirst
        ? ["table", "orderBy", "partitionBy", "buckets"]
        : ["table", "partitionBy", "orderBy", "buckets"],
      startIdx: 4,
    };
  }
  if (
    args.length >= 5 && typeof args[1] === "string" && !isWindowNumericArg(args[1]) &&
    typeof args[2] === "string" && !isWindowNumericArg(args[2]) &&
    typeof args[3] === "string" && !isWindowNumericArg(args[3]) && isWindowNumericArg(args[4])
  ) {
    return resolveNtileThreeStringOrderPrefix(args[1], args[2], args[3]);
  }
  return resolveNtileTrailingRecordPrefix(args) ?? { dynamicMapping: ["table", "buckets", "orderBy"], startIdx: 3 };
}

function assignNtileTailArg(
  dynamicMapping: string[],
  arg: unknown,
  hasLaterStrArr: boolean,
  orderArg: unknown,
  restKeys: readonly string[],
): void {
  if (isWindowNumericArg(arg)) {
    if (!dynamicMapping.includes("buckets")) dynamicMapping.push("buckets");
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
  } else if (!isRecord(arg)) {
    const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
    if (fallback !== undefined) dynamicMapping.push(fallback);
  }
}

export function normalizeWindowNtile(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "windowNtile" || scopedKey === "stats.windowNtile" ||
    methodName === "ntile" || scopedKey === "stats.ntile"
  ) {
    const dotted = preprocessNtileDottedArgs(preprocessNtileLeadingBuckets(args));
    args = combineNtileSchemaTable(dotted.args);
    const { dynamicMapping, startIdx } = resolveNtileDynamicPrefix(args, dotted.didSplit);
    const orderIdx = dynamicMapping.indexOf("orderBy");
    const orderArg = orderIdx >= 0 ? args[orderIdx] : undefined;
    const restKeys = ["buckets", "partitionBy", "selectColumns", "limit", "offset", "conditions"];
    for (let i = startIdx; i < args.length; i++) {
      assignNtileTailArg(
        dynamicMapping, args[i], args.slice(i + 1).some((later) => isWindowStringArray(later)), orderArg, restKeys,
      );
    }
    effectiveParamMapping = dynamicMapping;
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
