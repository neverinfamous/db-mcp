/**
 * Text Normalize & Validate Code Mode Preprocessing & Alias Normalization
 *
 * Cycle-free Code Mode preprocessor (no imports from `tools/` or `codemode/`).
 * Bridges raw Code Mode arguments, positional tuples, `Set`/`Map` containers,
 * `RegExp` objects in regex slots, `snake_case`/camelCase aliases, and dotted
 * `table.column` shorthands into canonical `TextNormalize` / `TextValidate`
 * payloads while rejecting non-plain JS objects (`Date`, `RegExp` outside regex
 * slots, TypedArrays, `ArrayBuffer`), Symbols, and own `__proto__`.
 */

import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  FORBIDDEN_CORE_OWN_KEYS,
  hasForbiddenCoreOwnKeys,
} from "../core/queries-direct-preprocess.js";
import { isNonPlainObject } from "../schema/tables-preprocess.js";
import {
  applyNormalizeValidateTableShift,
  unwrapNormalizeValidateContainer,
} from "./normalize-validate-codemode-helpers.js";
import { INVALID_NORMALIZE_VALIDATE_INPUT } from "./normalize-validate-direct-preprocess.js";
import {
  applyCodeModeDottedShorthands,
  isMapInstance,
  isRegExpValue,
  isSetInstance,
} from "./regex-codemode-helpers.js";
import { foldNonBlankSchemaIntoTable } from "./regex-direct-preprocess.js";
import { promoteMissingStringAlias } from "./regex-preprocess.js";
import { normalizeCodeModeSplitConcatWhere } from "./split-concat-codemode-helpers.js";

export { INVALID_NORMALIZE_VALIDATE_INPUT };

const COMMON_CONSUMED_ALIASES = [
  "tableName", "table_name", "name", "tbl",
  "columnName", "column_name", "col", "field",
  "columns", "columnNames", "column_names", "cols", "fields",
  "database", "db", "alias",
  "condition", "filter", "where", "where_clause",
  "maxResults", "max_results", "maxRows", "max_rows", "topK", "top_k", "skip",
] as const;

const NORMALIZE_ONLY_ALIASES = [
  "form", "normalization", "type", "operation", "action", "format",
] as const;

const VALIDATE_ONLY_ALIASES = [
  "type", "validationType", "validation_type", "format", "mode", "rule", "validator",
  "regex", "regexp", "customRegex", "custom_regex", "custom_pattern", "expr", "expression",
  "flags", "regexFlags", "regex_flags", "custom_flags",
  "maxInvalidRows", "max_invalid_rows", "maxErrors", "max_errors", "max_invalid",
] as const;

const COMMON_ALIAS_MAP: Readonly<Record<string, string>> = {
  tableName: "table", name: "table", tbl: "table",
  columnName: "column", col: "column", field: "column",
  columns: "column", columnNames: "column", cols: "column", fields: "column",
  database: "schema", db: "schema", alias: "schema",
  maxResults: "limit", maxRows: "limit", topK: "limit", skip: "offset",
  condition: "conditions", filter: "conditions", where: "whereClause",
};

const NORMALIZE_ALIAS_MAP: Readonly<Record<string, string>> = {
  ...COMMON_ALIAS_MAP,
  form: "mode", normalization: "mode", type: "mode",
  operation: "mode", action: "mode", format: "mode",
};

const VALIDATE_ALIAS_MAP: Readonly<Record<string, string>> = {
  ...COMMON_ALIAS_MAP,
  type: "pattern", validationType: "pattern", format: "pattern",
  mode: "pattern", rule: "pattern", validator: "pattern",
  regex: "customPattern", regexp: "customPattern", customRegex: "customPattern",
  expr: "customPattern", expression: "customPattern",
  flags: "customFlags", regexFlags: "customFlags",
  maxInvalidRows: "maxInvalid", maxErrors: "maxInvalid",
};

const VALIDATE_REGEX_SLOT_KEYS = new Set([
  "pattern", "type", "validationType", "validation_type", "format", "mode", "rule", "validator",
  "customPattern", "custom_pattern", "regex", "regexp", "customRegex", "custom_regex", "expr", "expression",
]);

const EMPTY_STRING_FALLBACK_CANONICALS = new Set([
  "table", "column", "schema", "mode", "pattern",
  "customPattern", "customFlags", "limit", "offset", "maxInvalid",
]);

const NORMALIZE_OPTIONAL_KEYS = ["schema", "conditions", "whereClause", "limit", "offset"] as const;
const VALIDATE_OPTIONAL_KEYS = [
  "schema", "customPattern", "customFlags", "conditions", "whereClause", "limit", "offset", "maxInvalid",
] as const;

function hasDisallowedObjectValue(
  val: unknown,
  allowRegExp = false,
  allowTupleTailRegExp = false,
  seen = new WeakSet(),
): boolean {
  if (val === null || val === undefined) {
    return false;
  }
  if (typeof val === "symbol" || typeof val === "function") {
    return true;
  }
  if (typeof val !== "object") {
    return false;
  }
  if (seen.has(val) || hasForbiddenCoreOwnKeys(val)) {
    return true;
  }
  if (isRegExpValue(val)) {
    return !allowRegExp;
  }
  if (isNonPlainObject(val)) {
    return true;
  }
  if (Array.isArray(val)) {
    if (hasExtraContainerProperties(val, true)) return true;
    seen.add(val);
    try {
      for (let i = 0; i < val.length; i++) {
        if (
          !Object.hasOwn(val, String(i)) ||
          hasDisallowedObjectValue(
            val[i],
            allowRegExp ||
              (allowTupleTailRegExp && i >= 1 && isRegExpValue(val[i])),
            false,
            seen,
          )
        ) {
          return true;
        }
      }
      return false;
    } finally {
      seen.delete(val);
    }
  }
  if (isSetInstance(val)) {
    if (hasExtraContainerProperties(val, false)) return true;
    seen.add(val);
    try {
      let idx = 0;
      for (const item of val) {
        if (
          hasDisallowedObjectValue(
            item,
            allowRegExp ||
              (allowTupleTailRegExp && idx >= 1 && isRegExpValue(item)),
            false,
            seen,
          )
        ) {
          return true;
        }
        idx++;
      }
      return false;
    } finally {
      seen.delete(val);
    }
  }
  if (isMapInstance(val)) {
    if (hasExtraContainerProperties(val, false)) return true;
    seen.add(val);
    try {
      for (const [k, v] of val.entries()) {
        if (
          typeof k === "symbol" ||
          typeof k === "function" ||
          (typeof k === "object" && k !== null) ||
          FORBIDDEN_CORE_OWN_KEYS.has(String(k)) ||
          hasDisallowedObjectValue(
            v,
            allowRegExp && VALIDATE_REGEX_SLOT_KEYS.has(String(k)),
            false,
            seen,
          )
        ) {
          return true;
        }
      }
      return false;
    } finally {
      seen.delete(val);
    }
  }
  if (isPlainZeroArgObject(val) && isRecord(val)) {
    seen.add(val);
    try {
      return Object.entries(val).some(([key, entryVal]) =>
        hasDisallowedObjectValue(
          entryVal,
          allowRegExp && VALIDATE_REGEX_SLOT_KEYS.has(key),
          false,
          seen,
        ),
      );
    } finally {
      seen.delete(val);
    }
  }
  return true;
}

function unwrapSingleScalarOrRegExp(
  out: Record<string, unknown>,
  key: string,
  aliasKeyToDelete?: string,
): void {
  const raw = out[key];
  if (raw === undefined) return;
  const arr = isSetInstance(raw)
    ? Array.from(raw)
    : Array.isArray(raw)
      ? raw
      : undefined;
  if (
    arr?.length === 1 &&
    (typeof arr[0] === "string" || isRegExpValue(arr[0]))
  ) {
    out[key] = arr[0];
  }
  if (
    aliasKeyToDelete !== undefined &&
    typeof out[key] === "string" &&
    out[aliasKeyToDelete] !== undefined &&
    typeof out[aliasKeyToDelete] !== "string"
  ) {
    Reflect.deleteProperty(out, aliasKeyToDelete);
  }
}

function normalizeCodeModeSharedCore(
  unwrapped: unknown,
  aliasMap: Readonly<Record<string, string>>,
  targetField: "mode" | "pattern",
): Record<string, unknown> | undefined {
  if (!isRecord(unwrapped)) return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(unwrapped)) {
    out[k] = v;
  }
  for (const [k, v] of Object.entries(unwrapped)) {
    const camelKey = k.replace(/_([a-z])/g, (_, l: string) => l.toUpperCase());
    out[camelKey] ??= v;
  }

  for (const [alias, canonical] of Object.entries(aliasMap)) {
    const cur = out[canonical];
    const isCurEmpty =
      cur === undefined ||
      (cur === null && out[alias] !== null) ||
      (typeof cur === "string" &&
        cur.trim() === "" &&
        EMPTY_STRING_FALLBACK_CANONICALS.has(canonical));
    const aliasVal = out[alias];
    const isAliasEmptyStr =
      typeof aliasVal === "string" && aliasVal.trim() === "";
    if (
      isCurEmpty &&
      aliasVal !== undefined &&
      aliasVal !== null &&
      !isAliasEmptyStr
    ) {
      out[canonical] = aliasVal;
    }
  }

  unwrapSingleScalarOrRegExp(out, "table", "tableName");
  unwrapSingleScalarOrRegExp(out, "column", "columnName");
  for (const k of [
    "schema",
    "mode",
    "pattern",
    "customPattern",
    "customFlags",
  ]) {
    unwrapSingleScalarOrRegExp(out, k);
  }

  for (const regexKey of ["pattern", "customPattern"] as const) {
    const rawRegex = out[regexKey];
    if (rawRegex !== null && typeof rawRegex === "object" && isRegExpValue(rawRegex)) {
      const source = rawRegex.source;
      const rxFlags = rawRegex.flags;
      const isEmptyFlagField = (k: string): boolean =>
        out[k] === undefined ||
        out[k] === null ||
        (typeof out[k] === "string" && out[k].trim() === "");
      if (regexKey === "pattern" && targetField === "pattern") {
        if (isEmptyFlagField("customPattern")) out["customPattern"] = source;
        out["pattern"] = "custom";
        if (rxFlags !== "" && isEmptyFlagField("customFlags")) {
          out["customFlags"] = rxFlags;
        }
      } else {
        out[regexKey] = source;
        if (rxFlags !== "" && isEmptyFlagField("customFlags")) {
          out["customFlags"] = rxFlags;
        }
      }
    }
  }

  applyCodeModeDottedShorthands(out, false);
  applyNormalizeValidateTableShift(out, targetField);

  if (
    typeof out["schema"] === "string" &&
    typeof out["table"] === "string" &&
    out["table"].trim() !== ""
  ) {
    const rawSchemaTrimmed = out["schema"].trim();
    if (
      (rawSchemaTrimmed === "" ||
        unquoteIdentifier(rawSchemaTrimmed).trim() === "") &&
      !/^""\s*\./.test(out["table"].trim())
    ) {
      out["table"] = `"".${out["table"].trim()}`;
    } else {
      foldNonBlankSchemaIntoTable(out);
    }
  }

  normalizeCodeModeSplitConcatWhere(out);

  return out;
}

function finalizePreprocessedTextRecord(
  processed: Record<string, unknown>,
  consumedAliases: readonly string[],
  optionalNullableKeys: readonly string[],
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...processed };

  promoteMissingStringAlias(out, "schema", ["database", "db", "alias"]);
  if (out["conditions"] === undefined || out["conditions"] === null) {
    promoteMissingStringAlias(out, "whereClause", [
      "where",
      "where_clause",
      "condition",
      "filter",
    ]);
  }

  for (const key of COMMON_CONSUMED_ALIASES) {
    Reflect.deleteProperty(out, key);
  }
  for (const key of consumedAliases) {
    Reflect.deleteProperty(out, key);
  }

  for (const key of optionalNullableKeys) {
    if (out[key] === null || out[key] === undefined) {
      Reflect.deleteProperty(out, key);
    }
  }

  return out;
}

/**
 * Code Mode preprocessor for `sqlite_text_normalize`.
 */
export function preprocessNormalizeToolInput(params: unknown): unknown {
  if (
    params === null ||
    params === undefined ||
    typeof params !== "object" ||
    hasDisallowedObjectValue(params, false, false)
  ) {
    return INVALID_NORMALIZE_VALIDATE_INPUT;
  }

  const unwrapped = unwrapNormalizeValidateContainer(params, "normalize");
  const normalized = normalizeCodeModeSharedCore(
    unwrapped,
    NORMALIZE_ALIAS_MAP,
    "mode",
  );
  if (!normalized) {
    return isRecord(unwrapped) ? unwrapped : INVALID_NORMALIZE_VALIDATE_INPUT;
  }

  return finalizePreprocessedTextRecord(
    normalized,
    NORMALIZE_ONLY_ALIASES,
    NORMALIZE_OPTIONAL_KEYS,
  );
}

/**
 * Code Mode preprocessor for `sqlite_text_validate`, allowing JS `RegExp`
 * values in regex slots (`pattern`, `customPattern`, and their aliases).
 */
export function preprocessValidateToolInput(params: unknown): unknown {
  if (
    params === null ||
    params === undefined ||
    typeof params !== "object" ||
    hasDisallowedObjectValue(
      params,
      true,
      Array.isArray(params) || isSetInstance(params),
    )
  ) {
    return INVALID_NORMALIZE_VALIDATE_INPUT;
  }

  const unwrapped = unwrapNormalizeValidateContainer(params, "validate");
  const normalized = normalizeCodeModeSharedCore(
    unwrapped,
    VALIDATE_ALIAS_MAP,
    "pattern",
  );
  if (!normalized) {
    return isRecord(unwrapped) ? unwrapped : INVALID_NORMALIZE_VALIDATE_INPUT;
  }

  if (
    (normalized["pattern"] === undefined ||
      normalized["pattern"] === null ||
      (typeof normalized["pattern"] === "string" &&
        normalized["pattern"].trim() === "")) &&
    typeof normalized["customPattern"] === "string" &&
    normalized["customPattern"] !== ""
  ) {
    normalized["pattern"] = "custom";
  }

  const out = finalizePreprocessedTextRecord(
    normalized,
    VALIDATE_ONLY_ALIASES,
    VALIDATE_OPTIONAL_KEYS,
  );

  if (hasDisallowedObjectValue(out, false, false)) {
    return INVALID_NORMALIZE_VALIDATE_INPUT;
  }

  return out;
}
