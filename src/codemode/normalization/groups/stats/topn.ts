/**
 * db-mcp - Stats TopN Positional Normalizer
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isSetOrMap } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";

export function normalizeStatsTopN(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  const { result } = state;
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "statsTopN" ||
    scopedKey === "stats.statsTopN" ||
    methodName === "topN" ||
    scopedKey === "stats.topN" ||
    methodName === "top" ||
    scopedKey === "stats.top"
  ) {
    const isDirectionString = (v: unknown): boolean =>
      typeof v === "string" &&
      ["asc", "desc", "ascending", "descending"].includes(
        v
          .trim()
          .replace(/^["'`]+|["'`]+$/g, "")
          .trim()
          .toLowerCase(),
      );
    const isNumericArg = (v: unknown): boolean => {
      if (typeof v === "number" || typeof v === "bigint") return true;
      if (typeof v === "string") {
        const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
        return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
      }
      return false;
    };
    const isStringArray = (v: unknown): boolean =>
      Array.isArray(v) && v.length > 0 && v.every((item) => typeof item === "string");
    const isStringSet = (v: unknown): boolean => {
      if (
        v instanceof Set ||
        Object.prototype.toString.call(v) === "[object Set]"
      ) {
        const arr = Array.from(v as Iterable<unknown>);
        return arr.length > 0 && arr.every((item) => typeof item === "string");
      }
      return false;
    };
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
    const isSelectColsString = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      if (isDirectionString(v) || isNumericArg(v) || isWhereString(v)) {
        return false;
      }
      const trimmed = v.trim();
      if (
        trimmed === "*" ||
        /^(?:[a-zA-Z_][a-zA-Z0-9_]*|"[^"]+"|'[^']+'|`[^`]+`|\[[^\]]+\])(?:\.(?:[a-zA-Z_][a-zA-Z0-9_]*|"[^"]+"|'[^']+'|`[^`]+`|\[[^\]]+\]))*\.\*$/.test(
          trimmed,
        )
      ) {
        return true;
      }
      if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
        try {
          const parsed: unknown = JSON.parse(trimmed);
          return isStringArray(parsed);
        } catch {
          return false;
        }
      }
      return trimmed.includes(",") && !/[;]|--|\/\*/.test(trimmed);
    };
    const isSelectColsArg = (v: unknown): boolean =>
      isStringArray(v) || isStringSet(v) || isSelectColsString(v);
    const isCondArg = (v: unknown): boolean =>
      (Array.isArray(v) && !isStringArray(v)) ||
      (isRecord(v) && !isStringSet(v)) ||
      (isSetOrMap(v) && !isStringSet(v)) ||
      isWhereString(v);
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

    const stripOuterQuotes = (raw: string): string => {
      const t = raw.trim();
      if (
        t.length >= 2 &&
        ((t.startsWith('"') &&
          t.endsWith('"') &&
          !t.slice(1, -1).includes('"')) ||
          (t.startsWith("'") &&
            t.endsWith("'") &&
            !t.slice(1, -1).includes("'")) ||
          (t.startsWith("`") &&
            t.endsWith("`") &&
            !t.slice(1, -1).includes("`")) ||
          (t.startsWith("[") &&
            t.endsWith("]") &&
            !t.slice(1, -1).includes("]")))
      ) {
        return t.slice(1, -1).trim();
      }
      return t;
    };

    if (args.length >= 2 && typeof args[0] === "string") {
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
        (isNumericArg(args[1]) ||
          (isDirectionString(args[1]) &&
            !args.slice(2).some((a) => isDirectionString(a))) ||
          isSelectColsArg(args[1]) ||
          isCondArg(args[1]))
      ) {
        if (typeof args[1] === "string" && isDirectionString(args[1])) {
          Object.defineProperty(result, "_speculativeDotSplit", {
            value: {
              table: args[0],
              column: args[1],
            },
            enumerable: false,
            configurable: true,
          });
        }
        args = [split0.table, split0.column, ...args.slice(1)];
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
        ["main", "temp"].includes(cleanArg1.toLowerCase());
      const split0For3 =
        splitUnquotedDotted(rawArg0) ??
        splitUnquotedDotted(stripOuterQuotes(rawArg0));
      const split1 =
        splitUnquotedDotted(rawTbl) ??
        splitUnquotedDotted(stripOuterQuotes(rawTbl));
      const thirdIsCol =
        typeof args[2] === "string" &&
        args[2].trim() !== "" &&
        (!isDirectionString(args[2]) ||
          (isKnownSchema && split1 === null) ||
          (isSwappedMainOrTemp && split0For3 === null) ||
          /^["'`[].*["'`\]]$/.test(args[2].trim()) ||
          (args.length >= 4 && isDirectionString(args[3]))) &&
        !isNumericArg(args[2]) &&
        !isSelectColsString(args[2]) &&
        !isWhereString(args[2]);
      const thirdIsColRecord =
        isRecord(args[2]) &&
        !isStringSet(args[2]) &&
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
      const isCustomSchemaWithCol =
        args.length >= 3 &&
        cleanArg0 !== "" &&
        !isWhereString(args[0]) &&
        !isNumericArg(args[0]) &&
        !isDirectionString(args[0]) &&
        !isSelectColsString(args[0]);
      if (
        (isKnownSchema || isCustomSchemaWithCol) &&
        split1 !== null &&
        (isKnownSchema ||
          cleanArg0.toLowerCase() !==
            split1.table
              .replace(/^["'`[]|["'`\]]$/g, "")
              .trim()
              .toLowerCase()) &&
        !thirdIsCol &&
        !thirdIsColRecord &&
        cleanArg0 !== "" &&
        !cleanArg0.includes(".") &&
        !isWhereString(args[0]) &&
        !isNumericArg(args[0]) &&
        !isDirectionString(args[0]) &&
        !isSelectColsString(args[0])
      ) {
        if (!isKnownSchema) {
          Object.defineProperty(result, "_speculativeSchemaCombine", {
            value: true,
            enumerable: false,
            configurable: true,
          });
          Object.defineProperty(result, "_speculativeSplitCol", {
            value: rawTbl,
            enumerable: false,
            configurable: true,
          });
        }
        if (typeof args[2] === "string" && isDirectionString(args[2])) {
          Object.defineProperty(result, "_speculativeDotSplit", {
            value: {
              table: `"${cleanArg0}"."${cleanArg1.replace(/"/g, '""')}"`,
              column: args[2],
            },
            enumerable: false,
            configurable: true,
          });
        }
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(split1.table) ||
          /^["'`[].*["'`\]]$/.test(split1.table)
            ? `${cleanArg0}.${split1.table}`
            : `"${cleanArg0}"."${split1.table.replace(/"/g, '""')}"`;
        args = [combinedTbl, split1.column, ...args.slice(2)];
      } else if (
        isSwappedMainOrTemp &&
        split0For3 !== null &&
        !thirdIsCol &&
        !thirdIsColRecord &&
        cleanArg0 !== "" &&
        !isWhereString(args[0]) &&
        !isNumericArg(args[0]) &&
        !isDirectionString(args[0]) &&
        !isSelectColsString(args[0])
      ) {
        if (typeof args[2] === "string" && isDirectionString(args[2])) {
          Object.defineProperty(result, "_speculativeDotSplit", {
            value: {
              table: `"${cleanArg1}"."${cleanArg0.replace(/"/g, '""')}"`,
              column: args[2],
            },
            enumerable: false,
            configurable: true,
          });
        }
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(split0For3.table) ||
          /^["'`[].*["'`\]]$/.test(split0For3.table)
            ? `${cleanArg1}.${split0For3.table}`
            : `"${cleanArg1}"."${split0For3.table.replace(/"/g, '""')}"`;
        args = [combinedTbl, split0For3.column, ...args.slice(2)];
      } else if (
        (isKnownSchema || isCustomSchemaWithCol || thirdIsColRecord) &&
        cleanArg0 !== "" &&
        !isWhereString(args[0]) &&
        !isNumericArg(args[0]) &&
        !isDirectionString(args[0]) &&
        !isSelectColsString(args[0]) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !isWhereString(args[1]) &&
        !isNumericArg(args[1]) &&
        !isDirectionString(args[1]) &&
        !isSelectColsString(args[1]) &&
        (thirdIsCol || thirdIsColRecord)
      ) {
        if (!isKnownSchema && !thirdIsColRecord) {
          Object.defineProperty(result, "_speculativeSchemaCombine", {
            value: true,
            enumerable: false,
            configurable: true,
          });
        }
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
        !isNumericArg(args[0]) &&
        !isDirectionString(args[0]) &&
        !isSelectColsString(args[0]) &&
        (thirdIsCol || thirdIsColRecord)
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
          (/^["'`[].*["'`\]]$/.test(rawArg0) &&
            splitUnquotedDotted(rawArg0) === null)
            ? `${cleanArg1}.${rawArg0}`
            : `"${cleanArg1}"."${cleanArg0.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }

    if (args.length >= 3) {
      const dynamicMapping: string[] = ["table", "column"];
      const restKeys = ["n", "orderDirection", "selectColumns", "conditions"];
      for (let i = 2; i < args.length; i++) {
        const arg = args[i];
        if (isNumericArg(arg) && !dynamicMapping.includes("n")) {
          dynamicMapping.push("n");
        } else if (
          isDirectionString(arg) &&
          !dynamicMapping.includes("orderDirection")
        ) {
          dynamicMapping.push("orderDirection");
        } else if (
          isSelectColsArg(arg) &&
          !dynamicMapping.includes("selectColumns")
        ) {
          dynamicMapping.push("selectColumns");
        } else if (
          isCondArg(arg) &&
          !dynamicMapping.includes("conditions")
        ) {
          dynamicMapping.push("conditions");
        } else {
          const remainingArgs = args.slice(i + 1);
          const reserved = new Set<string>();
          if (remainingArgs.some((a) => isNumericArg(a))) reserved.add("n");
          if (remainingArgs.some((a) => isDirectionString(a))) {
            reserved.add("orderDirection");
          }
          if (remainingArgs.some((a) => isSelectColsArg(a))) {
            reserved.add("selectColumns");
          }
          if (remainingArgs.some((a) => isCondArg(a))) {
            reserved.add("conditions");
          }
          const fallback =
            restKeys.find(
              (k) => !dynamicMapping.includes(k) && !reserved.has(k),
            ) ?? restKeys.find((k) => !dynamicMapping.includes(k));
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
