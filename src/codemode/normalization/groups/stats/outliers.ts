/**
 * db-mcp - Stats Outliers Positional Normalizer
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isSetOrMap } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";

export function normalizeStatsOutliers(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "statsOutliers" ||
    scopedKey === "stats.statsOutliers" ||
    methodName === "outliers" ||
    scopedKey === "stats.outliers" ||
    methodName === "outlier" ||
    scopedKey === "stats.outlier"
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
    const isMethodString = (v: unknown): boolean =>
      typeof v === "string" &&
      [
        "iqr",
        "zscore",
        "z-score",
        "z_score",
        "interquartile",
        "interquartile_range",
      ].includes(
        v
          .trim()
          .replace(/^["'`]+|["'`]+$/g, "")
          .trim()
          .toLowerCase()
          .replace(/[\s-]+/g, "_"),
      );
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
    if (args.length >= 2 && typeof args[0] === "string") {
      const split0 = splitUnquotedDotted(args[0]);
      if (
        split0 !== null &&
        !["main", "temp"].includes(
          split0.table
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase(),
        ) &&
        (isMethodString(args[1]) ||
          isNumericArg(args[1]) ||
          isWhereString(args[1]) ||
          Array.isArray(args[1]) ||
          isRecord(args[1]))
      ) {
        args = [split0.table, split0.column, ...args.slice(1)];
      } else if (
        split0 !== null &&
        args.length >= 3 &&
        typeof args[1] === "string" &&
        !isMethodString(args[1]) &&
        !isNumericArg(args[1]) &&
        !isWhereString(args[1]) &&
        (isMethodString(args[2]) ||
          isNumericArg(args[2]) ||
          isWhereString(args[2]) ||
          Array.isArray(args[2]) ||
          isRecord(args[2]))
      ) {
        const cleanArg1 = args[1]
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim();
        if (cleanArg1 !== "" && !cleanArg1.includes(".")) {
          const combinedTbl =
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(split0.table) ||
            /^["'`[].*["'`\]]$/.test(split0.table)
              ? `${cleanArg1}.${split0.table}`
              : `"${cleanArg1}"."${split0.table.replace(/"/g, '""')}"`;
          args = [combinedTbl, split0.column, ...args.slice(2)];
        }
      } else if (
        typeof args[1] === "string" &&
        !isMethodString(args[1]) &&
        !isNumericArg(args[1]) &&
        !isWhereString(args[1])
      ) {
        const rawArg0 = args[0].trim();
        const cleanArg0 = rawArg0
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim();
        const split1 = splitUnquotedDotted(args[1]);
        const isValidRest =
          args.length === 2 ||
          isMethodString(args[2]) ||
          isNumericArg(args[2]) ||
          isWhereString(args[2]) ||
          Array.isArray(args[2]) ||
          isRecord(args[2]);
        if (
          split1 !== null &&
          cleanArg0 !== "" &&
          !cleanArg0.includes(".") &&
          !isWhereString(args[0]) &&
          !isNumericArg(args[0]) &&
          !isMethodString(args[0]) &&
          isValidRest
        ) {
          const combinedTbl =
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(split1.table) ||
            /^["'`[].*["'`\]]$/.test(split1.table)
              ? `${cleanArg0}.${split1.table}`
              : `"${cleanArg0}"."${split1.table.replace(/"/g, '""')}"`;
          args = [combinedTbl, split1.column, ...args.slice(2)];
        }
      }
    }
    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string"
    ) {
      const rawArg0 = args[0].trim();
      const cleanArg0 = rawArg0
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      const isKnownSchema = ["main", "temp"].includes(cleanArg0.toLowerCase());
      const isSwappedMainOrTemp =
        !isKnownSchema &&
        ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !cleanArg0.includes(".");
      const thirdIsColRecord =
        isRecord(args[2]) &&
        !(
          "operator" in args[2] ||
          "op" in args[2] ||
          "value" in args[2] ||
          "val" in args[2] ||
          "values" in args[2]
        ) &&
        ("column" in args[2] ||
          "columnName" in args[2] ||
          "column_name" in args[2] ||
          "col" in args[2] ||
          "field" in args[2] ||
          "valueColumn" in args[2] ||
          "value_column" in args[2] ||
          "targetColumn" in args[2] ||
          "target_column" in args[2]);
      const thirdIsCol =
        typeof args[2] === "string" &&
        !isMethodString(args[2]) &&
        !isNumericArg(args[2]) &&
        !isWhereString(args[2]);
      const is4ArgSchema =
        args.length >= 4 &&
        cleanArg0 !== "" &&
        !isWhereString(args[0]) &&
        (isMethodString(args[3]) ||
          isNumericArg(args[3]) ||
          isWhereString(args[3]) ||
          isRecord(args[3]) ||
          Array.isArray(args[3]));
      if (
        (isKnownSchema || is4ArgSchema || thirdIsColRecord) &&
        cleanArg0 !== "" &&
        !isWhereString(args[0]) &&
        !isMethodString(args[0]) &&
        !isNumericArg(args[0]) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !isWhereString(args[1]) &&
        !isMethodString(args[1]) &&
        !isNumericArg(args[1]) &&
        (thirdIsCol || thirdIsColRecord)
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
        !isMethodString(args[0]) &&
        !isNumericArg(args[0]) &&
        (thirdIsCol || thirdIsColRecord)
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
          /^["'`[].*["'`\]]$/.test(rawArg0)
            ? `${cleanArg1}.${rawArg0}`
            : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }
    if (args.length >= 3) {
      const dynamicMapping: string[] = ["table", "column"];
      const restKeys = ["method", "threshold", "maxOutliers", "conditions"];
      for (let i = 2; i < args.length; i++) {
        const arg = args[i];
        if (isMethodString(arg) && !dynamicMapping.includes("method")) {
          dynamicMapping.push("method");
        } else if (isNumericArg(arg)) {
          if (!dynamicMapping.includes("threshold")) {
            dynamicMapping.push("threshold");
          } else if (!dynamicMapping.includes("maxOutliers")) {
            dynamicMapping.push("maxOutliers");
          } else if (!dynamicMapping.includes("limit")) {
            dynamicMapping.push("limit");
          } else {
            const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
            if (fallback !== undefined) dynamicMapping.push(fallback);
          }
        } else if (
          (Array.isArray(arg) ||
            isRecord(arg) ||
            isSetOrMap(arg) ||
            isWhereString(arg)) &&
          !dynamicMapping.includes("conditions")
        ) {
          dynamicMapping.push("conditions");
        } else if (
          typeof arg === "string" &&
          !dynamicMapping.includes("method")
        ) {
          dynamicMapping.push("method");
        } else if (!dynamicMapping.includes("conditions")) {
          dynamicMapping.push("conditions");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      }
      effectiveParamMapping = dynamicMapping;
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
