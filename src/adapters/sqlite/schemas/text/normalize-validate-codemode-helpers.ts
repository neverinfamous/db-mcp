/**
 * Code Mode Container, Positional Tuple, & Dotted Shorthand Helpers for Normalize & Validate Tools
 *
 * Cycle-free helpers (no imports from `tools/` or `codemode/`) supporting
 * tuple/Set/Map unwrapping, positional parameter mapping, `RegExp` extraction,
 * and dotted `table.column` / `schema.table.column` shorthands for Code Mode.
 */

import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  isMapInstance,
  isRegExpValue,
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

const COMMON_OPTION_KEYS = [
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

const NORMALIZE_OPTION_KEYS = new Set<string>([
  ...COMMON_OPTION_KEYS,
  "mode",
  "form",
  "normalization",
  "type",
  "operation",
  "action",
  "format",
]);

const VALIDATE_OPTION_KEYS = new Set<string>([
  ...COMMON_OPTION_KEYS,
  "pattern",
  "type",
  "validationType",
  "validation_type",
  "format",
  "mode",
  "rule",
  "validator",
  "customPattern",
  "custom_pattern",
  "regex",
  "regexp",
  "customRegex",
  "custom_regex",
  "expr",
  "expression",
  "customFlags",
  "custom_flags",
  "flags",
  "regexFlags",
  "regex_flags",
  "maxInvalid",
  "max_invalid",
  "maxInvalidRows",
  "max_invalid_rows",
  "maxErrors",
  "max_errors",
]);

const HAS_COLUMN_OPT_KEYS = [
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
] as const;

const isSchemaLikeStr = (v: unknown): boolean => {
  if (typeof v !== "string") return false;
  const cleaned = unquoteIdentifier(v.trim()).trim();
  return cleaned !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleaned);
};

const isNormalizeModeVal = (v: unknown): boolean =>
  typeof v === "string" &&
  /^(?:nfc|nfd|nfkc|nfkd|strip[_-\s]?accents|remove[_-\s]?accents|no[_-\s]?accents|deaccent|unaccent|accents)$/i.test(
    v.trim().replace(/^["'`]|["'`]$/g, "").trim(),
  );

const isValidatePatternVal = (v: unknown): boolean =>
  isRegExpValue(v) ||
  (typeof v === "string" &&
    /^(?:email|e[_-\s]?mail|mail|phone|tel|telephone|phone[_-\s]?number|phonenumber|url|uri|uuid|guid|ipv4|ip|ip[_-\s]?address|ipv4[_-\s]?address|custom|regex|regexp)$/i.test(
      v.trim().replace(/^["'`]|["'`]$/g, "").trim(),
    ));

const hasColumnOpt = (v: unknown): boolean =>
  isRecord(v) && !isRegExpValue(v) && HAS_COLUMN_OPT_KEYS.some((k) => k in v);

const isNormalizeConditionMapObject = (
  val: Record<string, unknown>,
  hasPositionalMode: boolean,
): boolean => {
  if (!hasPositionalMode) return false;
  const keys = Object.keys(val);
  if (keys.length === 0) return false;
  return keys.every((k) => {
    if (
      k === "mode" ||
      k === "form" ||
      k === "type" ||
      k === "operation" ||
      k === "action" ||
      k === "format"
    ) {
      return !isNormalizeModeVal(val[k]);
    }
    return !NORMALIZE_OPTION_KEYS.has(k);
  });
};

const isValidateConditionMapObject = (
  val: Record<string, unknown>,
  hasPositionalPattern: boolean,
): boolean => {
  if (!hasPositionalPattern) return false;
  const keys = Object.keys(val);
  if (keys.length === 0) return false;
  return keys.every((k) => {
    if (k === "pattern" || k === "type" || k === "format" || k === "mode" || k === "rule") {
      return !isValidatePatternVal(val[k]);
    }
    if (k === "flags") {
      return typeof val[k] === "string" && !/^[gimsuy]*$/.test(val[k].trim());
    }
    return !VALIDATE_OPTION_KEYS.has(k);
  });
};

function mapPositionalNormalizeTuple(args: unknown[]): Record<string, unknown> {
  const last = args[args.length - 1];
  const hasTrailingOpts =
    args.length >= 2 &&
    isTrailingOptionsObject(last, NORMALIZE_OPTION_KEYS) &&
    !isNormalizeConditionMapObject(last, args.length >= 4 && isNormalizeModeVal(args[2]));
  const posArgs = hasTrailingOpts ? args.slice(0, -1) : args;
  const out: Record<string, unknown> = hasTrailingOpts
    ? copySafeOwnRegexProps(last)
    : {};

  let restStart = 3;
  const arg0BuiltIn =
    typeof posArgs[0] === "string" &&
    ["main", "temp"].includes(unquoteIdentifier(posArgs[0].trim()).toLowerCase());
  const arg1BuiltIn =
    typeof posArgs[1] === "string" &&
    ["main", "temp"].includes(unquoteIdentifier(posArgs[1].trim()).toLowerCase());
  const hasLeadingSchema =
    posArgs.length >= 2 &&
    typeof posArgs[0] === "string" &&
    typeof posArgs[1] === "string" &&
    !isNormalizeModeVal(posArgs[1]) &&
    (hasTrailingOpts
      ? posArgs.length === 2
        ? arg0BuiltIn ||
          arg1BuiltIn ||
          (isSchemaLikeStr(posArgs[0]) && hasColumnOpt(out))
        : posArgs.length >= 3 &&
          !isNormalizeModeVal(posArgs[2]) &&
          (arg0BuiltIn || arg1BuiltIn || isSchemaLikeStr(posArgs[0])) &&
          !hasColumnOpt(out)
      : posArgs.length >= 4 &&
        typeof posArgs[2] === "string" &&
        !isNormalizeModeVal(posArgs[2]) &&
        (arg0BuiltIn || arg1BuiltIn || isSchemaLikeStr(posArgs[0])));

  if (hasLeadingSchema) {
    if (arg1BuiltIn && !arg0BuiltIn) {
      out["table"] ??= posArgs[0];
      out["schema"] ??= posArgs[1];
    } else {
      out["schema"] ??= posArgs[0];
      out["table"] ??= posArgs[1];
    }
    if (posArgs[2] !== undefined) out["column"] ??= posArgs[2];
    if (posArgs[3] !== undefined) out["mode"] ??= posArgs[3];
    restStart = posArgs.length >= 4 ? 4 : posArgs.length;
  } else {
    if (posArgs[0] !== undefined && out["table"] === undefined) {
      out["table"] = posArgs[0];
    }
    if (posArgs[1] !== undefined && out["column"] === undefined) {
      out["column"] = posArgs[1];
    }
    if (posArgs[2] !== undefined && out["mode"] === undefined) {
      out["mode"] = posArgs[2];
    }
  }

  const restKeys = ["conditions", "limit", "offset"] as const;
  for (let i = restStart; i < posArgs.length; i++) {
    const arg = posArgs[i];
    if (arg === undefined || arg === null) continue;
    if (isNumericLikeArg(arg)) {
      if (out["limit"] === undefined) out["limit"] = arg;
      else if (out["offset"] === undefined) out["offset"] = arg;
      else {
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
    } else if (out["conditions"] === undefined) {
      out["conditions"] = arg;
    } else {
      const fb = restKeys.find((k) => out[k] === undefined);
      if (fb !== undefined) out[fb] = arg;
    }
  }
  return out;
}

function mapPositionalValidateTuple(args: unknown[]): Record<string, unknown> {
  const last = args[args.length - 1];
  const hasTrailingOpts =
    args.length >= 2 &&
    !isRegExpValue(last) &&
    isTrailingOptionsObject(last, VALIDATE_OPTION_KEYS) &&
    !isValidateConditionMapObject(last, args.length >= 4 && isValidatePatternVal(args[2]));
  const posArgs = hasTrailingOpts ? args.slice(0, -1) : args;
  const out: Record<string, unknown> = hasTrailingOpts
    ? copySafeOwnRegexProps(last)
    : {};

  let restStart = 3;
  const arg0BuiltIn =
    typeof posArgs[0] === "string" &&
    ["main", "temp"].includes(unquoteIdentifier(posArgs[0].trim()).toLowerCase());
  const arg1BuiltIn =
    typeof posArgs[1] === "string" &&
    ["main", "temp"].includes(unquoteIdentifier(posArgs[1].trim()).toLowerCase());
  const hasLeadingSchema =
    posArgs.length >= 2 &&
    typeof posArgs[0] === "string" &&
    typeof posArgs[1] === "string" &&
    (hasTrailingOpts
      ? posArgs.length === 2
        ? arg0BuiltIn ||
          arg1BuiltIn ||
          (isSchemaLikeStr(posArgs[0]) && hasColumnOpt(out))
        : posArgs.length >= 3 &&
          typeof posArgs[2] === "string" &&
          (arg0BuiltIn || arg1BuiltIn || isSchemaLikeStr(posArgs[0])) &&
          !hasColumnOpt(out)
      : posArgs.length >= 4 &&
        typeof posArgs[2] === "string" &&
        (arg0BuiltIn ||
          arg1BuiltIn ||
          (isSchemaLikeStr(posArgs[0]) && isValidatePatternVal(posArgs[3]))));

  if (hasLeadingSchema) {
    if (arg1BuiltIn && !arg0BuiltIn) {
      out["table"] ??= posArgs[0];
      out["schema"] ??= posArgs[1];
    } else {
      out["schema"] ??= posArgs[0];
      out["table"] ??= posArgs[1];
    }
    if (posArgs[2] !== undefined) out["column"] ??= posArgs[2];
    if (posArgs[3] !== undefined) out["pattern"] ??= posArgs[3];
    restStart = posArgs.length >= 4 ? 4 : posArgs.length;
  } else {
    if (posArgs[0] !== undefined && out["table"] === undefined) {
      out["table"] = posArgs[0];
    }
    if (posArgs[1] !== undefined && out["column"] === undefined) {
      out["column"] = posArgs[1];
    }
    if (posArgs[2] !== undefined && out["pattern"] === undefined) {
      out["pattern"] = posArgs[2];
    }
  }

  const isCustom =
    isRegExpValue(out["pattern"]) ||
    (typeof out["pattern"] === "string" &&
      /^(?:custom|regex|regexp)$/i.test(out["pattern"].trim())) ||
    out["customPattern"] !== undefined;
  const restKeys = isCustom
    ? (["customPattern", "customFlags", "conditions", "limit", "offset", "maxInvalid"] as const)
    : (["conditions", "limit", "offset", "maxInvalid"] as const);
  for (let i = restStart; i < posArgs.length; i++) {
    const arg = posArgs[i];
    if (arg === undefined || arg === null) continue;
    if (
      isCustom &&
      !isRegExpValue(out["pattern"]) &&
      (typeof arg === "string" || isRegExpValue(arg)) &&
      out["customPattern"] === undefined
    ) {
      out["customPattern"] = arg;
    } else if (isNumericLikeArg(arg)) {
      if (out["limit"] === undefined) out["limit"] = arg;
      else if (out["offset"] === undefined) out["offset"] = arg;
      else if (out["maxInvalid"] === undefined) out["maxInvalid"] = arg;
      else {
        const fb = restKeys.find((k) => out[k] === undefined);
        if (fb !== undefined) out[fb] = arg;
      }
    } else if (
      (Array.isArray(arg) ||
        (isRecord(arg) && !isRegExpValue(arg)) ||
        isSetInstance(arg) ||
        isMapInstance(arg) ||
        isWhereStringLocal(arg)) &&
      out["conditions"] === undefined
    ) {
      out["conditions"] = arg;
    } else if (
      isCustom &&
      typeof arg === "string" &&
      out["customFlags"] === undefined
    ) {
      out["customFlags"] = arg;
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
 * Code Mode `sqlite_text_normalize` and `sqlite_text_validate`.
 */
export function unwrapNormalizeValidateContainer(
  params: unknown,
  kind: "normalize" | "validate",
): unknown {
  return unwrapCodeModeTupleOrMapContainer(
    params,
    kind === "normalize"
      ? mapPositionalNormalizeTuple
      : mapPositionalValidateTuple,
  );
}

/**
 * Resolve Code Mode dotted `table.column` -> `mode`/`pattern` & numeric `limit`
 * shorthands when `mode`/`pattern` is omitted or numeric.
 */
export function applyNormalizeValidateTableShift(
  out: Record<string, unknown>,
  targetField: "mode" | "pattern",
): void {
  const isTargetMissingOrNumeric =
    out[targetField] === undefined ||
    out[targetField] === null ||
    (typeof out[targetField] === "string" &&
      out[targetField].trim() === "") ||
    typeof out[targetField] === "number" ||
    typeof out[targetField] === "bigint";
  const isCustomMissing =
    targetField === "mode" ||
    out["customPattern"] === undefined ||
    out["customPattern"] === null ||
    (typeof out["customPattern"] === "string" &&
      out["customPattern"].trim() === "");

  if (
    !isTargetMissingOrNumeric ||
    !isCustomMissing ||
    typeof out["table"] !== "string" ||
    out["column"] === undefined ||
    out["column"] === null
  ) {
    return;
  }

  const rawTblTrimmed = out["table"].trim();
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
  const isQualifiedTableCol =
    (dotParts.length === 2 &&
      dotParts[0] !== undefined &&
      dotParts[1] !== undefined &&
      !["main", "temp"].includes(
        unquoteIdentifier(dotParts[0]).toLowerCase(),
      )) ||
    (dotParts.length >= 3 && dotParts.every((p) => p !== ""));
  if (!isQualifiedTableCol || !dotParts[0] || !dotParts[1]) {
    return;
  }

  if (
    (typeof out[targetField] === "number" ||
      typeof out[targetField] === "bigint") &&
    (out["limit"] === undefined || out["limit"] === null)
  ) {
    out["limit"] = out[targetField];
  }

  const shiftedVal = out["column"];
  out["table"] =
    dotParts.length === 2 ? dotParts[0] : dotParts.slice(0, -1).join(".");
  out["column"] =
    dotParts.length === 2
      ? dotParts[1]
      : (dotParts[dotParts.length - 1] ?? "");

  if (targetField === "pattern" && isRegExpValue(shiftedVal)) {
    out["pattern"] = "custom";
    out["customPattern"] = shiftedVal.source;
    const rxFlags = shiftedVal.flags;
    if (
      rxFlags !== "" &&
      (out["customFlags"] === undefined ||
        out["customFlags"] === null ||
        (typeof out["customFlags"] === "string" &&
          out["customFlags"].trim() === ""))
    ) {
      out["customFlags"] = rxFlags;
    }
  } else {
    out[targetField] = shiftedVal;
  }
}
