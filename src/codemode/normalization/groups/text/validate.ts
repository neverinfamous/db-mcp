/**
 * db-mcp - Text Validate Positional Normalization
 *
 * Normalizes positional arguments for text.validate / textValidate.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isSetOrMap } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";

export function normalizeTextValidate(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;

  if (
    (methodName === "validate" ||
      methodName === "textValidate" ||
      scopedKey === "text.validate" ||
      scopedKey === "text.textValidate") &&
    groupName !== "json" &&
    scopedKey !== "json.validate"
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
    const isRegExpValue = (v: unknown): boolean =>
      v instanceof RegExp ||
      Object.prototype.toString.call(v) === "[object RegExp]" ||
      (isRecord(v) &&
        typeof v["source"] === "string" &&
        typeof v["flags"] === "string");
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
    const isValidatePatternVal = (v: unknown): boolean =>
      isRegExpValue(v) ||
      (typeof v === "string" &&
        /^(?:email|e[_-\s]?mail|mail|phone|tel|telephone|phone[_-\s]?number|phonenumber|url|uri|uuid|guid|ipv4|ip|ip[_-\s]?address|ipv4[_-\s]?address|custom|regex|regexp)$/i.test(
          v
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim(),
        ));
    const isCustomKeywordStr = (v: unknown): boolean =>
      typeof v === "string" &&
      /^(?:custom|regex|regexp)$/i.test(
        v
          .trim()
          .replace(/^["'`]|["'`]$/g, "")
          .trim(),
      );
    const hasValidatePatternOpt = (v: unknown): boolean =>
      isRecord(v) &&
      !isRegExpValue(v) &&
      ([
        "customPattern",
        "custom_pattern",
        "regex",
        "regexp",
        "customRegex",
        "custom_regex",
        "expr",
        "expression",
      ].some(
        (k) => k in v && (typeof v[k] === "string" || isRegExpValue(v[k])),
      ) ||
        [
          "pattern",
          "validationType",
          "validator",
          "type",
          "format",
          "mode",
          "rule",
        ].some((k) => k in v && isValidatePatternVal(v[k])));
    const hasColumnOpt = (v: unknown): boolean =>
      isRecord(v) &&
      !isRegExpValue(v) &&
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
      isRecord(args[2]) &&
      !isRegExpValue(args[2]) &&
      (hasBuiltInSchemaPair ||
        (isSchemaIdentifier(args[0]) &&
          hasColumnOpt(args[2]) &&
          hasValidatePatternOpt(args[2])));
    const hasSchemaTableColOptionsOnly =
      args.length === 4 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      hasAllowedSchemaTableDots &&
      typeof args[2] === "string" &&
      !isCustomKeywordStr(args[2]) &&
      isRecord(args[3]) &&
      !isRegExpValue(args[3]) &&
      !hasColumnOpt(args[3]) &&
      (hasBuiltInSchemaPair ||
        (isSchemaIdentifier(args[0]) &&
          cleanSchemaStr(args[1]) !== cleanSchemaStr(args[2]) &&
          hasValidatePatternOpt(args[3])));
    const hasLeadingSchema =
      hasSchemaTableOptionsOnly ||
      hasSchemaTableColOptionsOnly ||
      (args.length >= 4 &&
        typeof args[0] === "string" &&
        typeof args[1] === "string" &&
        hasAllowedSchemaTableDots &&
        typeof args[2] === "string" &&
        !isCustomKeywordStr(args[2]) &&
        (hasBuiltInSchemaPair
          ? typeof args[3] === "string" ||
            isRegExpValue(args[3]) ||
            ((args[3] === undefined || args[3] === null) && args.length >= 5)
          : isSchemaIdentifier(args[0]) &&
            (isValidatePatternVal(args[3]) ||
              (secondArgDotParts.length < 2 &&
                isSchemaIdentifier(args[1]) &&
                typeof args[3] === "string" &&
                args[3].trim() !== "" &&
                !isValidatePatternVal(args[2]) &&
                !isWhereString(args[3]) &&
                !isNumericArg(args[3])) ||
              ((args[3] === undefined || args[3] === null) &&
                args.length >= 5 &&
                (isRegExpValue(args[4]) ||
                  (typeof args[4] === "string" &&
                    args[4].trim() !== "" &&
                    !isNumericArg(args[4]) &&
                    !isWhereString(args[4])))))));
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
        (isValidatePatternVal(args[1]) ||
          (isRecord(args[1]) &&
            !isRegExpValue(args[1]) &&
            !hasColumnOpt(args[1]) &&
            hasValidatePatternOpt(args[1])))) ||
        (args.length >= 3 &&
          ((isValidatePatternVal(args[1]) &&
            !(
              firstArgQualifiedParts.length === 2 &&
              typeof args[1] === "string" &&
              !isCustomKeywordStr(args[1]) &&
              (isValidatePatternVal(args[2]) ||
                hasValidatePatternOpt(args[2]) ||
                ((args[2] === undefined ||
                  args[2] === null ||
                  (typeof args[2] === "string" && args[2].trim() === "")) &&
                  args.length >= 4 &&
                  (isRegExpValue(args[3]) ||
                    (typeof args[3] === "string" &&
                      args[3].trim() !== "" &&
                      !isNumericArg(args[3]) &&
                      !isWhereString(args[3])))))
            )) ||
            ((args[1] === undefined ||
              args[1] === null ||
              (typeof args[1] === "string" && args[1].trim() === "")) &&
              (isRegExpValue(args[2]) ||
                (typeof args[2] === "string" &&
                  args[2].trim() !== "" &&
                  !isNumericArg(args[2]) &&
                  !isWhereString(args[2])))))));
    const hasPositionalPattern = hasOneArgQualifiedCol
      ? !(
          args.length === 2 &&
          isRecord(args[1]) &&
          !isRegExpValue(args[1]) &&
          !hasColumnOpt(args[1])
        )
      : !hasSchemaTableOptionsOnly && !hasSchemaTableColOptionsOnly;
    const startIdx = hasSchemaTableOptionsOnly
      ? 2
      : hasSchemaTableColOptionsOnly
        ? 3
        : hasLeadingSchema
          ? 4
          : hasOneArgQualifiedCol
            ? hasPositionalPattern
              ? 2
              : 1
            : 3;
    const patternArg = hasPositionalPattern
      ? args[hasLeadingSchema ? 3 : hasOneArgQualifiedCol ? 1 : 2]
      : undefined;
    const isPatternRegExp = isRegExpValue(patternArg);
    const isEmptyPatternWithCustomArg =
      hasPositionalPattern &&
      (patternArg === undefined ||
        patternArg === null ||
        (typeof patternArg === "string" && patternArg.trim() === "")) &&
      args.length > startIdx &&
      (isRegExpValue(args[startIdx]) ||
        (typeof args[startIdx] === "string" &&
          args[startIdx].trim() !== "" &&
          !isNumericArg(args[startIdx]) &&
          !isWhereString(args[startIdx])));
    const isCustomPattern =
      isPatternRegExp ||
      isEmptyPatternWithCustomArg ||
      (typeof patternArg === "string" &&
        ["custom", "regex", "regexp"].includes(
          patternArg
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim()
            .toLowerCase(),
        ));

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
            ? [...schemaTablePair, "column", "pattern"]
            : hasOneArgQualifiedCol
              ? hasPositionalPattern
                ? ["column", "pattern"]
                : ["column"]
              : ["table", "column", "pattern"];
      const restKeys = isCustomPattern
        ? isPatternRegExp
          ? ["customFlags", "conditions", "limit", "offset", "maxInvalid"]
          : [
              "customPattern",
              "customFlags",
              "conditions",
              "limit",
              "offset",
              "maxInvalid",
            ]
        : ["conditions", "limit", "offset", "maxInvalid"];
      for (let i = startIdx; i < args.length; i++) {
        const arg = args[i];
        if (arg === undefined) {
          const hasLaterCondition =
            !isCustomPattern &&
            !dynamicMapping.includes("conditions") &&
            args
              .slice(i + 1)
              .some(
                (a) =>
                  Array.isArray(a) ||
                  (isRecord(a) && !isRegExpValue(a)) ||
                  isSetOrMap(a) ||
                  isWhereString(a),
              );
          if (hasLaterCondition && !dynamicMapping.includes("customPattern")) {
            dynamicMapping.push("customPattern");
          } else if (
            hasLaterCondition &&
            !dynamicMapping.includes("customFlags")
          ) {
            dynamicMapping.push("customFlags");
          } else {
            const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
            if (fallback !== undefined) dynamicMapping.push(fallback);
          }
        } else if (
          isCustomPattern &&
          !isPatternRegExp &&
          (typeof arg === "string" || isRegExpValue(arg)) &&
          !dynamicMapping.includes("customPattern")
        ) {
          dynamicMapping.push("customPattern");
        } else if (isNumericArg(arg)) {
          if (!dynamicMapping.includes("limit")) {
            dynamicMapping.push("limit");
          } else if (!dynamicMapping.includes("offset")) {
            dynamicMapping.push("offset");
          } else if (!dynamicMapping.includes("maxInvalid")) {
            dynamicMapping.push("maxInvalid");
          } else {
            const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
            if (fallback !== undefined) dynamicMapping.push(fallback);
          }
        } else if (
          (Array.isArray(arg) ||
            (isRecord(arg) && !isRegExpValue(arg)) ||
            isSetOrMap(arg) ||
            isWhereString(arg)) &&
          !dynamicMapping.includes("conditions")
        ) {
          dynamicMapping.push("conditions");
        } else if (
          isCustomPattern &&
          typeof arg === "string" &&
          (isPatternRegExp || dynamicMapping.includes("customPattern")) &&
          !dynamicMapping.includes("customFlags")
        ) {
          dynamicMapping.push("customFlags");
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
