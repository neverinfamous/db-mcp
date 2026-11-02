/**
 * db-mcp - Stats Correlation Positional Normalizer
 */

import { splitTopLevelCommaPaths } from "../../../../adapters/sqlite/schemas/json/core.js";
import { isRecord } from "../../../../utils/type-guards.js";
import type { PositionalNormalizationState } from "../../types.js";

export function normalizeStatsCorrelation(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "statsCorrelation" ||
    scopedKey === "stats.statsCorrelation" ||
    methodName === "correlation" ||
    scopedKey === "stats.correlation" ||
    methodName === "correlate" ||
    scopedKey === "stats.correlate" ||
    methodName === "corr" ||
    scopedKey === "stats.corr"
  ) {
    const isWhereString = (v: unknown): boolean =>
      typeof v === "string" &&
      !/^["'`[].*["'`\]]$/.test(v.trim()) &&
      (/[=<>!;]|--|\/\*|\s+(?:is|in|like|glob|between|and|or|not)\s+|\bnull\b/i.test(
        v,
      ));
    const isTwoColArrayOrSet = (v: unknown): boolean => {
      if (
        v instanceof Set ||
        Object.prototype.toString.call(v) === "[object Set]"
      ) {
        const arr = Array.from(v as Iterable<unknown>);
        return (
          arr.length === 2 &&
          typeof arr[0] === "string" &&
          typeof arr[1] === "string"
        );
      }
      return (
        Array.isArray(v) &&
        v.length === 2 &&
        typeof v[0] === "string" &&
        typeof v[1] === "string"
      );
    };
    const isTwoColString = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
        try {
          const parsed: unknown = JSON.parse(trimmed);
          return (
            Array.isArray(parsed) &&
            parsed.length === 2 &&
            typeof parsed[0] === "string" &&
            typeof parsed[1] === "string"
          );
        } catch {
          return false;
        }
      }
      if (trimmed.includes(",")) {
        const parts = splitTopLevelCommaPaths(trimmed)
          .map((s) => s.trim())
          .filter((s) => s !== "");
        return parts.length === 2;
      }
      return false;
    };
    const splitUnquotedDottedCorr = (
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
    if (
      args.length >= 2 &&
      typeof args[0] === "string" &&
      !isTwoColString(args[0]) &&
      typeof args[1] === "string" &&
      !isTwoColString(args[1]) &&
      !isWhereString(args[1])
    ) {
      const stripOuterCorrQuotes = (s: string): string => {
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
        splitUnquotedDottedCorr(args[0]) ??
        splitUnquotedDottedCorr(stripOuterCorrQuotes(args[0]));
      if (
        split0 !== null &&
        !["main", "temp"].includes(
          split0.table
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase(),
        ) &&
        (args.length === 2 ||
          isWhereString(args[2]) ||
          isRecord(args[2]) ||
          Array.isArray(args[2]))
      ) {
        args = [split0.table, split0.column, ...args.slice(1)];
      }
    }
    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      !isTwoColString(args[0]) &&
      typeof args[1] === "string" &&
      !isTwoColString(args[1]) &&
      !isWhereString(args[1])
    ) {
      const rawArg0 = args[0].trim();
      const cleanArg0 = rawArg0
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      const isTupleAt2 = isTwoColArrayOrSet(args[2]) || isTwoColString(args[2]);
      const isTwoColsAt2And3 =
        args.length >= 4 &&
        typeof args[2] === "string" &&
        !isWhereString(args[2]) &&
        typeof args[3] === "string" &&
        !isWhereString(args[3]) &&
        !args[3].trim().startsWith("{") &&
        !args[3].trim().startsWith("[");
      if (
        cleanArg0 !== "" &&
        !isWhereString(args[0]) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        (isTupleAt2 || isTwoColsAt2And3)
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
        ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        (isTupleAt2 || isTwoColsAt2And3)
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
          /^["'`[].*["'`\]]$/.test(rawArg0)
            ? `${cleanArg1}.${rawArg0}`
            : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }
    const isColsAt0 =
      args.length >= 1 &&
      (isTwoColArrayOrSet(args[0]) || isTwoColString(args[0]));
    if (isColsAt0) {
      effectiveParamMapping =
        args.length >= 2 &&
        typeof args[1] === "string" &&
        !isWhereString(args[1])
          ? ["columns", "table", "conditions"]
          : ["columns", "conditions"];
    } else if (
      args.length >= 2 &&
      (isTwoColArrayOrSet(args[1]) ||
        (isTwoColString(args[1]) &&
          (args.length === 2 ||
            isRecord(args[2]) ||
            Array.isArray(args[2]) ||
            isWhereString(args[2]))))
    ) {
      effectiveParamMapping = ["table", "columns", "conditions"];
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
