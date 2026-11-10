/**
 * db-mcp - Text Replace Positional Normalization
 *
 * Normalizes positional arguments for text.replace / textReplace.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isBinaryOrDateValue, isSetOrMap } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";

export function normalizeTextReplace(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;

  if (
    methodName === "replace" ||
    scopedKey === "text.replace" ||
    methodName === "textReplace" ||
    scopedKey === "text.textReplace"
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
      /^(?:[a-zA-Z_][a-zA-Z0-9_.]*[a-zA-Z0-9]|[a-zA-Z]|"[^"]+"|'[^']+'|`[^`]+`|\[[^\]]+\])$/.test(
        v.trim(),
      );
    const splitUnquotedDotsLocal = (s: string): string[] => {
      const parts: string[] = [];
      let current = "";
      let quoteChar: string | null = null;
      for (const ch of s) {
        if (quoteChar !== null) {
          current += ch;
          if (
            (quoteChar === "[" && ch === "]") ||
            (quoteChar !== "[" && ch === quoteChar)
          ) {
            quoteChar = null;
          }
        } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
          quoteChar = ch;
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
          trimmed.includes("{") &&
          trimmed.includes(":")) ||
        (trimmed.startsWith("{") &&
          trimmed.endsWith("}") &&
          trimmed.includes(":"))
      ) {
        try {
          const parsed = JSON.parse(trimmed) as unknown;
          if (Array.isArray(parsed)) {
            return (
              parsed.length > 0 &&
              parsed.every(
                (item) => isRecord(item) && Object.keys(item).length > 0,
              )
            );
          }
          return isRecord(parsed) && Object.keys(parsed).length > 0;
        } catch {
          return false;
        }
      }
      return (
        !/[;]|--|\/\*/.test(v) &&
        /^\s*(?:"[^"]+"|[a-zA-Z_][a-zA-Z0-9_.]*)\s*(?:(?:[=<>!]+)\s*(?:'[^']*'|"[^"]*"|-?\d+(?:\.\d+)?\b)|\s+(?:[=<>!]+|\b(?:is|in|like|glob|between|and|or)\b)\s+(?:'[^']*'|"[^"]*"|[a-zA-Z0-9_(+-]))/i.test(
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
    const hasColumnOpt = (v: unknown): boolean =>
      isRecord(v) &&
      !isBinaryOrDateValue(v) &&
      [
        "column",
        "columnName",
        "column_name",
        "col",
        "field",
        "columns",
        "columnNames",
        "cols",
        "fields",
      ].some((k) => k in v);
    const hasSearchOpt = (v: unknown): boolean =>
      isRecord(v) &&
      !isBinaryOrDateValue(v) &&
      ["search", "searchPattern", "find", "from", "oldText"].some(
        (k) => k in v,
      );
    const hasReplaceOpt = (v: unknown): boolean =>
      isRecord(v) &&
      !isBinaryOrDateValue(v) &&
      [
        "replacement",
        "replaceWith",
        "replace",
        "with",
        "newText",
        "to",
        "value",
      ].some((k) => k in v);
    const hasSearchOrReplaceOpt = (v: unknown): boolean =>
      hasSearchOpt(v) || hasReplaceOpt(v);
    const getQualifiedColParts = (s: string): string[] => {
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
      return parts;
    };
    const isQualifiedColRef = (s: string): boolean => {
      const parts = getQualifiedColParts(s);
      return (
        (parts.length === 2 &&
          parts[0] !== undefined &&
          !["main", "temp"].includes(cleanSchemaStr(parts[0]))) ||
        parts.length >= 3
      );
    };
    const isSinglePartIdentifier = (s: string): boolean =>
      splitUnquotedDotsLocal(s.trim()).filter((p) => p !== "").length === 1;
    const hasSchemaTableOptionsOnly =
      args.length === 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      isSinglePartIdentifier(args[0]) &&
      isSinglePartIdentifier(args[1]) &&
      hasColumnOpt(args[2]) &&
      (["main", "temp"].includes(cleanSchemaStr(args[0])) ||
        ["main", "temp"].includes(cleanSchemaStr(args[1])) ||
        ((isSchemaIdentifier(args[0]) || isSchemaIdentifier(args[1])) &&
          hasSearchOrReplaceOpt(args[2])));
    const hasSchemaTableColOptionsOnly =
      args.length === 4 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      isSinglePartIdentifier(args[0]) &&
      isSinglePartIdentifier(args[1]) &&
      typeof args[2] === "string" &&
      hasSearchOpt(args[3]) &&
      !hasColumnOpt(args[3]) &&
      (["main", "temp"].includes(cleanSchemaStr(args[0])) ||
        ["main", "temp"].includes(cleanSchemaStr(args[1])) ||
        ((isSchemaIdentifier(args[0]) || isSchemaIdentifier(args[1])) &&
          isColIdentifier(args[2])));
    const hasSchemaTableColSearchOptionsOnly =
      args.length === 5 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      isSinglePartIdentifier(args[0]) &&
      isSinglePartIdentifier(args[1]) &&
      typeof args[2] === "string" &&
      typeof args[3] === "string" &&
      hasSearchOrReplaceOpt(args[4]) &&
      !hasColumnOpt(args[4]) &&
      (["main", "temp"].includes(cleanSchemaStr(args[0])) ||
        ["main", "temp"].includes(cleanSchemaStr(args[1])) ||
        ((isSchemaIdentifier(args[0]) || isSchemaIdentifier(args[1])) &&
          isColIdentifier(args[2])));
    const hasLeadingSchema =
      hasSchemaTableOptionsOnly ||
      hasSchemaTableColOptionsOnly ||
      hasSchemaTableColSearchOptionsOnly ||
      (args.length >= 5 &&
        typeof args[0] === "string" &&
        typeof args[1] === "string" &&
        isSinglePartIdentifier(args[0]) &&
        isSinglePartIdentifier(args[1]) &&
        (isSchemaIdentifier(args[0]) || isSchemaIdentifier(args[1])) &&
        isColIdentifier(args[0]) &&
        isColIdentifier(args[1]) &&
        isColIdentifier(args[2]) &&
        typeof args[3] === "string" &&
        typeof args[4] === "string" &&
        (["main", "temp"].includes(cleanSchemaStr(args[0])) ||
          ["main", "temp"].includes(cleanSchemaStr(args[1])) ||
          !isWhereString(args[4]) ||
          (args.length >= 6 &&
            (Array.isArray(args[5]) ||
              isRecord(args[5]) ||
              isSetOrMap(args[5]) ||
              isWhereString(args[5])))));
    const hasOneArgQualifiedColOptions =
      !hasLeadingSchema &&
      args.length === 2 &&
      typeof args[0] === "string" &&
      isQualifiedColRef(args[0]) &&
      hasSearchOrReplaceOpt(args[1]) &&
      !hasColumnOpt(args[1]);
    const hasTwoArgQualifiedColOptions =
      !hasLeadingSchema &&
      args.length === 3 &&
      typeof args[0] === "string" &&
      isQualifiedColRef(args[0]) &&
      typeof args[1] === "string" &&
      hasReplaceOpt(args[2]) &&
      !hasSearchOpt(args[2]) &&
      !hasColumnOpt(args[2]);
    const hasTwoArgQualifiedCol =
      !hasLeadingSchema &&
      args.length >= 3 &&
      typeof args[0] === "string" &&
      isQualifiedColRef(args[0]) &&
      typeof args[1] === "string" &&
      typeof args[2] === "string" &&
      (args.length === 3 ||
        (typeof args[3] !== "string" &&
          !(
            isRecord(args[3]) &&
            (hasSearchOrReplaceOpt(args[3]) || hasColumnOpt(args[3]))
          )) ||
        isWhereString(args[3]) ||
        (getQualifiedColParts(args[0]).length >= 3 &&
          isNumericArg(args[3])));
    const startIdx = hasOneArgQualifiedColOptions
      ? 1
      : hasSchemaTableOptionsOnly || hasTwoArgQualifiedColOptions
        ? 2
        : hasSchemaTableColOptionsOnly || hasTwoArgQualifiedCol
          ? 3
          : hasSchemaTableColSearchOptionsOnly
            ? 4
            : hasLeadingSchema
              ? 5
              : 4;
    if (
      hasLeadingSchema ||
      hasOneArgQualifiedColOptions ||
      hasTwoArgQualifiedColOptions ||
      hasTwoArgQualifiedCol ||
      args.length > 4
    ) {
      const dynamicMapping: string[] = hasOneArgQualifiedColOptions
        ? ["column"]
        : hasSchemaTableOptionsOnly
          ? ["schema", "table"]
          : hasTwoArgQualifiedColOptions
            ? ["column", "search"]
            : hasSchemaTableColOptionsOnly
              ? ["schema", "table", "column"]
              : hasSchemaTableColSearchOptionsOnly
                ? ["schema", "table", "column", "search"]
                : hasLeadingSchema
                  ? ["schema", "table", "column", "search", "replacement"]
                  : hasTwoArgQualifiedCol
                    ? ["column", "search", "replacement"]
                    : ["table", "column", "search", "replacement"];
      const restKeys = ["conditions", "expectedVersion"];
      for (let i = startIdx; i < args.length; i++) {
        const arg = args[i];
        if (isNumericArg(arg) && !dynamicMapping.includes("expectedVersion")) {
          dynamicMapping.push("expectedVersion");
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
