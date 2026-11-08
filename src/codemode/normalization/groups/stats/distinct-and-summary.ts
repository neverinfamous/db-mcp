/**
 * db-mcp - Stats Distinct and Summary Positional Normalizer
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isSetOrMap } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";

export function normalizeStatsDistinctAndSummary(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  const { result } = state;
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "statsDistinct" ||
    scopedKey === "stats.statsDistinct" ||
    methodName === "distinct" ||
    scopedKey === "stats.distinct" ||
    methodName === "distinctValues" ||
    scopedKey === "stats.distinctValues" ||
    methodName === "statsFrequency" ||
    scopedKey === "stats.statsFrequency" ||
    methodName === "frequency" ||
    scopedKey === "stats.frequency" ||
    methodName === "freq" ||
    scopedKey === "stats.freq"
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
        !/^["'`[].*["'`\]]$/.test(trimmed) &&
        (/[=<>!;]|--|\/\*|\b(?:is|in|like|glob|between|and|or|not|null)\b/i.test(
          trimmed,
        ))
      );
    };
    const isNumericLimitArg = (v: unknown): boolean =>
      typeof v === "number" ||
      typeof v === "bigint" ||
      (typeof v === "string" &&
        v.trim() !== "" &&
        !/^0[xbo]/i.test(v.trim()) &&
        Number.isFinite(Number(v.trim())));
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
    const stripOuterQuotesDist = (raw: string): string => {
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
        splitUnquotedDotted(stripOuterQuotesDist(args[0]));
      if (
        split0 !== null &&
        !["main", "temp"].includes(
          split0.table
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase(),
        ) &&
        (isNumericLimitArg(args[1]) ||
          Array.isArray(args[1]) ||
          isRecord(args[1]) ||
          isSetOrMap(args[1]) ||
          isWhereString(args[1]))
      ) {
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
      const thirdIsCol =
        typeof args[2] === "string" &&
        args[2].trim() !== "" &&
        !isWhereString(args[2]) &&
        !/^(?:nan|[+-]?infinity)$/i.test(args[2].trim()) &&
        !/^0[xbo]/i.test(args[2].trim()) &&
        isNaN(Number(args[2].trim()));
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
      const isKnownSchema = ["main", "temp"].includes(cleanArg0.toLowerCase());
      const isSwappedMainOrTemp =
        !isKnownSchema &&
        ["main", "temp"].includes(cleanArg1.toLowerCase());
      const isCustomSchemaWithCol =
        args.length >= 3 &&
        cleanArg0 !== "" &&
        !isWhereString(args[0]) &&
        isNaN(Number(cleanArg0));
      const split1 =
        splitUnquotedDotted(rawTbl) ??
        splitUnquotedDotted(stripOuterQuotesDist(rawTbl));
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
        isNaN(Number(cleanArg0))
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
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(split1.table) ||
          /^["'`[].*["'`\]]$/.test(split1.table)
            ? `${cleanArg0}.${split1.table}`
            : `"${cleanArg0}"."${split1.table.replace(/"/g, '""')}"`;
        args = [combinedTbl, split1.column, ...args.slice(2)];
      } else if (
        (isKnownSchema || isCustomSchemaWithCol || thirdIsColRecord) &&
        cleanArg0 !== "" &&
        !isWhereString(args[0]) &&
        isNaN(Number(cleanArg0)) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !isWhereString(args[1]) &&
        isNaN(Number(cleanArg1)) &&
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
        isNaN(Number(cleanArg0)) &&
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
    if (
      args.length >= 3 &&
      (Array.isArray(args[2]) ||
        isRecord(args[2]) ||
        isSetOrMap(args[2]) ||
        isWhereString(args[2]))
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
        !/^["'`[].*["'`\]]$/.test(trimmed) &&
        (/[=<>!;]|--|\/\*|\b(?:is|in|like|glob|between|and|or|not|null)\b/i.test(
          trimmed,
        ))
      );
    };
    const isStringArray = (v: unknown): boolean =>
      Array.isArray(v) && v.every((item) => typeof item === "string");
    const isStringSet = (v: unknown): boolean => {
      if (
        v instanceof Set ||
        Object.prototype.toString.call(v) === "[object Set]"
      ) {
        const arr = Array.from(v as Iterable<unknown>);
        return arr.every((item) => typeof item === "string");
      }
      return false;
    };
    if (
      args.length >= 2 &&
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
        (!cleanArg0.includes(".") || args.length >= 3);
      const thirdIsColsRecord =
        args.length >= 3 &&
        isRecord(args[2]) &&
        !isStringSet(args[2]) &&
        !(
          "operator" in args[2] ||
          "op" in args[2] ||
          "value" in args[2] ||
          "val" in args[2] ||
          "values" in args[2]
        ) &&
        ("columns" in args[2] ||
          "column" in args[2] ||
          "columnName" in args[2] ||
          "column_name" in args[2] ||
          "col" in args[2] ||
          "cols" in args[2] ||
          "columnNames" in args[2] ||
          "column_names" in args[2] ||
          "fields" in args[2] ||
          "field" in args[2] ||
          "selectColumns" in args[2] ||
          "select_columns" in args[2] ||
          "selectColumn" in args[2] ||
          "select_column" in args[2] ||
          "returnColumns" in args[2] ||
          "return_columns" in args[2] ||
          "select" in args[2]);
      const isCustomSchemaWithCols =
        args.length >= 3 &&
        cleanArg0 !== "" &&
        !isWhereString(args[0]) &&
        (isStringArray(args[2]) ||
          isStringSet(args[2]) ||
          thirdIsColsRecord ||
          (args.length >= 4 &&
            (isStringArray(args[3]) || isStringSet(args[3]))));
      if (
        (isKnownSchema || isCustomSchemaWithCols) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !isWhereString(args[1]) &&
        (!rawTbl.includes(".") ||
          /^["'`[].*["'`\]]$/.test(rawTbl) ||
          args.length >= 3)
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          (/^["'`[].*["'`\]]$/.test(rawTbl) && !cleanArg1.includes("."))
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${cleanArg1.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      } else if (
        isSwappedMainOrTemp &&
        cleanArg0 !== "" &&
        !isWhereString(args[0])
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
          (/^["'`[].*["'`\]]$/.test(rawArg0) && !cleanArg0.includes("."))
            ? `${cleanArg1}.${rawArg0}`
            : `"${cleanArg1}"."${cleanArg0.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }
    if (
      args.length >= 2 &&
      (isStringArray(args[0]) || isStringSet(args[0]))
    ) {
      effectiveParamMapping =
        typeof args[1] === "string" && !isWhereString(args[1])
          ? ["columns", "table", "conditions"]
          : ["columns", "conditions"];
    } else if (
      args.length >= 2 &&
      ((Array.isArray(args[1]) && !isStringArray(args[1])) ||
        (isRecord(args[1]) && !isStringSet(args[1])) ||
        (isSetOrMap(args[1]) && !isStringSet(args[1])) ||
        isWhereString(args[1]))
    ) {
      effectiveParamMapping = ["table", "conditions", "columns"];
    } else if (
      args.length >= 3 &&
      typeof args[1] === "string" &&
      !isWhereString(args[1]) &&
      typeof args[2] === "string" &&
      !isWhereString(args[2])
    ) {
      const colArgs: string[] = [];
      for (let i = 1; i < args.length; i++) {
        const arg = args[i];
        if (typeof arg === "string" && !isWhereString(arg)) {
          colArgs.push(arg);
        } else {
          break;
        }
      }
      args.splice(1, colArgs.length, colArgs);
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
