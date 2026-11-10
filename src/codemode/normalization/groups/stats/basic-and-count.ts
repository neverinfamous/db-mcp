/**
 * db-mcp - Stats Basic and Count Positional Normalizer
 */

import { isRecord } from "../../../../utils/type-guards.js";
import type { PositionalNormalizationState } from "../../types.js";

export function normalizeStatsBasicAndCount(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;
  const { result } = state;

  if (
    methodName === "statsBasic" ||
    scopedKey === "stats.statsBasic" ||
    methodName === "basic" ||
    scopedKey === "stats.basic" ||
    methodName === "average" ||
    scopedKey === "stats.average"
  ) {
    const isWhereString = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      if (
        (trimmed.startsWith("[") &&
          trimmed.endsWith("]") &&
          (trimmed.includes("{") || trimmed === "[]")) ||
        (trimmed.startsWith("{") && trimmed.endsWith("}"))
      ) {
        return true;
      }
      return (
        !/^["'`[].*["'`\]]$/.test(trimmed) &&
        (/[=<>!;]|--|\/\*|\b(?:is|not|in|like|glob|between|and|or|null)\b/i.test(
          trimmed,
        ))
      );
    };
    const isSetVal = (v: unknown): v is Iterable<unknown> =>
      v instanceof Set || Object.prototype.toString.call(v) === "[object Set]";
    const isMapVal = (v: unknown): boolean =>
      v instanceof Map || Object.prototype.toString.call(v) === "[object Map]";
    const unwrapSingleStr = (v: unknown): unknown => {
      if (Array.isArray(v) && v.length === 1 && typeof v[0] === "string") {
        return v[0];
      }
      if (isSetVal(v)) {
        const arr = Array.from(v);
        if (arr.length === 1 && typeof arr[0] === "string") return arr[0];
      }
      return v;
    };
    args = args.map(unwrapSingleStr);
    const isColOptionObj = (v: unknown): boolean =>
      isRecord(v) &&
      !isSetVal(v) &&
      !isMapVal(v) &&
      !(
        "operator" in v ||
        "op" in v ||
        "value" in v ||
        "val" in v ||
        "values" in v
      ) &&
      ("column" in v ||
        "columnName" in v ||
        "column_name" in v ||
        "col" in v ||
        "field" in v ||
        "valueColumn" in v ||
        "value_column" in v ||
        "targetColumn" in v ||
        "target_column" in v);
    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string"
    ) {
      const cleanArg0 = args[0]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawArg0 = args[0].trim();
      const rawArg1 = args[1].trim();
      const cleanArg1 = rawArg1.replace(/^["'`[]|["'`\]]$/g, "").trim();
      const combineSchemaTable = (schemaStr: string, tblRaw: string): string =>
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(tblRaw) ||
        /^["'`[].*["'`\]]$/.test(tblRaw)
          ? `${schemaStr}.${tblRaw}`
          : `"${schemaStr}"."${tblRaw.replace(/"/g, '""')}"`;

      if (
        (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
          (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
            !isWhereString(args[0]))) &&
        cleanArg1 !== "" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !isWhereString(args[1]) &&
        ((typeof args[2] === "string" &&
          args[2].trim() !== "" &&
          !isWhereString(args[2]) &&
          (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
            /^["'`[].*["'`\]]$/.test(args[2].trim()) ||
            !/\s/.test(args[2].trim()))) ||
          (args.length === 3 && isColOptionObj(args[2])))
      ) {
        if (
          !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
          !isColOptionObj(args[2])
        ) {
          Object.defineProperty(result, "_speculativeSchemaCombine", {
            value: true,
            enumerable: false,
            configurable: true,
          });
        }
        args = [combineSchemaTable(cleanArg0, rawArg1), ...args.slice(2)];
      } else if (
        ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        cleanArg0 !== "" &&
        !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
        (!cleanArg0.includes(".") || /^["'`[].*["'`\]]$/.test(rawArg0)) &&
        !isWhereString(args[0]) &&
        ((typeof args[2] === "string" && !isWhereString(args[2])) ||
          (args.length === 3 && isColOptionObj(args[2])))
      ) {
        args = [combineSchemaTable(cleanArg1, rawArg0), ...args.slice(2)];
      } else if (
        args.length === 3 &&
        typeof args[2] === "string" &&
        ["main", "temp"].includes(
          args[2].trim().replace(/^["'`[]|["'`\]]$/g, "").trim().toLowerCase(),
        ) &&
        cleanArg0 !== "" &&
        (!cleanArg0.includes(".") || /^["'`[].*["'`\]]$/.test(rawArg0)) &&
        !isWhereString(args[0]) &&
        !isWhereString(args[1])
      ) {
        const cleanArg2 = args[2]
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim();
        args = [combineSchemaTable(cleanArg2, rawArg0), args[1]];
      }
    }
    if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      args[0].includes(".") &&
      (Array.isArray(args[1]) ||
        isSetVal(args[1]) ||
        isMapVal(args[1]) ||
        (isRecord(args[1]) && !isColOptionObj(args[1])) ||
        isWhereString(args[1]))
    ) {
      effectiveParamMapping = ["table", "conditions"];
    } else if (
      args.length >= 3 &&
      (Array.isArray(args[1]) ||
        isSetVal(args[1]) ||
        isMapVal(args[1]) ||
        (isRecord(args[1]) && !isColOptionObj(args[1])) ||
        isWhereString(args[1])) &&
      typeof args[2] === "string" &&
      !isWhereString(args[2])
    ) {
      effectiveParamMapping = ["table", "conditions", "column"];
    }
  }

  if (
    ((methodName === "count" || scopedKey === "core.count") &&
      groupName !== "vector") ||
    methodName === "statsCount" ||
    scopedKey === "stats.statsCount" ||
    scopedKey === "stats.count"
  ) {
    const isStatsCount =
      methodName === "statsCount" ||
      scopedKey === "stats.statsCount" ||
      scopedKey === "stats.count" ||
      (groupName === "stats" && methodName === "count");
    const isBoolLike = (v: unknown): boolean =>
      typeof v === "boolean" ||
      v === 1 ||
      v === 0 ||
      v === 1n ||
      v === 0n ||
      (typeof v === "string" &&
        /^(?:true|false|1|0|yes|no|on|off)$/i.test(
          v.trim().replace(/^["'`]+|["'`]+$/g, "").trim(),
        ));
    const isWhereString = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      if (
        (trimmed.startsWith("[") &&
          trimmed.endsWith("]") &&
          (trimmed.includes("{") || trimmed === "[]")) ||
        (trimmed.startsWith("{") && trimmed.endsWith("}"))
      ) {
        return true;
      }
      return (
        !/[;]|--|\/\*/.test(v) &&
        /(?:[=<>!]+|\b(?:is|not|in|like|glob|between|and|or)\b)/i.test(v)
      );
    };
    const isUnsafeWhereString = (v: unknown): boolean =>
      typeof v === "string" &&
      (/[;]|--|\/\*/.test(v) ||
        /(?:[=<>!]+|\b(?:is|not|in|like|glob|between|and|or)\b)/i.test(v));
    const isSetVal = (v: unknown): v is Iterable<unknown> =>
      v instanceof Set || Object.prototype.toString.call(v) === "[object Set]";
    const isMapVal = (v: unknown): boolean =>
      v instanceof Map || Object.prototype.toString.call(v) === "[object Map]";
    const unwrapSingleColCandidate = (v: unknown): unknown => {
      if (Array.isArray(v) && v.length === 1) return v[0];
      if (isSetVal(v)) {
        const arr = Array.from(v);
        if (arr.length === 1) return arr[0];
      }
      return v;
    };
    const isColumnLike = (v: unknown): boolean => {
      const candidate = unwrapSingleColCandidate(v);
      if (typeof candidate !== "string") return false;
      const trimmed = candidate.trim();
      if (trimmed === "*") return true;
      if (isWhereString(trimmed) || isBoolLike(trimmed)) return false;
      if (
        (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
        (trimmed.startsWith("`") && trimmed.endsWith("`") && trimmed.length >= 2) ||
        (trimmed.startsWith("[") &&
          trimmed.endsWith("]") &&
          trimmed.length >= 2 &&
          !trimmed.slice(1, -1).includes("[") &&
          !trimmed.slice(1, -1).includes("]") &&
          !trimmed.includes("{") &&
          !trimmed.includes("}"))
      ) {
        return true;
      }
      if (/^[a-zA-Z_.][a-zA-Z0-9_.-]*\.\*$/.test(trimmed)) return true;
      return trimmed !== "." && /^[a-zA-Z_.][a-zA-Z0-9_.-]*$/.test(trimmed);
    };
    const isWhereCond = (v: unknown): boolean =>
      !isColumnLike(v) &&
      (Array.isArray(v) ||
        isRecord(v) ||
        isSetVal(v) ||
        isMapVal(v) ||
        isWhereString(v));
    if (args.length >= 2) {
      if (typeof unwrapSingleColCandidate(args[0]) === "string") {
        args = [unwrapSingleColCandidate(args[0]), ...args.slice(1)];
      }
      if (
        args.length >= 4 &&
        typeof args[0] === "string" &&
        isBoolLike(args[1]) &&
        typeof args[2] === "string" &&
        !isBoolLike(args[2]) &&
        !isWhereString(args[2]) &&
        !isUnsafeWhereString(args[2]) &&
        args.slice(3).some(isColumnLike)
      ) {
        args = [args[0], args[2], args[1], ...args.slice(3)];
      }
      const rawArg0Str = typeof args[0] === "string" ? args[0].trim() : "";
      const cleanArg0 = rawArg0Str.replace(/^["'`[]|["'`\]]$/g, "").trim();
      const cleanArg1 =
        typeof args[1] === "string"
          ? args[1].trim().replace(/^["'`[]|["'`\]]$/g, "").trim()
          : "";
      const lastArg = args[args.length - 1];
      const hasExplicitSchemaOrTableInLastArg =
        args.length >= 3 &&
        isRecord(lastArg) &&
        ("schema" in lastArg ||
          "database" in lastArg ||
          "db" in lastArg ||
          "alias" in lastArg ||
          "table" in lastArg ||
          "tableName" in lastArg ||
          "table_name" in lastArg ||
          "tbl" in lastArg);
      const hasColArgAfterFirstTwo = args.slice(2).some(
        (a) =>
          isColumnLike(a) ||
          (isRecord(a) &&
            ("column" in a ||
              "columnName" in a ||
              "column_name" in a ||
              "col" in a ||
              "field" in a ||
              "valueColumn" in a ||
              "value_column" in a ||
              "targetColumn" in a ||
              "target_column" in a)),
      );
      const isLeadingSchema =
        typeof args[0] === "string" &&
        typeof args[1] === "string" &&
        cleanArg1 !== "" &&
        cleanArg1 !== "*" &&
        cleanArg1 !== "1" &&
        !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        !isBoolLike(args[1]) &&
        !isWhereString(args[1]) &&
        !isUnsafeWhereString(args[1]) &&
        (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
          (args.length >= 3 &&
            !hasExplicitSchemaOrTableInLastArg &&
            cleanArg0 !== "" &&
            cleanArg0 !== "*" &&
            cleanArg0 !== "1" &&
            (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) ||
              (!isStatsCount && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1))) &&
            !isBoolLike(args[0]) &&
            !isWhereString(args[0]) &&
            !isUnsafeWhereString(args[0]) &&
            hasColArgAfterFirstTwo));
      const isSwappedSchema =
        !isLeadingSchema &&
        typeof args[0] === "string" &&
        typeof args[1] === "string" &&
        ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        cleanArg0 !== "" &&
        !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
        (!cleanArg0.includes(".") || /^["'`[].*["'`\]]$/.test(rawArg0Str)) &&
        !isWhereString(args[0]) &&
        !isUnsafeWhereString(args[0]) &&
        (args.length === 2 ||
          isColumnLike(args[2]) ||
          isBoolLike(args[2]) ||
          isWhereCond(args[2]));
      if (isLeadingSchema && isStatsCount) {
        if (
          !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
          !isRecord(args[2])
        ) {
          Object.defineProperty(result, "_speculativeSchemaCombine", {
            value: true,
            enumerable: false,
            configurable: true,
          });
        }
        const rawTbl = (args[1] as string).trim();
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      } else if (isSwappedSchema) {
        const rawTbl = (args[0] as string).trim();
        const combinedTbl =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
          /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg1}.${rawTbl}`
            : `"${cleanArg1}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
      const useSchemaSlot = isLeadingSchema && !isStatsCount;
      const dynamicMapping: string[] = useSchemaSlot
        ? ["schema", "table"]
        : ["table"];
      const hasOtherColumnArg = (excludeIdx: number): boolean =>
        dynamicMapping.includes("column") ||
        args.some(
          (a, idx) =>
            idx > excludeIdx && isColumnLike(a),
        );
      for (let i = useSchemaSlot ? 2 : 1; i < args.length; i++) {
        const arg = args[i];
        const isOneWithoutColumn =
          (arg === 1 ||
            arg === 1n ||
            (typeof arg === "string" &&
              arg.trim().replace(/^["'`]+|["'`]+$/g, "").trim() === "1")) &&
          !hasOtherColumnArg(i);
        if (
          isBoolLike(arg) &&
          !isOneWithoutColumn &&
          !dynamicMapping.includes("distinct")
        ) {
          dynamicMapping.push("distinct");
        } else if (
          (isColumnLike(arg) || isOneWithoutColumn) &&
          !dynamicMapping.includes("column")
        ) {
          if (isStatsCount) {
            args[i] = unwrapSingleColCandidate(arg);
          }
          dynamicMapping.push("column");
        } else if (
          (isWhereCond(arg) || isUnsafeWhereString(arg)) &&
          !dynamicMapping.includes("conditions")
        ) {
          dynamicMapping.push("conditions");
        } else if (isStatsCount) {
          if (!dynamicMapping.includes("column")) {
            dynamicMapping.push("column");
          } else if (!dynamicMapping.includes("distinct")) {
            dynamicMapping.push("distinct");
          } else if (!dynamicMapping.includes("conditions")) {
            dynamicMapping.push("conditions");
          }
        } else if (
          dynamicMapping.includes("column") &&
          !dynamicMapping.includes("distinct")
        ) {
          dynamicMapping.push("distinct");
        } else if (!dynamicMapping.includes("conditions")) {
          dynamicMapping.push("conditions");
        } else if (!dynamicMapping.includes("column")) {
          dynamicMapping.push("column");
        } else if (!dynamicMapping.includes("distinct")) {
          dynamicMapping.push("distinct");
        }
      }
      effectiveParamMapping = dynamicMapping;
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
