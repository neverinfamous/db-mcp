/**
 * db-mcp - Text Concat Parameter Mapping Resolution
 *
 * Resolves dynamic positional parameter mapping for text.concat / textConcat,
 * and exports combined resolveTextSplitAndConcatMapping.
 */

import { splitTopLevelCommaPaths } from "../../../../adapters/sqlite/schemas/json/core.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { isBinaryOrDateValue, isSetOrMap } from "../../primitives.js";
import { resolveTextSplitMapping } from "./split.js";

export function resolveTextConcatMapping(
  methodName: string,
  scopedKey: string | undefined,
  args: unknown[],
  effectiveParamMapping: string[],
): { args: unknown[]; effectiveParamMapping: string[] } {
  if (
    methodName === "concat" ||
    scopedKey === "text.concat" ||
    methodName === "textConcat" ||
    scopedKey === "text.textConcat"
  ) {
    const cleanSchemaStr = (s: string): string =>
      s
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
    const isSchemaIdentifier = (s: string): boolean => {
      const cleaned = cleanSchemaStr(s);
      return cleaned !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleaned);
    };
    const isSetVal = (v: unknown): boolean =>
      v instanceof Set || Object.prototype.toString.call(v) === "[object Set]";
    const isWhereString = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      if (
        (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
        (trimmed.startsWith("[") && trimmed.endsWith("]"))
      ) {
        return true;
      }
      return (
        !/[;]|--|\/\*/.test(v) &&
        /^\s*(?:"[^"]+"|[a-zA-Z_][a-zA-Z0-9_.]*)\s*(?:(?:[=<>!]+)\s*(?:'[^']*'|"[^"]*"|-?\d+(?:\.\d+)?\b)|\s+(?:[=<>!]+|\b(?:is|in|like|glob|between|and|or)\b)\s+(?:'[^']*'|"[^"]*"|[a-zA-Z0-9_(+-]))/i.test(
          v,
        )
      );
    };
    const isJsonCondString = (v: unknown): boolean =>
      typeof v === "string" &&
      ((v.trim().startsWith("{") && v.trim().endsWith("}")) ||
        (v.trim().startsWith("[") && v.trim().endsWith("]")));
    const isNumericArg = (v: unknown): boolean => {
      if (typeof v === "number" || typeof v === "bigint") return true;
      if (typeof v === "string") {
        const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
        return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
      }
      return false;
    };
    const isColIdentifier = (v: unknown): v is string =>
      typeof v === "string" &&
      /^(?:[a-zA-Z_][a-zA-Z0-9_.]*[a-zA-Z0-9]|[a-zA-Z]|"[^"]+"|'[^']+'|`[^`]+`|\[[^\]]+\])$/.test(
        v.trim(),
      );
    const hasColumnsOpt = (v: unknown): boolean =>
      isRecord(v) &&
      !isBinaryOrDateValue(v) &&
      [
        "columns",
        "columnNames",
        "column_names",
        "cols",
        "fields",
        "column",
        "columnName",
        "column_name",
        "col",
        "field",
      ].some((k) => k in v);
    const isStringArrayOrSet = (v: unknown): boolean => {
      if (Array.isArray(v)) {
        return v.length > 0 && v.every((x) => typeof x === "string");
      }
      if (isSetVal(v)) {
        const arr = Array.from(v as Iterable<unknown>);
        return arr.length > 0 && arr.every((x) => typeof x === "string");
      }
      return false;
    };
    const hasSwappedSchemaFirstTwo =
      args.length >= 2 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      ((!isSchemaIdentifier(args[0]) && isSchemaIdentifier(args[1])) ||
        (!["main", "temp"].includes(cleanSchemaStr(args[0])) &&
          ["main", "temp"].includes(cleanSchemaStr(args[1]))));
    const hasSchemaTableOptionsOnly =
      args.length === 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      cleanSchemaStr(args[0]) !== cleanSchemaStr(args[1]) &&
      hasColumnsOpt(args[2]) &&
      (isSchemaIdentifier(args[0]) || isSchemaIdentifier(args[1]));
    const hasLeadingSchema =
      hasSchemaTableOptionsOnly ||
      (args.length >= 3 &&
        typeof args[0] === "string" &&
        typeof args[1] === "string" &&
        cleanSchemaStr(args[0]) !== cleanSchemaStr(args[1]) &&
        !args[1].includes(",") &&
        !args[1].trim().startsWith("[") &&
        ((((["main", "temp"].includes(cleanSchemaStr(args[0])) &&
          !["main", "temp"].includes(cleanSchemaStr(args[1]))) ||
          (["main", "temp"].includes(cleanSchemaStr(args[1])) &&
            !["main", "temp"].includes(cleanSchemaStr(args[0])))) &&
          (Array.isArray(args[2]) ||
            isSetVal(args[2]) ||
            (typeof args[2] === "string" &&
              (args[2].includes(",") ||
                (args[2].trim().startsWith("[") &&
                  args[2].trim().endsWith("]")))) ||
            (args.length >= 4 &&
              isColIdentifier(args[2]) &&
              isColIdentifier(args[3])))) ||
          ((isSchemaIdentifier(args[0]) || isSchemaIdentifier(args[1])) &&
            (isStringArrayOrSet(args[2]) ||
              (!["main", "temp"].includes(cleanSchemaStr(args[1])) &&
                typeof args[2] === "string" &&
                (args[2].includes(",") ||
                  (args[2].trim().startsWith("[") &&
                    args[2].trim().endsWith("]") &&
                    !args[2].includes("{"))))))));
    const isCommaOrJsonColumnsArg = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
        try {
          const parsed = JSON.parse(trimmed) as unknown;
          return (
            Array.isArray(parsed) &&
            parsed.length > 0 &&
            parsed.every((x) => typeof x === "string")
          );
        } catch {
          return false;
        }
      }
      if (trimmed.includes(",")) {
        const parts = splitTopLevelCommaPaths(trimmed).filter(
          (p) => p.trim() !== "",
        );
        return parts.length >= 2;
      }
      return false;
    };
    const extractFirstLeadCol = (v: unknown): string | undefined => {
      if (Array.isArray(v)) {
        return typeof v[0] === "string" ? v[0].trim() : undefined;
      }
      if (isSetVal(v)) {
        const arr = Array.from(v as Iterable<unknown>);
        return typeof arr[0] === "string" ? arr[0].trim() : undefined;
      }
      if (typeof v === "string") {
        const trimmed = v.trim();
        if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
          try {
            const parsed = JSON.parse(trimmed) as unknown;
            if (Array.isArray(parsed) && typeof parsed[0] === "string") {
              return parsed[0].trim();
            }
          } catch {
            return undefined;
          }
        }
        if (trimmed.includes(",")) {
          const parts = splitTopLevelCommaPaths(trimmed).filter(
            (p) => p.trim() !== "",
          );
          return parts[0]?.trim();
        }
      }
      return undefined;
    };
    const hasLeadingColumnsOnly =
      !hasLeadingSchema &&
      args.length >= 1 &&
      (Array.isArray(args[0]) ||
        isSetVal(args[0]) ||
        isCommaOrJsonColumnsArg(args[0]));
    const firstLeadCol = hasLeadingColumnsOnly
      ? extractFirstLeadCol(args[0])
      : undefined;
    const hasQualifiedLeadCol = firstLeadCol?.includes(".") === true;
    const lastArg = args.length >= 2 ? args[args.length - 1] : undefined;
    const lastArgObj =
      isRecord(lastArg) && !isBinaryOrDateValue(lastArg) ? lastArg : undefined;
    const hasTableInLastArg =
      lastArgObj !== undefined &&
      ["table", "tableName", "table_name", "tbl", "name"].some(
        (k) =>
          typeof lastArgObj[k] === "string" && lastArgObj[k].trim() !== "",
      );
    const hasColumnsThenSchemaTable =
      hasLeadingColumnsOnly &&
      !hasQualifiedLeadCol &&
      !hasTableInLastArg &&
      args.length >= 3 &&
      typeof args[1] === "string" &&
      typeof args[2] === "string" &&
      cleanSchemaStr(args[1]) !== cleanSchemaStr(args[2]) &&
      isColIdentifier(args[1]) &&
      isColIdentifier(args[2]) &&
      !isWhereString(args[1]) &&
      !isWhereString(args[2]) &&
      (["main", "temp"].includes(cleanSchemaStr(args[1])) ||
        ["main", "temp"].includes(cleanSchemaStr(args[2])) ||
        (args.length >= 4 &&
          (isSchemaIdentifier(args[1]) || isSchemaIdentifier(args[2]))));
    const hasColumnsThenTable =
      hasLeadingColumnsOnly &&
      !hasQualifiedLeadCol &&
      !hasTableInLastArg &&
      !hasColumnsThenSchemaTable &&
      args.length >= 2 &&
      typeof args[1] === "string" &&
      !isWhereString(args[1]);
    const hasColumnsThenSchema =
      hasLeadingColumnsOnly &&
      hasQualifiedLeadCol &&
      args.length >= 3 &&
      typeof args[1] === "string" &&
      isSchemaIdentifier(args[1]) &&
      ((typeof args[2] === "string" &&
        !isWhereString(args[2]) &&
        (!isNumericArg(args[2]) ||
          args.length >= 4 ||
          ["main", "temp"].includes(cleanSchemaStr(args[1])))) ||
        (isRecord(args[2]) &&
          !isBinaryOrDateValue(args[2]) &&
          ("separator" in args[2] ||
            "sep" in args[2] ||
            "delim" in args[2] ||
            "delimiter" in args[2])));
    const colStartIdx = hasLeadingSchema
      ? 2
      : hasLeadingColumnsOnly
        ? 0
        : 1;
    if (isSetVal(args[colStartIdx])) {
      args = [
        ...args.slice(0, colStartIdx),
        Array.from(args[colStartIdx] as Iterable<unknown>),
        ...args.slice(colStartIdx + 1),
      ];
    } else if (
      !hasSchemaTableOptionsOnly &&
      !hasLeadingColumnsOnly &&
      args.length >= colStartIdx + 2 &&
      isColIdentifier(args[colStartIdx]) &&
      isColIdentifier(args[colStartIdx + 1])
    ) {
      const colList: string[] = [];
      let idx = colStartIdx;
      while (idx < args.length) {
        const curArg = args[idx];
        if (
          !isColIdentifier(curArg) ||
          (colList.length >= 2 && curArg !== curArg.trim())
        ) {
          break;
        }
        colList.push(curArg);
        idx++;
      }
      args = [...args.slice(0, colStartIdx), colList, ...args.slice(idx)];
    }

    const startIdx = hasSchemaTableOptionsOnly
      ? 2
      : hasLeadingSchema || hasColumnsThenSchemaTable
        ? 3
        : hasColumnsThenSchema || hasColumnsThenTable
          ? 2
          : hasLeadingColumnsOnly
            ? 1
            : 2;
    if (hasLeadingSchema || hasLeadingColumnsOnly || args.length >= 3) {
      const schemaTablePair = hasSwappedSchemaFirstTwo
        ? ["table", "schema"]
        : ["schema", "table"];
      const dynamicMapping: string[] = hasSchemaTableOptionsOnly
        ? [...schemaTablePair]
        : hasLeadingSchema
          ? [...schemaTablePair, "columns"]
          : hasColumnsThenSchemaTable
            ? ["columns", "schema", "table"]
            : hasColumnsThenTable
              ? ["columns", "table"]
              : hasColumnsThenSchema
                ? ["columns", "schema"]
                : hasLeadingColumnsOnly
                  ? ["columns"]
                  : ["table", "columns"];
      const restKeys = ["separator", "conditions", "limit", "offset"];
      for (let i = startIdx; i < args.length; i++) {
        const arg = args[i];
        if (typeof arg === "number" || typeof arg === "bigint") {
          if (!dynamicMapping.includes("limit")) {
            dynamicMapping.push("limit");
          } else if (!dynamicMapping.includes("offset")) {
            dynamicMapping.push("offset");
          } else {
            const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
            if (fallback !== undefined) dynamicMapping.push(fallback);
          }
        } else if (
          typeof arg === "string" &&
          !dynamicMapping.includes("separator") &&
          !isJsonCondString(arg)
        ) {
          dynamicMapping.push("separator");
        } else if (isNumericArg(arg)) {
          if (!dynamicMapping.includes("limit")) {
            dynamicMapping.push("limit");
          } else if (!dynamicMapping.includes("offset")) {
            dynamicMapping.push("offset");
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
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      }
      effectiveParamMapping = dynamicMapping;
    }
  }
  return { args, effectiveParamMapping };
}

export function resolveTextSplitAndConcatMapping(
  methodName: string,
  scopedKey: string | undefined,
  args: unknown[],
  effectiveParamMapping: string[],
): { args: unknown[]; effectiveParamMapping: string[] } {
  const splitRes = resolveTextSplitMapping(
    methodName,
    scopedKey,
    args,
    effectiveParamMapping,
  );
  return resolveTextConcatMapping(
    methodName,
    scopedKey,
    splitRes.args,
    splitRes.effectiveParamMapping,
  );
}
