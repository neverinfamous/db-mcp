/**
 * Code Mode Container, Positional Tuple, & Dotted Shorthand Helpers for Case & Substring Tools
 *
 * Cycle-free helpers (no imports from `tools/` or `codemode/`) supporting
 * tuple/Set/Map unwrapping, positional parameter mapping, and dotted
 * `table.column` / `schema.table.column` shorthands for Code Mode validation.
 */

import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  isMapInstance,
  isSetInstance,
  splitUnquotedBySep,
} from "./regex-codemode-helpers.js";
import { copySafeOwnRegexProps } from "./regex-direct-preprocess.js";
import {
  isNumericLikeArg,
  isTrailingOptionsObject,
  isWhereStringLocal,
  unwrapCodeModeTupleOrMapContainer,
} from "./replace-trim-codemode-helpers.js";

const COMMON_TRANSFORM_OPTION_KEYS = [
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
] as const;

const CASE_OPTION_KEYS = new Set<string>([
  ...COMMON_TRANSFORM_OPTION_KEYS,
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
]);

const SUBSTRING_OPTION_KEYS = new Set<string>([
  ...COMMON_TRANSFORM_OPTION_KEYS,
  "start",
  "startIndex",
  "start_index",
  "startPos",
  "start_pos",
  "position",
  "pos",
  "from",
  "index",
  "length",
  "len",
  "count",
  "size",
  "numChars",
  "num_chars",
]);

function mapPositionalCaseTuple(args: unknown[]): Record<string, unknown> {
  const last = args[args.length - 1];
  const hasTrailingOpts =
    args.length >= 2 && isTrailingOptionsObject(last, CASE_OPTION_KEYS);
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
  const restKeys = ["mode", "conditions", "limit", "offset"] as const;
  for (let i = 2; i < posArgs.length; i++) {
    const arg = posArgs[i];
    if (arg === undefined || arg === null) continue;
    if (
      typeof arg === "number" ||
      typeof arg === "bigint" ||
      (out["mode"] !== undefined && isNumericLikeArg(arg))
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
        isWhereStringLocal(arg)) &&
      out["conditions"] === undefined
    ) {
      out["conditions"] = arg;
    } else if (typeof arg === "string") {
      if (out["mode"] === undefined) {
        out["mode"] = arg;
      } else if (out["conditions"] === undefined) {
        out["conditions"] = arg;
      } else {
        const fb = restKeys.find((k) => out[k] === undefined);
        if (fb !== undefined) out[fb] = arg;
      }
    } else {
      const fb = restKeys.find((k) => out[k] === undefined);
      if (fb !== undefined) out[fb] = arg;
    }
  }
  return out;
}

function mapPositionalSubstringTuple(args: unknown[]): Record<string, unknown> {
  const last = args[args.length - 1];
  const hasTrailingOpts =
    args.length >= 2 && isTrailingOptionsObject(last, SUBSTRING_OPTION_KEYS);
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
  if (posArgs[2] !== undefined && out["start"] === undefined) {
    out["start"] = posArgs[2];
  }
  const restKeys = ["length", "conditions", "limit", "offset"] as const;
  for (let i = 3; i < posArgs.length; i++) {
    const arg = posArgs[i];
    if (arg === undefined || arg === null) continue;
    if (
      (Array.isArray(arg) ||
        isRecord(arg) ||
        isSetInstance(arg) ||
        isMapInstance(arg) ||
        isWhereStringLocal(arg)) &&
      out["conditions"] === undefined
    ) {
      out["conditions"] = arg;
    } else if (isNumericLikeArg(arg)) {
      if (out["length"] === undefined && out["conditions"] === undefined) {
        out["length"] = arg;
      } else if (out["limit"] === undefined) {
        out["limit"] = arg;
      } else if (out["offset"] === undefined) {
        out["offset"] = arg;
      } else {
        const fb = restKeys.find((k) => out[k] === undefined);
        if (fb !== undefined) out[fb] = arg;
      }
    } else if (out["conditions"] === undefined) {
      out["conditions"] = arg;
    } else {
      const fb = restKeys.find((k) => out[k] === undefined);
      if (fb !== undefined) out[fb] = arg;
    }
  }
  return out;
}

/**
 * Unwrap top-level or `table:`-wrapped `Array`/`Set`/`Map` tuples for
 * Code Mode `sqlite_text_case` and `sqlite_text_substring`.
 */
export function unwrapCaseSubstringContainer(
  params: unknown,
  mode: "case" | "substring",
): unknown {
  return unwrapCodeModeTupleOrMapContainer(
    params,
    mode === "case" ? mapPositionalCaseTuple : mapPositionalSubstringTuple,
  );
}

function resolveQualifiedTableColumnSplit(
  result: Record<string, unknown>,
): { resolvedTable: string; resolvedCol: string } | undefined {
  if (typeof result["table"] !== "string") {
    return undefined;
  }
  const rawTblTrimmed = result["table"].trim();
  let dotParts = splitUnquotedBySep(rawTblTrimmed, ".").filter(
    (p) => p !== "",
  );
  if (
    dotParts.length === 1 &&
    unquoteIdentifier(rawTblTrimmed) !== rawTblTrimmed
  ) {
    dotParts = splitUnquotedBySep(
      unquoteIdentifier(rawTblTrimmed),
      ".",
    ).filter((p) => p !== "");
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
      dotParts.length === 2
        ? dotParts[1]
        : (dotParts[dotParts.length - 1] ?? ""),
  };
}

/**
 * Apply Code Mode dotted `table.column` / `schema.table.column` shorthands
 * onto normalized `sqlite_text_case` objects.
 */
export function applyCodeModeCaseDottedShorthands(
  out: Record<string, unknown>,
): void {
  const split = resolveQualifiedTableColumnSplit(out);
  if (split === undefined) {
    return;
  }
  if (out["column"] === undefined || out["column"] === null) {
    out["table"] = split.resolvedTable;
    out["column"] = split.resolvedCol;
  } else if (
    typeof out["column"] === "string" &&
    (out["mode"] === undefined ||
      out["mode"] === null ||
      (typeof out["mode"] === "string" && out["mode"].trim() === ""))
  ) {
    out["mode"] = out["column"];
    out["table"] = split.resolvedTable;
    out["column"] = split.resolvedCol;
  }
}

/**
 * Apply Code Mode dotted `table.column` / `schema.table.column` shorthands
 * onto normalized `sqlite_text_substring` objects.
 */
export function applyCodeModeSubstringDottedShorthands(
  out: Record<string, unknown>,
): void {
  const split = resolveQualifiedTableColumnSplit(out);
  if (split === undefined) {
    return;
  }
  if (out["column"] === undefined || out["column"] === null) {
    out["table"] = split.resolvedTable;
    out["column"] = split.resolvedCol;
  } else if (
    (typeof out["column"] === "number" ||
      typeof out["column"] === "bigint" ||
      (typeof out["column"] === "string" &&
        out["column"].trim() !== "" &&
        !/^0[xbo]/i.test(out["column"].trim()) &&
        Number.isFinite(Number(out["column"].trim())))) &&
    (out["start"] === undefined || out["start"] === null)
  ) {
    out["start"] = out["column"];
    out["table"] = split.resolvedTable;
    out["column"] = split.resolvedCol;
  }
}
