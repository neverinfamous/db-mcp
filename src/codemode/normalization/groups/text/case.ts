/**
 * db-mcp - Text Case Positional Normalization
 *
 * Normalizes positional arguments for text.case, upper, and lower.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isSetOrMap } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";

export function normalizeTextCase(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;

  if (
    methodName === "case" ||
    scopedKey === "text.case" ||
    methodName === "textCase" ||
    scopedKey === "text.textCase" ||
    methodName === "upper" ||
    scopedKey === "text.upper" ||
    methodName === "uppercase" ||
    scopedKey === "text.uppercase" ||
    methodName === "toUpperCase" ||
    scopedKey === "text.toUpperCase" ||
    methodName === "lower" ||
    scopedKey === "text.lower" ||
    methodName === "lowercase" ||
    scopedKey === "text.lowercase" ||
    methodName === "toLowerCase" ||
    scopedKey === "text.toLowerCase"
  ) {
    const isFixedModeMethod =
      methodName === "upper" ||
      scopedKey === "text.upper" ||
      methodName === "uppercase" ||
      scopedKey === "text.uppercase" ||
      methodName === "toUpperCase" ||
      scopedKey === "text.toUpperCase" ||
      methodName === "lower" ||
      scopedKey === "text.lower" ||
      methodName === "lowercase" ||
      scopedKey === "text.lowercase" ||
      methodName === "toLowerCase" ||
      scopedKey === "text.toLowerCase";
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
        (trimmed.startsWith("[") &&
          trimmed.endsWith("]") &&
          trimmed.includes("{")) ||
        (trimmed.startsWith("{") && trimmed.endsWith("}"))
      ) {
        return true;
      }
      return (
        !/[;]|--|\/\*/.test(v) &&
        /[a-zA-Z0-9_"'\s)\]]\s*(?:[=<>!]+|\b(?:is|in|like|glob|between|and|or)\b)\s*[a-zA-Z0-9_"'\s(]/i.test(
          v,
        )
      );
    };
    const cleanSchemaStr = (s: string): string =>
      s
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
    const isNumericArg = (v: unknown): boolean => {
      if (typeof v === "number" || typeof v === "bigint") return true;
      if (typeof v === "string") {
        const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
        return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
      }
      return false;
    };
    const isSchemaIdentifier = (s: string): boolean => {
      const cleaned = cleanSchemaStr(s);
      return cleaned !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleaned);
    };
    const isCaseModeStr = (v: unknown): boolean =>
      typeof v === "string" &&
      /^(?:upper|uppercase|touppercase|to_upper|lower|lowercase|tolowercase|to_lower)$/i.test(
        v
          .trim()
          .replace(/^["'`]|["'`]$/g, "")
          .trim(),
      );
    const hasCaseModeOpt = (v: unknown): boolean =>
      isRecord(v) &&
      [
        "mode",
        "caseMode",
        "case_mode",
        "case",
        "type",
        "operation",
        "action",
        "format",
        "to",
        "direction",
      ].some((k) => k in v && isCaseModeStr(v[k]));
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
    const isSinglePartIdentifier = (v: unknown): v is string =>
      typeof v === "string" &&
      splitUnquotedDotsLocal(v.trim()).filter((p) => p !== "").length === 1;
    const isQualifiedColRef = (s: string): boolean => {
      const trimmed = s.trim();
      let parts = splitUnquotedDotsLocal(trimmed).filter((p) => p !== "");
      if (
        parts.length === 1 &&
        trimmed.includes(".") &&
        ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
          (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
          (trimmed.startsWith("`") && trimmed.endsWith("`")) ||
          (trimmed.startsWith("[") && trimmed.endsWith("]")))
      ) {
        parts = splitUnquotedDotsLocal(trimmed.slice(1, -1).trim()).filter(
          (p) => p !== "",
        );
      }
      if (parts.length < 2) return false;
      if (
        parts.length === 2 &&
        ["main", "temp"].includes(cleanSchemaStr(parts[0] ?? ""))
      ) {
        return false;
      }
      return true;
    };
    const isTableIdentifierArg = (v: unknown): v is string =>
      typeof v === "string" &&
      v.trim() !== "" &&
      !isNumericArg(v) &&
      !isWhereString(v);
    const hasMainOrTempPair =
      isTableIdentifierArg(args[0]) &&
      isTableIdentifierArg(args[1]) &&
      ((isSinglePartIdentifier(args[0]) &&
        ["main", "temp"].includes(cleanSchemaStr(args[0]))) ||
        (isSinglePartIdentifier(args[1]) &&
          ["main", "temp"].includes(cleanSchemaStr(args[1]))));
    const hasSchemaTableOptionsOnly =
      args.length === 3 &&
      hasColumnOpt(args[2]) &&
      (hasMainOrTempPair ||
        (isSinglePartIdentifier(args[0]) &&
          isSinglePartIdentifier(args[1]) &&
          (isSchemaIdentifier(args[0]) || isSchemaIdentifier(args[1])) &&
          (isFixedModeMethod || hasCaseModeOpt(args[2]))));
    const hasLeadingSchema =
      hasSchemaTableOptionsOnly ||
      (args.length >= 3 &&
        typeof args[2] === "string" &&
        !isNumericArg(args[2]) &&
        !isWhereString(args[2]) &&
        ((hasMainOrTempPair &&
          (!isCaseModeStr(args[2]) ||
            (args.length >= 4 &&
              (isCaseModeStr(args[3]) || hasCaseModeOpt(args[3]))))) ||
          (isSinglePartIdentifier(args[0]) &&
            isSinglePartIdentifier(args[1]) &&
            (isSchemaIdentifier(args[0]) || isSchemaIdentifier(args[1])) &&
            isColIdentifier(args[2]) &&
            !isCaseModeStr(args[2]) &&
            (isFixedModeMethod ||
              (args.length >= 4 &&
                (isCaseModeStr(args[3]) ||
                  hasCaseModeOpt(args[3]) ||
                  (typeof args[3] === "string" &&
                    !isWhereString(args[3]) &&
                    !isNumericArg(args[3]))))))));
    const hasOneArgQualifiedCol =
      !hasLeadingSchema &&
      args.length >= 1 &&
      typeof args[0] === "string" &&
      isQualifiedColRef(args[0]) &&
      (isFixedModeMethod
        ? args.length === 1 ||
          (typeof args[1] !== "string" && !hasColumnOpt(args[1])) ||
          isWhereString(args[1]) ||
          isNumericArg(args[1])
        : (isCaseModeStr(args[1]) &&
            !(args.length >= 3 && isCaseModeStr(args[2]))) ||
          (args.length === 2 &&
            isRecord(args[1]) &&
            !hasColumnOpt(args[1]) &&
            hasCaseModeOpt(args[1])));
    const startIdx = hasSchemaTableOptionsOnly
      ? 2
      : hasLeadingSchema
        ? 3
        : hasOneArgQualifiedCol
          ? 1
          : 2;

    if (hasLeadingSchema || hasOneArgQualifiedCol || args.length >= 3) {
      const dynamicMapping: string[] = hasSchemaTableOptionsOnly
        ? ["schema", "table"]
        : hasLeadingSchema
          ? ["schema", "table", "column"]
          : hasOneArgQualifiedCol
            ? ["column"]
            : ["table", "column"];
      const restKeys = isFixedModeMethod
        ? ["conditions", "limit", "offset", "mode"]
        : ["mode", "conditions", "limit", "offset"];
      for (let i = startIdx; i < args.length; i++) {
        const arg = args[i];
        if (
          typeof arg === "number" ||
          typeof arg === "bigint" ||
          (isNumericArg(arg) &&
            (isFixedModeMethod || dynamicMapping.includes("mode")))
        ) {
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
        } else if (typeof arg === "string") {
          if (
            !dynamicMapping.includes("mode") &&
            (!isFixedModeMethod ||
              /^(upper|uppercase|touppercase|to_upper|lower|lowercase|tolowercase|to_lower)$/i.test(
                arg.trim(),
              ))
          ) {
            dynamicMapping.push("mode");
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
