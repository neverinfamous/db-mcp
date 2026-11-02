/**
 * db-mcp - JSON Select and Query Positional Normalizers
 */

import { isRecord } from "../../../../utils/type-guards.js";
import type { PositionalNormalizationState } from "../../types.js";

export function normalizeJsonSelectAndQuery(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "select" ||
    scopedKey === "json.select" ||
    (groupName === "json" &&
      (methodName === "query" ||
        methodName === "find" ||
        methodName === "filter" ||
        methodName === "search")) ||
    scopedKey === "json.query"
  ) {
    const isWhereConditionObject = (v: unknown): boolean =>
      isRecord(v) &&
      ("column" in v || "field" in v || "col" in v) &&
      ("operator" in v || "op" in v || "value" in v || "val" in v) &&
      !Object.keys(v).some((k) => k.trim().startsWith("$"));
    const hasUnquotedDot = (ref: string): boolean => {
      let inQuote: string | null = null;
      for (let i = 0; i < ref.length; i++) {
        const ch = ref[i];
        if (inQuote !== null) {
          if (ch === inQuote) {
            if (i + 1 < ref.length && ref[i + 1] === inQuote) {
              i++;
            } else {
              inQuote = null;
            }
          } else if (inQuote === "[" && ch === "]") {
            inQuote = null;
          }
        } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
          inQuote = ch;
        } else if (ch === "." && i > 0 && i < ref.length - 1) {
          return true;
        }
      }
      return false;
    };
    if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string"
    ) {
      const cleanArg0 = args[0]
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      const rawTbl = args[1].trim();
      const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
      if (typeof args[2] === "string") {
        const rawCol = args[2].trim();
        const cleanCol = rawCol.replace(/^["'`[]|["'`\]]$/g, "").trim();
        const isWhereLikeCol =
          /[=<>!]|--|\/\*|;|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(
            rawCol,
          );
        const isSchemaPrefix =
          ["main", "temp"].includes(cleanArg0.toLowerCase()) ||
          ["main", "temp"].includes(cleanArg1.toLowerCase()) ||
          ((/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) ||
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1)) &&
            /^[a-zA-Z_][a-zA-Z0-9_.-]*$/.test(cleanCol));
        if (
          isSchemaPrefix &&
          cleanArg0 !== "" &&
          cleanArg1 !== "" &&
          !args[0].trim().startsWith("$") &&
          !rawTbl.startsWith("$") &&
          !rawCol.startsWith("$") &&
          !rawCol.startsWith("[") &&
          !rawCol.startsWith("{") &&
          !/^(?:true|false|-?\d+)$/i.test(rawCol) &&
          !isWhereLikeCol
        ) {
          const isSwappedSchema =
            (["main", "temp"].includes(cleanArg1.toLowerCase()) &&
              !["main", "temp"].includes(cleanArg0.toLowerCase())) ||
            (!["main", "temp"].includes(cleanArg0.toLowerCase()) &&
              !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1));
          if (isSwappedSchema) {
            const rawArg0 = args[0].trim();
            const combinedTbl =
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
              /^["'`[].*["'`\]]$/.test(rawArg0)
                ? `${cleanArg1}.${rawArg0}`
                : `"${cleanArg1}"."${cleanArg0.replace(/"/g, '""')}"`;
            args = [combinedTbl, ...args.slice(2)];
          } else if (
            /^[a-zA-Z_][a-zA-Z0-9_]*\.[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl)
          ) {
            const dotIdx = rawTbl.indexOf(".");
            const tblPart = rawTbl.slice(0, dotIdx);
            const colPart = rawTbl.slice(dotIdx + 1);
            args = [`${cleanArg0}.${tblPart}`, colPart, ...args.slice(2)];
          } else {
            const combinedTbl =
              /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
              /^["'`[].*["'`\]]$/.test(rawTbl)
                ? `${cleanArg0}.${rawTbl}`
                : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
            args = [combinedTbl, ...args.slice(2)];
          }
        }
      } else if (
        args.length === 3 &&
        isRecord(args[2]) &&
        !isWhereConditionObject(args[2]) &&
        ("column" in args[2] ||
          "columnName" in args[2] ||
          "column_name" in args[2] ||
          "col" in args[2] ||
          "field" in args[2] ||
          "jsonColumn" in args[2] ||
          "json_column" in args[2] ||
          "dataColumn" in args[2] ||
          "data_column" in args[2]) &&
        !(
          "table" in args[2] ||
          "tableName" in args[2] ||
          "table_name" in args[2] ||
          "name" in args[2] ||
          "tbl" in args[2]
        ) &&
        (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
          ["main", "temp"].includes(cleanArg1.toLowerCase()) ||
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) ||
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1)) &&
        cleanArg0 !== "" &&
        cleanArg1 !== "" &&
        !args[0].trim().startsWith("$") &&
        !rawTbl.startsWith("$")
      ) {
        const isSwappedSchema =
          (["main", "temp"].includes(cleanArg1.toLowerCase()) &&
            !["main", "temp"].includes(cleanArg0.toLowerCase())) ||
          (!["main", "temp"].includes(cleanArg0.toLowerCase()) &&
            !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
            /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1));
        const rawArg0 = args[0].trim();
        const combinedTbl = isSwappedSchema
          ? /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawArg0) ||
            /^["'`[].*["'`\]]$/.test(rawArg0)
            ? `${cleanArg1}.${rawArg0}`
            : `"${cleanArg1}"."${cleanArg0.replace(/"/g, '""')}"`
          : /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
              /^["'`[].*["'`\]]$/.test(rawTbl)
            ? `${cleanArg0}.${rawTbl}`
            : `"${cleanArg0}"."${rawTbl.replace(/"/g, '""')}"`;
        args = [combinedTbl, ...args.slice(2)];
      }
    }
    const isQueryMethod =
      methodName === "query" ||
      methodName === "find" ||
      methodName === "filter" ||
      methodName === "search" ||
      scopedKey === "json.query";
    const pathsKey = isQueryMethod ? "selectPaths" : "paths";
    const restKeys = isQueryMethod
      ? [
          "filterPaths",
          "selectPaths",
          "conditions",
          "whereClause",
          "limit",
          "offset",
        ]
      : ["paths", "conditions", "whereClause", "limit", "offset"];
    const isPathsStringArg = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      if (trimmed.startsWith("$")) return true;
      if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
        try {
          const parsed: unknown = JSON.parse(trimmed);
          return (
            Array.isArray(parsed) &&
            parsed.every((item) => typeof item === "string")
          );
        } catch {
          return false;
        }
      }
      return false;
    };
    const isFilterPathsStringArg = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return false;
      try {
        return isRecord(JSON.parse(trimmed));
      } catch {
        return false;
      }
    };
    const isDottedTableColArg0 =
      typeof args[0] === "string" &&
      hasUnquotedDot(args[0].trim()) &&
      (args.length === 1 ||
        args[1] === undefined ||
        args[1] === null ||
        typeof args[1] !== "string" ||
        args[1].trim().startsWith("$") ||
        isPathsStringArg(args[1]) ||
        isFilterPathsStringArg(args[1]) ||
        /^-?\d+$/.test(args[1].trim()) ||
        /[=<>!]|--|\/\*|;|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(
          args[1].trim(),
        ));
    const dynamicMapping: string[] = isDottedTableColArg0
      ? ["table"]
      : ["table", "column"];
    for (let i = isDottedTableColArg0 ? 1 : 2; i < args.length; i++) {
      const arg = args[i];
      if (arg === undefined || arg === null) {
        const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      } else if (
        typeof arg === "number" ||
        typeof arg === "bigint" ||
        (typeof arg === "string" && /^-?\d+$/.test(arg.trim()))
      ) {
        if (!dynamicMapping.includes("limit")) {
          dynamicMapping.push("limit");
        } else if (!dynamicMapping.includes("offset")) {
          dynamicMapping.push("offset");
        }
      } else if (
        (Array.isArray(arg) ||
          arg instanceof Set ||
          Object.prototype.toString.call(arg) === "[object Set]") &&
        Array.from(arg as Iterable<unknown>).every(
          (item) => typeof item === "string",
        ) &&
        !dynamicMapping.includes(pathsKey)
      ) {
        dynamicMapping.push(pathsKey);
      } else if (
        isPathsStringArg(arg) &&
        (!dynamicMapping.includes(pathsKey) ||
          (typeof arg === "string" && arg.trim().startsWith("$")))
      ) {
        dynamicMapping.push(pathsKey);
      } else if (
        isQueryMethod &&
        ((isRecord(arg) &&
          !(
            arg instanceof Set ||
            Object.prototype.toString.call(arg) === "[object Set]"
          )) ||
          arg instanceof Map ||
          Object.prototype.toString.call(arg) === "[object Map]" ||
          isFilterPathsStringArg(arg)) &&
        !isWhereConditionObject(arg) &&
        !dynamicMapping.includes("filterPaths") &&
        (!dynamicMapping.includes("selectPaths") ||
          (isRecord(arg) &&
            Object.keys(arg).some((k) => k.trim().startsWith("$"))) ||
          ((arg instanceof Map ||
            Object.prototype.toString.call(arg) === "[object Map]") &&
            Array.from((arg as Map<unknown, unknown>).keys()).some(
              (k) => typeof k === "string" && k.trim().startsWith("$"),
            )) ||
          (typeof arg === "string" && /"\s*\$/u.test(arg)))
      ) {
        dynamicMapping.push("filterPaths");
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
