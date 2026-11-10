/**
 * db-mcp - Window Lag/Lead Positional Normalizer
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

export function normalizeWindowLagLead(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "windowLagLead" ||
    scopedKey === "stats.windowLagLead" ||
    methodName === "lagLead" ||
    scopedKey === "stats.lagLead" ||
    methodName === "lag" ||
    scopedKey === "stats.lag" ||
    methodName === "lead" ||
    scopedKey === "stats.lead" ||
    methodName === "windowLag" ||
    scopedKey === "stats.windowLag" ||
    methodName === "windowLead" ||
    scopedKey === "stats.windowLead"
  ) {
    const isDirectionArg = (v: unknown): boolean =>
      typeof v === "string" &&
      /^(lag|lead)$/i.test(
        v
          .trim()
          .replace(/^["'`]|["'`]$/g, "")
          .trim(),
      );

    let didSplitDottedLagLeadArg0 = false;
    if (args.length >= 1 && typeof args[0] === "string") {
      const split0 = splitUnquotedDottedWindowTarget(args[0], true);
      const cleanArg0 = args[0]
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const cleanArg1 =
        typeof args[1] === "string"
          ? args[1].replace(/^["'`[]|["'`\]]$/g, "").trim()
          : "";
      if (split0 !== null) {
        const cleanSplit0Table = split0.table
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim()
          .toLowerCase();
        const hasColKeyInArg1 =
          isRecord(args[1]) &&
          ("column" in args[1] ||
            "valueColumn" in args[1] ||
            "value_column" in args[1] ||
            "targetColumn" in args[1] ||
            "target_column" in args[1] ||
            "col" in args[1] ||
            "columnName" in args[1] ||
            "column_name" in args[1] ||
            "field" in args[1]);
        const hasOrderKeyInArg2 =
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
            "sort_column" in args[2]);
        if (
          !["main", "temp"].includes(cleanSplit0Table) &&
          ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
          args.length >= 3
        ) {
          const rawTbl = split0.table.trim();
          const combinedTbl =
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
            /^["'`[].*["'`\]]$/.test(rawTbl)
              ? `${cleanArg1}.${rawTbl}`
              : `"${cleanArg1}"."${rawTbl.replace(/"/g, '""')}"`;
          args = [combinedTbl, split0.column, ...args.slice(2)];
          didSplitDottedLagLeadArg0 = true;
        } else if (
          !["main", "temp"].includes(cleanSplit0Table) &&
          (args.length === 1 ||
            (args.length === 2 && !hasColKeyInArg1) ||
            (args.length >= 3 &&
              (hasWindowOrderModifier(args[1]) ||
                isDirectionArg(args[2]) ||
                isWindowDirectionOnly(args[2]) ||
                isWindowNumericArg(args[2]) ||
                isWindowWhereString(args[2]) ||
                isWindowStringArray(args[2]) ||
                (isRecord(args[2]) && !hasOrderKeyInArg2))))
        ) {
          args = [split0.table, split0.column, ...args.slice(1)];
          didSplitDottedLagLeadArg0 = true;
        }
      } else if (typeof args[1] === "string") {
        const split1 = splitUnquotedDottedWindowTarget(args[1], true);
        if (split1 !== null) {
          const cleanSplit1Table = split1.table
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim();
          if (
            hasWindowOrderModifier(split1.column) &&
            (args.length === 2 ||
              !["main", "temp"].includes(cleanArg0.toLowerCase()))
          ) {
            args = [split1.table, args[0], split1.column, ...args.slice(2)];
            didSplitDottedLagLeadArg0 = true;
          } else if (
            cleanArg0 !== "" &&
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
            cleanArg0.toLowerCase() !== cleanSplit1Table.toLowerCase() &&
            !isDirectionArg(args[0]) &&
            !isWindowDirectionOnly(args[0]) &&
            !isWindowNumericArg(args[0]) &&
            !isWindowWhereString(args[0]) &&
            !hasWindowOrderModifier(args[0]) &&
            !(
              args.length >= 4 &&
              typeof args[2] === "string" &&
              typeof args[3] === "string" &&
              (hasWindowOrderModifier(args[3]) ||
                isDirectionArg(args[4]) ||
                (args.length >= 5 && isWindowNumericArg(args[4])))
            ) &&
            (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
              (args.length >= 3 && !hasWindowOrderModifier(split1.column)))
          ) {
            const rawTbl = split1.table.trim();
            const combinedTbl =
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
              /^["'`[].*["'`\]]$/.test(rawTbl)
                ? `${cleanArg0}.${rawTbl}`
                : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
            args = [combinedTbl, split1.column, ...args.slice(2)];
            didSplitDottedLagLeadArg0 = true;
          }
        } else if (
          args.length >= 3 &&
          ["main", "temp"].includes(cleanArg0.toLowerCase()) &&
          typeof args[2] === "string"
        ) {
          const split2 = splitUnquotedDottedWindowTarget(args[2], true);
          if (split2 !== null && hasWindowOrderModifier(split2.column)) {
            args = [
              `${cleanArg0}.${split2.table}`,
              args[1],
              split2.column,
              ...args.slice(3),
            ];
            didSplitDottedLagLeadArg0 = true;
          }
        }
      } else if (args.length >= 2 && isWindowStringArray(args[1])) {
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
          args = [splitArr1.table, args[0], normalizedArr1, ...args.slice(2)];
          didSplitDottedLagLeadArg0 = true;
        }
      }
    }

    if (
      !didSplitDottedLagLeadArg0 &&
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
      const hasColInOptsAt2 =
        args.length === 3 &&
        isRecord(args[2]) &&
        ("column" in args[2] ||
          "valueColumn" in args[2] ||
          "value_column" in args[2] ||
          "targetColumn" in args[2] ||
          "target_column" in args[2] ||
          "col" in args[2] ||
          "columnName" in args[2] ||
          "column_name" in args[2] ||
          "field" in args[2]);
      const hasOrderInOptsAt3 =
        args.length === 4 &&
        typeof args[2] === "string" &&
        isRecord(args[3]) &&
        ("orderBy" in args[3] ||
          "order_by" in args[3] ||
          "order" in args[3] ||
          "sort" in args[3] ||
          "sortBy" in args[3] ||
          "sort_by" in args[3] ||
          "orderColumn" in args[3] ||
          "order_column" in args[3] ||
          "sortColumn" in args[3] ||
          "sort_column" in args[3]) &&
        ("partitionBy" in args[3] ||
          "partition_by" in args[3] ||
          "partition" in args[3] ||
          "partitionColumn" in args[3] ||
          "partition_column" in args[3] ||
          "groupBy" in args[3] ||
          "group_by" in args[3] ||
          "groupColumn" in args[3] ||
          "group_column" in args[3]);
      const hasExtraPartitionInRest =
        args.length >= 5 &&
        typeof args[2] === "string" &&
        typeof args[3] === "string" &&
        ((typeof args[4] === "string" && hasWindowOrderModifier(args[4])) ||
          (hasWindowOrderModifier(args[3]) &&
            args
              .slice(4)
              .some(
                (a) =>
                  typeof a === "string" &&
                  !isDirectionArg(a) &&
                  !isWindowDirectionOnly(a) &&
                  !isWindowNumericArg(a) &&
                  !isWindowWhereString(a),
              ) &&
            (args.slice(4).some((a) => isWindowStringArray(a)) ||
              args
                .slice(4)
                .filter(
                  (a) =>
                    isWindowNumericArg(a) ||
                    typeof a === "boolean" ||
                    a === null,
                ).length >= 2)));
      const hasColOrOptsAt2 =
        (args.length >= 4 && typeof args[2] === "string") || isRecord(args[2]);
      if (
        (isMainOrTemp ||
          (isSchemaId &&
            (hasColInOptsAt2 ||
              hasOrderInOptsAt3 ||
              hasExtraPartitionInRest))) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !hasWindowOrderModifier(args[1]) &&
        !isWindowDirectionOnly(args[1]) &&
        !isWindowWhereString(args[1]) &&
        !isWindowNumericArg(args[1]) &&
        !isDirectionArg(args[1]) &&
        hasColOrOptsAt2
      ) {
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      } else if (
        (isSwappedMainOrTemp ||
          (!isSchemaId &&
            isSchemaId1 &&
            (hasColInOptsAt2 ||
              hasOrderInOptsAt3 ||
              hasExtraPartitionInRest))) &&
        cleanArg0 !== "" &&
        !hasWindowOrderModifier(args[0]) &&
        !isWindowDirectionOnly(args[0]) &&
        !isWindowWhereString(args[0]) &&
        !isWindowNumericArg(args[0]) &&
        !isDirectionArg(args[0]) &&
        hasColOrOptsAt2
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
      isRecord(args[3]) &&
      ("orderBy" in args[3] ||
        "order_by" in args[3] ||
        "order" in args[3] ||
        "sort" in args[3] ||
        "sortBy" in args[3] ||
        "sort_by" in args[3] ||
        "orderColumn" in args[3] ||
        "order_column" in args[3] ||
        "sortColumn" in args[3] ||
        "sort_column" in args[3]) &&
      !(
        "partitionBy" in args[3] ||
        "partition_by" in args[3] ||
        "partition" in args[3] ||
        "partitionColumn" in args[3] ||
        "partition_column" in args[3] ||
        "groupBy" in args[3] ||
        "group_by" in args[3] ||
        "groupColumn" in args[3] ||
        "group_column" in args[3]
      );

    const isSwappedPartitionOrder =
      args.length >= 4 &&
      typeof args[2] === "string" &&
      !isWindowNumericArg(args[2]) &&
      !isWindowWhereString(args[2]) &&
      !isDirectionArg(args[2]) &&
      !hasWindowOrderModifier(args[2]) &&
      !isWindowDirectionOnly(args[2]) &&
      ((typeof args[3] === "string" &&
        !isWindowNumericArg(args[3]) &&
        !isWindowWhereString(args[3]) &&
        !isDirectionArg(args[3]) &&
        hasWindowOrderModifier(args[3])) ||
        (args.length === 4 && hasOrderByOption));

    const dynamicMapping: string[] = isSwappedPartitionOrder
      ? ["table", "column", "partitionBy", "orderBy"]
      : ["table", "column", "orderBy"];
    const startIdx = isSwappedPartitionOrder ? 4 : 3;
    const orderArg = args[isSwappedPartitionOrder ? 3 : 2];
    const restKeys = [
      "direction",
      "offset",
      "defaultValue",
      "partitionBy",
      "selectColumns",
      "conditions",
      "limit",
      "pageOffset",
    ];

    for (let i = startIdx; i < args.length; i++) {
      const arg = args[i];
      if (isDirectionArg(arg) && !dynamicMapping.includes("direction")) {
        dynamicMapping.push("direction");
      } else if (
        canAppendWindowOrderDirection(orderArg, arg) &&
        !dynamicMapping.includes("orderDirection")
      ) {
        dynamicMapping.push("orderDirection");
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
        (typeof arg === "boolean" || arg === null) &&
        !dynamicMapping.includes("defaultValue")
      ) {
        dynamicMapping.push("defaultValue");
      } else if (isWindowNumericArg(arg)) {
        if (
          dynamicMapping.includes("selectColumns") ||
          dynamicMapping.includes("conditions")
        ) {
          if (!dynamicMapping.includes("limit")) {
            dynamicMapping.push("limit");
          } else if (!dynamicMapping.includes("pageOffset")) {
            dynamicMapping.push("pageOffset");
          } else if (!dynamicMapping.includes("offset")) {
            dynamicMapping.push("offset");
          } else if (!dynamicMapping.includes("defaultValue")) {
            dynamicMapping.push("defaultValue");
          }
        } else if (!dynamicMapping.includes("offset")) {
          dynamicMapping.push("offset");
        } else if (!dynamicMapping.includes("defaultValue")) {
          dynamicMapping.push("defaultValue");
        } else if (!dynamicMapping.includes("limit")) {
          dynamicMapping.push("limit");
        } else if (!dynamicMapping.includes("pageOffset")) {
          dynamicMapping.push("pageOffset");
        }
      } else if (typeof arg === "string") {
        if (
          dynamicMapping.includes("offset") &&
          !dynamicMapping.includes("defaultValue")
        ) {
          dynamicMapping.push("defaultValue");
        } else if (!dynamicMapping.includes("partitionBy")) {
          dynamicMapping.push("partitionBy");
        } else if (!dynamicMapping.includes("defaultValue")) {
          dynamicMapping.push("defaultValue");
        } else if (!dynamicMapping.includes("selectColumns")) {
          dynamicMapping.push("selectColumns");
        } else if (!dynamicMapping.includes("conditions")) {
          dynamicMapping.push("conditions");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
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
