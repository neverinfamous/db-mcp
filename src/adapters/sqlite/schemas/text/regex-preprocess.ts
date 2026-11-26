/**
 * Code Mode Regex Tool Input Preprocessing & Alias Normalization
 *
 * Cycle-free Code Mode preprocessor (no imports from `tools/` or `codemode/`).
 * Normalizes raw Code Mode arguments, tuples, Maps, Sets, `RegExp` objects,
 * `snake_case` / camelCase aliases, and dotted `table.column` shorthands into
 * canonical `RegexExtract` / `RegexMatch` payloads while rejecting dirty
 * containers, Symbols, own `__proto__`, and non-plain JS objects.
 */

import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { isNonPlainObject } from "../schema/tables-preprocess.js";
import { normalizeConditions } from "../where.js";
import {
  applyCodeModeDottedShorthands,
  hasDirtyCodeModeValue,
  isMapInstance,
  isRegExpValue,
  isSetInstance,
  mapToCleanRecord,
  unwrapCodeModeRegexContainer,
} from "./regex-codemode-helpers.js";
import {
  INVALID_REGEX_INPUT,
  foldNonBlankSchemaIntoTable,
} from "./regex-direct-preprocess.js";
import {
  COMMON_ALIAS_KEYS,
  EXTRACT_ONLY_ALIAS_KEYS,
  MATCH_ONLY_ALIAS_KEYS,
  OPTIONAL_NULLABLE_KEYS,
} from "./regex-codemode-aliases.js";

export { INVALID_REGEX_INPUT };

const UNSAFE_NESTED_PROTO_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const MAX_NON_PLAIN_DEPTH = 16;

/** Recursively detect non-plain JS objects (`Date`, `RegExp`, TypedArray, `ArrayBuffer`), cycles, and nested prototype-polluting keys. */
export function hasNonPlainObjectValue(
  val: unknown,
  seen = new WeakSet(),
  depth = 0,
): boolean {
  if (val === null || val === undefined || typeof val !== "object") {
    return false;
  }
  if (depth >= MAX_NON_PLAIN_DEPTH || isNonPlainObject(val)) {
    return true;
  }
  if (seen.has(val)) {
    return true;
  }
  seen.add(val);
  try {
    if (Array.isArray(val)) {
      return val.some((item) => hasNonPlainObjectValue(item, seen, depth + 1));
    }
    if (isSetInstance(val)) {
      return Array.from(val.values()).some((item) =>
        hasNonPlainObjectValue(item, seen, depth + 1),
      );
    }
    if (isMapInstance(val)) {
      return Array.from(val.values()).some((item) =>
        hasNonPlainObjectValue(item, seen, depth + 1),
      );
    }
    if (isRecord(val)) {
      for (const k of Object.keys(val)) {
        if (UNSAFE_NESTED_PROTO_KEYS.has(k)) {
          return true;
        }
      }
      return Object.values(val).some((item) =>
        hasNonPlainObjectValue(item, seen, depth + 1),
      );
    }
    return false;
  } finally {
    seen.delete(val);
  }
}

const unwrapSingleScalar = (val: unknown): unknown => {
  if (isSetInstance(val)) {
    const arr = Array.from(val.values());
    return arr.length === 1 ? arr[0] : val;
  }
  if (Array.isArray(val) && val.length === 1) {
    return val[0];
  }
  return val;
};

export const regexNullToUndefined = (val: unknown): unknown =>
  val === null ? undefined : val;

export const coerceRegexNumber = (rawVal: unknown): unknown => {
  const val = unwrapSingleScalar(rawVal);
  if (val === null) return undefined;
  if (typeof val === "number") {
    if (!Number.isFinite(val)) return String(val);
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "bigint") {
    return val >= BigInt(Number.MIN_SAFE_INTEGER) &&
      val <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(val)
      : val.toString();
  }
  if (typeof val === "string") {
    const trimmed = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim();
    if (trimmed === "") return undefined;
    if (!/^[+-]?\d+$/.test(trimmed)) return val;
    const num = Number(trimmed);
    return Number.isSafeInteger(num) ? (Object.is(num, -0) ? 0 : num) : val;
  }
  return val;
};

export const coerceRegexBoolean = (rawVal: unknown): unknown => {
  const val = unwrapSingleScalar(rawVal);
  if (val === null) return undefined;
  if (typeof val === "number") {
    if (val === 1) return true;
    if (val === 0) return false;
  }
  if (typeof val === "bigint") {
    if (val === 1n) return true;
    if (val === 0n) return false;
  }
  if (typeof val === "string") {
    const lower = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim()
      .toLowerCase();
    if (
      lower === "true" ||
      lower === "1" ||
      lower === "yes" ||
      lower === "on"
    ) {
      return true;
    }
    if (
      lower === "false" ||
      lower === "0" ||
      lower === "no" ||
      lower === "off"
    ) {
      return false;
    }
    if (lower === "") return undefined;
  }
  return val;
};

export const coerceRegexFlags = (rawVal: unknown): unknown => {
  const val = unwrapSingleScalar(rawVal);
  if (val === null) return undefined;
  if (typeof val === "string") {
    const cleaned = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim();
    return cleaned === "" ? undefined : cleaned;
  }
  return val;
};

export function promoteMissingStringAlias(
  out: Record<string, unknown>,
  canonical: string,
  aliases: readonly string[],
): void {
  if (out[canonical] !== undefined && out[canonical] !== null) return;
  for (const alias of aliases) {
    const candidate = out[alias];
    if (typeof candidate === "string") {
      out[canonical] = candidate;
      return;
    }
  }
}

const CODE_MODE_ALIAS_MAP: Readonly<Record<string, string>> = {
  tableName: "table",
  name: "table",
  tbl: "table",
  columnName: "column",
  col: "column",
  field: "column",
  columns: "column",
  columnNames: "column",
  cols: "column",
  fields: "column",
  database: "schema",
  db: "schema",
  alias: "schema",
  regex: "pattern",
  regexp: "pattern",
  expr: "pattern",
  expression: "pattern",
  regexFlags: "flags",
  group: "groupIndex",
  captureGroup: "groupIndex",
  index: "groupIndex",
  invert: "invertMatch",
  negate: "invertMatch",
  not: "invertMatch",
  includeRow: "includeRowData",
  returnRowData: "includeRowData",
  fullRow: "includeRowData",
  maxResults: "limit",
  maxRows: "limit",
  topK: "limit",
  skip: "offset",
  condition: "conditions",
  filter: "conditions",
  where: "whereClause",
};

const EMPTY_FALLBACK_KEYS = new Set([
  "table",
  "column",
  "pattern",
  "schema",
  "includeRowData",
  "limit",
  "offset",
]);

const FORBIDDEN_REGEX_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function normalizeCodeModeKeysAndAliases(
  rec: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rec)) {
    const camelKey = k.replace(/_([a-z])/g, (_, l: string) => l.toUpperCase());
    if (FORBIDDEN_REGEX_KEYS.has(k) || FORBIDDEN_REGEX_KEYS.has(camelKey)) {
      continue;
    }
    const existing: unknown = Object.hasOwn(out, camelKey) ? out[camelKey] : undefined;
    if (k === camelKey) {
      if (v !== undefined || !Object.hasOwn(out, camelKey)) {
        Object.defineProperty(out, camelKey, {
          value: v,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
    } else if ((existing === undefined || existing === null) && v !== undefined) {
      Object.defineProperty(out, camelKey, {
        value: v,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    } else if (!Object.hasOwn(out, camelKey)) {
      Object.defineProperty(out, camelKey, {
        value: v,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  for (const [alias, canonical] of Object.entries(CODE_MODE_ALIAS_MAP)) {
    const cur = out[canonical];
    const isCurEmpty =
      cur === undefined ||
      (cur === null && out[alias] !== null) ||
      (typeof cur === "string" &&
        cur.trim() === "" &&
        EMPTY_FALLBACK_KEYS.has(canonical));
    const aliasVal = out[alias];
    const isAliasBlank =
      typeof aliasVal === "string" && aliasVal.trim() === "";
    if (isCurEmpty && aliasVal !== undefined && aliasVal !== null && !isAliasBlank) {
      out[canonical] = aliasVal;
    }
  }
  for (const k of ["table", "column", "schema", "pattern", "flags"] as const) {
    const raw = out[k];
    const arr = isSetInstance(raw)
      ? Array.from(raw)
      : Array.isArray(raw)
        ? raw
        : undefined;
    if (
      arr?.length === 1 &&
      (typeof arr[0] === "string" || isRegExpValue(arr[0]))
    ) {
      out[k] = arr[0];
    }
  }
  const rawPat = out["pattern"];
  if (rawPat !== null && typeof rawPat === "object" && isRegExpValue(rawPat)) {
    out["pattern"] = rawPat.source;
    const rxFlags = rawPat.flags;
    if (
      rxFlags !== "" &&
      (out["flags"] === undefined ||
        out["flags"] === null ||
        (typeof out["flags"] === "string" && out["flags"].trim() === ""))
    ) {
      out["flags"] = rxFlags;
    }
  }
  return out;
}

function tryParseJsonWhereString(wc: string): unknown[] | Record<string, unknown> | undefined {
  const trimmedWhere = wc.trim();
  const looksJson =
    (trimmedWhere.startsWith("{") && trimmedWhere.endsWith("}")) ||
    (trimmedWhere.startsWith("[") && trimmedWhere.endsWith("]"));
  if (!looksJson) return undefined;
  try {
    const parsed: unknown = JSON.parse(trimmedWhere);
    if (Array.isArray(parsed) || isRecord(parsed)) {
      return parsed;
    }
  } catch {
    // Leave as SQL whereClause
  }
  return undefined;
}

function applyCodeModeWherePolymorphism(out: Record<string, unknown>): void {
  if (typeof out["conditions"] === "string") {
    const trimmedCond = out["conditions"].trim();
    if (trimmedCond === "") {
      out["whereClause"] = out["conditions"];
      Reflect.deleteProperty(out, "conditions");
    } else {
      try {
        const parsed: unknown = JSON.parse(trimmedCond);
        if (Array.isArray(parsed) || isRecord(parsed)) {
          out["conditions"] = parsed;
        } else {
          out["whereClause"] = out["conditions"];
          Reflect.deleteProperty(out, "conditions");
        }
      } catch {
        out["whereClause"] = out["conditions"];
        Reflect.deleteProperty(out, "conditions");
      }
    }
  } else if (out["whereClause"] !== undefined) {
    const wc = out["whereClause"];
    if (Array.isArray(wc) || isRecord(wc) || isSetInstance(wc) || isMapInstance(wc)) {
      out["conditions"] = wc;
      Reflect.deleteProperty(out, "whereClause");
    } else if (typeof wc === "string" && out["conditions"] === undefined) {
      const parsed = tryParseJsonWhereString(wc);
      if (parsed !== undefined) {
        out["conditions"] = parsed;
        Reflect.deleteProperty(out, "whereClause");
      }
    }
  }
  if (isSetInstance(out["conditions"])) out["conditions"] = Array.from(out["conditions"]);
  if (isMapInstance(out["conditions"])) out["conditions"] = mapToCleanRecord(out["conditions"]);
  if (out["conditions"] !== undefined && out["conditions"] !== null) {
    out["conditions"] = normalizeConditions(out["conditions"]);
  }
}

/**
 * Code Mode preprocessor for `sqlite_regex_extract` and `sqlite_regex_match`.
 */
export function preprocessRegexToolInput(
  params: unknown,
  methodName:
    | "regexExtract"
    | "regexMatch"
    | "sqlite_regex_extract"
    | "sqlite_regex_match" = "regexMatch",
): unknown {
  const canonicalMethod: "regexExtract" | "regexMatch" =
    methodName === "regexExtract" || methodName === "sqlite_regex_extract"
      ? "regexExtract"
      : "regexMatch";

  if (
    params === null ||
    params === undefined ||
    typeof params !== "object" ||
    hasDirtyCodeModeValue(
      params,
      false,
      new WeakSet(),
      Array.isArray(params) || isSetInstance(params),
    )
  ) {
    return INVALID_REGEX_INPUT;
  }

  const { unwrapped, isPositionalTuple } = unwrapCodeModeRegexContainer(
    params,
    canonicalMethod,
    coerceRegexBoolean,
  );
  if (!isRecord(unwrapped)) {
    return INVALID_REGEX_INPUT;
  }

  const out = normalizeCodeModeKeysAndAliases(unwrapped);
  applyCodeModeDottedShorthands(out, isPositionalTuple);

  if (
    typeof out["schema"] === "string" &&
    typeof out["table"] === "string" &&
    out["table"].trim() !== ""
  ) {
    const rawSchemaTrimmed = out["schema"].trim();
    if (
      (rawSchemaTrimmed === "" || unquoteIdentifier(rawSchemaTrimmed).trim() === "") &&
      !/^""\s*\./.test(out["table"].trim())
    ) {
      out["table"] = `"".${out["table"].trim()}`;
    } else {
      foldNonBlankSchemaIntoTable(out);
    }
  }

  promoteMissingStringAlias(out, "schema", ["database", "db", "alias"]);
  promoteMissingStringAlias(out, "whereClause", ["where", "where_clause"]);
  promoteMissingStringAlias(out, "pattern", [
    "regex",
    "regexp",
    "expr",
    "expression",
  ]);
  applyCodeModeWherePolymorphism(out);

  for (const key of COMMON_ALIAS_KEYS) {
    Reflect.deleteProperty(out, key);
  }
  const modeAliases =
    canonicalMethod === "regexExtract"
      ? EXTRACT_ONLY_ALIAS_KEYS
      : MATCH_ONLY_ALIAS_KEYS;
  for (const key of modeAliases) {
    Reflect.deleteProperty(out, key);
  }
  if (typeof out["flags"] === "string") {
    out["flags"] = coerceRegexFlags(out["flags"]);
  }
  for (const key of OPTIONAL_NULLABLE_KEYS) {
    if (out[key] === null || out[key] === undefined) {
      Reflect.deleteProperty(out, key);
    }
  }
  return out;
}

export { preprocessRegexToolInput as preprocessRegexCodeModeInput };
