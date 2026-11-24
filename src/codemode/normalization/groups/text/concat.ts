/**
 * db-mcp - Text Concat Parameter Mapping Resolution
 *
 * Resolves dynamic positional parameter mapping for text.concat / textConcat,
 * and exports combined resolveTextSplitAndConcatMapping.
 */

import { splitTopLevelCommaPaths } from "../../../../adapters/sqlite/schemas/json/core.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { isBinaryOrDateValue, isSetLikeValue, isSetOrMap } from "../../primitives.js";
import {
  cleanTextSchemaStr,
  extractSetOrArrayItems,
  hasTextColumnOpt,
  isTextColIdentifier,
  isTextNumericArg,
  isTextSchemaIdentifier,
} from "./helpers.js";
import { resolveTextSplitMapping } from "./split.js";

function isConcatWhereString(v: unknown): boolean {
  if (typeof v !== "string") return false;
  const trimmed = v.trim();
  if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
    return true;
  }
  return (
    !/[;]|--|\/\*/.test(v) &&
    /^\s*(?:"[^"]+"|[a-zA-Z_][a-zA-Z0-9_.]*)\s*(?:(?:[=<>!]+)\s*(?:'[^']*'|"[^"]*"|-?\d+(?:\.\d+)?\b)|\s+(?:[=<>!]+|\b(?:is|in|like|glob|between|and|or)\b)\s+(?:'[^']*'|"[^"]*"|[a-zA-Z0-9_(+-]))/i.test(
      v,
    )
  );
}

const isConcatJsonCondStr = (v: unknown): boolean =>
  typeof v === "string" &&
  ((v.trim().startsWith("{") && v.trim().endsWith("}")) ||
    (v.trim().startsWith("[") && v.trim().endsWith("]")));

function isConcatStringListOrSet(v: unknown): boolean {
  const items = extractSetOrArrayItems(v);
  return items !== undefined && items.length > 0 && items.every((x) => typeof x === "string");
}

function isCommaOrJsonColumnsArg(v: unknown): boolean {
  if (typeof v !== "string") return false;
  const trimmed = v.trim();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return Array.isArray(parsed) && parsed.length > 0 && parsed.every((x) => typeof x === "string");
    } catch {
      return false;
    }
  }
  if (trimmed.includes(",")) {
    return splitTopLevelCommaPaths(trimmed).filter((p) => p.trim() !== "").length >= 2;
  }
  return false;
}

function extractFirstConcatLeadCol(v: unknown): string | undefined {
  const items = extractSetOrArrayItems(v);
  if (items !== undefined) return typeof items[0] === "string" ? items[0].trim() : undefined;
  if (typeof v !== "string") return undefined;
  const trimmed = v.trim();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed) && typeof parsed[0] === "string") return parsed[0].trim();
    } catch {
      return undefined;
    }
  }
  if (trimmed.includes(",")) {
    return splitTopLevelCommaPaths(trimmed)
      .find((p) => p.trim() !== "")
      ?.trim();
  }
  return undefined;
}

function resolveConcatHasLeadingSchema(
  args: unknown[],
  hasSchemaTableOptionsOnly: boolean,
): boolean {
  if (hasSchemaTableOptionsOnly) return true;
  if (args.length < 3 || typeof args[0] !== "string" || typeof args[1] !== "string") return false;
  const c0 = cleanTextSchemaStr(args[0]);
  const c1 = cleanTextSchemaStr(args[1]);
  if (c0 === c1 || args[1].includes(",") || args[1].trim().startsWith("[")) return false;
  const isOneMainOrTemp =
    ((c0 === "main" || c0 === "temp") && c1 !== "main" && c1 !== "temp") ||
    ((c1 === "main" || c1 === "temp") && c0 !== "main" && c0 !== "temp");
  if (
    isOneMainOrTemp &&
    (Array.isArray(args[2]) || isSetLikeValue(args[2]) ||
      (typeof args[2] === "string" && (args[2].includes(",") || (args[2].trim().startsWith("[") && args[2].trim().endsWith("]")))) ||
      (args.length >= 4 && isTextColIdentifier(args[2], false) && isTextColIdentifier(args[3], false)))
  ) {
    return true;
  }
  return (
    (isTextSchemaIdentifier(args[0]) || isTextSchemaIdentifier(args[1])) &&
    (isConcatStringListOrSet(args[2]) ||
      (c1 !== "main" && c1 !== "temp" && typeof args[2] === "string" &&
        (args[2].includes(",") ||
          (args[2].trim().startsWith("[") && args[2].trim().endsWith("]") && !args[2].includes("{")))))
  );
}

function collapseConcatColArgs(
  args: unknown[],
  colStartIdx: number,
  skipCollapse: boolean,
): unknown[] {
  if (isSetLikeValue(args[colStartIdx])) {
    return [...args.slice(0, colStartIdx), Array.from(args[colStartIdx]), ...args.slice(colStartIdx + 1)];
  }
  if (
    !skipCollapse &&
    args.length >= colStartIdx + 2 &&
    isTextColIdentifier(args[colStartIdx], false) &&
    isTextColIdentifier(args[colStartIdx + 1], false)
  ) {
    const colList: string[] = [];
    let idx = colStartIdx;
    while (idx < args.length) {
      const curArg = args[idx];
      if (!isTextColIdentifier(curArg, false) || (colList.length >= 2 && curArg !== curArg.trim())) break;
      colList.push(curArg);
      idx++;
    }
    return [...args.slice(0, colStartIdx), colList, ...args.slice(idx)];
  }
  return args;
}

function assignConcatTailArg(
  dynamicMapping: string[],
  arg: unknown,
  restKeys: readonly string[],
): void {
  if (typeof arg === "number" || typeof arg === "bigint" || isTextNumericArg(arg)) {
    if (typeof arg === "string" && !dynamicMapping.includes("separator") && !isConcatJsonCondStr(arg)) {
      dynamicMapping.push("separator");
      return;
    }
    if (!dynamicMapping.includes("limit")) dynamicMapping.push("limit");
    else if (!dynamicMapping.includes("offset")) dynamicMapping.push("offset");
    else {
      const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
      if (fallback !== undefined) dynamicMapping.push(fallback);
    }
  } else if (typeof arg === "string" && !dynamicMapping.includes("separator") && !isConcatJsonCondStr(arg)) {
    dynamicMapping.push("separator");
  } else if (
    (Array.isArray(arg) || isRecord(arg) || isSetOrMap(arg) || isConcatWhereString(arg)) &&
    !dynamicMapping.includes("conditions")
  ) {
    dynamicMapping.push("conditions");
  } else {
    const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
    if (fallback !== undefined) dynamicMapping.push(fallback);
  }
}

interface ConcatPrefixAnalysis {
  hasSwappedSchemaFirstTwo: boolean;
  hasSchemaTableOptionsOnly: boolean;
  hasLeadingSchema: boolean;
  hasLeadingColumnsOnly: boolean;
  hasColumnsThenSchemaTable: boolean;
  hasColumnsThenTable: boolean;
  hasColumnsThenSchema: boolean;
  startIdx: number;
  colStartIdx: number;
}

function checkConcatColumnsPrefix(
  args: unknown[],
  hasLeadingColumnsOnly: boolean,
): {
  hasColumnsThenSchemaTable: boolean;
  hasColumnsThenTable: boolean;
  hasColumnsThenSchema: boolean;
} {
  const firstLeadCol = hasLeadingColumnsOnly
    ? extractFirstConcatLeadCol(args[0])
    : undefined;
  const hasQualifiedLeadCol = firstLeadCol?.includes(".") === true;
  const lastArg = args.length >= 2 ? args[args.length - 1] : undefined;
  const lastArgObj =
    isRecord(lastArg) && !isBinaryOrDateValue(lastArg) ? lastArg : undefined;
  const hasTableInLastArg =
    lastArgObj !== undefined &&
    ["table", "tableName", "table_name", "tbl", "name"].some(
      (k) => typeof lastArgObj[k] === "string" && lastArgObj[k].trim() !== "",
    );
  const hasColumnsThenSchemaTable =
    hasLeadingColumnsOnly &&
    !hasQualifiedLeadCol &&
    !hasTableInLastArg &&
    args.length >= 3 &&
    typeof args[1] === "string" &&
    typeof args[2] === "string" &&
    cleanTextSchemaStr(args[1]) !== cleanTextSchemaStr(args[2]) &&
    isTextColIdentifier(args[1], false) &&
    isTextColIdentifier(args[2], false) &&
    !isConcatWhereString(args[1]) &&
    !isConcatWhereString(args[2]) &&
    (["main", "temp"].includes(cleanTextSchemaStr(args[1])) ||
      ["main", "temp"].includes(cleanTextSchemaStr(args[2])) ||
      (args.length >= 4 &&
        (isTextSchemaIdentifier(args[1]) || isTextSchemaIdentifier(args[2]))));
  const hasColumnsThenTable =
    hasLeadingColumnsOnly &&
    !hasQualifiedLeadCol &&
    !hasTableInLastArg &&
    !hasColumnsThenSchemaTable &&
    args.length >= 2 &&
    typeof args[1] === "string" &&
    !isConcatWhereString(args[1]);
  const hasColumnsThenSchema =
    hasLeadingColumnsOnly &&
    hasQualifiedLeadCol &&
    args.length >= 3 &&
    typeof args[1] === "string" &&
    isTextSchemaIdentifier(args[1]) &&
    ((typeof args[2] === "string" &&
      !isConcatWhereString(args[2]) &&
      (!isTextNumericArg(args[2]) ||
        args.length >= 4 ||
        ["main", "temp"].includes(cleanTextSchemaStr(args[1])))) ||
      (isRecord(args[2]) &&
        !isBinaryOrDateValue(args[2]) &&
        ("separator" in args[2] ||
          "sep" in args[2] ||
          "delim" in args[2] ||
          "delimiter" in args[2])));
  return {
    hasColumnsThenSchemaTable,
    hasColumnsThenTable,
    hasColumnsThenSchema,
  };
}

function analyzeConcatPrefix(args: unknown[]): ConcatPrefixAnalysis {
  const hasSwappedSchemaFirstTwo =
    args.length >= 2 &&
    typeof args[0] === "string" &&
    typeof args[1] === "string" &&
    ((!isTextSchemaIdentifier(args[0]) && isTextSchemaIdentifier(args[1])) ||
      (!["main", "temp"].includes(cleanTextSchemaStr(args[0])) &&
        ["main", "temp"].includes(cleanTextSchemaStr(args[1]))));
  const hasSchemaTableOptionsOnly =
    args.length === 3 &&
    typeof args[0] === "string" &&
    typeof args[1] === "string" &&
    cleanTextSchemaStr(args[0]) !== cleanTextSchemaStr(args[1]) &&
    hasTextColumnOpt(args[2], true, false) &&
    (isTextSchemaIdentifier(args[0]) || isTextSchemaIdentifier(args[1]));
  const hasLeadingSchema = resolveConcatHasLeadingSchema(
    args,
    hasSchemaTableOptionsOnly,
  );
  const hasLeadingColumnsOnly =
    !hasLeadingSchema &&
    args.length >= 1 &&
    (Array.isArray(args[0]) ||
      isSetLikeValue(args[0]) ||
      isCommaOrJsonColumnsArg(args[0]));
  const { hasColumnsThenSchemaTable, hasColumnsThenTable, hasColumnsThenSchema } =
    checkConcatColumnsPrefix(args, hasLeadingColumnsOnly);

  const colStartIdx = hasLeadingSchema ? 2 : hasLeadingColumnsOnly ? 0 : 1;
  let startIdx = 2;
  if (hasSchemaTableOptionsOnly) startIdx = 2;
  else if (hasLeadingSchema || hasColumnsThenSchemaTable) startIdx = 3;
  else if (hasColumnsThenSchema || hasColumnsThenTable) startIdx = 2;
  else if (hasLeadingColumnsOnly) startIdx = 1;

  return {
    hasSwappedSchemaFirstTwo,
    hasSchemaTableOptionsOnly,
    hasLeadingSchema,
    hasLeadingColumnsOnly,
    hasColumnsThenSchemaTable,
    hasColumnsThenTable,
    hasColumnsThenSchema,
    startIdx,
    colStartIdx,
  };
}

function buildConcatInitialMapping(info: ConcatPrefixAnalysis): string[] {
  const pair = info.hasSwappedSchemaFirstTwo
    ? ["table", "schema"]
    : ["schema", "table"];
  if (info.hasSchemaTableOptionsOnly) return [...pair];
  if (info.hasLeadingSchema) return [...pair, "columns"];
  if (info.hasColumnsThenSchemaTable) return ["columns", "schema", "table"];
  if (info.hasColumnsThenTable) return ["columns", "table"];
  if (info.hasColumnsThenSchema) return ["columns", "schema"];
  if (info.hasLeadingColumnsOnly) return ["columns"];
  return ["table", "columns"];
}

export function resolveTextConcatMapping(
  methodName: string,
  scopedKey: string | undefined,
  initialArgs: unknown[],
  effectiveParamMapping: string[],
): { args: unknown[]; effectiveParamMapping: string[] } {
  if (
    methodName !== "concat" &&
    scopedKey !== "text.concat" &&
    methodName !== "textConcat" &&
    scopedKey !== "text.textConcat"
  ) {
    return { args: initialArgs, effectiveParamMapping };
  }

  const info = analyzeConcatPrefix(initialArgs);
  const args = collapseConcatColArgs(
    initialArgs,
    info.colStartIdx,
    info.hasSchemaTableOptionsOnly || info.hasLeadingColumnsOnly,
  );

  if (info.hasLeadingSchema || info.hasLeadingColumnsOnly || args.length >= 3) {
    const dynamicMapping = buildConcatInitialMapping(info);
    const restKeys = ["separator", "conditions", "limit", "offset"];
    for (let i = info.startIdx; i < args.length; i++) {
      assignConcatTailArg(dynamicMapping, args[i], restKeys);
    }
    effectiveParamMapping = dynamicMapping;
  }
  return { args, effectiveParamMapping };
}

export function resolveTextSplitAndConcatMapping(
  methodName: string,
  scopedKey: string | undefined,
  args: unknown[],
  effectiveParamMapping: string[],
): { args: unknown[]; effectiveParamMapping: string[] } {
  const splitRes = resolveTextSplitMapping(methodName, scopedKey, args, effectiveParamMapping);
  return resolveTextConcatMapping(methodName, scopedKey, splitRes.args, splitRes.effectiveParamMapping);
}
