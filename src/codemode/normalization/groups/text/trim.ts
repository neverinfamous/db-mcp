/**
 * db-mcp - Text Trim Positional Normalization
 *
 * Normalizes positional arguments for text.trim / textTrim.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isBinaryOrDateValue, isSetOrMap } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";

export function normalizeTextTrim(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;

  if (
    methodName === "trim" ||
    scopedKey === "text.trim" ||
    methodName === "textTrim" ||
    scopedKey === "text.textTrim"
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
    const isTrimModeStr = (v: unknown): boolean =>
      typeof v === "string" &&
      /^(?:both|left|right|ltrim|rtrim|trim|start|end|leading|trailing|trim_start|trimstart|trim_end|trimend|trim_left|trimleft|trim_right|trimright|all|sides)$/.test(
        v
          .trim()
          .replace(/^["'`]|["'`]$/g, "")
          .trim()
          .toLowerCase()
          .replace(/[\s-]+/g, "_"),
      );
    const isNumericArg = (v: unknown): boolean => {
      if (typeof v === "number" || typeof v === "bigint") return true;
      if (typeof v === "string") {
        const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
        return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
      }
      return false;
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
    const hasTrimOpt = (v: unknown): boolean =>
      isRecord(v) &&
      !isBinaryOrDateValue(v) &&
      [
        "mode",
        "side",
        "direction",
        "trimMode",
        "type",
        "characters",
        "chars",
        "char",
        "trimChars",
        "conditions",
        "condition",
        "filter",
        "where",
        "whereClause",
        "limit",
        "maxResults",
        "maxRows",
        "topK",
        "offset",
        "skip",
      ].some((k) => k in v);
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
      (isSchemaIdentifier(args[0]) || isSchemaIdentifier(args[1]));
    const hasLeadingSchema =
      hasSchemaTableOptionsOnly ||
      (args.length >= 3 &&
        typeof args[0] === "string" &&
        typeof args[1] === "string" &&
        isSinglePartIdentifier(args[0]) &&
        isSinglePartIdentifier(args[1]) &&
        typeof args[2] === "string" &&
        !isWhereString(args[2]) &&
        (((["main", "temp"].includes(cleanSchemaStr(args[0])) ||
          ["main", "temp"].includes(cleanSchemaStr(args[1]))) &&
          (args.length >= 4 || !isTrimModeStr(args[2]))) ||
          (args.length >= 4 &&
            (isSchemaIdentifier(args[0]) || isSchemaIdentifier(args[1])) &&
            !isTrimModeStr(args[2]) &&
            (isTrimModeStr(args[3]) ||
              hasTrimOpt(args[3]) ||
              isWhereString(args[3]) ||
              isNumericArg(args[3])))));
    const hasOneArgQualifiedCol =
      !hasLeadingSchema &&
      args.length >= 1 &&
      typeof args[0] === "string" &&
      isQualifiedColRef(args[0]) &&
      (args.length === 1 ||
        (typeof args[1] !== "string" && !hasColumnOpt(args[1])) ||
        isTrimModeStr(args[1]) ||
        isWhereString(args[1]) ||
        isNumericArg(args[1]));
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
      const restKeys = ["mode", "characters", "conditions", "limit", "offset"];
      for (let i = startIdx; i < args.length; i++) {
        const arg = args[i];
        const hasLaterConditionsArg = args
          .slice(i + 1)
          .some(
            (next) =>
              Array.isArray(next) ||
              isRecord(next) ||
              isSetOrMap(next) ||
              isWhereString(next),
          );
        if (
          typeof arg === "number" ||
          typeof arg === "bigint" ||
          (dynamicMapping.includes("characters") && isNumericArg(arg))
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
            (isWhereString(arg) &&
              (dynamicMapping.includes("characters") ||
                !hasLaterConditionsArg))) &&
          !dynamicMapping.includes("conditions")
        ) {
          dynamicMapping.push("conditions");
        } else if (typeof arg === "string") {
          if (!dynamicMapping.includes("mode")) {
            dynamicMapping.push("mode");
          } else if (!dynamicMapping.includes("characters")) {
            dynamicMapping.push("characters");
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
