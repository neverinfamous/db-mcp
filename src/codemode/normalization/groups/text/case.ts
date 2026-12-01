/**
 * db-mcp - Text Case Positional Normalization
 *
 * Normalizes positional arguments for text.case, upper, and lower.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isSetOrMap } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";
import {
  cleanTextSchemaStr,
  hasTextColumnOpt,
  isTextColIdentifier,
  isTextNumericArg,
  isTextQualifiedColRef,
  isTextSchemaIdentifier,
  isTextSinglePartIdent,
} from "./helpers.js";

function isCaseWhereString(v: unknown): boolean {
  if (typeof v !== "string") return false;
  const trimmed = v.trim();
  if (
    (trimmed.startsWith("[") && trimmed.endsWith("]") && trimmed.includes("{")) ||
    (trimmed.startsWith("{") && trimmed.endsWith("}"))
  ) {
    return true;
  }
  return (
    !/[;]|--|\/\*/.test(v) &&
    /(?:^|[a-zA-Z0-9_"')\]])\s*(?:[=<>!]+|\b(?:is|in|like|glob|between|and|or)\b)\s*[a-zA-Z0-9_"'\s(]/i.test(
      v,
    )
  );
}

const isCaseModeStr = (v: unknown): boolean =>
  typeof v === "string" &&
  /^(?:upper|uppercase|touppercase|to_upper|lower|lowercase|tolowercase|to_lower)$/i.test(
    v.trim().replace(/^["'`]|["'`]$/g, "").trim(),
  );

const CASE_MODE_OPT_KEYS = [
  "mode", "caseMode", "case_mode", "case", "type", "operation", "action", "format", "to", "direction",
];

const hasCaseModeOpt = (v: unknown): boolean =>
  isRecord(v) && CASE_MODE_OPT_KEYS.some((k) => k in v && isCaseModeStr(v[k]));

const isCaseTableIdentArg = (v: unknown): v is string =>
  typeof v === "string" && v.trim() !== "" && !isTextNumericArg(v) && !isCaseWhereString(v);

function resolveCasePrefix(
  args: unknown[],
  isFixedModeMethod: boolean,
): { dynamicMapping: string[]; startIdx: number } | undefined {
  const hasMainOrTempPair =
    isCaseTableIdentArg(args[0]) &&
    isCaseTableIdentArg(args[1]) &&
    ((isTextSinglePartIdent(args[0]) && ["main", "temp"].includes(cleanTextSchemaStr(args[0]))) ||
      (isTextSinglePartIdent(args[1]) && ["main", "temp"].includes(cleanTextSchemaStr(args[1]))));
  const hasSchemaTableOptionsOnly =
    args.length === 3 &&
    hasTextColumnOpt(args[2]) &&
    (hasMainOrTempPair ||
      (isTextSinglePartIdent(args[0]) &&
        isTextSinglePartIdent(args[1]) &&
        (isTextSchemaIdentifier(args[0]) || isTextSchemaIdentifier(args[1])) &&
        (isFixedModeMethod || hasCaseModeOpt(args[2]))));
  const hasLeadingSchema =
    hasSchemaTableOptionsOnly ||
    (args.length >= 3 &&
      typeof args[2] === "string" &&
      !isTextNumericArg(args[2]) &&
      !isCaseWhereString(args[2]) &&
      ((hasMainOrTempPair &&
        (!isCaseModeStr(args[2]) || (args.length >= 4 && (isCaseModeStr(args[3]) || hasCaseModeOpt(args[3]))))) ||
        (isTextSinglePartIdent(args[0]) &&
          isTextSinglePartIdent(args[1]) &&
          (isTextSchemaIdentifier(args[0]) || isTextSchemaIdentifier(args[1])) &&
          isTextColIdentifier(args[2]) &&
          !isCaseModeStr(args[2]) &&
          (isFixedModeMethod ||
            (args.length >= 4 &&
              (isCaseModeStr(args[3]) ||
                hasCaseModeOpt(args[3]) ||
                (typeof args[3] === "string" && !isCaseWhereString(args[3]) && !isTextNumericArg(args[3]))))))));
  const hasOneArgQualifiedCol =
    !hasLeadingSchema &&
    args.length >= 1 &&
    typeof args[0] === "string" &&
    isTextQualifiedColRef(args[0]) &&
    (isFixedModeMethod
      ? args.length === 1 || (typeof args[1] !== "string" && !hasTextColumnOpt(args[1])) ||
        isCaseWhereString(args[1]) || isTextNumericArg(args[1])
      : (isCaseModeStr(args[1]) && !(args.length >= 3 && isCaseModeStr(args[2]))) ||
        (args.length === 2 && isRecord(args[1]) && !hasTextColumnOpt(args[1]) && hasCaseModeOpt(args[1])));

  if (!hasLeadingSchema && !hasOneArgQualifiedCol && args.length < 3) return undefined;
  return {
    dynamicMapping: hasSchemaTableOptionsOnly
      ? ["schema", "table"]
      : hasLeadingSchema
        ? ["schema", "table", "column"]
        : hasOneArgQualifiedCol
          ? ["column"]
          : ["table", "column"],
    startIdx: hasSchemaTableOptionsOnly ? 2 : hasLeadingSchema ? 3 : hasOneArgQualifiedCol ? 1 : 2,
  };
}

function assignCaseTailArg(
  dynamicMapping: string[],
  arg: unknown,
  isFixedModeMethod: boolean,
  restKeys: readonly string[],
): void {
  if (
    typeof arg === "number" ||
    typeof arg === "bigint" ||
    (isTextNumericArg(arg) && (isFixedModeMethod || dynamicMapping.includes("mode")))
  ) {
    if (!dynamicMapping.includes("limit")) dynamicMapping.push("limit");
    else if (!dynamicMapping.includes("offset")) dynamicMapping.push("offset");
    else {
      const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
      if (fallback !== undefined) dynamicMapping.push(fallback);
    }
  } else if (
    (Array.isArray(arg) || isRecord(arg) || isSetOrMap(arg) || isCaseWhereString(arg)) &&
    !dynamicMapping.includes("conditions")
  ) {
    dynamicMapping.push("conditions");
  } else if (typeof arg === "string") {
    if (
      !dynamicMapping.includes("mode") &&
      (!isFixedModeMethod ||
        /^(upper|uppercase|touppercase|to_upper|lower|lowercase|tolowercase|to_lower)$/i.test(arg.trim()))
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

export function normalizeTextCase(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;

  if (
    methodName === "case" || scopedKey === "text.case" ||
    methodName === "textCase" || scopedKey === "text.textCase" ||
    methodName === "upper" || scopedKey === "text.upper" ||
    methodName === "uppercase" || scopedKey === "text.uppercase" ||
    methodName === "toUpper" || scopedKey === "text.toUpper" ||
    methodName === "toUpperCase" || scopedKey === "text.toUpperCase" ||
    methodName === "lower" || scopedKey === "text.lower" ||
    methodName === "lowercase" || scopedKey === "text.lowercase" ||
    methodName === "toLower" || scopedKey === "text.toLower" ||
    methodName === "toLowerCase" || scopedKey === "text.toLowerCase"
  ) {
    const isFixedModeMethod =
      methodName === "upper" || scopedKey === "text.upper" ||
      methodName === "uppercase" || scopedKey === "text.uppercase" ||
      methodName === "toUpper" || scopedKey === "text.toUpper" ||
      methodName === "toUpperCase" || scopedKey === "text.toUpperCase" ||
      methodName === "lower" || scopedKey === "text.lower" ||
      methodName === "lowercase" || scopedKey === "text.lowercase" ||
      methodName === "toLower" || scopedKey === "text.toLower" ||
      methodName === "toLowerCase" || scopedKey === "text.toLowerCase";
    const resolved = resolveCasePrefix(args, isFixedModeMethod);
    if (resolved !== undefined) {
      const restKeys = isFixedModeMethod
        ? ["conditions", "limit", "offset", "mode"]
        : ["mode", "conditions", "limit", "offset"];
      for (let i = resolved.startIdx; i < args.length; i++) {
        assignCaseTailArg(resolved.dynamicMapping, args[i], isFixedModeMethod, restKeys);
      }
      effectiveParamMapping = resolved.dynamicMapping;
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
