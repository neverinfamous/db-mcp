/**
 * db-mcp - Window Lag/Lead Positional Normalizer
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

const isLagLeadDirectionArg = (v: unknown): boolean =>
  typeof v === "string" &&
  /^(lag|lead)$/i.test(v.trim().replace(/^["'`]|["'`]$/g, "").trim());

const cleanLagLeadToken = (s: string): string =>
  s.replace(/^["'`[]|["'`\]]$/g, "").trim();

const isBuiltinLagLeadSchema = (s: string): boolean => {
  const lower = cleanLagLeadToken(s).toLowerCase();
  return lower === "main" || lower === "temp";
};

function combineLagLeadIdent(schemaClean: string, rawTbl: string): string {
  const useDirect =
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) || /^["'`[].*["'`\]]$/.test(rawTbl);
  return useDirect ? `${schemaClean}.${rawTbl}` : `"${schemaClean}"."${rawTbl.replace(/"/g, '""')}"`;
}

const hasLagLeadColKey = (v: unknown): boolean =>
  isRecord(v) &&
  ("column" in v || "valueColumn" in v || "value_column" in v || "targetColumn" in v ||
    "target_column" in v || "col" in v || "columnName" in v || "column_name" in v || "field" in v);

const hasLagLeadOrderKey = (v: unknown): boolean =>
  isRecord(v) &&
  ("orderBy" in v || "order_by" in v || "order" in v || "sort" in v || "sortBy" in v ||
    "sort_by" in v || "orderColumn" in v || "order_column" in v || "sortColumn" in v || "sort_column" in v);

const hasLagLeadPartitionKey = (v: unknown): boolean =>
  isRecord(v) &&
  ("partitionBy" in v || "partition_by" in v || "partition" in v || "partitionColumn" in v ||
    "partition_column" in v || "groupBy" in v || "group_by" in v || "groupColumn" in v || "group_column" in v);

function preprocessLagLeadDot0(
  args: unknown[],
  split0: { table: string; column: string },
  cleanArg1: string,
): { args: unknown[]; didSplit: boolean } {
  const cleanSplit0Table = cleanLagLeadToken(split0.table).toLowerCase();
  if (cleanSplit0Table === "main" || cleanSplit0Table === "temp") {
    return { args, didSplit: false };
  }
  if (isBuiltinLagLeadSchema(cleanArg1) && args.length >= 3) {
    return {
      args: [combineLagLeadIdent(cleanArg1, split0.table.trim()), split0.column, ...args.slice(2)],
      didSplit: true,
    };
  }
  const canSplit =
    args.length === 1 ||
    (args.length === 2 && !hasLagLeadColKey(args[1])) ||
    (args.length >= 3 &&
      (hasWindowOrderModifier(args[1]) ||
        isLagLeadDirectionArg(args[2]) ||
        isWindowDirectionOnly(args[2]) ||
        isWindowNumericArg(args[2]) ||
        isWindowWhereString(args[2]) ||
        isWindowStringArray(args[2]) ||
        (isRecord(args[2]) && !hasLagLeadOrderKey(args[2]))));
  if (canSplit) {
    return { args: [split0.table, split0.column, ...args.slice(1)], didSplit: true };
  }
  return { args, didSplit: false };
}

function preprocessLagLeadDot1(
  args: unknown[],
  cleanArg0: string,
): { args: unknown[]; didSplit: boolean } {
  const arg1 = args[1];
  if (typeof arg1 !== "string") return { args, didSplit: false };
  const split1 = splitUnquotedDottedWindowTarget(arg1, true);
  if (split1 !== null) {
    const cleanSplit1Table = cleanLagLeadToken(split1.table);
    if (hasWindowOrderModifier(split1.column) && (args.length === 2 || !isBuiltinLagLeadSchema(cleanArg0))) {
      return { args: [split1.table, args[0], split1.column, ...args.slice(2)], didSplit: true };
    }
    const blockedBySeparateOrder =
      args.length >= 4 &&
      typeof args[2] === "string" &&
      typeof args[3] === "string" &&
      (hasWindowOrderModifier(args[3]) ||
        isLagLeadDirectionArg(args[4]) ||
        (args.length >= 5 && isWindowNumericArg(args[4])));
    if (
      cleanArg0 !== "" &&
      /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
      cleanArg0.toLowerCase() !== cleanSplit1Table.toLowerCase() &&
      !isLagLeadDirectionArg(args[0]) && !isWindowDirectionOnly(args[0]) &&
      !isWindowNumericArg(args[0]) && !isWindowWhereString(args[0]) &&
      !hasWindowOrderModifier(args[0]) && !blockedBySeparateOrder &&
      (isBuiltinLagLeadSchema(cleanArg0) || (args.length >= 3 && !hasWindowOrderModifier(split1.column)))
    ) {
      return {
        args: [combineLagLeadIdent(cleanArg0, split1.table.trim()), split1.column, ...args.slice(2)],
        didSplit: true,
      };
    }
    return { args, didSplit: false };
  }
  if (args.length >= 3 && isBuiltinLagLeadSchema(cleanArg0) && typeof args[2] === "string") {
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

function preprocessLagLeadDottedArgs(initialArgs: unknown[]): {
  args: unknown[];
  didSplit: boolean;
} {
  if (initialArgs.length < 1 || typeof initialArgs[0] !== "string") {
    return { args: initialArgs, didSplit: false };
  }
  const split0 = splitUnquotedDottedWindowTarget(initialArgs[0], true);
  const cleanArg0 = cleanLagLeadToken(initialArgs[0]);
  const cleanArg1 = typeof initialArgs[1] === "string" ? cleanLagLeadToken(initialArgs[1]) : "";
  if (split0 !== null) {
    return preprocessLagLeadDot0(initialArgs, split0, cleanArg1);
  }
  if (typeof initialArgs[1] === "string") {
    return preprocessLagLeadDot1(initialArgs, cleanArg0);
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
        splitUnquotedDottedWindowTarget(rawFirst, false) === null && splitRawWithUnwrap !== null
          ? [splitRawWithUnwrap.column, ...arr1.slice(1)]
          : initialArgs[1];
      return {
        args: [splitArr1.table, initialArgs[0], normalizedArr1, ...initialArgs.slice(2)],
        didSplit: true,
      };
    }
  }
  return { args: initialArgs, didSplit: false };
}

const isNonSpecLagLeadToken = (v: unknown, clean: string): boolean =>
  clean !== "" &&
  !hasWindowOrderModifier(v) &&
  !isWindowDirectionOnly(v) &&
  !isWindowWhereString(v) &&
  !isWindowNumericArg(v) &&
  !isLagLeadDirectionArg(v);

function combineLagLeadSchemaTable(args: unknown[], didSplit: boolean): unknown[] {
  if (didSplit || args.length < 3 || typeof args[0] !== "string" || typeof args[1] !== "string") {
    return args;
  }
  const rawArg0 = args[0].trim();
  const cleanArg0 = cleanLagLeadToken(rawArg0);
  const rawTbl = args[1].trim();
  const cleanArg1 = cleanLagLeadToken(rawTbl);
  const isMainOrTemp = isBuiltinLagLeadSchema(cleanArg0);
  const isSwappedMainOrTemp = !isMainOrTemp && isBuiltinLagLeadSchema(cleanArg1) && !cleanArg0.includes(".");
  const isSchemaId = cleanArg0 !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0);
  const isSchemaId1 = cleanArg1 !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1);
  const hasColInOptsAt2 = args.length === 3 && hasLagLeadColKey(args[2]);
  const hasOrderInOptsAt3 =
    args.length === 4 && typeof args[2] === "string" && hasLagLeadOrderKey(args[3]) && hasLagLeadPartitionKey(args[3]);
  const hasExtraPartitionInRest =
    args.length >= 5 &&
    typeof args[2] === "string" &&
    typeof args[3] === "string" &&
    ((typeof args[4] === "string" && hasWindowOrderModifier(args[4])) ||
      (hasWindowOrderModifier(args[3]) &&
        args.slice(4).some(
          (a) =>
            typeof a === "string" &&
            !isLagLeadDirectionArg(a) && !isWindowDirectionOnly(a) &&
            !isWindowNumericArg(a) && !isWindowWhereString(a),
        ) &&
        (args.slice(4).some((a) => isWindowStringArray(a)) ||
          args.slice(4).filter((a) => isWindowNumericArg(a) || typeof a === "boolean" || a === null).length >= 2)));
  const hasColOrOptsAt2 = (args.length >= 4 && typeof args[2] === "string") || isRecord(args[2]);
  const hasExtraPartitionQual = hasColInOptsAt2 || hasOrderInOptsAt3 || hasExtraPartitionInRest;

  if (
    (isMainOrTemp || (isSchemaId && hasExtraPartitionQual)) &&
    isNonSpecLagLeadToken(args[1], cleanArg1) &&
    !isBuiltinLagLeadSchema(cleanArg1) &&
    hasColOrOptsAt2
  ) {
    return [combineLagLeadIdent(cleanArg0, rawTbl), ...args.slice(2)];
  }
  if (
    (isSwappedMainOrTemp || (!isSchemaId && isSchemaId1 && hasExtraPartitionQual)) &&
    isNonSpecLagLeadToken(args[0], cleanArg0) &&
    hasColOrOptsAt2
  ) {
    return [combineLagLeadIdent(cleanArg1, rawArg0), ...args.slice(2)];
  }
  return args;
}

function assignLagLeadNumericArg(dynamicMapping: string[]): void {
  if (dynamicMapping.includes("selectColumns") || dynamicMapping.includes("conditions")) {
    if (!dynamicMapping.includes("limit")) dynamicMapping.push("limit");
    else if (!dynamicMapping.includes("pageOffset")) dynamicMapping.push("pageOffset");
    else if (!dynamicMapping.includes("offset")) dynamicMapping.push("offset");
    else if (!dynamicMapping.includes("defaultValue")) dynamicMapping.push("defaultValue");
  } else if (!dynamicMapping.includes("offset")) {
    dynamicMapping.push("offset");
  } else if (!dynamicMapping.includes("defaultValue")) {
    dynamicMapping.push("defaultValue");
  } else if (!dynamicMapping.includes("limit")) {
    dynamicMapping.push("limit");
  } else if (!dynamicMapping.includes("pageOffset")) {
    dynamicMapping.push("pageOffset");
  }
}

function assignLagLeadStringArg(dynamicMapping: string[], restKeys: readonly string[]): void {
  if (dynamicMapping.includes("offset") && !dynamicMapping.includes("defaultValue")) {
    dynamicMapping.push("defaultValue");
  } else if (!dynamicMapping.includes("partitionBy")) {
    dynamicMapping.push("partitionBy");
  } else if (!dynamicMapping.includes("defaultValue")) {
    dynamicMapping.push("defaultValue");
  } else if (!dynamicMapping.includes("selectColumns")) {
    dynamicMapping.push("selectColumns");
  } else if (!dynamicMapping.includes("conditions")) {
    dynamicMapping.push("conditions");
  } else {
    const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
    if (fallback !== undefined) dynamicMapping.push(fallback);
  }
}

function assignLagLeadTailArg(
  dynamicMapping: string[],
  arg: unknown,
  hasLaterStrArr: boolean,
  orderArg: unknown,
  restKeys: readonly string[],
): void {
  if (isLagLeadDirectionArg(arg) && !dynamicMapping.includes("direction")) {
    dynamicMapping.push("direction");
  } else if (canAppendWindowOrderDirection(orderArg, arg) && !dynamicMapping.includes("orderDirection")) {
    dynamicMapping.push("orderDirection");
  } else if (isWindowStringArray(arg) && hasLaterStrArr && !dynamicMapping.includes("partitionBy")) {
    dynamicMapping.push("partitionBy");
  } else if (isWindowStringArray(arg) && !dynamicMapping.includes("selectColumns")) {
    dynamicMapping.push("selectColumns");
  } else if (
    (Array.isArray(arg) || (isRecord(arg) && !isBinaryOrDateValue(arg)) || isWindowWhereString(arg)) &&
    !dynamicMapping.includes("conditions")
  ) {
    dynamicMapping.push("conditions");
  } else if ((typeof arg === "boolean" || arg === null) && !dynamicMapping.includes("defaultValue")) {
    dynamicMapping.push("defaultValue");
  } else if (isWindowNumericArg(arg)) {
    assignLagLeadNumericArg(dynamicMapping);
  } else if (typeof arg === "string") {
    assignLagLeadStringArg(dynamicMapping, restKeys);
  } else if (!dynamicMapping.includes("conditions")) {
    dynamicMapping.push("conditions");
  } else {
    const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
    if (fallback !== undefined) dynamicMapping.push(fallback);
  }
}

export function normalizeWindowLagLead(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "windowLagLead" || scopedKey === "stats.windowLagLead" ||
    methodName === "lagLead" || scopedKey === "stats.lagLead" ||
    methodName === "lag" || scopedKey === "stats.lag" ||
    methodName === "lead" || scopedKey === "stats.lead" ||
    methodName === "windowLag" || scopedKey === "stats.windowLag" ||
    methodName === "windowLead" || scopedKey === "stats.windowLead"
  ) {
    const dotted = preprocessLagLeadDottedArgs(args);
    args = combineLagLeadSchemaTable(dotted.args, dotted.didSplit);
    const hasOrderByOption = hasLagLeadOrderKey(args[3]) && !hasLagLeadPartitionKey(args[3]);
    const isSwappedPartitionOrder =
      args.length >= 4 &&
      typeof args[2] === "string" &&
      !isWindowNumericArg(args[2]) && !isWindowWhereString(args[2]) &&
      !isLagLeadDirectionArg(args[2]) && !hasWindowOrderModifier(args[2]) && !isWindowDirectionOnly(args[2]) &&
      ((typeof args[3] === "string" && !isWindowNumericArg(args[3]) && !isWindowWhereString(args[3]) &&
        !isLagLeadDirectionArg(args[3]) && hasWindowOrderModifier(args[3])) ||
        (args.length === 4 && hasOrderByOption));

    const dynamicMapping: string[] = isSwappedPartitionOrder
      ? ["table", "column", "partitionBy", "orderBy"]
      : ["table", "column", "orderBy"];
    const startIdx = isSwappedPartitionOrder ? 4 : 3;
    const orderArg = args[isSwappedPartitionOrder ? 3 : 2];
    const restKeys = [
      "direction", "offset", "defaultValue", "partitionBy",
      "selectColumns", "conditions", "limit", "pageOffset",
    ];
    for (let i = startIdx; i < args.length; i++) {
      assignLagLeadTailArg(
        dynamicMapping, args[i], args.slice(i + 1).some((later) => isWindowStringArray(later)), orderArg, restKeys,
      );
    }
    effectiveParamMapping = dynamicMapping;
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
