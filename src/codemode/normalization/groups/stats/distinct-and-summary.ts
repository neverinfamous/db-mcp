/**
 * db-mcp - Stats Distinct and Summary Positional Normalizer
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isSetOrMap } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";
import {
  cleanStatsIdent,
  combineSchemaTableIdent,
  hasSingleColumnOptionKey,
  isMainOrTempSchema,
  isNumericStatsScalar,
  isStringSetValue,
  markSpeculativeSchema,
  splitUnquotedDotted,
  stripMatchingOuterPair,
} from "./helpers.js";

const isWhereDistinctOrSummary = (v: unknown): boolean => {
  if (typeof v !== "string") return false;
  const trimmed = v.trim();
  if (
    (trimmed.startsWith("[") && trimmed.endsWith("]") && trimmed.includes("{")) ||
    (trimmed.startsWith("{") && trimmed.endsWith("}"))
  ) {
    return true;
  }
  return (
    !/^["'`[].*["'`\]]$/.test(trimmed) &&
    /[=<>!;]|--|\/\*|\b(?:is|in|like|glob|between|and|or|not|null)\b/i.test(trimmed)
  );
};

const splitDottedStrictOuter = (raw: string): { table: string; column: string } | null =>
  splitUnquotedDotted(raw, false) ?? splitUnquotedDotted(stripMatchingOuterPair(raw, true), false);

function preprocessDistinctArgs(
  initialArgs: unknown[],
  result: Record<string, unknown>,
): unknown[] {
  let args = initialArgs;
  if (args.length >= 2 && typeof args[0] === "string") {
    const split0 = splitDottedStrictOuter(args[0]);
    if (
      split0 !== null &&
      !isMainOrTempSchema(split0.table) &&
      (isNumericStatsScalar(args[1]) || Array.isArray(args[1]) || isRecord(args[1]) ||
        isSetOrMap(args[1]) || isWhereDistinctOrSummary(args[1]))
    ) {
      args = [split0.table, split0.column, ...args.slice(1)];
    }
  }
  if (args.length < 3 || typeof args[0] !== "string" || typeof args[1] !== "string") {
    return args;
  }
  const rawArg0 = args[0].trim();
  const cleanArg0 = cleanStatsIdent(rawArg0);
  const rawTbl = args[1].trim();
  const cleanArg1 = cleanStatsIdent(rawTbl);
  const thirdIsCol =
    typeof args[2] === "string" &&
    args[2].trim() !== "" &&
    !isWhereDistinctOrSummary(args[2]) &&
    !/^(?:nan|[+-]?infinity)$/i.test(args[2].trim()) &&
    !/^0[xbo]/i.test(args[2].trim()) &&
    isNaN(Number(args[2].trim()));
  const thirdIsColRecord = hasSingleColumnOptionKey(args[2]);
  const isKnownSchema = isMainOrTempSchema(cleanArg0);
  const isSwappedMainOrTemp = !isKnownSchema && isMainOrTempSchema(cleanArg1);
  const isCustomSchemaWithCol =
    cleanArg0 !== "" && !isWhereDistinctOrSummary(args[0]) && isNaN(Number(cleanArg0));
  const split1 = splitDottedStrictOuter(rawTbl);

  if (
    (isKnownSchema || isCustomSchemaWithCol) &&
    split1 !== null &&
    (isKnownSchema || cleanArg0.toLowerCase() !== cleanStatsIdent(split1.table).toLowerCase()) &&
    !thirdIsCol && !thirdIsColRecord &&
    cleanArg0 !== "" && !cleanArg0.includes(".") &&
    !isWhereDistinctOrSummary(args[0]) && isNaN(Number(cleanArg0))
  ) {
    if (!isKnownSchema) markSpeculativeSchema(result, rawTbl);
    return [combineSchemaTableIdent(cleanArg0, split1.table), split1.column, ...args.slice(2)];
  }
  if (
    (isKnownSchema || isCustomSchemaWithCol || thirdIsColRecord) &&
    cleanArg0 !== "" && !isWhereDistinctOrSummary(args[0]) && isNaN(Number(cleanArg0)) &&
    cleanArg1 !== "" && !isMainOrTempSchema(cleanArg1) &&
    !isWhereDistinctOrSummary(args[1]) && isNaN(Number(cleanArg1)) &&
    (thirdIsCol || thirdIsColRecord)
  ) {
    if (!isKnownSchema && !thirdIsColRecord) markSpeculativeSchema(result);
    return [combineSchemaTableIdent(cleanArg0, rawTbl), ...args.slice(2)];
  }
  if (
    isSwappedMainOrTemp &&
    cleanArg0 !== "" && !isWhereDistinctOrSummary(args[0]) && isNaN(Number(cleanArg0)) &&
    (thirdIsCol || thirdIsColRecord)
  ) {
    const useDirect =
      /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
      (/^["'`[].*["'`\]]$/.test(rawArg0) && splitUnquotedDotted(rawArg0) === null);
    const combinedTbl = useDirect
      ? `${cleanArg1}.${rawArg0}`
      : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
    return [combinedTbl, ...args.slice(2)];
  }
  return args;
}

export function normalizeStatsDistinctAndSummary(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  const { result } = state;
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "statsDistinct" || scopedKey === "stats.statsDistinct" ||
    methodName === "distinct" || scopedKey === "stats.distinct" ||
    methodName === "distinctValues" || scopedKey === "stats.distinctValues" ||
    methodName === "statsFrequency" || scopedKey === "stats.statsFrequency" ||
    methodName === "frequency" || scopedKey === "stats.frequency" ||
    methodName === "freq" || scopedKey === "stats.freq"
  ) {
    if (args.length >= 2) {
      args = preprocessDistinctArgs(args, result);
    }
    if (
      args.length >= 3 &&
      (Array.isArray(args[2]) ||
        isRecord(args[2]) ||
        isSetOrMap(args[2]) ||
        isWhereDistinctOrSummary(args[2]))
    ) {
      effectiveParamMapping = ["table", "column", "conditions", "limit"];
    }
  }

  if (
    methodName === "statsSummary" ||
    scopedKey === "stats.statsSummary" ||
    methodName === "summary" ||
    scopedKey === "stats.summary" ||
    methodName === "describe" ||
    scopedKey === "stats.describe"
  ) {
    const resolved = applySummaryNormalization(args, effectiveParamMapping);
    args = resolved.args;
    effectiveParamMapping = resolved.effectiveParamMapping;
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}

const hasSummaryColsKey = (v: unknown): boolean =>
  isRecord(v) &&
  !isStringSetValue(v, false) &&
  !("operator" in v || "op" in v || "value" in v || "val" in v || "values" in v) &&
  ("columns" in v || "column" in v || "columnName" in v || "column_name" in v ||
    "col" in v || "cols" in v || "columnNames" in v || "column_names" in v ||
    "fields" in v || "field" in v || "selectColumns" in v || "select_columns" in v ||
    "selectColumn" in v || "select_column" in v || "returnColumns" in v ||
    "return_columns" in v || "select" in v);

const isSummaryStringList = (v: unknown): boolean =>
  (Array.isArray(v) && v.every((item) => typeof item === "string")) || isStringSetValue(v, false);

function combineSummarySchemaTable(
  schemaClean: string,
  rawTbl: string,
  cleanTbl: string,
): string {
  const useDirect =
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
    (/^["'`[].*["'`\]]$/.test(rawTbl) && !cleanTbl.includes("."));
  return useDirect
    ? `${schemaClean}.${rawTbl}`
    : `"${schemaClean}"."${cleanTbl.replace(/"/g, '""')}"`;
}

function preprocessSummaryArgs(initialArgs: unknown[]): unknown[] {
  if (initialArgs.length < 2 || typeof initialArgs[0] !== "string" || typeof initialArgs[1] !== "string") {
    return initialArgs;
  }
  const rawArg0 = initialArgs[0].trim();
  const cleanArg0 = cleanStatsIdent(rawArg0);
  const rawTbl = initialArgs[1].trim();
  const cleanArg1 = cleanStatsIdent(rawTbl);
  const isKnownSchema = isMainOrTempSchema(cleanArg0);
  const isSwappedMainOrTemp =
    !isKnownSchema &&
    isMainOrTempSchema(cleanArg1) &&
    (!cleanArg0.includes(".") || initialArgs.length >= 3);
  const thirdIsColsRecord = initialArgs.length >= 3 && hasSummaryColsKey(initialArgs[2]);
  const isCustomSchemaWithCols =
    initialArgs.length >= 3 &&
    cleanArg0 !== "" &&
    !isWhereDistinctOrSummary(initialArgs[0]) &&
    (isSummaryStringList(initialArgs[2]) ||
      thirdIsColsRecord ||
      (initialArgs.length >= 4 && isSummaryStringList(initialArgs[3])));

  if (
    (isKnownSchema || isCustomSchemaWithCols) &&
    cleanArg1 !== "" &&
    !isMainOrTempSchema(cleanArg1) &&
    !isWhereDistinctOrSummary(initialArgs[1]) &&
    (!rawTbl.includes(".") || /^["'`[].*["'`\]]$/.test(rawTbl) || initialArgs.length >= 3)
  ) {
    return [combineSummarySchemaTable(cleanArg0, rawTbl, cleanArg1), ...initialArgs.slice(2)];
  }
  if (isSwappedMainOrTemp && cleanArg0 !== "" && !isWhereDistinctOrSummary(initialArgs[0])) {
    return [combineSummarySchemaTable(cleanArg1, rawArg0, cleanArg0), ...initialArgs.slice(2)];
  }
  return initialArgs;
}

function applySummaryNormalization(
  initialArgs: unknown[],
  initialMapping: string[],
): { args: unknown[]; effectiveParamMapping: string[] } {
  const args = preprocessSummaryArgs(initialArgs).slice();
  if (args.length >= 2 && isSummaryStringList(args[0])) {
    return {
      args,
      effectiveParamMapping:
        typeof args[1] === "string" && !isWhereDistinctOrSummary(args[1])
          ? ["columns", "table", "conditions"]
          : ["columns", "conditions"],
    };
  }
  if (
    args.length >= 2 &&
    ((Array.isArray(args[1]) && !isSummaryStringList(args[1])) ||
      (isRecord(args[1]) && !isStringSetValue(args[1], false)) ||
      (isSetOrMap(args[1]) && !isStringSetValue(args[1], false)) ||
      isWhereDistinctOrSummary(args[1]))
  ) {
    return { args, effectiveParamMapping: ["table", "conditions", "columns"] };
  }
  if (
    args.length >= 3 &&
    typeof args[1] === "string" &&
    !isWhereDistinctOrSummary(args[1]) &&
    typeof args[2] === "string" &&
    !isWhereDistinctOrSummary(args[2])
  ) {
    const colArgs: string[] = [];
    for (let i = 1; i < args.length; i++) {
      const arg = args[i];
      if (typeof arg === "string" && !isWhereDistinctOrSummary(arg)) {
        colArgs.push(arg);
      } else {
        break;
      }
    }
    args.splice(1, colArgs.length, colArgs);
  }
  return { args, effectiveParamMapping: initialMapping };
}
