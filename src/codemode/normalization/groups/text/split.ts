/**
 * db-mcp - Text Split Parameter Mapping Resolution
 *
 * Resolves dynamic positional parameter mapping for text.split / textSplit.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isBinaryOrDateValue, isSetOrMap } from "../../primitives.js";

export function resolveTextSplitMapping(
  methodName: string,
  scopedKey: string | undefined,
  args: unknown[],
  effectiveParamMapping: string[],
): { args: unknown[]; effectiveParamMapping: string[] } {
  if (
    methodName === "split" ||
    scopedKey === "text.split" ||
    methodName === "textSplit" ||
    scopedKey === "text.textSplit"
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
    const isColIdentifier = (v: unknown): v is string =>
      typeof v === "string" &&
      /^(?:[a-zA-Z_][a-zA-Z0-9_.]*[a-zA-Z0-9]|[a-zA-Z_]|"[^"]+"|'[^']+'|`[^`]+`|\[[^\]]+\])$/.test(
        v.trim(),
      );
    const splitUnquotedDotsLocal = (ref: string): string[] => {
      const parts: string[] = [];
      let current = "";
      let inQuote: string | null = null;
      for (let idx = 0; idx < ref.length; idx++) {
        const ch = ref[idx] ?? "";
        if (inQuote !== null) {
          current += ch;
          if (inQuote === "[") {
            if (ch === "]") inQuote = null;
          } else if (ch === inQuote) {
            if (ref[idx + 1] === inQuote) {
              current += ref[idx + 1] ?? "";
              idx++;
            } else {
              inQuote = null;
            }
          }
        } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
          inQuote = ch;
          current += ch;
        } else if (ch === ".") {
          parts.push(current.trim());
          current = "";
        } else {
          current += ch;
        }
      }
      parts.push(current.trim());
      return parts;
    };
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
    const isBoolArg = (v: unknown): boolean =>
      typeof v === "boolean" ||
      (typeof v === "string" &&
        ["true", "false", "yes", "no", "on", "off"].includes(
          v
            .trim()
            .replace(/^["'`]+|["'`]+$/g, "")
            .trim()
            .toLowerCase(),
        ));
    const isNumericArg = (v: unknown): boolean => {
      if (typeof v === "number" || typeof v === "bigint") return true;
      if (typeof v === "string") {
        const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
        return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
      }
      return false;
    };
    const hasColumnOpt = (v: unknown): boolean =>
      isRecord(v) &&
      !isBinaryOrDateValue(v) &&
      ("column" in v ||
        "columnName" in v ||
        "column_name" in v ||
        "col" in v ||
        "field" in v);
    const hasDelimOpt = (v: unknown): boolean =>
      isRecord(v) &&
      !isBinaryOrDateValue(v) &&
      ("delimiter" in v || "delim" in v || "sep" in v || "separator" in v);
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
      hasColumnOpt(args[2]) &&
      (["main", "temp"].includes(cleanSchemaStr(args[0])) ||
        ["main", "temp"].includes(cleanSchemaStr(args[1])) ||
        ((isSchemaIdentifier(args[0]) || isSchemaIdentifier(args[1])) &&
          hasDelimOpt(args[2])));
    const hasSchemaTableColOptionsOnly =
      args.length === 4 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      cleanSchemaStr(args[0]) !== cleanSchemaStr(args[1]) &&
      typeof args[2] === "string" &&
      hasDelimOpt(args[3]) &&
      (["main", "temp"].includes(cleanSchemaStr(args[0])) ||
        ["main", "temp"].includes(cleanSchemaStr(args[1])) ||
        ((isSchemaIdentifier(args[0]) || isSchemaIdentifier(args[1])) &&
          isColIdentifier(args[2])));
    const hasLeadingSchema =
      hasSchemaTableOptionsOnly ||
      hasSchemaTableColOptionsOnly ||
      (args.length >= 4 &&
        typeof args[0] === "string" &&
        typeof args[1] === "string" &&
        cleanSchemaStr(args[0]) !== cleanSchemaStr(args[1]) &&
        typeof args[2] === "string" &&
        typeof args[3] === "string" &&
        ((["main", "temp"].includes(cleanSchemaStr(args[0])) &&
          !["main", "temp"].includes(cleanSchemaStr(args[1]))) ||
          (["main", "temp"].includes(cleanSchemaStr(args[1])) &&
            !["main", "temp"].includes(cleanSchemaStr(args[0]))) ||
          ((isSchemaIdentifier(args[0]) || isSchemaIdentifier(args[1])) &&
            isColIdentifier(args[2]) &&
            !isWhereString(args[3]) &&
            ((!isBoolArg(args[3]) && !isNumericArg(args[3])) ||
              hasSwappedSchemaFirstTwo ||
              !isSchemaIdentifier(args[1]) ||
              args.length >= 5))));
    const firstArgDotParts = (() => {
      if (hasLeadingSchema) return [];
      let rawFirstStr: string | undefined;
      if (typeof args[0] === "string") {
        rawFirstStr = args[0];
      } else if (
        Array.isArray(args[0]) &&
        args[0].length === 1 &&
        typeof args[0][0] === "string"
      ) {
        rawFirstStr = args[0][0];
      } else if (
        args[0] instanceof Set ||
        Object.prototype.toString.call(args[0]) === "[object Set]"
      ) {
        const arr = Array.from(args[0] as Iterable<unknown>);
        if (arr.length === 1 && typeof arr[0] === "string") {
          rawFirstStr = arr[0];
        }
      }
      if (rawFirstStr === undefined) return [];
      const trimmedFirst = rawFirstStr.trim();
      const rawParts = splitUnquotedDotsLocal(trimmedFirst).filter(
        (p) => p !== "",
      );
      if (
        rawParts.length === 1 &&
        trimmedFirst.includes(".") &&
        ((trimmedFirst.startsWith('"') && trimmedFirst.endsWith('"')) ||
          (trimmedFirst.startsWith("'") && trimmedFirst.endsWith("'")) ||
          (trimmedFirst.startsWith("`") && trimmedFirst.endsWith("`")) ||
          (trimmedFirst.startsWith("[") && trimmedFirst.endsWith("]")))
      ) {
        return splitUnquotedDotsLocal(trimmedFirst.slice(1, -1).trim()).filter(
          (p) => p !== "",
        );
      }
      return rawParts;
    })();
    const isBuiltInTwoPartSchemaTable =
      firstArgDotParts.length === 2 &&
      ["main", "temp"].includes(cleanSchemaStr(firstArgDotParts[0] ?? ""));
    const hasTwoArgQualifiedCol =
      !hasLeadingSchema &&
      !isBuiltInTwoPartSchemaTable &&
      args.length >= 2 &&
      firstArgDotParts.length >= 2 &&
      typeof args[1] === "string" &&
      (args.length === 2 ||
        firstArgDotParts.length >= 3 ||
        typeof args[2] !== "string" ||
        isWhereString(args[2]) ||
        (!isColIdentifier(args[1]) &&
          (isBoolArg(args[2]) || isNumericArg(args[2]))));
    const startIdx = hasSchemaTableOptionsOnly
      ? 2
      : hasSchemaTableColOptionsOnly
        ? 3
        : hasLeadingSchema
          ? 4
          : hasTwoArgQualifiedCol
            ? 2
            : 3;

    if (hasLeadingSchema || hasTwoArgQualifiedCol || args.length > 3) {
      const schemaTablePair = hasSwappedSchemaFirstTwo
        ? ["table", "schema"]
        : ["schema", "table"];
      const dynamicMapping: string[] = hasSchemaTableOptionsOnly
        ? [...schemaTablePair]
        : hasSchemaTableColOptionsOnly
          ? [...schemaTablePair, "column"]
          : hasLeadingSchema
            ? [...schemaTablePair, "column", "delimiter"]
            : hasTwoArgQualifiedCol
              ? ["column", "delimiter"]
              : ["table", "column", "delimiter"];
      const restKeys = ["conditions", "limit", "offset", "maxSplits", "trim"];
      const postLimitKeys = ["offset", "maxSplits", "trim", "conditions"];
      for (let i = startIdx; i < args.length; i++) {
        const arg = args[i];
        if (arg === undefined || arg === null) {
          const candidateKeys = dynamicMapping.includes("limit")
            ? postLimitKeys
            : restKeys;
          const fallback = candidateKeys.find(
            (k) => !dynamicMapping.includes(k),
          );
          if (fallback !== undefined) dynamicMapping.push(fallback);
        } else if (isBoolArg(arg) && !dynamicMapping.includes("trim")) {
          dynamicMapping.push("trim");
        } else if (isNumericArg(arg)) {
          if (!dynamicMapping.includes("limit")) {
            dynamicMapping.push("limit");
          } else if (!dynamicMapping.includes("offset")) {
            dynamicMapping.push("offset");
          } else if (!dynamicMapping.includes("maxSplits")) {
            dynamicMapping.push("maxSplits");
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
