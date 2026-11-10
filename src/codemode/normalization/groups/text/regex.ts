/**
 * db-mcp - Text Regex Positional Normalization
 *
 * Normalizes positional arguments for regexExtract and regexMatch.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isBinaryOrDateValue, isSetOrMap } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";

export function normalizeTextRegex(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;

  if (
    methodName === "regexExtract" ||
    scopedKey === "text.regexExtract" ||
    (groupName === "text" && methodName === "extract") ||
    scopedKey === "text.extract" ||
    methodName === "regexMatch" ||
    scopedKey === "text.regexMatch" ||
    methodName === "match" ||
    scopedKey === "text.match" ||
    methodName === "regex" ||
    scopedKey === "text.regex"
  ) {
    const isExtract =
      methodName === "regexExtract" ||
      scopedKey === "text.regexExtract" ||
      (groupName === "text" && methodName === "extract") ||
      scopedKey === "text.extract";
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
        (/[=<>!]|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(v))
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
    const isRegExpValue = (v: unknown): boolean =>
      v instanceof RegExp ||
      Object.prototype.toString.call(v) === "[object RegExp]";
    const isRegexFlagsArg = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const cleaned = v
        .trim()
        .replace(/^["'`]+|["'`]+$/g, "")
        .trim();
      return (
        cleaned.length >= 1 &&
        cleaned.length <= 6 &&
        /^[gimsuy]+$/.test(cleaned) &&
        new Set(cleaned).size === cleaned.length
      );
    };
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
    const hasColumnOpt = (v: unknown): boolean =>
      isRecord(v) &&
      !isBinaryOrDateValue(v) &&
      ("column" in v ||
        "columnName" in v ||
        "column_name" in v ||
        "col" in v ||
        "field" in v ||
        "columns" in v ||
        "columnNames" in v ||
        "cols" in v ||
        "fields" in v);
    const hasPatternOpt = (v: unknown): boolean =>
      isRecord(v) &&
      !isBinaryOrDateValue(v) &&
      ("pattern" in v ||
        "regex" in v ||
        "regexp" in v ||
        "expr" in v ||
        "expression" in v);
    const hasSchemaTableOptionsOnly =
      args.length === 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      hasColumnOpt(args[2]) &&
      (["main", "temp"].includes(cleanSchemaStr(args[0])) ||
        (isSchemaIdentifier(args[0]) &&
          isSchemaIdentifier(args[1]) &&
          hasPatternOpt(args[2])));
    const hasSwappedBuiltInSchemaTableColOptionsOnly =
      args.length === 4 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      !["main", "temp"].includes(cleanSchemaStr(args[0])) &&
      ["main", "temp"].includes(cleanSchemaStr(args[1])) &&
      typeof args[2] === "string" &&
      hasPatternOpt(args[3]);
    const hasSchemaTableColOptionsOnly =
      hasSwappedBuiltInSchemaTableColOptionsOnly ||
      (args.length === 4 &&
        typeof args[0] === "string" &&
        typeof args[1] === "string" &&
        !["main", "temp"].includes(cleanSchemaStr(args[1])) &&
        typeof args[2] === "string" &&
        hasPatternOpt(args[3]) &&
        (["main", "temp"].includes(cleanSchemaStr(args[0])) ||
          (isSchemaIdentifier(args[0]) && isColIdentifier(args[2]))));
    const hasLeadingSchema =
      hasSchemaTableOptionsOnly ||
      hasSchemaTableColOptionsOnly ||
      (args.length >= 4 &&
        typeof args[0] === "string" &&
        typeof args[1] === "string" &&
        cleanSchemaStr(args[1]) !== "" &&
        typeof args[2] === "string" &&
        (typeof args[3] === "string" || isRegExpValue(args[3])) &&
        (["main", "temp"].includes(cleanSchemaStr(args[0])) ||
          (isSchemaIdentifier(args[0]) &&
            isSchemaIdentifier(args[1]) &&
            isColIdentifier(args[2]) &&
            !isWhereString(args[3]) &&
            !isBoolArg(args[3]) &&
            !isNumericArg(args[3]) &&
            (!isRegexFlagsArg(args[3]) ||
              (args.length >= 5 && isRegexFlagsArg(args[4]))))));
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
    const hasDottedColSchemaOptionsOnly =
      !hasLeadingSchema &&
      args.length === 3 &&
      firstArgDotParts.length === 2 &&
      typeof args[1] === "string" &&
      isSchemaIdentifier(args[1]) &&
      hasPatternOpt(args[2]) &&
      !hasColumnOpt(args[2]);
    const hasTwoArgQualifiedCol =
      !hasLeadingSchema &&
      !hasDottedColSchemaOptionsOnly &&
      args.length >= 2 &&
      firstArgDotParts.length >= 2 &&
      (typeof args[1] === "string" || isRegExpValue(args[1])) &&
      (args.length === 2 ||
        firstArgDotParts.length >= 3 ||
        isRegExpValue(args[1]) ||
        (!["main", "temp"].includes(
          cleanSchemaStr(firstArgDotParts[0] ?? ""),
        ) &&
          (!isColIdentifier(args[1]) || isWhereString(args[2]))) ||
        (typeof args[2] !== "string" && !isRegExpValue(args[2])));
    const startIdx =
      hasSchemaTableOptionsOnly || hasDottedColSchemaOptionsOnly
        ? 2
        : hasSchemaTableColOptionsOnly
          ? 3
          : hasLeadingSchema
            ? 4
            : hasTwoArgQualifiedCol
              ? 2
              : 3;

    if (
      hasLeadingSchema ||
      hasDottedColSchemaOptionsOnly ||
      hasTwoArgQualifiedCol ||
      args.length > 3
    ) {
      const dynamicMapping: string[] = hasSchemaTableOptionsOnly
        ? ["schema", "table"]
        : hasDottedColSchemaOptionsOnly
          ? ["column", "schema"]
          : hasSwappedBuiltInSchemaTableColOptionsOnly
            ? ["table", "schema", "column"]
            : hasSchemaTableColOptionsOnly
              ? ["schema", "table", "column"]
              : hasLeadingSchema
                ? ["schema", "table", "column", "pattern"]
                : hasTwoArgQualifiedCol
                  ? ["column", "pattern"]
                  : ["table", "column", "pattern"];
      const restKeys = isExtract
        ? [
            "groupIndex",
            "flags",
            "conditions",
            "limit",
            "offset",
            "includeRowData",
          ]
        : [
            "flags",
            "invertMatch",
            "conditions",
            "limit",
            "offset",
            "includeRowData",
          ];
      const postLimitKeys = ["offset", "includeRowData", "conditions"];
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
        } else if (isBoolArg(arg)) {
          if (!isExtract && !dynamicMapping.includes("invertMatch")) {
            dynamicMapping.push("invertMatch");
          } else if (!dynamicMapping.includes("includeRowData")) {
            dynamicMapping.push("includeRowData");
          } else {
            const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
            if (fallback !== undefined) dynamicMapping.push(fallback);
          }
        } else if (isNumericArg(arg)) {
          if (
            isExtract &&
            !dynamicMapping.includes("groupIndex") &&
            !dynamicMapping.includes("conditions") &&
            !dynamicMapping.includes("limit")
          ) {
            dynamicMapping.push("groupIndex");
          } else if (!dynamicMapping.includes("limit")) {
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
        } else if (typeof arg === "string") {
          if (!dynamicMapping.includes("flags")) {
            dynamicMapping.push("flags");
          } else if (!dynamicMapping.includes("conditions")) {
            dynamicMapping.push("conditions");
          } else {
            const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
            if (fallback !== undefined) dynamicMapping.push(fallback);
          }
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
