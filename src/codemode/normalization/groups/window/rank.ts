/**
 * db-mcp - Window Rank Positional Normalizer
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isBinaryOrDateValue } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";
import {
  canAppendWindowOrderDirection,
  hasWindowOrderModifier,
  isWindowDirectionOnly,
  isWindowNumericArg,
  isWindowStringArray,
  isWindowWhereString,
  splitUnquotedDottedWindowTarget,
} from "./helpers.js";

export function normalizeWindowRank(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    [
      "windowRowNumber",
      "rowNumber",
      "windowDenseRank",
      "denseRank",
      "windowPercentRank",
      "percentRank",
      "windowCumeDist",
      "cumeDist",
    ].includes(methodName)
  ) {
    if (args.length >= 3 && typeof args[2] === "number") {
      effectiveParamMapping = ["table", "orderBy", "limit", "offset"];
    } else if (
      args.length >= 3 &&
      typeof args[2] === "string" &&
      /\b(asc|desc)\b/i.test(args[2]) &&
      typeof args[1] === "string" &&
      !/\b(asc|desc)\b/i.test(args[1])
    ) {
      effectiveParamMapping = ["table", "partitionBy", "orderBy", "limit", "offset"];
    } else {
      effectiveParamMapping = ["table", "orderBy", "partitionBy", "limit", "offset"];
    }
  }

  if (
    methodName === "windowRank" ||
    scopedKey === "stats.windowRank" ||
    methodName === "rank" ||
    scopedKey === "stats.rank" ||
    methodName === "denseRank" ||
    scopedKey === "stats.denseRank" ||
    methodName === "windowDenseRank" ||
    scopedKey === "stats.windowDenseRank" ||
    methodName === "percentRank" ||
    scopedKey === "stats.percentRank" ||
    methodName === "windowPercentRank" ||
    scopedKey === "stats.windowPercentRank" ||
    methodName === "cumeDist" ||
    scopedKey === "stats.cumeDist" ||
    methodName === "windowCumeDist" ||
    scopedKey === "stats.windowCumeDist"
  ) {
    const knownRankTypes = new Set([
      "rank",
      "dense_rank",
      "dense-rank",
      "denserank",
      "dense",
      "percent_rank",
      "percent-rank",
      "percentrank",
      "percent",
      "pct_rank",
      "pct-rank",
      "pctrank",
      "pct",
      "cume_dist",
      "cume-dist",
      "cumedist",
      "cumulative_distribution",
      "cumulative-distribution",
      "cumulativedistribution",
      "cumulative_dist",
      "cumulative-dist",
      "cumulativedist",
      "cumulative",
      "cume",
    ]);
    const isRankTypeArg = (v: unknown): boolean =>
      typeof v === "string" &&
      knownRankTypes.has(
        v
          .trim()
          .replace(/^["'`]|["'`]$/g, "")
          .trim()
          .toLowerCase(),
      );
    const isSpecificRankAlias = [
      "denseRank",
      "windowDenseRank",
      "percentRank",
      "windowPercentRank",
      "cumeDist",
      "windowCumeDist",
    ].includes(methodName);

    let didSplitDottedRankArg0 = false;
    if (isWindowStringArray(args[0])) {
      const arr0 =
        args[0] instanceof Set ||
        Object.prototype.toString.call(args[0]) === "[object Set]"
          ? Array.from(args[0] as Iterable<string>)
          : (args[0] as string[]);
      const rawFirst = (arr0[0] ?? "").trim();
      const firstColOnly = rawFirst.replace(
        /\s+(?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST))\s*$/i,
        "",
      );
      const splitArr0 =
        splitUnquotedDottedWindowTarget(firstColOnly, true) ??
        splitUnquotedDottedWindowTarget(rawFirst, true);
      if (splitArr0 !== null) {
        const splitRawWithUnwrap = splitUnquotedDottedWindowTarget(
          rawFirst,
          true,
        );
        const normalizedArr0 =
          splitUnquotedDottedWindowTarget(rawFirst, false) === null &&
          splitRawWithUnwrap !== null
            ? [splitRawWithUnwrap.column, ...arr0.slice(1)]
            : args[0];
        const cleanArg1 =
          typeof args[1] === "string"
            ? args[1].replace(/^["'`[]|["'`\]]$/g, "").trim()
            : "";
        if (["main", "temp"].includes(cleanArg1.toLowerCase())) {
          args = [
            `${cleanArg1}.${splitArr0.table}`,
            normalizedArr0,
            ...args.slice(2),
          ];
        } else {
          args = [splitArr0.table, normalizedArr0, ...args.slice(1)];
        }
        didSplitDottedRankArg0 = true;
      }
    } else if (
      typeof args[0] === "string" &&
      ["main", "temp"].includes(
        args[0].replace(/^["'`[]|["'`\]]$/g, "").trim().toLowerCase(),
      ) &&
      isWindowStringArray(args[1])
    ) {
      const arr1 =
        args[1] instanceof Set ||
        Object.prototype.toString.call(args[1]) === "[object Set]"
          ? Array.from(args[1] as Iterable<string>)
          : (args[1] as string[]);
      const rawFirst = (arr1[0] ?? "").trim();
      const firstColOnly = rawFirst.replace(
        /\s+(?:(?:ASC|DESC)(?:\s+NULLS\s+(?:FIRST|LAST))?|NULLS\s+(?:FIRST|LAST))\s*$/i,
        "",
      );
      const splitArr1 =
        splitUnquotedDottedWindowTarget(firstColOnly, true) ??
        splitUnquotedDottedWindowTarget(rawFirst, true);
      if (splitArr1 !== null) {
        const splitRawWithUnwrap = splitUnquotedDottedWindowTarget(
          rawFirst,
          true,
        );
        const normalizedArr1 =
          splitUnquotedDottedWindowTarget(rawFirst, false) === null &&
          splitRawWithUnwrap !== null
            ? [splitRawWithUnwrap.column, ...arr1.slice(1)]
            : args[1];
        const cleanSchema = args[0].replace(/^["'`[]|["'`\]]$/g, "").trim();
        args = [
          `${cleanSchema}.${splitArr1.table}`,
          normalizedArr1,
          ...args.slice(2),
        ];
        didSplitDottedRankArg0 = true;
      }
    } else if (args.length >= 1 && typeof args[0] === "string") {
      const split0 = splitUnquotedDottedWindowTarget(args[0], true);
      const cleanArg0 = args[0]
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const cleanArg1 =
        typeof args[1] === "string"
          ? args[1].replace(/^["'`[]|["'`\]]$/g, "").trim()
          : "";
      if (
        split0 !== null &&
        !["main", "temp"].includes(
          split0.table
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase(),
        )
      ) {
        if (["main", "temp"].includes(cleanArg1.toLowerCase())) {
          args = [`${cleanArg1}.${split0.table}`, split0.column, ...args.slice(2)];
          didSplitDottedRankArg0 = true;
        } else if (
          args.length === 1 ||
          isRankTypeArg(args[1]) ||
          isWindowDirectionOnly(args[1]) ||
          isWindowNumericArg(args[1]) ||
          isWindowStringArray(args[1]) ||
          isWindowWhereString(args[1]) ||
          isRecord(args[1]) ||
          hasWindowOrderModifier(split0.column)
        ) {
          args = [split0.table, split0.column, ...args.slice(1)];
          didSplitDottedRankArg0 = true;
        }
      } else if (split0 === null && typeof args[1] === "string") {
        const split1 = splitUnquotedDottedWindowTarget(args[1], true);
        const hasSeparateOrderAfterArg1 =
          args.length >= 3 &&
          (hasWindowOrderModifier(args[2]) ||
            (args.length >= 4 &&
              typeof args[2] === "string" &&
              typeof args[3] === "string" &&
              !isRankTypeArg(args[2]) &&
              !isWindowDirectionOnly(args[2]) &&
              !isWindowNumericArg(args[2]) &&
              !isWindowWhereString(args[2]) &&
              !isRankTypeArg(args[3]) &&
              !isWindowDirectionOnly(args[3]) &&
              !isWindowNumericArg(args[3]) &&
              !isWindowWhereString(args[3]) &&
              !args[3].includes(",") &&
              !args[3].trim().startsWith("[")));
        if (
          split1 !== null &&
          !hasSeparateOrderAfterArg1 &&
          cleanArg0 !== "" &&
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
          cleanArg0.toLowerCase() !==
            split1.table
              .replace(/^["'`[]|["'`\]]$/g, "")
              .trim()
              .toLowerCase() &&
          !isRankTypeArg(args[0]) &&
          !isWindowDirectionOnly(args[0]) &&
          !isWindowNumericArg(args[0]) &&
          !isWindowWhereString(args[0]) &&
          (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
            args.length === 2 ||
            isRankTypeArg(args[2]) ||
            isWindowDirectionOnly(args[2]) ||
            isWindowNumericArg(args[2]) ||
            isWindowStringArray(args[2]) ||
            isWindowWhereString(args[2]) ||
            isRecord(args[2]) ||
            hasWindowOrderModifier(split1.column))
        ) {
          const rawTbl = split1.table.trim();
          const combinedTbl =
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
            /^["'`[].*["'`\]]$/.test(rawTbl)
              ? `${cleanArg0}.${rawTbl}`
              : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
          args = [combinedTbl, split1.column, ...args.slice(2)];
          didSplitDottedRankArg0 = true;
        }
      }
    }

    if (
      !didSplitDottedRankArg0 &&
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
        !isMainOrTemp &&
        ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !cleanArg0.includes(".");
      const isSchemaId =
        cleanArg0 !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0);
      const isSchemaId1 =
        cleanArg1 !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1);
      const hasOrderAt2 =
        typeof args[2] === "string" ||
        isWindowStringArray(args[2]) ||
        (isRecord(args[2]) &&
          ("orderBy" in args[2] ||
            "order_by" in args[2] ||
            "order" in args[2] ||
            "sort" in args[2] ||
            "sortBy" in args[2] ||
            "sort_by" in args[2] ||
            "orderColumn" in args[2] ||
            "order_column" in args[2] ||
            "sortColumn" in args[2] ||
            "sort_column" in args[2] ||
            "rankColumn" in args[2] ||
            "rank_column" in args[2] ||
            "valueColumn" in args[2] ||
            "value_column" in args[2] ||
            "targetColumn" in args[2] ||
            "target_column" in args[2]));
      const hasOrderAndPartitionAt2And3 =
        args.length >= 4 &&
        typeof args[2] === "string" &&
        typeof args[3] === "string" &&
        !isRankTypeArg(args[2]) &&
        !isWindowDirectionOnly(args[2]) &&
        !isWindowNumericArg(args[2]) &&
        !isWindowWhereString(args[2]) &&
        !isRankTypeArg(args[3]) &&
        !isWindowDirectionOnly(args[3]) &&
        !isWindowNumericArg(args[3]) &&
        !isWindowWhereString(args[3]) &&
        !args[3].includes(",") &&
        !args[3].trim().startsWith("[");
      const isCustomSchemaWithOrderAndPartition =
        isSchemaId && hasOrderAndPartitionAt2And3;
      const isSwappedCustomSchemaWithOrderAndPartition =
        !isSchemaId && isSchemaId1 && hasOrderAndPartitionAt2And3;
      if (
        (isMainOrTemp || isCustomSchemaWithOrderAndPartition) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !hasWindowOrderModifier(args[1]) &&
        !isWindowDirectionOnly(args[1]) &&
        !isWindowWhereString(args[1]) &&
        !isWindowNumericArg(args[1]) &&
        !isRankTypeArg(args[1]) &&
        hasOrderAt2
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      } else if (
        (isSwappedMainOrTemp || isSwappedCustomSchemaWithOrderAndPartition) &&
        cleanArg0 !== "" &&
        !hasWindowOrderModifier(args[0]) &&
        !isWindowDirectionOnly(args[0]) &&
        !isWindowWhereString(args[0]) &&
        !isWindowNumericArg(args[0]) &&
        !isRankTypeArg(args[0]) &&
        hasOrderAt2
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
          /^["'`[].*["'`\]]$/.test(rawArg0)
            ? `${cleanArg1}.${rawArg0}`
            : `"${cleanArg1}"."${rawArg0.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }

    const hasOrderByOption =
      isRecord(args[2]) &&
      ("orderBy" in args[2] ||
        "order_by" in args[2] ||
        "order" in args[2] ||
        "sort" in args[2] ||
        "sortBy" in args[2] ||
        "sort_by" in args[2] ||
        "orderColumn" in args[2] ||
        "order_column" in args[2] ||
        "sortColumn" in args[2] ||
        "sort_column" in args[2] ||
        "rankColumn" in args[2] ||
        "rank_column" in args[2] ||
        "valueColumn" in args[2] ||
        "value_column" in args[2] ||
        "targetColumn" in args[2] ||
        "target_column" in args[2]) &&
      !(
        "partitionBy" in args[2] ||
        "partition_by" in args[2] ||
        "partition" in args[2] ||
        "partitionColumn" in args[2] ||
        "partition_column" in args[2] ||
        "groupBy" in args[2] ||
        "group_by" in args[2] ||
        "groupColumn" in args[2] ||
        "group_column" in args[2]
      );

    const isSwappedPartitionOrder =
      args.length >= 3 &&
      typeof args[1] === "string" &&
      !isWindowNumericArg(args[1]) &&
      !isWindowWhereString(args[1]) &&
      !hasWindowOrderModifier(args[1]) &&
      !isWindowDirectionOnly(args[1]) &&
      ((typeof args[2] === "string" &&
        !isWindowNumericArg(args[2]) &&
        !isWindowWhereString(args[2]) &&
        hasWindowOrderModifier(args[2])) ||
        (args.length === 3 && hasOrderByOption));

    const dynamicMapping: string[] = isSwappedPartitionOrder
      ? ["table", "partitionBy", "orderBy"]
      : ["table", "orderBy"];
    const startIdx = isSwappedPartitionOrder ? 3 : 2;
    const orderArg = args[isSwappedPartitionOrder ? 2 : 1];
    const restKeys = [
      "partitionBy",
      "rankType",
      "selectColumns",
      "limit",
      "offset",
      "conditions",
    ];

    for (let i = startIdx; i < args.length; i++) {
      const arg = args[i];
      if (isWindowNumericArg(arg)) {
        if (!dynamicMapping.includes("limit")) {
          dynamicMapping.push("limit");
        } else if (!dynamicMapping.includes("offset")) {
          dynamicMapping.push("offset");
        }
      } else if (isRankTypeArg(arg) && !dynamicMapping.includes("rankType")) {
        dynamicMapping.push("rankType");
      } else if (
        isWindowStringArray(arg) &&
        args.slice(i + 1).some((later) => isWindowStringArray(later)) &&
        !dynamicMapping.includes("partitionBy")
      ) {
        dynamicMapping.push("partitionBy");
      } else if (
        isWindowStringArray(arg) &&
        !dynamicMapping.includes("selectColumns")
      ) {
        dynamicMapping.push("selectColumns");
      } else if (
        (Array.isArray(arg) ||
          (isRecord(arg) && !isBinaryOrDateValue(arg)) ||
          isWindowWhereString(arg)) &&
        !dynamicMapping.includes("conditions")
      ) {
        dynamicMapping.push("conditions");
      } else if (
        canAppendWindowOrderDirection(orderArg, arg) &&
        !dynamicMapping.includes("direction")
      ) {
        dynamicMapping.push("direction");
      } else if (
        typeof arg === "string" &&
        !dynamicMapping.includes("partitionBy")
      ) {
        dynamicMapping.push("partitionBy");
      } else if (
        typeof arg === "string" &&
        !isSpecificRankAlias &&
        !(arg.includes(",") || arg.trim().startsWith("[")) &&
        !dynamicMapping.includes("rankType")
      ) {
        dynamicMapping.push("rankType");
      } else if (
        typeof arg === "string" &&
        !dynamicMapping.includes("selectColumns")
      ) {
        dynamicMapping.push("selectColumns");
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
