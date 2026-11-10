/**
 * db-mcp - Text Substring Positional Normalization
 *
 * Normalizes positional arguments for text.substring / substr.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isSetOrMap } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";

export function normalizeTextSubstring(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;

  if (
    methodName === "substring" ||
    scopedKey === "text.substring" ||
    methodName === "textSubstring" ||
    scopedKey === "text.textSubstring" ||
    methodName === "substr" ||
    scopedKey === "text.substr" ||
    methodName === "textSubstr" ||
    scopedKey === "text.textSubstr"
  ) {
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
        /[a-zA-Z0-9_"'\s)\]]\s*(?:[=<>!]+|\b(?:is|in|like|glob|between|and|or)\b)\s*[a-zA-Z0-9_"'\s(]/i.test(
          v,
        )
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
    const isSchemaIdentifier = (s: string): boolean => {
      const cleaned = cleanSchemaStr(s);
      return cleaned !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleaned);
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
    const hasStartOpt = (v: unknown): boolean =>
      isRecord(v) &&
      ("start" in v ||
        "startIndex" in v ||
        "start_index" in v ||
        "startPos" in v ||
        "start_pos" in v ||
        "from" in v ||
        "index" in v ||
        "position" in v ||
        "pos" in v);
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
          hasStartOpt(args[2])));
    const hasLeadingSchema =
      hasSchemaTableOptionsOnly ||
      (args.length >= 4 &&
        typeof args[2] === "string" &&
        !isNumericArg(args[2]) &&
        !isWhereString(args[2]) &&
        ((hasMainOrTempPair &&
          (isNumericArg(args[3]) || isRecord(args[3]))) ||
          (isSinglePartIdentifier(args[0]) &&
            isSinglePartIdentifier(args[1]) &&
            (isSchemaIdentifier(args[0]) || isSchemaIdentifier(args[1])) &&
            isColIdentifier(args[2]) &&
            (isNumericArg(args[3]) || hasStartOpt(args[3])))));
    const hasOneArgQualifiedCol =
      !hasLeadingSchema &&
      args.length >= 2 &&
      typeof args[0] === "string" &&
      isQualifiedColRef(args[0]) &&
      (isNumericArg(args[1]) ||
        (args.length === 2 &&
          isRecord(args[1]) &&
          !hasColumnOpt(args[1]) &&
          hasStartOpt(args[1])));
    const hasPositionalStart = hasOneArgQualifiedCol
      ? isNumericArg(args[1])
      : !hasSchemaTableOptionsOnly &&
        (!hasLeadingSchema || isNumericArg(args[3]));
    const startIdx = hasSchemaTableOptionsOnly
      ? 2
      : hasLeadingSchema
        ? hasPositionalStart
          ? 4
          : 3
        : hasOneArgQualifiedCol
          ? hasPositionalStart
            ? 2
            : 1
          : 3;

    if (hasLeadingSchema || hasOneArgQualifiedCol || args.length >= 4) {
      const dynamicMapping: string[] = hasSchemaTableOptionsOnly
        ? ["schema", "table"]
        : hasLeadingSchema
          ? hasPositionalStart
            ? ["schema", "table", "column", "start"]
            : ["schema", "table", "column"]
          : hasOneArgQualifiedCol
            ? hasPositionalStart
              ? ["column", "start"]
              : ["column"]
            : ["table", "column", "start"];
      const restKeys = ["length", "conditions", "limit", "offset"];
      for (let i = startIdx; i < args.length; i++) {
        const arg = args[i];
        if (
          (arg === undefined || arg === null) &&
          i === startIdx &&
          hasPositionalStart &&
          !dynamicMapping.includes("length")
        ) {
          dynamicMapping.push("length");
        } else if (
          (Array.isArray(arg) ||
            isRecord(arg) ||
            isSetOrMap(arg) ||
            isWhereString(arg)) &&
          !dynamicMapping.includes("conditions")
        ) {
          dynamicMapping.push("conditions");
        } else if (isNumericArg(arg)) {
          if (
            !dynamicMapping.includes("length") &&
            !dynamicMapping.includes("conditions")
          ) {
            dynamicMapping.push("length");
          } else if (!dynamicMapping.includes("limit")) {
            dynamicMapping.push("limit");
          } else if (!dynamicMapping.includes("offset")) {
            dynamicMapping.push("offset");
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
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
