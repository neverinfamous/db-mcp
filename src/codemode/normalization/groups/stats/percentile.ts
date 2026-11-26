/**
 * db-mcp - Stats Percentile Positional Normalizer
 */

import { isRecord } from "../../../../utils/type-guards.js";
import {
  applyConditionPolymorphism,
  isBinaryOrDateValue,
  isSetLikeValue,
} from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";
import {
  cleanStatsIdent,
  combineSchemaTableIdent,
  isMainOrTempSchema,
  splitUnquotedDotted,
} from "./helpers.js";

const isNumericPct = (v: unknown): boolean =>
  (typeof v === "number" && Number.isFinite(v)) ||
  (typeof v === "bigint" && v >= 0n && v <= 100n) ||
  (typeof v === "string" &&
    v.trim() !== "" &&
    !/^0[xbo]/i.test(v.trim()) &&
    Number.isFinite(Number(v.trim())));

const isWhereStringPct = (v: unknown): boolean =>
  typeof v === "string" &&
  !/^["'`[].*["'`\]]$/.test(v.trim()) &&
  /[=<>!;]|--|\/\*|\s+(?:is|in|like|glob|between|and|or|not)\s+|\bnull\b/i.test(v);

const isWhereCondArray = (v: unknown): boolean =>
  Array.isArray(v) && v.length > 0 && v.every((item) => isRecord(item));

const hasPctOptionKey = (v: Record<string, unknown>): boolean =>
  "percentiles" in v || "percentile" in v || "p" in v || "pct" in v ||
  "pcts" in v || "pts" in v || "q" in v || "quantile" in v || "quantiles" in v;

const hasWhereOptionKey = (v: Record<string, unknown>): boolean =>
  "conditions" in v || "condition" in v || "filter" in v || "where" in v ||
  "whereClause" in v || "schema" in v || "database" in v || "db" in v || "alias" in v;

const isPctArg = (v: unknown): boolean =>
  isNumericPct(v) ||
  (Array.isArray(v) && !isWhereCondArray(v)) ||
  ArrayBuffer.isView(v) ||
  isSetLikeValue(v) ||
  (typeof v === "string" &&
    (v.trim().startsWith("[") ||
      (v.includes(",") &&
        v.split(",").map((s) => s.trim()).filter((s) => s !== "").every((s) => isNumericPct(s)))));

const isCondArgPct = (v: unknown): boolean =>
  (isRecord(v) && !hasPctOptionKey(v) && !isPctArg(v) && !isBinaryOrDateValue(v)) ||
  isWhereCondArray(v) ||
  isWhereStringPct(v);

function preprocessPercentileArgs(initialArgs: unknown[]): unknown[] {
  let args = initialArgs;
  if (args.length >= 2 && typeof args[0] === "string") {
    const split0 = splitUnquotedDotted(args[0], true);
    if (split0 !== null && !isMainOrTempSchema(split0.table) && (isPctArg(args[1]) || isCondArgPct(args[1]))) {
      args = [split0.table, split0.column, ...args.slice(1)];
    }
  }
  if (
    args.length >= 3 &&
    typeof args[0] === "string" &&
    typeof args[1] === "string" &&
    typeof args[2] === "string" &&
    args[2].trim() !== "" &&
    !isPctArg(args[2]) &&
    !isWhereStringPct(args[2]) &&
    (args.length === 3 || isPctArg(args[3]) || isCondArgPct(args[3]) || isRecord(args[3]))
  ) {
    const rawArg0 = args[0].trim();
    const cleanArg0 = cleanStatsIdent(rawArg0);
    const rawTbl = args[1].trim();
    const cleanArg1 = cleanStatsIdent(rawTbl);
    if (cleanArg0 !== "" && !isWhereStringPct(args[0])) {
      if (cleanArg1 !== "" && !isMainOrTempSchema(cleanArg1)) {
        return [combineSchemaTableIdent(cleanArg0, rawTbl), ...args.slice(2)];
      }
      if (isMainOrTempSchema(cleanArg1)) {
        return [combineSchemaTableIdent(cleanArg1, rawArg0), ...args.slice(2)];
      }
    }
  }
  return args;
}

function assignSafeEntries(target: Record<string, unknown>, source: Record<string, unknown>): void {
  for (const [rk, rv] of Object.entries(source)) {
    if (rk !== "__proto__" && rk !== "constructor" && rk !== "prototype") {
      Object.defineProperty(target, rk, { value: rv, enumerable: true, writable: true, configurable: true });
    }
  }
}

export function normalizeStatsPercentile(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "statsPercentile" || scopedKey === "stats.statsPercentile" ||
    methodName === "percentile" || scopedKey === "stats.percentile" ||
    methodName === "percentiles" || scopedKey === "stats.percentiles"
  ) {
    args = preprocessPercentileArgs(args);

    if (args.length >= 4 && typeof args[0] === "string" && typeof args[1] === "string" &&
      isNumericPct(args[2]) && isNumericPct(args[3])) {
      const pcts: unknown[] = [];
      let idx = 2;
      while (idx < args.length && isNumericPct(args[idx])) {
        pcts.push(args[idx]);
        idx++;
      }
      const result: Record<string, unknown> = { table: args[0], column: args[1], percentiles: pcts };
      if (idx < args.length) {
        const rem = args[idx];
        if (isRecord(rem) && hasWhereOptionKey(rem)) {
          assignSafeEntries(result, rem);
        } else {
          result["conditions"] = rem;
        }
      }
      applyConditionPolymorphism(result);
      return result;
    }

    if (
      args.length >= 3 &&
      (isCondArgPct(args[2]) ||
        (args.length >= 4 && isRecord(args[2]) && !isPctArg(args[2]) &&
          !isBinaryOrDateValue(args[2]) && isPctArg(args[3])))
    ) {
      if (args.length >= 5 && isNumericPct(args[3]) && isNumericPct(args[4])) {
        const pcts = args.slice(3).filter((a) => isNumericPct(a));
        const result: Record<string, unknown> = {
          table: args[0],
          column: args[1],
          conditions: args[2],
          percentiles: pcts,
        };
        applyConditionPolymorphism(result);
        return result;
      }
      effectiveParamMapping = ["table", "column", "conditions", "percentiles"];
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
