/**
 * Text Formatting Tool Parameter Preprocessors
 *
 * Parameter normalization for regex, split, concat, replace, trim, case, and substring tools.
 */

import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  REGEX_PARAM_ALIASES,
  SPLIT_PARAM_ALIASES,
  CONCAT_PARAM_ALIASES,
  REPLACE_PARAM_ALIASES,
  TRIM_PARAM_ALIASES,
  CASE_PARAM_ALIASES,
  SUBSTRING_PARAM_ALIASES,
  splitUnquotedDots,
  unwrapTextTupleOrMapParams,
  preprocessTextToolParams,
} from "./helpers-preprocess-core.js";

function isTupleOrWrappedTableInput(params: unknown): boolean {
  const isSetLike = (v: unknown): v is Iterable<unknown> =>
    v instanceof Set || Object.prototype.toString.call(v) === "[object Set]";
  const getCollectionLen = (v: unknown): number | undefined =>
    Array.isArray(v) ? v.length : isSetLike(v) ? Array.from(v).length : undefined;
  if (getCollectionLen(params) !== undefined) {
    return true;
  }
  if (isRecord(params)) {
    for (const key of ["table", "tableName", "table_name", "tbl"]) {
      const len = getCollectionLen(params[key]);
      if (len !== undefined && len > 1) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Preprocess parameters for regex tools (snake_case, aliases, conditions/whereClause polymorphism).
 */
export function preprocessRegexParams(
  params: unknown,
  methodName: "regexExtract" | "regexMatch" = "regexMatch",
): unknown {
  const isPositionalTuple = isTupleOrWrappedTableInput(params);
  const unwrapped = unwrapTextTupleOrMapParams(params, methodName);
  const result = preprocessTextToolParams(unwrapped, REGEX_PARAM_ALIASES);
  if (
    isRecord(result) &&
    isPositionalTuple &&
    (result["pattern"] === undefined ||
      result["pattern"] === null ||
      typeof result["pattern"] === "number" ||
      typeof result["pattern"] === "bigint" ||
      typeof result["pattern"] === "boolean") &&
    typeof result["table"] === "string" &&
    result["column"] !== undefined &&
    result["column"] !== null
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
    const explicitSchema =
      typeof result["schema"] === "string"
        ? unquoteIdentifier(result["schema"].trim()).toLowerCase()
        : "";
    const firstPartLower = dotParts[0]
      ? unquoteIdentifier(dotParts[0]).toLowerCase()
      : "";
    const isSchemaQualified =
      dotParts.length === 2 &&
      (["main", "temp"].includes(firstPartLower) ||
        (explicitSchema !== "" && firstPartLower === explicitSchema));
    if (
      !isSchemaQualified &&
      (dotParts.length === 2 || dotParts.length === 3) &&
      dotParts[0] &&
      dotParts[1]
    ) {
      if (
        (typeof result["pattern"] === "number" ||
          typeof result["pattern"] === "bigint") &&
        (result["groupIndex"] === undefined || result["groupIndex"] === null)
      ) {
        result["groupIndex"] = result["pattern"];
      } else if (
        typeof result["pattern"] === "boolean" &&
        (result["invertMatch"] === undefined || result["invertMatch"] === null)
      ) {
        result["invertMatch"] = result["pattern"];
      }
      const shiftedPattern = result["column"];
      result["table"] =
        dotParts.length === 2
          ? dotParts[0]
          : `${dotParts[0]}.${dotParts[1]}`;
      result["column"] =
        dotParts.length === 2 ? dotParts[1] : (dotParts[2] ?? "");
      if (
        typeof shiftedPattern === "object" &&
        (shiftedPattern instanceof RegExp ||
          Object.prototype.toString.call(shiftedPattern) ===
            "[object RegExp]" ||
          ("source" in shiftedPattern &&
            typeof shiftedPattern.source === "string" &&
            "flags" in shiftedPattern &&
            typeof shiftedPattern.flags === "string"))
      ) {
        result["pattern"] = String(Reflect.get(shiftedPattern, "source"));
        const rxFlags = String(Reflect.get(shiftedPattern, "flags"));
        if (
          rxFlags !== "" &&
          (result["flags"] === undefined ||
            result["flags"] === null ||
            (typeof result["flags"] === "string" &&
              result["flags"].trim() === ""))
        ) {
          result["flags"] = rxFlags;
        }
      } else {
        result["pattern"] = shiftedPattern;
      }
    }
  }
  return result;
}

/**
 * Preprocess parameters for sqlite_text_split.
 */
export function preprocessSplitParams(params: unknown): unknown {
  const unwrapped = unwrapTextTupleOrMapParams(params, "split");
  const result = preprocessTextToolParams(unwrapped, SPLIT_PARAM_ALIASES);
  if (isRecord(result) && typeof result["table"] === "string") {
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
      (dotParts.length === 3 &&
        dotParts[0] !== undefined &&
        dotParts[1] !== undefined &&
        dotParts[2] !== undefined);
    if (isQualifiedTableCol && dotParts[0] && dotParts[1]) {
      const resolvedTable =
        dotParts.length === 2 ? dotParts[0] : `${dotParts[0]}.${dotParts[1]}`;
      const resolvedCol =
        dotParts.length === 2 ? dotParts[1] : (dotParts[2] ?? "");
      if (result["column"] === undefined || result["column"] === null) {
        result["table"] = resolvedTable;
        result["column"] = resolvedCol;
      } else if (
        typeof result["column"] === "string" &&
        (result["delimiter"] === undefined || result["delimiter"] === null)
      ) {
        result["delimiter"] = result["column"];
        result["table"] = resolvedTable;
        result["column"] = resolvedCol;
      }
    }
  }
  return result;
}

/**
 * Preprocess parameters for sqlite_text_concat.
 */
export function preprocessConcatParams(params: unknown): unknown {
  const isDottedColumnsArrayOrSet = (v: unknown): boolean => {
    const arr = Array.isArray(v)
      ? v
      : v instanceof Set || Object.prototype.toString.call(v) === "[object Set]"
        ? Array.from(v as Iterable<unknown>)
        : undefined;
    return (
      arr !== undefined &&
      arr.length >= 1 &&
      arr.every((x) => typeof x === "string") &&
      typeof arr[0] === "string" &&
      arr[0].includes(".")
    );
  };
  if (isDottedColumnsArrayOrSet(params)) {
    return preprocessTextToolParams(
      { columns: Array.from(params as Iterable<unknown>) },
      CONCAT_PARAM_ALIASES,
    );
  }
  if (isRecord(params)) {
    const hasCols = [
      "columns",
      "columnNames",
      "column_names",
      "cols",
      "fields",
      "column",
      "columnName",
      "column_name",
      "col",
      "field",
    ].some((k) => params[k] !== undefined && params[k] !== null);
    if (!hasCols) {
      const rawTbl =
        params["table"] ??
        params["tableName"] ??
        params["table_name"] ??
        params["name"];
      const isCommaOrJsonListStr =
        typeof rawTbl === "string" &&
        (rawTbl.includes(",") ||
          (rawTbl.trim().startsWith("[") && rawTbl.trim().endsWith("]")));
      if (isDottedColumnsArrayOrSet(rawTbl) || isCommaOrJsonListStr) {
        const clone: Record<string, unknown> = { ...params, columns: rawTbl };
        delete clone["table"];
        delete clone["tableName"];
        delete clone["table_name"];
        delete clone["name"];
        return preprocessTextToolParams(clone, CONCAT_PARAM_ALIASES);
      }
    }
  }
  const unwrapped = unwrapTextTupleOrMapParams(params, "concat");
  return preprocessTextToolParams(unwrapped, CONCAT_PARAM_ALIASES);
}

/**
 * Preprocess parameters for sqlite_text_replace.
 */
export function preprocessReplaceParams(params: unknown): unknown {
  const unwrapped = unwrapTextTupleOrMapParams(params, "replace");
  const result = preprocessTextToolParams(unwrapped, REPLACE_PARAM_ALIASES);
  if (isRecord(result) && typeof result["table"] === "string") {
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
      (dotParts.length === 3 &&
        dotParts[0] !== undefined &&
        dotParts[1] !== undefined &&
        dotParts[2] !== undefined);
    if (isQualifiedTableCol && dotParts[0] && dotParts[1]) {
      const resolvedTable =
        dotParts.length === 2 ? dotParts[0] : `${dotParts[0]}.${dotParts[1]}`;
      const resolvedCol =
        dotParts.length === 2 ? dotParts[1] : (dotParts[2] ?? "");
      if (result["column"] === undefined || result["column"] === null) {
        result["table"] = resolvedTable;
        result["column"] = resolvedCol;
      } else if (
        typeof result["column"] === "string" &&
        (result["search"] === undefined || result["search"] === null) &&
        result["replacement"] !== undefined &&
        result["replacement"] !== null
      ) {
        result["search"] = result["column"];
        result["table"] = resolvedTable;
        result["column"] = resolvedCol;
      } else if (
        typeof result["column"] === "string" &&
        typeof result["search"] === "string" &&
        (result["replacement"] === undefined || result["replacement"] === null)
      ) {
        result["replacement"] = result["search"];
        result["search"] = result["column"];
        result["table"] = resolvedTable;
        result["column"] = resolvedCol;
      }
    }
  }
  return result;
}

/**
 * Preprocess parameters for sqlite_text_trim.
 */
export function preprocessTrimParams(params: unknown): unknown {
  const unwrapped = unwrapTextTupleOrMapParams(params, "trim");
  const result = preprocessTextToolParams(unwrapped, TRIM_PARAM_ALIASES);
  if (isRecord(result) && typeof result["table"] === "string") {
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
    if (result["column"] === undefined || result["column"] === null) {
      if (
        dotParts.length === 2 &&
        dotParts[0] &&
        dotParts[1] &&
        !["main", "temp"].includes(unquoteIdentifier(dotParts[0]).toLowerCase())
      ) {
        result["table"] = dotParts[0];
        result["column"] = dotParts[1];
      } else if (
        dotParts.length === 3 &&
        dotParts[0] &&
        dotParts[1] &&
        dotParts[2]
      ) {
        result["table"] = `${dotParts[0]}.${dotParts[1]}`;
        result["column"] = dotParts[2];
      }
    } else if (
      dotParts.length === 3 &&
      dotParts[0] &&
      dotParts[1] &&
      dotParts[2] &&
      typeof result["column"] === "string" &&
      /^['"`]?\s*(?:both|left|right|ltrim|rtrim|trim|start|end|leading|trailing|trim[\s_-]*(?:start|end|left|right)|all|sides)\s*['"`]?$/i.test(
        result["column"].trim(),
      ) &&
      (result["mode"] === undefined ||
        result["mode"] === null ||
        (typeof result["mode"] === "string" && result["mode"].trim() === ""))
    ) {
      result["mode"] = result["column"];
      result["table"] = `${dotParts[0]}.${dotParts[1]}`;
      result["column"] = dotParts[2];
    }
  }
  return result;
}

/**
 * Preprocess parameters for sqlite_text_case.
 */
function resolveQualifiedTableColumnSplit(
  result: Record<string, unknown>,
): { resolvedTable: string; resolvedCol: string } | undefined {
  if (typeof result["table"] !== "string") {
    return undefined;
  }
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
  // [INVARIANT] When an explicit schema was prepended onto `table` (`schema.table`),
  // never misinterpret `dotParts[0]` as `table` and `dotParts[1]` as `column`.
  const explicitSchema =
    typeof result["schema"] === "string"
      ? unquoteIdentifier(result["schema"].trim()).toLowerCase()
      : "";
  const isQualifiedTableCol =
    (dotParts.length === 2 &&
      dotParts[0] !== undefined &&
      dotParts[1] !== undefined &&
      !["main", "temp"].includes(
        unquoteIdentifier(dotParts[0]).toLowerCase(),
      ) &&
      (explicitSchema === "" ||
        unquoteIdentifier(dotParts[0]).toLowerCase() !== explicitSchema)) ||
    (dotParts.length >= 3 && dotParts.every((p) => p !== ""));
  if (!isQualifiedTableCol || !dotParts[0] || !dotParts[1]) {
    return undefined;
  }
  return {
    resolvedTable:
      dotParts.length === 2 ? dotParts[0] : dotParts.slice(0, -1).join("."),
    resolvedCol:
      dotParts.length === 2 ? dotParts[1] : (dotParts[dotParts.length - 1] ?? ""),
  };
}

export function preprocessCaseParams(params: unknown): unknown {
  const unwrapped = unwrapTextTupleOrMapParams(params, "case");
  const result = preprocessTextToolParams(unwrapped, CASE_PARAM_ALIASES);
  if (isRecord(result)) {
    const split = resolveQualifiedTableColumnSplit(result);
    if (split !== undefined) {
      if (result["column"] === undefined || result["column"] === null) {
        result["table"] = split.resolvedTable;
        result["column"] = split.resolvedCol;
      } else if (
        typeof result["column"] === "string" &&
        (result["mode"] === undefined ||
          result["mode"] === null ||
          (typeof result["mode"] === "string" && result["mode"].trim() === ""))
      ) {
        result["mode"] = result["column"];
        result["table"] = split.resolvedTable;
        result["column"] = split.resolvedCol;
      }
    }
  }
  return result;
}

/**
 * Preprocess parameters for sqlite_text_substring.
 */
export function preprocessSubstringParams(params: unknown): unknown {
  const unwrapped = unwrapTextTupleOrMapParams(params, "substring");
  const result = preprocessTextToolParams(unwrapped, SUBSTRING_PARAM_ALIASES);
  if (isRecord(result)) {
    const split = resolveQualifiedTableColumnSplit(result);
    if (split !== undefined) {
      if (result["column"] === undefined || result["column"] === null) {
        result["table"] = split.resolvedTable;
        result["column"] = split.resolvedCol;
      } else if (
        (typeof result["column"] === "number" ||
          typeof result["column"] === "bigint" ||
          (typeof result["column"] === "string" &&
            result["column"].trim() !== "" &&
            !/^0[xbo]/i.test(result["column"].trim()) &&
            Number.isFinite(Number(result["column"].trim())))) &&
        (result["start"] === undefined || result["start"] === null)
      ) {
        result["start"] = result["column"];
        result["table"] = split.resolvedTable;
        result["column"] = split.resolvedCol;
      }
    }
  }
  return result;
}
