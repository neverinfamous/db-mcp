/**
 * db-mcp - Stats Percentile Positional Normalizer
 */

import { isRecord } from "../../../../utils/type-guards.js";
import {
  applyConditionPolymorphism,
  isBinaryOrDateValue,
} from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";

export function normalizeStatsPercentile(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "statsPercentile" ||
    scopedKey === "stats.statsPercentile" ||
    methodName === "percentile" ||
    scopedKey === "stats.percentile" ||
    methodName === "percentiles" ||
    scopedKey === "stats.percentiles"
  ) {
    const isNumericPct = (v: unknown): boolean =>
      (typeof v === "number" && Number.isFinite(v)) ||
      (typeof v === "bigint" && v >= 0n && v <= 100n) ||
      (typeof v === "string" &&
        v.trim() !== "" &&
        !/^0[xbo]/i.test(v.trim()) &&
        Number.isFinite(Number(v.trim())));
    const isWhereString = (v: unknown): boolean =>
      typeof v === "string" &&
      !/^["'`[].*["'`\]]$/.test(v.trim()) &&
      (/[=<>!;]|--|\/\*|\s+(?:is|in|like|glob|between|and|or|not)\s+|\bnull\b/i.test(
        v,
      ));
    const isWhereCondArray = (v: unknown): boolean =>
      Array.isArray(v) && v.length > 0 && v.every((item) => isRecord(item));
    const hasPctOptionKey = (v: Record<string, unknown>): boolean =>
      "percentiles" in v ||
      "percentile" in v ||
      "p" in v ||
      "pct" in v ||
      "pcts" in v ||
      "pts" in v ||
      "q" in v ||
      "quantile" in v ||
      "quantiles" in v;
    const hasWhereOptionKey = (v: Record<string, unknown>): boolean =>
      "conditions" in v ||
      "condition" in v ||
      "filter" in v ||
      "where" in v ||
      "whereClause" in v ||
      "schema" in v ||
      "database" in v ||
      "db" in v ||
      "alias" in v;
    const isPctArg = (v: unknown): boolean =>
      isNumericPct(v) ||
      (Array.isArray(v) && !isWhereCondArray(v)) ||
      ArrayBuffer.isView(v) ||
      v instanceof Set ||
      Object.prototype.toString.call(v) === "[object Set]" ||
      /^\[object (?:BigInt|BigUint|Int|Uint|Float)(?:8|16|32|64)(?:Clamped)?Array\]$/.test(
        Object.prototype.toString.call(v),
      ) ||
      (typeof v === "string" &&
        (v.trim().startsWith("[") ||
          (v.includes(",") &&
            v
              .split(",")
              .map((s) => s.trim())
              .filter((s) => s !== "")
              .every((s) => isNumericPct(s)))));
    const isCondArg = (v: unknown): boolean =>
      (isRecord(v) &&
        !hasPctOptionKey(v) &&
        !isPctArg(v) &&
        !isBinaryOrDateValue(v)) ||
      isWhereCondArray(v) ||
      isWhereString(v);
    const splitUnquotedDottedPct = (
      raw: string,
    ): { table: string; column: string } | null => {
      const trimmed = raw.trim();
      let quoteChar: string | null = null;
      let lastDotIdx = -1;
      for (let i = 0; i < trimmed.length; i++) {
        const ch = trimmed[i] ?? "";
        if (quoteChar !== null) {
          if (
            (quoteChar === "[" && ch === "]") ||
            (quoteChar !== "[" && ch === quoteChar)
          ) {
            if (quoteChar !== "[" && trimmed[i + 1] === quoteChar) {
              i++;
            } else {
              quoteChar = null;
            }
          }
        } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
          quoteChar = ch;
        } else if (ch === ".") {
          lastDotIdx = i;
        }
      }
      if (lastDotIdx <= 0 || lastDotIdx >= trimmed.length - 1) return null;
      const tablePart = trimmed.slice(0, lastDotIdx).trim();
      const columnPart = trimmed.slice(lastDotIdx + 1).trim();
      if (
        tablePart === "" ||
        columnPart === "" ||
        /^(?:""|''|``|\[\])$/.test(tablePart) ||
        /^(?:""|''|``|\[\])$/.test(columnPart)
      ) {
        return null;
      }
      return { table: tablePart, column: columnPart };
    };

    if (args.length >= 2 && typeof args[0] === "string") {
      const stripOuterPctQuotes = (s: string): string => {
        const t = s.trim();
        if (
          t.length >= 2 &&
          ((t.startsWith('"') && t.endsWith('"')) ||
            (t.startsWith("'") && t.endsWith("'")) ||
            (t.startsWith("`") && t.endsWith("`")) ||
            (t.startsWith("[") && t.endsWith("]")))
        ) {
          return t.slice(1, -1).trim();
        }
        return t;
      };
      const split0 =
        splitUnquotedDottedPct(args[0]) ??
        splitUnquotedDottedPct(stripOuterPctQuotes(args[0]));
      if (
        split0 !== null &&
        !["main", "temp"].includes(
          split0.table
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase(),
        ) &&
        (isPctArg(args[1]) || isCondArg(args[1]))
      ) {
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
      !isWhereString(args[2]) &&
      (args.length === 3 ||
        isPctArg(args[3]) ||
        isCondArg(args[3]) ||
        isRecord(args[3]))
    ) {
      const rawArg0 = args[0].trim();
      const cleanArg0 = rawArg0
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      if (
        cleanArg0 !== "" &&
        !isWhereString(args[0]) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase())
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      } else if (
        cleanArg0 !== "" &&
        !isWhereString(args[0]) &&
        ["main", "temp"].includes(cleanArg1.toLowerCase())
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
          /^["'`[].*["'`\]]$/.test(rawArg0)
            ? `${cleanArg1}.${rawArg0}`
            : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }

    if (
      args.length >= 4 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      isNumericPct(args[2]) &&
      isNumericPct(args[3])
    ) {
      const pcts: unknown[] = [];
      let idx = 2;
      while (idx < args.length && isNumericPct(args[idx])) {
        pcts.push(args[idx]);
        idx++;
      }
      const result: Record<string, unknown> = {
        table: args[0],
        column: args[1],
        percentiles: pcts,
      };
      if (idx < args.length) {
        const rem = args[idx];
        if (isRecord(rem) && hasWhereOptionKey(rem)) {
          Object.assign(result, rem);
        } else {
          result["conditions"] = rem;
        }
      }
      applyConditionPolymorphism(result);
      return result;
    }

    if (
      args.length >= 3 &&
      (isCondArg(args[2]) ||
        (args.length >= 4 &&
          isRecord(args[2]) &&
          !isPctArg(args[2]) &&
          !isBinaryOrDateValue(args[2]) &&
          isPctArg(args[3])))
    ) {
      if (args.length >= 5 && isNumericPct(args[3]) && isNumericPct(args[4])) {
        const pcts: unknown[] = [];
        for (let idx = 3; idx < args.length; idx++) {
          if (isNumericPct(args[idx])) {
            pcts.push(args[idx]);
          }
        }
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
