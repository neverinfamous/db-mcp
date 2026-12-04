/**
 * Text Search & Validation Tool Parameter Preprocessors
 *
 * Parameter normalization for fuzzy, phonetic, normalize, validate, and sentiment tools.
 */

import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  FUZZY_PARAM_ALIASES,
  PHONETIC_PARAM_ALIASES,
  NORMALIZE_PARAM_ALIASES,
  VALIDATE_PARAM_ALIASES,
  SENTIMENT_PARAM_ALIASES,
  splitUnquotedDots,
  unwrapTextTupleOrMapParams,
  preprocessTextToolParams,
} from "./helpers-preprocess-core.js";
import { resolveQualifiedTableColumnSplit } from "./helpers-preprocess-conditions.js";

/**
 * Preprocess parameters for sqlite_fuzzy_match.
 */
export function preprocessFuzzyParams(params: unknown): unknown {
  const unwrapped = unwrapTextTupleOrMapParams(params, "fuzzyMatch");
  const result = preprocessTextToolParams(unwrapped, FUZZY_PARAM_ALIASES);
  if (isRecord(result)) {
    const split = resolveQualifiedTableColumnSplit(result);
    if (split !== undefined) {
      const { resolvedTable, resolvedCol } = split;
      if (result["column"] === undefined || result["column"] === null) {
        result["table"] = resolvedTable;
        result["column"] = resolvedCol;
      } else if (
        typeof result["column"] === "string" &&
        (result["search"] === undefined || result["search"] === null)
      ) {
        result["search"] = result["column"];
        result["table"] = resolvedTable;
        result["column"] = resolvedCol;
      } else if (
        typeof result["column"] === "string" &&
        (typeof result["search"] === "number" ||
          typeof result["search"] === "bigint") &&
        (result["maxDistance"] === undefined || result["maxDistance"] === null)
      ) {
        result["maxDistance"] = result["search"];
        result["search"] = result["column"];
        result["table"] = resolvedTable;
        result["column"] = resolvedCol;
      } else if (
        typeof result["column"] === "string" &&
        typeof result["search"] === "boolean" &&
        (result["tokenize"] === undefined || result["tokenize"] === null)
      ) {
        result["tokenize"] = result["search"];
        result["search"] = result["column"];
        result["table"] = resolvedTable;
        result["column"] = resolvedCol;
      }
    }
  }
  return result;
}

/**
 * Preprocess parameters for sqlite_phonetic_match.
 */
export function preprocessPhoneticParams(params: unknown): unknown {
  const unwrapped = unwrapTextTupleOrMapParams(params, "phoneticMatch");
  const result = preprocessTextToolParams(unwrapped, PHONETIC_PARAM_ALIASES);
  if (isRecord(result)) {
    const split = resolveQualifiedTableColumnSplit(result);
    if (split !== undefined) {
      const { resolvedTable, resolvedCol } = split;
      if (result["column"] === undefined || result["column"] === null) {
        result["table"] = resolvedTable;
        result["column"] = resolvedCol;
      } else if (
        typeof result["column"] === "string" &&
        (result["search"] === undefined || result["search"] === null)
      ) {
        result["search"] = result["column"];
        result["table"] = resolvedTable;
        result["column"] = resolvedCol;
      } else if (
        typeof result["column"] === "string" &&
        (typeof result["search"] === "number" ||
          typeof result["search"] === "bigint") &&
        (result["limit"] === undefined || result["limit"] === null)
      ) {
        result["limit"] = result["search"];
        result["search"] = result["column"];
        result["table"] = resolvedTable;
        result["column"] = resolvedCol;
      } else if (
        typeof result["column"] === "string" &&
        typeof result["search"] === "boolean" &&
        (result["includeRowData"] === undefined ||
          result["includeRowData"] === null)
      ) {
        result["includeRowData"] = result["search"];
        result["search"] = result["column"];
        result["table"] = resolvedTable;
        result["column"] = resolvedCol;
      }
    }
  }
  return result;
}

/**
 * Preprocess parameters for sqlite_text_normalize.
 */
export function preprocessNormalizeParams(params: unknown): unknown {
  const result = preprocessTextToolParams(
    unwrapTextTupleOrMapParams(params, "normalize"),
    NORMALIZE_PARAM_ALIASES,
  );
  if (
    isRecord(result) &&
    (result["mode"] === undefined ||
      result["mode"] === null ||
      (typeof result["mode"] === "string" && result["mode"].trim() === "") ||
      typeof result["mode"] === "number" ||
      typeof result["mode"] === "bigint") &&
    typeof result["table"] === "string" &&
    typeof result["column"] === "string"
  ) {
    const rawTblTrimmed = result["table"].trim();
    let dotParts = splitUnquotedDots(rawTblTrimmed).filter((p) => p !== "");
    if (
      dotParts.length === 1 &&
      unquoteIdentifier(rawTblTrimmed) !== rawTblTrimmed
    ) {
      dotParts = splitUnquotedDots(unquoteIdentifier(rawTblTrimmed)).filter(
        (p) => p !== "",
      );
    }
    const isQualifiedTableCol =
      (dotParts.length === 2 &&
        dotParts[0] !== undefined &&
        dotParts[1] !== undefined &&
        !["main", "temp"].includes(
          unquoteIdentifier(dotParts[0]).toLowerCase(),
        )) ||
      (dotParts.length >= 3 && dotParts.every((p) => p !== ""));
    if (isQualifiedTableCol && dotParts[0] && dotParts[1]) {
      if (
        (typeof result["mode"] === "number" ||
          typeof result["mode"] === "bigint") &&
        (result["limit"] === undefined || result["limit"] === null)
      ) {
        result["limit"] = result["mode"];
      }
      result["mode"] = result["column"];
      result["table"] =
        dotParts.length === 2 ? dotParts[0] : dotParts.slice(0, -1).join(".");
      result["column"] =
        dotParts.length === 2
          ? dotParts[1]
          : (dotParts[dotParts.length - 1] ?? "");
    }
  }
  return result;
}

function applyValidatePatternShift(
  result: Record<string, unknown>,
  shiftedPattern: unknown,
): void {
  const isRegExpLike =
    typeof shiftedPattern === "object" &&
    shiftedPattern !== null &&
    (shiftedPattern instanceof RegExp ||
      Object.prototype.toString.call(shiftedPattern) === "[object RegExp]" ||
      ("source" in shiftedPattern &&
        typeof shiftedPattern.source === "string" &&
        "flags" in shiftedPattern &&
        typeof shiftedPattern.flags === "string"));

  if (!isRegExpLike) {
    result["pattern"] = shiftedPattern;
    return;
  }

  result["pattern"] = "custom";
  result["customPattern"] = String(Reflect.get(shiftedPattern, "source"));
  const rxFlags = String(Reflect.get(shiftedPattern, "flags"));
  if (
    rxFlags !== "" &&
    (result["customFlags"] === undefined ||
      result["customFlags"] === null ||
      (typeof result["customFlags"] === "string" &&
        result["customFlags"].trim() === ""))
  ) {
    result["customFlags"] = rxFlags;
  }
}

/**
 * Preprocess parameters for sqlite_text_validate.
 */
export function preprocessValidateParams(params: unknown): unknown {
  const result = preprocessTextToolParams(
    unwrapTextTupleOrMapParams(params, "validate"),
    VALIDATE_PARAM_ALIASES,
  );
  if (!isRecord(result)) return result;

  const isEmptyPattern =
    result["pattern"] === undefined ||
    result["pattern"] === null ||
    (typeof result["pattern"] === "string" && result["pattern"].trim() === "");
  const isEmptyCustom =
    result["customPattern"] === undefined ||
    result["customPattern"] === null ||
    (typeof result["customPattern"] === "string" &&
      result["customPattern"].trim() === "");

  if (
    (isEmptyPattern ||
      typeof result["pattern"] === "number" ||
      typeof result["pattern"] === "bigint") &&
    isEmptyCustom &&
    typeof result["table"] === "string" &&
    result["column"] !== undefined &&
    result["column"] !== null
  ) {
    const split = resolveQualifiedTableColumnSplit(result);
    if (split !== undefined) {
      if (
        (typeof result["pattern"] === "number" ||
          typeof result["pattern"] === "bigint") &&
        (result["limit"] === undefined || result["limit"] === null)
      ) {
        result["limit"] = result["pattern"];
      }
      const shiftedPattern = result["column"];
      result["table"] = split.resolvedTable;
      result["column"] = split.resolvedCol;
      applyValidatePatternShift(result, shiftedPattern);
    }
  }

  const nowEmptyPattern =
    result["pattern"] === undefined ||
    result["pattern"] === null ||
    (typeof result["pattern"] === "string" && result["pattern"].trim() === "");
  if (
    nowEmptyPattern &&
    typeof result["customPattern"] === "string" &&
    result["customPattern"] !== ""
  ) {
    result["pattern"] = "custom";
  }
  return result;
}

/**
 * Preprocess parameters for sqlite_text_sentiment.
 */
export function preprocessSentimentParams(params: unknown): unknown {
  return preprocessTextToolParams(
    unwrapTextTupleOrMapParams(params, "sentiment"),
    SENTIMENT_PARAM_ALIASES,
  );
}
