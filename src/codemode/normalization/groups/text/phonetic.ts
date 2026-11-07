/**
 * db-mcp - Text Phonetic Match Positional Normalization
 *
 * Normalizes positional arguments for text.phoneticMatch / phonetic.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isSetOrMap } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";

export function normalizeTextPhonetic(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;

  if (
    methodName === "phoneticMatch" ||
    scopedKey === "text.phoneticMatch" ||
    methodName === "phonetic" ||
    scopedKey === "text.phonetic"
  ) {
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
    const cleanSchemaStr = (s: string): string =>
      s
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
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
        (/(?:[a-zA-Z0-9_"'\])\s]\s*(?:!=|<>|<=|>=|=|<|>)\s*[a-zA-Z0-9_"'\s(?+-])|\b(?:is\s+(?:not\s+)?(?:null|true|false)\b|(?:not\s+)?in\s*\(|(?:not\s+)?between\s+\S+\s+and\s+\S|(?:not\s+)?(?:like|glob)\s+['"`?])/i.test(
          v,
        ))
      );
    };
    const isNumericArg = (v: unknown): boolean => {
      if (typeof v === "number" || typeof v === "bigint") return true;
      if (typeof v === "string") {
        const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
        return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
      }
      return false;
    };
    const isBooleanArg = (v: unknown): boolean =>
      typeof v === "boolean" ||
      (typeof v === "string" && /^(true|false)$/i.test(v.trim()));
    const isSchemaIdentifier = (s: string): boolean => {
      const cleaned = cleanSchemaStr(s);
      return cleaned !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleaned);
    };
    const isAlgorithmStr = (v: unknown): boolean =>
      typeof v === "string" &&
      /^['"`]?\s*(?:soundex|metaphone)\s*['"`]?$/i.test(v.trim());
    const isValidLimitStringArg = (
      v: string,
      afterSlice: unknown[],
    ): boolean => {
      if (!isNumericArg(v)) return false;
      const n = Number(v.trim().replace(/^["'`]+|["'`]+$/g, "").trim());
      if (!Number.isInteger(n) || n < 1 || n > 1000) return false;
      if (typeof afterSlice[0] === "string" && isAlgorithmStr(afterSlice[0])) {
        return false;
      }
      if (afterSlice.filter((later) => isNumericArg(later)).length >= 2) {
        return false;
      }
      return true;
    };
    const hasColumnOpt = (v: unknown): boolean =>
      isRecord(v) &&
      ("column" in v ||
        "columnName" in v ||
        "column_name" in v ||
        "col" in v ||
        "field" in v ||
        "columns" in v ||
        "columnNames" in v ||
        "column_names" in v ||
        "cols" in v ||
        "fields" in v);
    const hasSearchOpt = (v: unknown): boolean =>
      isRecord(v) &&
      !("operator" in v || "op" in v) &&
      ("search" in v ||
        "query" in v ||
        "searchTerm" in v ||
        "search_term" in v ||
        "term" in v ||
        "pattern" in v ||
        "text" in v ||
        "value" in v);
    const isSinglePartIdentifier = (v: unknown): v is string =>
      typeof v === "string" &&
      splitUnquotedDotsLocal(v.trim()).filter((p) => p !== "").length === 1;
    const hasSchemaTableOptionsOnly =
      args.length === 3 &&
      isSinglePartIdentifier(args[0]) &&
      isSinglePartIdentifier(args[1]) &&
      hasColumnOpt(args[2]) &&
      (isSchemaIdentifier(args[0]) || isSchemaIdentifier(args[1]));
    const hasSchemaTableColOptionsOnly =
      args.length === 4 &&
      isSinglePartIdentifier(args[0]) &&
      isSinglePartIdentifier(args[1]) &&
      typeof args[2] === "string" &&
      !isWhereString(args[2]) &&
      !isBooleanArg(args[2]) &&
      !isNumericArg(args[2]) &&
      isRecord(args[3]) &&
      !hasColumnOpt(args[3]) &&
      hasSearchOpt(args[3]) &&
      (isSchemaIdentifier(args[0]) || isSchemaIdentifier(args[1]));
    const isSwappedKnownSchema =
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      ["main", "temp"].includes(cleanSchemaStr(args[1])) &&
      !["main", "temp"].includes(cleanSchemaStr(args[0]));
    const hasLeadingSchema =
      hasSchemaTableOptionsOnly ||
      hasSchemaTableColOptionsOnly ||
      (args.length >= 4 &&
        isSinglePartIdentifier(args[0]) &&
        isSinglePartIdentifier(args[1]) &&
        typeof args[2] === "string" &&
        typeof args[3] === "string" &&
        (["main", "temp"].includes(cleanSchemaStr(args[0])) ||
          ["main", "temp"].includes(cleanSchemaStr(args[1])) ||
          (args.length >= 5 &&
            (isSchemaIdentifier(args[0]) || isSchemaIdentifier(args[1])) &&
            (!isWhereString(args[3]) ||
              args
                .slice(4)
                .some(
                  (v) =>
                    Array.isArray(v) ||
                    isRecord(v) ||
                    isSetOrMap(v) ||
                    isWhereString(v),
                )) &&
            (!isBooleanArg(args[3]) ||
              args.slice(4).some((v) => isBooleanArg(v))) &&
            !isValidLimitStringArg(args[3], args.slice(4)) &&
            (!isAlgorithmStr(args[3]) ||
              (typeof args[4] === "string" && isAlgorithmStr(args[4]))))));
    const firstArgDotParts = (() => {
      if (hasLeadingSchema || typeof args[0] !== "string") return [];
      const trimmedFirst = args[0].trim();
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
    const isTwoPartBuiltInSchema =
      firstArgDotParts.length === 2 &&
      ["main", "temp"].includes(cleanSchemaStr(firstArgDotParts[0] ?? ""));
    const hasOneArgQualifiedCol =
      !hasLeadingSchema &&
      !isTwoPartBuiltInSchema &&
      args.length >= 2 &&
      firstArgDotParts.length >= 2 &&
      ((args.length === 2 &&
        (typeof args[1] === "string" ||
          (isRecord(args[1]) &&
            !hasColumnOpt(args[1]) &&
            hasSearchOpt(args[1])))) ||
        (args.length >= 3 &&
          (firstArgDotParts.length >= 3 ||
            (typeof args[1] === "string" &&
              ((isAlgorithmStr(args[2]) &&
                !(typeof args[3] === "string" && isAlgorithmStr(args[3]))) ||
                typeof args[2] === "number" ||
                typeof args[2] === "bigint" ||
                (typeof args[2] === "string" &&
                  isValidLimitStringArg(args[2], args.slice(3))) ||
                (isBooleanArg(args[2]) &&
                  !args.slice(3).some((v) => isBooleanArg(v))) ||
                isWhereString(args[2]) ||
                Array.isArray(args[2]) ||
                (isRecord(args[2]) &&
                  !(
                    args.length === 3 &&
                    !hasColumnOpt(args[2]) &&
                    hasSearchOpt(args[2])
                  )) ||
                args[2] === undefined ||
                args[2] === null)))));
    const hasPositionalSearch = hasOneArgQualifiedCol
      ? typeof args[1] === "string"
      : !hasSchemaTableOptionsOnly && !hasSchemaTableColOptionsOnly;
    const startIdx = hasSchemaTableOptionsOnly
      ? 2
      : hasSchemaTableColOptionsOnly
        ? 3
        : hasLeadingSchema
          ? 4
          : hasOneArgQualifiedCol
            ? hasPositionalSearch
              ? 2
              : 1
            : 3;

    if (hasLeadingSchema || hasOneArgQualifiedCol || args.length >= 4) {
      const dynamicMapping: string[] = hasSchemaTableOptionsOnly
        ? isSwappedKnownSchema
          ? ["table", "schema"]
          : ["schema", "table"]
        : hasSchemaTableColOptionsOnly
          ? isSwappedKnownSchema
            ? ["table", "schema", "column"]
            : ["schema", "table", "column"]
          : hasLeadingSchema
            ? isSwappedKnownSchema
              ? ["table", "schema", "column", "search"]
              : ["schema", "table", "column", "search"]
            : hasOneArgQualifiedCol
              ? hasPositionalSearch
                ? ["column", "search"]
                : ["column"]
              : ["table", "column", "search"];
      const restKeys = [
        "algorithm",
        "conditions",
        "limit",
        "offset",
        "includeRowData",
      ];
      for (let i = startIdx; i < args.length; i++) {
        const arg = args[i];
        if (arg === undefined) {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        } else if (
          isBooleanArg(arg) &&
          !dynamicMapping.includes("includeRowData")
        ) {
          dynamicMapping.push("includeRowData");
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
        } else if (
          typeof arg === "string" &&
          !dynamicMapping.includes("algorithm")
        ) {
          dynamicMapping.push("algorithm");
        } else if (!dynamicMapping.includes("conditions")) {
          dynamicMapping.push("conditions");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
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
