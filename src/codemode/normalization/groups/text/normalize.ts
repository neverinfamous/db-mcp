/**
 * db-mcp - Text Normalize Positional Normalization
 *
 * Normalizes positional arguments for text.normalize / textNormalize.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isSetOrMap } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";

export function normalizeTextNormalize(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;

  if (
    (methodName === "normalize" ||
      methodName === "textNormalize" ||
      scopedKey === "text.normalize" ||
      scopedKey === "text.textNormalize") &&
    groupName !== "vector" &&
    groupName !== "json" &&
    scopedKey !== "vector.normalize" &&
    scopedKey !== "json.normalize"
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
        /[a-zA-Z0-9_"'\s]\s*(?:[=<>!]+|\b(?:is|in|like|glob|between|and|or)\b)\s*[a-zA-Z0-9_"'\s(]/i.test(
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
      if (typeof v !== "string") return false;
      const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
      return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
    };
    const isSchemaIdentifier = (s: string): boolean => {
      const cleaned = cleanSchemaStr(s);
      return cleaned !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleaned);
    };
    const isNormalizeModeStr = (v: unknown): boolean =>
      typeof v === "string" &&
      /^(?:nfc|nfd|nfkc|nfkd|strip[_-\s]?accents|remove[_-\s]?accents|no[_-\s]?accents|deaccent|unaccent|accents)$/i.test(
        v
          .trim()
          .replace(/^["'`]|["'`]$/g, "")
          .trim(),
      );
    const hasNormalizeModeOpt = (v: unknown): boolean =>
      isRecord(v) &&
      [
        "mode",
        "form",
        "normalization",
        "type",
        "operation",
        "action",
        "format",
      ].some((k) => k in v && isNormalizeModeStr(v[k]));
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
    const firstArgDotParts =
      typeof args[0] === "string"
        ? splitUnquotedDotsLocal(args[0].trim()).filter((p) => p !== "")
        : [];
    const secondArgDotParts =
      typeof args[1] === "string"
        ? splitUnquotedDotsLocal(args[1].trim()).filter((p) => p !== "")
        : [];
    const isFirstBuiltInSchema =
      typeof args[0] === "string" &&
      ["main", "temp"].includes(cleanSchemaStr(args[0]));
    const isSecondBuiltInSchema =
      typeof args[1] === "string" &&
      ["main", "temp"].includes(cleanSchemaStr(args[1]));
    const hasBuiltInSchemaPair =
      isFirstBuiltInSchema !== isSecondBuiltInSchema;
    const hasAllowedSchemaTableDots =
      hasBuiltInSchemaPair
        ? firstArgDotParts.length < 2 || secondArgDotParts.length < 2
        : firstArgDotParts.length < 2;
    const hasSchemaTableOptionsOnly =
      args.length === 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      hasAllowedSchemaTableDots &&
      !isNormalizeModeStr(args[1]) &&
      isRecord(args[2]) &&
      (hasBuiltInSchemaPair ||
        (isSchemaIdentifier(args[0]) &&
          hasColumnOpt(args[2]) &&
          hasNormalizeModeOpt(args[2])));
    const hasSchemaTableColOptionsOnly =
      args.length === 4 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      hasAllowedSchemaTableDots &&
      !isNormalizeModeStr(args[1]) &&
      typeof args[2] === "string" &&
      !isNormalizeModeStr(args[2]) &&
      isRecord(args[3]) &&
      !hasColumnOpt(args[3]) &&
      (hasBuiltInSchemaPair ||
        (isSchemaIdentifier(args[0]) && hasNormalizeModeOpt(args[3])));
    const hasLeadingSchema =
      hasSchemaTableOptionsOnly ||
      hasSchemaTableColOptionsOnly ||
      (args.length >= 4 &&
        typeof args[0] === "string" &&
        typeof args[1] === "string" &&
        hasAllowedSchemaTableDots &&
        !isNormalizeModeStr(args[1]) &&
        typeof args[2] === "string" &&
        !isNormalizeModeStr(args[2]) &&
        (hasBuiltInSchemaPair
          ? typeof args[3] === "string"
          : isSchemaIdentifier(args[0]) &&
            (isNormalizeModeStr(args[3]) ||
              (secondArgDotParts.length < 2 &&
                isSchemaIdentifier(args[1]) &&
                typeof args[3] === "string" &&
                args[3].trim() !== "" &&
                !isWhereString(args[3]) &&
                !isNumericArg(args[3])))));
    const firstArgQualifiedParts = (() => {
      if (hasLeadingSchema || typeof args[0] !== "string") return [];
      const trimmedFirst = args[0].trim();
      if (
        firstArgDotParts.length === 1 &&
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
      return firstArgDotParts;
    })();
    const hasOneArgQualifiedCol =
      !hasLeadingSchema &&
      args.length >= 2 &&
      firstArgQualifiedParts.length >= 2 &&
      ((args.length === 2 &&
        (isNormalizeModeStr(args[1]) ||
          (isRecord(args[1]) &&
            !hasColumnOpt(args[1]) &&
            hasNormalizeModeOpt(args[1])))) ||
        (args.length >= 3 &&
          isNormalizeModeStr(args[1]) &&
          !isNormalizeModeStr(args[2]) &&
          !(
            firstArgQualifiedParts.length === 2 && hasNormalizeModeOpt(args[2])
          ) &&
          (firstArgQualifiedParts.length >= 3 ||
            isNumericArg(args[2]) ||
            isWhereString(args[2]) ||
            Array.isArray(args[2]) ||
            isRecord(args[2]) ||
            isSetOrMap(args[2]) ||
            args[2] === undefined ||
            args[2] === null)));
    const hasPositionalMode = hasOneArgQualifiedCol
      ? isNormalizeModeStr(args[1])
      : !hasSchemaTableOptionsOnly && !hasSchemaTableColOptionsOnly;
    const startIdx = hasSchemaTableOptionsOnly
      ? 2
      : hasSchemaTableColOptionsOnly
        ? 3
        : hasLeadingSchema
          ? 4
          : hasOneArgQualifiedCol
            ? hasPositionalMode
              ? 2
              : 1
            : 3;

    if (hasLeadingSchema || hasOneArgQualifiedCol || args.length >= 4) {
      const schemaTablePair: [string, string] =
        isSecondBuiltInSchema && !isFirstBuiltInSchema
          ? ["table", "schema"]
          : ["schema", "table"];
      const dynamicMapping: string[] = hasSchemaTableOptionsOnly
        ? [...schemaTablePair]
        : hasSchemaTableColOptionsOnly
          ? [...schemaTablePair, "column"]
          : hasLeadingSchema
            ? [...schemaTablePair, "column", "mode"]
            : hasOneArgQualifiedCol
              ? hasPositionalMode
                ? ["column", "mode"]
                : ["column"]
              : ["table", "column", "mode"];
      const restKeys = ["conditions", "limit", "offset"];
      for (let i = startIdx; i < args.length; i++) {
        const arg = args[i];
        if (arg === undefined) {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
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
