/**
 * db-mcp - Stats GroupBy and Histogram Positional Normalizer
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isSetOrMap } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";

export function normalizeStatsGroupByAndHistogram(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "statsGroupBy" ||
    scopedKey === "stats.statsGroupBy" ||
    methodName === "groupBy" ||
    scopedKey === "stats.groupBy"
  ) {
    const isWhereString = (v: unknown): boolean =>
      typeof v === "string" &&
      !/[;]|--|\/\*/.test(v) &&
      (/[=<>!]|\s+(?:is|in|like|glob|between|and|or|not)\s+|\s+null\b/i.test(v) ||
        (v.trim().startsWith("{") && v.trim().endsWith("}")) ||
        (v.trim().startsWith("[") && v.trim().endsWith("]")));
    const isUnsafeWhereString = (v: unknown): boolean =>
      typeof v === "string" && /[;]|--|\/\*/.test(v);
    const hasGroupOption = (v: unknown): boolean =>
      isRecord(v) &&
      ("groupBy" in v ||
        "group_by" in v ||
        "groupByColumn" in v ||
        "group_by_column" in v ||
        "groupColumn" in v ||
        "group_column" in v ||
        "by" in v ||
        "group" in v);
    const isStatWord = (v: unknown): boolean =>
      typeof v === "string" &&
      /^(?:sum|avg|mean|average|min|minimum|max|maximum|count|cnt|total)$/i.test(
        v.trim().replace(/^["'`]+|["'`]+$/g, "").trim(),
      );
    const isCountStatWord = (v: unknown): boolean =>
      typeof v === "string" &&
      /^(?:count|cnt)$/i.test(
        v.trim().replace(/^["'`]+|["'`]+$/g, "").trim(),
      );
    const isOrderByWord = (v: unknown): boolean =>
      typeof v === "string" &&
      /^(?:value|group)$/i.test(
        v.trim().replace(/^["'`]+|["'`]+$/g, "").trim(),
      );
    const isOrderDirWord = (v: unknown): boolean =>
      typeof v === "string" &&
      /^(?:asc|desc|ascending|descending)$/i.test(
        v.trim().replace(/^["'`]+|["'`]+$/g, "").trim(),
      );
    const isNumericLimit = (v: unknown): boolean =>
      (typeof v === "number" && Number.isFinite(v)) ||
      typeof v === "bigint" ||
      (typeof v === "string" && /^\s*-?\d+\s*$/.test(v));
    const isCondArg = (v: unknown): boolean =>
      Array.isArray(v) ||
      isSetOrMap(v) ||
      isWhereString(v) ||
      isUnsafeWhereString(v) ||
      (isRecord(v) && !hasGroupOption(v));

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
      const isMainOrTemp = ["main", "temp"].includes(cleanArg0.toLowerCase());
      const isSwappedMainOrTemp =
        !isMainOrTemp && ["main", "temp"].includes(cleanArg1.toLowerCase());
      const isSwappedDottedAttached =
        cleanArg0.includes(".") &&
        !cleanArg1.includes(".") &&
        args.length >= 4 &&
        typeof args[2] === "string" &&
        typeof args[3] === "string" &&
        !isWhereString(args[2]) &&
        !isUnsafeWhereString(args[2]) &&
        !isOrderByWord(args[2]) &&
        !isOrderDirWord(args[2]) &&
        !isNumericLimit(args[2]) &&
        args.length >= 5 &&
        isStatWord(args[4]);
      const isAttachedSchemaPattern =
        !cleanArg0.includes(".") &&
        !cleanArg1.toLowerCase().startsWith(`${cleanArg0.toLowerCase()}.`) &&
        ((args.length === 3 && hasGroupOption(args[2])) ||
          (args.length >= 4 &&
            typeof args[2] === "string" &&
            typeof args[3] === "string" &&
            !isWhereString(args[2]) &&
            !isUnsafeWhereString(args[2]) &&
            !isOrderByWord(args[2]) &&
            !isOrderDirWord(args[2]) &&
            !isNumericLimit(args[2]) &&
            ((args.length >= 5 && isStatWord(args[4])) ||
              (isStatWord(args[3]) &&
                (rawTbl.includes(".") ||
                  /^(?:count|cnt)$/i.test(
                    args[3].trim().replace(/^["'`]+|["'`]+$/g, "").trim(),
                  ))))));
      if (
        cleanArg0 !== "" &&
        !isWhereString(args[0]) &&
        !isUnsafeWhereString(args[0]) &&
        !isStatWord(args[0]) &&
        cleanArg1 !== "" &&
        cleanArg1 !== "*" &&
        cleanArg1 !== "1" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !isWhereString(args[1]) &&
        !isUnsafeWhereString(args[1]) &&
        !isStatWord(args[1]) &&
        !isOrderByWord(args[1]) &&
        !isOrderDirWord(args[1]) &&
        (isMainOrTemp || isAttachedSchemaPattern)
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_.]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      } else if (
        (isSwappedMainOrTemp || isSwappedDottedAttached) &&
        cleanArg0 !== "" &&
        cleanArg0 !== "*" &&
        cleanArg0 !== "1" &&
        !isWhereString(args[0]) &&
        !isUnsafeWhereString(args[0]) &&
        !isStatWord(args[0]) &&
        !isOrderByWord(args[0]) &&
        !isOrderDirWord(args[0])
      ) {
        const combinedTbl = isSwappedDottedAttached
          ? `"${cleanArg1}"."${cleanArg0.replace(/"/g, '""')}"`
          : /^[a-zA-Z_][a-zA-Z0-9_.]*$/.test(rawArg0) ||
              /^["'`[].*["'`\]]$/.test(rawArg0)
            ? `${cleanArg1}.${rawArg0}`
            : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      } else if (
        args.length === 3 &&
        typeof args[2] === "string" &&
        ["main", "temp"].includes(
          args[2].trim().replace(/^["'`[]|["'`\]]$/g, "").trim().toLowerCase(),
        ) &&
        cleanArg0 !== "" &&
        cleanArg1 !== "" &&
        !isWhereString(args[0]) &&
        !isUnsafeWhereString(args[0]) &&
        !isStatWord(args[0]) &&
        !isWhereString(args[1]) &&
        !isUnsafeWhereString(args[1]) &&
        !isStatWord(args[1])
      ) {
        const cleanArg2 = args[2]
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim();
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_.]*$/.test(rawArg0) ||
          /^["'`[].*["'`\]]$/.test(rawArg0)
            ? `${cleanArg2}.${rawArg0}`
            : `"${cleanArg2}"."${rawArg0.replace(/"/g, '""')}"`;
        args = [combinedTbl, args[1]];
      }
    }

    const hasDottedArg0 =
      typeof args[0] === "string" &&
      args[0].includes(".") &&
      !/^(?:["'`[])?(?:main|temp)(?:["'`\]])?\.[^.]+$/i.test(args[0].trim()) &&
      !(
        state.args.length > args.length &&
        typeof state.args[0] === "string" &&
        typeof state.args[1] === "string" &&
        (!state.args[1].includes(".") && !state.args[0].includes("."))
      );

    if (args.length === 2) {
      if (hasDottedArg0 && isNumericLimit(args[1])) {
        effectiveParamMapping = ["table", "limit"];
      } else if (hasDottedArg0 && isCondArg(args[1])) {
        effectiveParamMapping = ["table", "conditions"];
      } else if (typeof args[1] === "string") {
        effectiveParamMapping = ["table", "groupByColumn"];
      }
    } else if (args.length >= 3) {
      const isPlainColArg = (v: unknown): boolean =>
        typeof v === "string" &&
        v.trim() !== "" &&
        !isWhereString(v) &&
        !isUnsafeWhereString(v) &&
        !isStatWord(v) &&
        !isOrderByWord(v) &&
        !isOrderDirWord(v) &&
        !isNumericLimit(v);
      const isColOrKeywordArg = (v: unknown): boolean =>
        typeof v === "string" &&
        v.trim() !== "" &&
        !isWhereString(v) &&
        !isUnsafeWhereString(v) &&
        !isOrderDirWord(v) &&
        !isNumericLimit(v);
      const isDottedTableAndGroupAt0 =
        hasDottedArg0 &&
        (typeof args[1] !== "string" ||
          isWhereString(args[1]) ||
          isUnsafeWhereString(args[1]) ||
          isNumericLimit(args[1]) ||
          isOrderDirWord(args[1]) ||
          (isOrderByWord(args[1]) &&
            (isOrderDirWord(args[2]) ||
              isNumericLimit(args[2]) ||
              isCondArg(args[2]))) ||
          (isCountStatWord(args[1]) &&
            (isOrderByWord(args[2]) ||
              isOrderDirWord(args[2]) ||
              isNumericLimit(args[2]) ||
              isCondArg(args[2]))));
      const hasCanonicalStatAt3 =
        !isDottedTableAndGroupAt0 &&
        args.length >= 4 &&
        typeof args[1] === "string" &&
        typeof args[2] === "string" &&
        isStatWord(args[3]) &&
        (!isStatWord(args[2]) || isStatWord(args[1]));
      const isStatAt2GroupAt3 =
        !isDottedTableAndGroupAt0 &&
        !hasCanonicalStatAt3 &&
        args.length >= 4 &&
        typeof args[1] === "string" &&
        isStatWord(args[2]) &&
        (isPlainColArg(args[3]) ||
          (!hasDottedArg0 &&
            !isCountStatWord(args[2]) &&
            isColOrKeywordArg(args[3])));
      const isStatAt1ColsAt2And3 =
        !isDottedTableAndGroupAt0 &&
        !hasCanonicalStatAt3 &&
        args.length >= 4 &&
        isStatWord(args[1]) &&
        (isPlainColArg(args[2]) ||
          args[2] === "*" ||
          args[2] === "1" ||
          isColOrKeywordArg(args[2])) &&
        (isPlainColArg(args[3]) ||
          (!hasDottedArg0 &&
            !isCountStatWord(args[1]) &&
            isColOrKeywordArg(args[3])));
      const isStatAt1GroupAt2Only =
        !isDottedTableAndGroupAt0 &&
        !hasCanonicalStatAt3 &&
        args.length >= 3 &&
        !isStatAt1ColsAt2And3 &&
        isStatWord(args[1]) &&
        (hasDottedArg0 || isCountStatWord(args[1])) &&
        isPlainColArg(args[2]);

      const thirdIsOption =
        !isDottedTableAndGroupAt0 &&
        !hasCanonicalStatAt3 &&
        !isStatAt2GroupAt3 &&
        !isStatAt1ColsAt2And3 &&
        !isStatAt1GroupAt2Only &&
        typeof args[1] === "string" &&
        (isStatWord(args[2]) ||
          isOrderByWord(args[2]) ||
          isOrderDirWord(args[2]) ||
          isNumericLimit(args[2]) ||
          isCondArg(args[2]));

      const mapping: string[] = isDottedTableAndGroupAt0
        ? ["table"]
        : isStatAt2GroupAt3
          ? ["table", "valueColumn", "stat", "groupByColumn"]
          : isStatAt1ColsAt2And3
            ? ["table", "stat", "valueColumn", "groupByColumn"]
            : isStatAt1GroupAt2Only
              ? ["table", "stat", "groupByColumn"]
              : thirdIsOption
                ? ["table", "groupByColumn"]
                : ["table", "valueColumn", "groupByColumn"];
      const startIdx = isDottedTableAndGroupAt0
        ? 1
        : isStatAt2GroupAt3 || isStatAt1ColsAt2And3
          ? 4
          : isStatAt1GroupAt2Only
            ? 3
            : thirdIsOption
              ? 2
              : 3;
      const fallbackOrder = [
        "stat",
        "conditions",
        "orderBy",
        "orderDirection",
        "limit",
      ];

      for (let i = startIdx; i < args.length; i++) {
        const arg = args[i];
        if (isRecord(arg) && hasGroupOption(arg)) {
          break;
        }
        if (isNumericLimit(arg) && !mapping.includes("limit")) {
          mapping.push("limit");
        } else if (isCondArg(arg) && !mapping.includes("conditions")) {
          mapping.push("conditions");
        } else if (isStatWord(arg) && !mapping.includes("stat")) {
          mapping.push("stat");
        } else if (isOrderByWord(arg) && !mapping.includes("orderBy")) {
          mapping.push("orderBy");
        } else if (isOrderDirWord(arg) && !mapping.includes("orderDirection")) {
          mapping.push("orderDirection");
        } else {
          const nextKey = fallbackOrder.find((k) => !mapping.includes(k));
          if (nextKey !== undefined) {
            mapping.push(nextKey);
          }
        }
      }
      effectiveParamMapping = mapping;
    }
  }

  if (
    methodName === "statsHistogram" ||
    scopedKey === "stats.statsHistogram" ||
    methodName === "histogram" ||
    scopedKey === "stats.histogram"
  ) {
    const isWhereString = (v: unknown): boolean =>
      typeof v === "string" &&
      !/[;]|--|\/\*/.test(v) &&
      (/[=<>!]|\s+(?:is|in|like|glob|between|and|or|not)\s+|\s+null\b/i.test(v) ||
        (v.trim().startsWith("{") && v.trim().endsWith("}")) ||
        (v.trim().startsWith("[") && v.trim().endsWith("]")));
    const isUnsafeWhereString = (v: unknown): boolean =>
      typeof v === "string" && /[;]|--|\/\*/.test(v);
    const isBucketNum = (v: unknown): boolean =>
      (typeof v === "number" && Number.isFinite(v)) ||
      typeof v === "bigint" ||
      (typeof v === "string" &&
        v.trim() !== "" &&
        !/^0[xbo]/i.test(v.trim()) &&
        Number.isFinite(Number(v.trim())));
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
        !isUnsafeWhereString(args[2]) &&
        !isBucketNum(args[2]);
      const isSchemaWithRecord =
        isRecord(args[2]) &&
        (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
          ["main", "temp"].includes(cleanArg1.toLowerCase()) ||
          (!("operator" in args[2]) &&
            !("op" in args[2]) &&
            !("value" in args[2]) &&
            !("val" in args[2]) &&
            !("values" in args[2]) &&
            ("column" in args[2] ||
              "columnName" in args[2] ||
              "column_name" in args[2] ||
              "col" in args[2] ||
              "field" in args[2] ||
              "valueColumn" in args[2] ||
              "value_column" in args[2] ||
              "targetColumn" in args[2] ||
              "target_column" in args[2])));
      const isSwappedMainOrTemp =
        !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
        ["main", "temp"].includes(cleanArg1.toLowerCase());
      if (
        cleanArg0 !== "" &&
        !isWhereString(args[0]) &&
        !isUnsafeWhereString(args[0]) &&
        !isBucketNum(args[0]) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !isWhereString(args[1]) &&
        !isUnsafeWhereString(args[1]) &&
        !isBucketNum(args[1]) &&
        (thirdIsCol || isSchemaWithRecord)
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
        !isUnsafeWhereString(args[0]) &&
        !isBucketNum(args[0]) &&
        (thirdIsCol || isSchemaWithRecord)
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
      args.length >= 2 &&
      typeof args[0] === "string" &&
      args[0].includes(".") &&
      (isBucketNum(args[1]) ||
        isWhereString(args[1]) ||
        isUnsafeWhereString(args[1]) ||
        Array.isArray(args[1]) ||
        isRecord(args[1]) ||
        isSetOrMap(args[1]))
    ) {
      effectiveParamMapping =
        isWhereString(args[1]) ||
        isUnsafeWhereString(args[1]) ||
        Array.isArray(args[1]) ||
        isRecord(args[1]) ||
        isSetOrMap(args[1])
          ? ["table", "conditions", "buckets"]
          : ["table", "buckets", "conditions"];
    } else if (
      args.length >= 3 &&
      (Array.isArray(args[2]) ||
        isRecord(args[2]) ||
        isSetOrMap(args[2]) ||
        isWhereString(args[2]) ||
        isUnsafeWhereString(args[2]))
    ) {
      effectiveParamMapping = ["table", "column", "conditions", "buckets"];
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
