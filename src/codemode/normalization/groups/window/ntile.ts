/**
 * db-mcp - Window Ntile Positional Normalizer
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isBinaryOrDateValue } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";
import {
  hasWindowOrderByProp,
  hasWindowOrderModifier,
  isWindowDirectionWithNulls,
  isWindowNumericArg,
  isWindowStringArray,
  isWindowWhereString,
  splitUnquotedDottedWindowTarget,
} from "./helpers.js";

export function normalizeWindowNtilePrePass(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey?: string,
): void {
  const { args } = state;
  if (
    (methodName === "windowNtile" || scopedKey === "stats.windowNtile") &&
    args.length >= 4 &&
    typeof args[2] === "string" &&
    typeof args[3] === "string" &&
    !/\b(asc|desc)\b/i.test(args[2]) &&
    !isWindowDirectionWithNulls(args[3])
  ) {
    state.effectiveParamMapping = ["table", "buckets", "partitionBy", "orderBy"];
  }
}

export function normalizeWindowNtile(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "windowNtile" ||
    scopedKey === "stats.windowNtile" ||
    methodName === "ntile" ||
    scopedKey === "stats.ntile"
  ) {
    if (args.length >= 2 && isWindowNumericArg(args[0])) {
      if (
        args.length === 2 &&
        isRecord(args[1]) &&
        !isBinaryOrDateValue(args[1])
      ) {
        args = [{ buckets: args[0], ...args[1] }];
      } else if (
        args.length >= 3 &&
        typeof args[1] === "string" &&
        !isWindowNumericArg(args[1]) &&
        typeof args[2] === "string" &&
        !isWindowNumericArg(args[2]) &&
        !isWindowWhereString(args[2]) &&
        !isWindowDirectionWithNulls(args[2])
      ) {
        args = [args[1], args[2], args[0], ...args.slice(3)];
      } else if (typeof args[1] === "string" || isWindowStringArray(args[1])) {
        args = [args[1], args[0], ...args.slice(2)];
      }
    }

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
      }
    }

    if (
      args.length >= 2 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string"
    ) {
      const clean0 = args[0]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const clean1 = args[1]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const isSchemaId0 =
        ["main", "temp"].includes(clean0.toLowerCase()) ||
        (!args[0].includes(".") &&
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(clean0) &&
          !isWindowDirectionWithNulls(args[0]) &&
          !isWindowWhereString(args[0]) &&
          !isWindowNumericArg(args[0]));
      const isSchemaId1 =
        ["main", "temp"].includes(clean1.toLowerCase()) ||
        (!args[1].includes(".") &&
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(clean1) &&
          !isWindowDirectionWithNulls(args[1]) &&
          !isWindowWhereString(args[1]) &&
          !isWindowNumericArg(args[1]));
      if (isSchemaId0) {
        const split1 = splitUnquotedDottedWindowTarget(args[1], true);
        if (
          split1 !== null &&
          !["main", "temp"].includes(
            split1.table
              .replace(/^["'`[]|["'`\]]$/g, "")
              .trim()
              .toLowerCase(),
          )
        ) {
          args = [`${clean0}.${split1.table}`, split1.column, ...args.slice(2)];
        }
      } else if (isSchemaId1) {
        const split0 = splitUnquotedDottedWindowTarget(args[0], true);
        if (
          split0 !== null &&
          !["main", "temp"].includes(
            split0.table
              .replace(/^["'`[]|["'`\]]$/g, "")
              .trim()
              .toLowerCase(),
          )
        ) {
          args = [`${clean1}.${split0.table}`, split0.column, ...args.slice(2)];
        }
      }
    }

    if (args.length >= 1 && typeof args[0] === "string") {
      const split0 = splitUnquotedDottedWindowTarget(args[0], true);
      if (
        split0 !== null &&
        !["main", "temp"].includes(
          split0.table
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
            .toLowerCase(),
        ) &&
        (hasWindowOrderModifier(split0.column) ||
          args.length === 1 ||
          (args.length === 2 &&
            (isWindowNumericArg(args[1]) ||
              (isRecord(args[1]) && !hasWindowOrderByProp(args[1])))) ||
          (args.length >= 3 &&
            isWindowNumericArg(args[1]) &&
            (isWindowDirectionWithNulls(args[2]) ||
              isWindowNumericArg(args[2]) ||
              isWindowStringArray(args[2]) ||
              isWindowWhereString(args[2]) ||
              (isRecord(args[2]) && !hasWindowOrderByProp(args[2])))) ||
          (args.length >= 2 && isWindowDirectionWithNulls(args[1])))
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
      const hasColOrOptsAt2 =
        typeof args[2] === "string" ||
        isWindowNumericArg(args[2]) ||
        isWindowStringArray(args[2]) ||
        isRecord(args[2]);
      const isKnownSchema = ["main", "temp"].includes(cleanArg0.toLowerCase());
      const isSwappedMainOrTemp =
        !isKnownSchema &&
        ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !cleanArg0.includes(".");
      const isCustomSchemaWithFullNtile =
        cleanArg0 !== "" &&
        !isWindowWhereString(args[0]) &&
        !isWindowNumericArg(args[0]) &&
        !/\b(asc|desc|nulls)\b/i.test(args[0]) &&
        ((args.length === 3 &&
          isRecord(args[2]) &&
          hasWindowOrderByProp(args[2]) &&
          ("buckets" in args[2] ||
            "numBuckets" in args[2] ||
            "num_buckets" in args[2] ||
            "tiles" in args[2] ||
            "bucketCount" in args[2] ||
            "bucket_count" in args[2] ||
            "ntiles" in args[2] ||
            "quantiles" in args[2] ||
            "groups" in args[2] ||
            "n" in args[2])) ||
          (args.length >= 5 &&
            isWindowNumericArg(args[2]) &&
            typeof args[3] === "string" &&
            !isWindowNumericArg(args[3]) &&
            typeof args[4] === "string" &&
            !isWindowNumericArg(args[4]) &&
            !isWindowWhereString(args[4])));
      if (
        (isKnownSchema || isCustomSchemaWithFullNtile) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !/\b(asc|desc|nulls)\b/i.test(args[1]) &&
        !isWindowWhereString(args[1]) &&
        !isWindowNumericArg(args[1]) &&
        hasColOrOptsAt2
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
        !/\b(asc|desc|nulls)\b/i.test(args[0]) &&
        !isWindowWhereString(args[0]) &&
        !isWindowNumericArg(args[0]) &&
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

    const hasOrderByOptionAt = (idx: number): boolean =>
      isRecord(args[idx]) &&
      hasWindowOrderByProp(args[idx]) &&
      !(
        "partitionBy" in args[idx] ||
        "partition_by" in args[idx] ||
        "partition" in args[idx] ||
        "partitionColumn" in args[idx] ||
        "partition_column" in args[idx] ||
        "groupBy" in args[idx] ||
        "group_by" in args[idx] ||
        "groupColumn" in args[idx] ||
        "group_column" in args[idx]
      );

    let dynamicMapping: string[];
    let startIdx: number;
    if (
      args.length >= 3 &&
      ((typeof args[1] === "string" && !isWindowNumericArg(args[1])) ||
        isWindowStringArray(args[1])) &&
      isWindowNumericArg(args[2])
    ) {
      if (
        args.length >= 4 &&
        typeof args[1] === "string" &&
        typeof args[3] === "string" &&
        !isWindowNumericArg(args[3]) &&
        hasWindowOrderModifier(args[3]) &&
        !hasWindowOrderModifier(args[1]) &&
        !isWindowDirectionWithNulls(args[1])
      ) {
        dynamicMapping = ["table", "partitionBy", "buckets", "orderBy"];
        startIdx = 4;
      } else {
        dynamicMapping = ["table", "orderBy", "buckets"];
        startIdx = 3;
      }
    } else if (
      args.length >= 4 &&
      typeof args[1] === "string" &&
      !isWindowNumericArg(args[1]) &&
      isWindowDirectionWithNulls(args[2]) &&
      !hasWindowOrderModifier(args[1]) &&
      isWindowNumericArg(args[3])
    ) {
      dynamicMapping = ["table", "orderBy", "direction", "buckets"];
      startIdx = 4;
    } else if (
      args.length >= 4 &&
      typeof args[1] === "string" &&
      !isWindowNumericArg(args[1]) &&
      ((typeof args[2] === "string" && !isWindowNumericArg(args[2])) ||
        isWindowStringArray(args[2])) &&
      isWindowNumericArg(args[3])
    ) {
      dynamicMapping = ["table", "partitionBy", "orderBy", "buckets"];
      startIdx = 4;
    } else if (
      args.length === 3 &&
      ((typeof args[1] === "string" && !isWindowNumericArg(args[1])) ||
        isWindowStringArray(args[1])) &&
      isRecord(args[2])
    ) {
      dynamicMapping = ["table", "orderBy"];
      startIdx = 2;
    } else if (
      args.length === 4 &&
      typeof args[1] === "string" &&
      !isWindowNumericArg(args[1]) &&
      typeof args[2] === "string" &&
      !isWindowNumericArg(args[2]) &&
      isRecord(args[3])
    ) {
      if (isWindowDirectionWithNulls(args[2]) && !hasWindowOrderModifier(args[1])) {
        dynamicMapping = ["table", "orderBy", "direction"];
      } else {
        const isSwappedStrings =
          !hasWindowOrderModifier(args[1]) &&
          !isWindowDirectionWithNulls(args[1]) &&
          hasWindowOrderModifier(args[2]);
        dynamicMapping = isSwappedStrings
          ? ["table", "partitionBy", "orderBy"]
          : ["table", "orderBy", "partitionBy"];
      }
      startIdx = 3;
    } else if (
      args.length === 3 &&
      isWindowNumericArg(args[1]) &&
      isRecord(args[2])
    ) {
      dynamicMapping = ["table", "buckets"];
      startIdx = 2;
    } else if (
      args.length >= 4 &&
      isWindowNumericArg(args[1]) &&
      typeof args[2] === "string" &&
      !isWindowNumericArg(args[2]) &&
      !hasWindowOrderModifier(args[2]) &&
      !isWindowDirectionWithNulls(args[2]) &&
      ((typeof args[3] === "string" &&
        !isWindowNumericArg(args[3]) &&
        hasWindowOrderModifier(args[3])) ||
        (args.length === 4 && hasOrderByOptionAt(3)))
    ) {
      dynamicMapping = ["table", "buckets", "partitionBy", "orderBy"];
      startIdx = 4;
    } else {
      dynamicMapping = ["table", "buckets", "orderBy"];
      startIdx = 3;
    }

    const orderIdx = dynamicMapping.indexOf("orderBy");
    const orderArg = orderIdx >= 0 ? args[orderIdx] : undefined;
    const restKeys = [
      "buckets",
      "partitionBy",
      "selectColumns",
      "limit",
      "offset",
      "conditions",
    ];

    for (let i = startIdx; i < args.length; i++) {
      const arg = args[i];
      if (isWindowNumericArg(arg)) {
        if (!dynamicMapping.includes("buckets")) {
          dynamicMapping.push("buckets");
        } else if (!dynamicMapping.includes("limit")) {
          dynamicMapping.push("limit");
        } else if (!dynamicMapping.includes("offset")) {
          dynamicMapping.push("offset");
        }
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
        isWindowDirectionWithNulls(arg) &&
        !hasWindowOrderModifier(orderArg) &&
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
        !dynamicMapping.includes("selectColumns")
      ) {
        dynamicMapping.push("selectColumns");
      } else if (!dynamicMapping.includes("conditions")) {
        dynamicMapping.push("conditions");
      } else if (!isRecord(arg)) {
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
