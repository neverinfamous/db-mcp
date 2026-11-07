/**
 * db-mcp - Stats Regression Positional Normalizer
 */

import { splitTopLevelCommaPaths } from "../../../../adapters/sqlite/schemas/json/core.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { isBinaryOrDateValue } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";

export function normalizeStatsRegression(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "statsRegression" ||
    scopedKey === "stats.statsRegression" ||
    methodName === "regression" ||
    scopedKey === "stats.regression" ||
    methodName === "regress" ||
    scopedKey === "stats.regress"
  ) {
    const isWhereString = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      if (
        (trimmed.startsWith("[") &&
          trimmed.endsWith("]") &&
          trimmed.includes("{")) ||
        (trimmed.startsWith("{") && trimmed.endsWith("}"))
      ) {
        return true;
      }
      return (
        !/[;]|--|\/\*/.test(v) &&
        (/[=<>!]|\b(?:is|in|like|glob|between|and|or|not|null)\b/i.test(v))
      );
    };
    const isNumericArg = (v: unknown): boolean => {
      if (typeof v === "number" || typeof v === "bigint") return true;
      if (typeof v === "string") {
        const clean = v
          .trim()
          .replace(/^["'`]+|["'`]+$/g, "")
          .trim();
        return (
          clean !== "" &&
          !/^0[xbo]/i.test(clean) &&
          Number.isFinite(Number(clean))
        );
      }
      return false;
    };
    const isDegreeString = (v: unknown): boolean =>
      typeof v === "string" &&
      /^(?:linear|quadratic|cubic|poly(?:nomial)?[_-\s]*[23])$/i.test(
        v
          .trim()
          .replace(/^["'`]+|["'`]+$/g, "")
          .trim(),
      );
    const splitUnquotedDotted = (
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
    if (
      args.length >= 2 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      !isTwoColString(args[1]) &&
      !isWhereString(args[1]) &&
      !isNumericArg(args[1]) &&
      !isDegreeString(args[1])
    ) {
      const stripOuterQuotes = (s: string): string => {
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
        splitUnquotedDotted(args[0]) ??
        splitUnquotedDotted(stripOuterQuotes(args[0]));
      if (
        split0 !== null &&
        !["main", "temp"].includes(
          split0.table
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase(),
        ) &&
        (args.length === 2 ||
          isNumericArg(args[2]) ||
          isDegreeString(args[2]) ||
          isWhereString(args[2]) ||
          isRecord(args[2]) ||
          (Array.isArray(args[2]) && !isTwoColArrayOrSet(args[2]))) &&
        !(
          args.length >= 3 &&
          ["main", "temp"].includes(
            args[1]
              .trim()
              .replace(/^["'`[]|["'`\]]$/g, "")
              .trim()
              .toLowerCase(),
          )
        )
      ) {
        args = [split0.table, split0.column, ...args.slice(1)];
      }
    }
    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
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
      const isSwappedMainOrTemp =
        !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
        ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !/^(?:main|temp)\./i.test(cleanArg0);
      const isTupleAt2 =
        isTwoColArrayOrSet(args[2]) || isTwoColString(args[2]);
      const thirdIsColsRecord =
        isRecord(args[2]) &&
        !(
          "operator" in args[2] ||
          "op" in args[2] ||
          "value" in args[2] ||
          "val" in args[2] ||
          "values" in args[2]
        ) &&
        ("xColumn" in args[2] ||
          "yColumn" in args[2] ||
          "x" in args[2] ||
          "y" in args[2] ||
          "xColumnName" in args[2] ||
          "yColumnName" in args[2] ||
          "column1" in args[2] ||
          "column2" in args[2] ||
          "col1" in args[2] ||
          "col2" in args[2] ||
          "columnName1" in args[2] ||
          "columnName2" in args[2] ||
          "field1" in args[2] ||
          "field2" in args[2] ||
          "columnX" in args[2] ||
          "columnY" in args[2] ||
          "colX" in args[2] ||
          "colY" in args[2] ||
          "column1Name" in args[2] ||
          "column2Name" in args[2] ||
          "targetColumn1" in args[2] ||
          "targetColumn2" in args[2] ||
          "columns" in args[2] ||
          "cols" in args[2]);
      const isTwoColsAt2And3 =
        args.length >= 4 &&
        typeof args[2] === "string" &&
        !isWhereString(args[2]) &&
        !isNumericArg(args[2]) &&
        !isDegreeString(args[2]) &&
        typeof args[3] === "string" &&
        !isWhereString(args[3]) &&
        !isNumericArg(args[3]) &&
        !isDegreeString(args[3]) &&
        !args[3].trim().startsWith("{") &&
        !args[3].trim().startsWith("[");
      if (
        cleanArg0 !== "" &&
        !isWhereString(args[0]) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        (isTupleAt2 || isTwoColsAt2And3 || thirdIsColsRecord)
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      } else if (
        isSwappedMainOrTemp &&
        cleanArg0 !== "" &&
        !isWhereString(args[0]) &&
        (isTupleAt2 || isTwoColsAt2And3 || thirdIsColsRecord)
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
      args.length >= 2 &&
      (isTwoColArrayOrSet(args[0]) || isTwoColString(args[0]));
    const isColsTuple =
      !isColsAt0 &&
      args.length >= 2 &&
      (isTwoColArrayOrSet(args[1]) ||
        (isTwoColString(args[1]) &&
          (args.length === 2 ||
            isNumericArg(args[2]) ||
            isDegreeString(args[2]) ||
            isRecord(args[2]) ||
            Array.isArray(args[2]) ||
            isWhereString(args[2]))));
    const dynamicMapping: string[] = isColsAt0
      ? ["columns"]
      : isColsTuple
        ? ["table", "columns"]
        : ["table", "xColumn", "yColumn"];
    const startIdx = isColsAt0 ? 1 : isColsTuple ? 2 : 3;
    const restKeys = isColsAt0
      ? ["table", "degree", "conditions"]
      : ["degree", "conditions"];
    for (let i = startIdx; i < args.length; i++) {
      const arg = args[i];
      if (
        (isNumericArg(arg) || isDegreeString(arg)) &&
        !dynamicMapping.includes("degree")
      ) {
        dynamicMapping.push("degree");
      } else if (
        isColsAt0 &&
        typeof arg === "string" &&
        !isWhereString(arg) &&
        !isNumericArg(arg) &&
        !isDegreeString(arg) &&
        !dynamicMapping.includes("table")
      ) {
        dynamicMapping.push("table");
      } else if (
        (Array.isArray(arg) ||
          (isRecord(arg) && !isBinaryOrDateValue(arg)) ||
          isWhereString(arg)) &&
        !dynamicMapping.includes("conditions")
      ) {
        dynamicMapping.push("conditions");
      } else if (!dynamicMapping.includes("degree")) {
        dynamicMapping.push("degree");
      } else if (!dynamicMapping.includes("conditions")) {
        dynamicMapping.push("conditions");
      } else {
        const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    effectiveParamMapping = dynamicMapping;
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
