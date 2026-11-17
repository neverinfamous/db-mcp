/**
 * Code Mode Container, Positional Tuple, & Dotted Shorthand Helpers for Replace & Trim Tools
 *
 * Cycle-free helpers (no imports from `tools/` or `codemode/`) supporting
 * tuple/Set/Map unwrapping, positional parameter mapping, and dotted
 * `table.column` / `schema.table.column` shorthands for Code Mode validation.
 */

import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  isMapInstance,
  isSetInstance,
  mapToCleanRecord,
  splitUnquotedBySep,
} from "./regex-codemode-helpers.js";
import { copySafeOwnRegexProps } from "./regex-direct-preprocess.js";

const REPLACE_OPTION_KEYS = new Set([
  "table",
  "tableName",
  "table_name",
  "name",
  "tbl",
  "schema",
  "database",
  "db",
  "alias",
  "column",
  "columnName",
  "column_name",
  "col",
  "field",
  "columns",
  "columnNames",
  "column_names",
  "cols",
  "fields",
  "search",
  "searchPattern",
  "search_pattern",
  "find",
  "from",
  "oldText",
  "old_text",
  "replacement",
  "replaceWith",
  "replace_with",
  "replace",
  "with",
  "newText",
  "new_text",
  "to",
  "value",
  "conditions",
  "condition",
  "filter",
  "whereClause",
  "where_clause",
  "where",
  "expectedVersion",
  "expected_version",
  "version",
]);

const TRIM_OPTION_KEYS = new Set([
  "table",
  "tableName",
  "table_name",
  "name",
  "tbl",
  "schema",
  "database",
  "db",
  "alias",
  "column",
  "columnName",
  "column_name",
  "col",
  "field",
  "columns",
  "columnNames",
  "column_names",
  "cols",
  "fields",
  "mode",
  "trimMode",
  "trim_mode",
  "side",
  "direction",
  "type",
  "characters",
  "chars",
  "char",
  "trimChars",
  "trim_chars",
  "conditions",
  "condition",
  "filter",
  "whereClause",
  "where_clause",
  "where",
  "limit",
  "maxResults",
  "max_results",
  "maxRows",
  "max_rows",
  "topK",
  "top_k",
  "offset",
  "skip",
]);

const TRIM_MODE_PATTERN =
  /^['"`]?\s*(?:both|left|right|ltrim|rtrim|trim|start|end|leading|trailing|trim[\s_-]*(?:start|end|left|right)|all|sides)\s*['"`]?$/i;

export const isWhereStringLocal = (v: unknown): v is string => {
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
    /[=<>!]|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(v)
  );
};

export const isNumericLikeArg = (v: unknown): boolean => {
  if (typeof v === "number" || typeof v === "bigint") return true;
  if (typeof v === "string") {
    const s = v.trim().replace(/^["'`]+|["'`]+$/g, "").trim();
    return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
  }
  return false;
};

export function isTrailingOptionsObject(
  val: unknown,
  knownKeys: ReadonlySet<string>,
): val is Record<string, unknown> {
  if (!isPlainZeroArgObject(val) || !isRecord(val)) {
    return false;
  }
  const keys = Object.keys(val);
  return keys.length > 0 && keys.some((k) => knownKeys.has(k));
}

function mapPositionalReplaceTuple(args: unknown[]): Record<string, unknown> {
  const last = args[args.length - 1];
  const hasTrailingOpts =
    args.length >= 2 && isTrailingOptionsObject(last, REPLACE_OPTION_KEYS);
  const posArgs = hasTrailingOpts ? args.slice(0, -1) : args;
  const out: Record<string, unknown> = hasTrailingOpts
    ? copySafeOwnRegexProps(last)
    : {};

  if (posArgs[0] !== undefined && out["table"] === undefined) {
    out["table"] = posArgs[0];
  }
  if (posArgs[1] !== undefined && out["column"] === undefined) {
    out["column"] = posArgs[1];
  }
  if (posArgs[2] !== undefined && out["search"] === undefined) {
    out["search"] = posArgs[2];
  }
  if (posArgs[3] !== undefined && out["replacement"] === undefined) {
    out["replacement"] = posArgs[3];
  }
  const restKeys = ["conditions", "expectedVersion"] as const;
  for (let i = 4; i < posArgs.length; i++) {
    const arg = posArgs[i];
    if (arg === undefined || arg === null) continue;
    if (isNumericLikeArg(arg) && out["expectedVersion"] === undefined) {
      out["expectedVersion"] = arg;
    } else if (out["conditions"] === undefined) {
      out["conditions"] = arg;
    } else {
      const fb = restKeys.find((k) => out[k] === undefined);
      if (fb !== undefined) out[fb] = arg;
    }
  }
  return out;
}

function mapPositionalTrimTuple(args: unknown[]): Record<string, unknown> {
  const last = args[args.length - 1];
  const hasTrailingOpts =
    args.length >= 2 && isTrailingOptionsObject(last, TRIM_OPTION_KEYS);
  const posArgs = hasTrailingOpts ? args.slice(0, -1) : args;
  const out: Record<string, unknown> = hasTrailingOpts
    ? copySafeOwnRegexProps(last)
    : {};

  if (posArgs[0] !== undefined && out["table"] === undefined) {
    out["table"] = posArgs[0];
  }
  if (posArgs[1] !== undefined && out["column"] === undefined) {
    out["column"] = posArgs[1];
  }
  const restKeys = [
    "mode",
    "characters",
    "conditions",
    "limit",
    "offset",
  ] as const;
  for (let i = 2; i < posArgs.length; i++) {
    const arg = posArgs[i];
    if (arg === undefined || arg === null) continue;
    const hasLaterCond = posArgs
      .slice(i + 1)
      .some(
        (next) =>
          Array.isArray(next) ||
          isRecord(next) ||
          isSetInstance(next) ||
          isMapInstance(next) ||
          isWhereStringLocal(next),
      );
    if (
      typeof arg === "number" ||
      typeof arg === "bigint" ||
      (out["characters"] !== undefined && isNumericLikeArg(arg))
    ) {
      if (out["limit"] === undefined) {
        out["limit"] = arg;
      } else if (out["offset"] === undefined) {
        out["offset"] = arg;
      } else {
        const fb = restKeys.find((k) => out[k] === undefined);
        if (fb !== undefined) out[fb] = arg;
      }
    } else if (
      (Array.isArray(arg) ||
        isRecord(arg) ||
        isSetInstance(arg) ||
        isMapInstance(arg) ||
        (isWhereStringLocal(arg) &&
          (out["characters"] !== undefined || !hasLaterCond))) &&
      out["conditions"] === undefined
    ) {
      out["conditions"] = arg;
    } else if (typeof arg === "string") {
      if (out["mode"] === undefined) {
        out["mode"] = arg;
      } else if (out["characters"] === undefined) {
        out["characters"] = arg;
      } else if (out["conditions"] === undefined) {
        out["conditions"] = arg;
      }
    } else {
      const fb = restKeys.find((k) => out[k] === undefined);
      if (fb !== undefined) out[fb] = arg;
    }
  }
  return out;
}

/**
 * Shared container unwrapper for top-level or `table:`-wrapped `Array`/`Set`/`Map`
 * Code Mode inputs.
 */
export function unwrapCodeModeTupleOrMapContainer(
  params: unknown,
  mapTuple: (args: unknown[]) => Record<string, unknown>,
): unknown {
  if (isMapInstance(params)) {
    return mapToCleanRecord(params);
  }
  let tupleArr: unknown[] | undefined;
  let extraProps: Record<string, unknown> | undefined;
  if (Array.isArray(params)) {
    tupleArr = params;
  } else if (isSetInstance(params)) {
    tupleArr = Array.from(params);
  } else if (isRecord(params)) {
    const tblKey = ["table", "tableName", "table_name", "tbl"].find(
      (k) => k in params,
    );
    if (tblKey !== undefined) {
      const tblVal = params[tblKey];
      const rest = Object.fromEntries(
        Object.entries(params).filter(([k]) => k !== tblKey),
      );
      const hasRest = Object.keys(rest).length > 0;
      const arr = Array.isArray(tblVal)
        ? tblVal
        : isSetInstance(tblVal)
          ? Array.from(tblVal)
          : undefined;
      if (arr !== undefined && (arr.length > 1 || !hasRest)) {
        tupleArr = arr;
        if (hasRest) extraProps = rest;
      } else if (isMapInstance(tblVal)) {
        const mapObj = mapToCleanRecord(tblVal);
        return hasRest ? { ...mapObj, ...rest } : mapObj;
      }
    }
  }
  if (tupleArr === undefined) return params;
  const mergeExtra = (res: unknown): unknown =>
    extraProps !== undefined && isRecord(res) ? { ...res, ...extraProps } : res;
  if (tupleArr.length === 0) return mergeExtra({});
  if (tupleArr.length === 1) {
    const single = tupleArr[0];
    if (isMapInstance(single)) return mergeExtra(mapToCleanRecord(single));
    if (Array.isArray(single) || isSetInstance(single)) {
      return mergeExtra(unwrapCodeModeTupleOrMapContainer(single, mapTuple));
    }
    if (isRecord(single)) return mergeExtra(copySafeOwnRegexProps(single));
    return mergeExtra({ table: single });
  }
  const combinedArgs =
    extraProps !== undefined && !isRecord(tupleArr[tupleArr.length - 1])
      ? [...tupleArr, extraProps]
      : tupleArr;
  return mergeExtra(mapTuple(combinedArgs));
}

/**
 * Unwrap top-level or `table:`-wrapped `Array`/`Set`/`Map` tuples for
 * Code Mode `sqlite_text_replace` and `sqlite_text_trim`.
 */
export function unwrapReplaceTrimContainer(
  params: unknown,
  mode: "replace" | "trim",
): unknown {
  return unwrapCodeModeTupleOrMapContainer(
    params,
    mode === "replace" ? mapPositionalReplaceTuple : mapPositionalTrimTuple,
  );
}

/**
 * Apply Code Mode dotted `table.column` / `schema.table.column` shorthands
 * onto normalized `sqlite_text_replace` objects.
 */
export function applyCodeModeReplaceDottedShorthands(
  out: Record<string, unknown>,
): void {
  if (typeof out["table"] !== "string") {
    return;
  }
  const rawTblTrimmed = out["table"].trim();
  let dotParts = splitUnquotedBySep(rawTblTrimmed, ".").filter((p) => p !== "");
  if (
    dotParts.length === 1 &&
    unquoteIdentifier(rawTblTrimmed) !== rawTblTrimmed
  ) {
    dotParts = splitUnquotedBySep(
      unquoteIdentifier(rawTblTrimmed),
      ".",
    ).filter((p) => p !== "");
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
  if (!isQualifiedTableCol || !dotParts[0] || !dotParts[1]) {
    return;
  }
  const resolvedTable =
    dotParts.length === 2 ? dotParts[0] : `${dotParts[0]}.${dotParts[1]}`;
  const resolvedCol =
    dotParts.length === 2 ? dotParts[1] : (dotParts[2] ?? "");
  if (out["column"] === undefined || out["column"] === null) {
    out["table"] = resolvedTable;
    out["column"] = resolvedCol;
  } else if (
    typeof out["column"] === "string" &&
    (out["search"] === undefined || out["search"] === null) &&
    out["replacement"] !== undefined &&
    out["replacement"] !== null
  ) {
    out["search"] = out["column"];
    out["table"] = resolvedTable;
    out["column"] = resolvedCol;
  } else if (
    typeof out["column"] === "string" &&
    typeof out["search"] === "string" &&
    (out["replacement"] === undefined || out["replacement"] === null)
  ) {
    out["replacement"] = out["search"];
    out["search"] = out["column"];
    out["table"] = resolvedTable;
    out["column"] = resolvedCol;
  }
}

/**
 * Apply Code Mode dotted `table.column` / `schema.table.column` shorthands
 * onto normalized `sqlite_text_trim` objects.
 */
export function applyCodeModeTrimDottedShorthands(
  out: Record<string, unknown>,
): void {
  if (typeof out["table"] !== "string") {
    return;
  }
  const rawTblTrimmed = out["table"].trim();
  let dotParts = splitUnquotedBySep(rawTblTrimmed, ".").filter((p) => p !== "");
  if (
    dotParts.length === 1 &&
    unquoteIdentifier(rawTblTrimmed) !== rawTblTrimmed
  ) {
    dotParts = splitUnquotedBySep(
      unquoteIdentifier(rawTblTrimmed),
      ".",
    ).filter((p) => p !== "");
  }
  if (out["column"] === undefined || out["column"] === null) {
    if (
      dotParts.length === 2 &&
      dotParts[0] &&
      dotParts[1] &&
      !["main", "temp"].includes(unquoteIdentifier(dotParts[0]).toLowerCase())
    ) {
      out["table"] = dotParts[0];
      out["column"] = dotParts[1];
    } else if (
      dotParts.length === 3 &&
      dotParts[0] &&
      dotParts[1] &&
      dotParts[2]
    ) {
      out["table"] = `${dotParts[0]}.${dotParts[1]}`;
      out["column"] = dotParts[2];
    }
  } else if (
    dotParts.length === 3 &&
    dotParts[0] &&
    dotParts[1] &&
    dotParts[2] &&
    typeof out["column"] === "string" &&
    TRIM_MODE_PATTERN.test(out["column"].trim()) &&
    (out["mode"] === undefined ||
      out["mode"] === null ||
      (typeof out["mode"] === "string" && out["mode"].trim() === ""))
  ) {
    out["mode"] = out["column"];
    out["table"] = `${dotParts[0]}.${dotParts[1]}`;
    out["column"] = dotParts[2];
  }
}
