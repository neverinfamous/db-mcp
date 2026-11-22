/**
 * Direct MCP Input Preprocessing & Dirty-Input Guards for sqlite_stats_basic and sqlite_stats_count
 *
 * Accepts clean plain objects only, strips null/blank optional aliases,
 * rejects non-plain objects, containers (Array/Set/Map), Symbols, own `__proto__`,
 * and undocumented snake_case aliases, and resolves documented registration
 * aliases literally without Code Mode coercions.
 */

import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { normalizeConditions } from "../where.js";
import {
  hasDirtyConditionPayload,
  isMapLike,
  isSetLike,
} from "../core/condition-dirty-guards.js";
import {
  FORBIDDEN_CORE_OWN_KEYS,
  hasForbiddenCoreOwnKeys,
} from "../core/queries-direct-preprocess.js";

export const INVALID_STATS_INPUT = Symbol.for("db-mcp.invalid-stats-input");

export const statsDirectNullToUndefined = (v: unknown): unknown =>
  v === null ? undefined : v;

/**
 * Return `true` only when `arr` is a clean dense array (no extra container
 * properties, sparse holes, Symbols, functions, or forbidden own keys) whose
 * object elements each pass `hasDirtyConditionPayload(..., false)` cleanly.
 */
function isSimpleInvalidConditionArray(arr: readonly unknown[]): boolean {
  if (hasExtraContainerProperties(arr, true) || hasForbiddenCoreOwnKeys(arr)) {
    return false;
  }
  for (let i = 0; i < arr.length; i++) {
    if (!Object.hasOwn(arr, String(i))) {
      return false;
    }
    const item = arr[i];
    if (typeof item === "symbol" || typeof item === "function") {
      return false;
    }
    if (
      item !== null &&
      typeof item === "object" &&
      hasDirtyConditionPayload(item, new WeakSet(), false)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Direct registration preprocessor for `conditions` rejecting Sets, Maps,
 * dirty objects, cycles, and non-plain payloads without emitting sentinel
 * Symbols (`"received symbol"`) into registration or post-preprocess errors.
 */
export const coerceDirectStatsRegistrationConditions = (
  val: unknown,
): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (typeof val === "symbol" || typeof val === "function") {
    return false;
  }
  if (hasDirtyConditionPayload(val, new WeakSet(), false)) {
    if (Array.isArray(val)) {
      return isSimpleInvalidConditionArray(val) ? val : false;
    }
    if (typeof val !== "object" || !isPlainZeroArgObject(val)) {
      return val;
    }
    return false;
  }
  return normalizeConditions(val);
};

function isInvalidMapKey(key: unknown): boolean {
  return (
    typeof key === "symbol" ||
    typeof key === "function" ||
    (typeof key === "object" && key !== null) ||
    FORBIDDEN_CORE_OWN_KEYS.has(String(key))
  );
}

/**
 * Recursively reject Symbols, functions, own `__proto__`/`constructor`/`prototype`,
 * cycles (`WeakSet`), sparse arrays, non-plain objects (`Date`, `RegExp`, `TypedArray`,
 * `ArrayBuffer`, `Error`, `URL`, etc.), dirty arrays/containers, and `Set`/`Map`
 * containers when `allowContainers` is false.
 */
export function hasDeepDirtyStatsValue(
  val: unknown,
  allowContainers: boolean,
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
  if (Array.isArray(val)) {
    if (hasExtraContainerProperties(val, true)) {
      return true;
    }
    seen.add(val);
    try {
      for (let i = 0; i < val.length; i++) {
        if (
          !Object.hasOwn(val, String(i)) ||
          hasDeepDirtyStatsValue(val[i], allowContainers, seen)
        ) {
          return true;
        }
      }
      return false;
    } finally {
      seen.delete(val);
    }
  }
  if (isSetLike(val)) {
    if (!allowContainers || hasExtraContainerProperties(val, false)) {
      return true;
    }
    seen.add(val);
    try {
      for (const item of val) {
        if (hasDeepDirtyStatsValue(item, allowContainers, seen)) {
          return true;
        }
      }
      return false;
    } finally {
      seen.delete(val);
    }
  }
  if (isMapLike(val)) {
    if (!allowContainers || hasExtraContainerProperties(val, false)) {
      return true;
    }
    seen.add(val);
    try {
      for (const entry of val) {
        if (!Array.isArray(entry) || entry.length !== 2) {
          return true;
        }
        if (
          isInvalidMapKey(entry[0]) ||
          hasDeepDirtyStatsValue(entry[1], allowContainers, seen)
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
      for (const [k, child] of Object.entries(val)) {
        if (
          FORBIDDEN_CORE_OWN_KEYS.has(k) ||
          hasDeepDirtyStatsValue(child, allowContainers, seen)
        ) {
          return true;
        }
      }
      return false;
    } finally {
      seen.delete(val);
    }
  }
  return true;
}

/** Copy enumerable own properties onto a fresh plain object, skipping forbidden own keys. */
export function copySafeOwnStatsProps(
  source: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(source)) {
    if (!FORBIDDEN_CORE_OWN_KEYS.has(k)) {
      Object.defineProperty(out, k, {
        value: v,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return out;
}

/** Split a dotted `table.column` reference outside quotes/brackets. */
export function splitDottedRef(
  raw: string,
): { table: string; column: string } | null {
  const trimmed = raw.trim();
  let quoteChar: string | null = null;
  let lastDotIdx = -1;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i] ?? "";
    if (quoteChar !== null) {
      if (
        (quoteChar === "[" && ch === "]") ||
        (quoteChar !== "[" && ch === quoteChar)
      ) {
        if (quoteChar !== "[" && trimmed[i + 1] === quoteChar) {
          i++;
        } else {
          quoteChar = null;
        }
      }
    } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      quoteChar = ch;
    } else if (ch === ".") {
      lastDotIdx = i;
    }
  }
  if (lastDotIdx <= 0 || lastDotIdx >= trimmed.length - 1) return null;
  const tablePart = trimmed.slice(0, lastDotIdx).trim();
  const columnPart = trimmed.slice(lastDotIdx + 1).trim();
  if (
    tablePart === "" ||
    columnPart === "" ||
    /^(?:""|''|``|\[\])$/.test(tablePart) ||
    /^(?:""|''|``|\[\])$/.test(columnPart)
  ) {
    return null;
  }
  return { table: tablePart, column: columnPart };
}

const DIRECT_STATS_BASE_NULLABLE_FIELDS = [
  "table",
  "tableName",
  "tbl",
  "name",
  "schema",
  "database",
  "db",
  "alias",
  "column",
  "columnName",
  "col",
  "field",
  "valueColumn",
  "targetColumn",
  "conditions",
  "condition",
  "filter",
  "whereClause",
  "where",
] as const;

const DIRECT_STATS_ALIAS_MAP: Readonly<Record<string, string>> = {
  tableName: "table",
  tbl: "table",
  name: "table",
  columnName: "column",
  col: "column",
  field: "column",
  valueColumn: "column",
  targetColumn: "column",
  database: "schema",
  db: "schema",
  alias: "schema",
};

export const stripBlankGroup = (
  rec: Record<string, unknown>,
  canonicalKey: string,
  aliasKeys: readonly string[],
): void => {
  const canon = rec[canonicalKey];
  if (typeof canon === "string" && canon.trim() !== "") {
    for (const aliasKey of aliasKeys) {
      const val = rec[aliasKey];
      if (typeof val === "string" && val.trim() === "") {
        Reflect.deleteProperty(rec, aliasKey);
      }
    }
  }
};

function stripBlankStatsAliases(rec: Record<string, unknown>): void {
  stripBlankGroup(rec, "table", ["tableName", "tbl", "name"]);
  stripBlankGroup(rec, "column", [
    "columnName",
    "col",
    "field",
    "valueColumn",
    "targetColumn",
  ]);
  stripBlankGroup(rec, "schema", ["database", "db", "alias"]);
}

export function resolveDirectAliases(
  rec: Record<string, unknown>,
  aliasMap: Readonly<Record<string, string>>,
): void {
  for (const [aliasKey, canonicalKey] of Object.entries(aliasMap)) {
    if (!(aliasKey in rec)) continue;
    const aliasVal = rec[aliasKey];
    if (aliasVal === undefined || aliasVal === null) {
      Reflect.deleteProperty(rec, aliasKey);
      continue;
    }
    const canonVal = rec[canonicalKey];
    const canonIsBlankStr =
      typeof canonVal === "string" &&
      unquoteIdentifier(canonVal.trim()).trim() === "";
    if (canonVal === undefined || canonVal === null || canonIsBlankStr) {
      rec[canonicalKey] = aliasVal;
      Reflect.deleteProperty(rec, aliasKey);
    } else if (Object.is(aliasVal, canonVal)) {
      Reflect.deleteProperty(rec, aliasKey);
    }
  }
}

export function resolveDirectAliasesNoBlankOverride(
  rec: Record<string, unknown>,
  aliasMap: Readonly<Record<string, string>>,
): void {
  for (const [aliasKey, canonicalKey] of Object.entries(aliasMap)) {
    if (!(aliasKey in rec)) continue;
    const aliasVal = rec[aliasKey];
    if (aliasVal === undefined || aliasVal === null) {
      Reflect.deleteProperty(rec, aliasKey);
      continue;
    }
    const canonVal = rec[canonicalKey];
    if (canonVal === undefined || canonVal === null) {
      rec[canonicalKey] = aliasVal;
      Reflect.deleteProperty(rec, aliasKey);
    } else if (Object.is(aliasVal, canonVal)) {
      Reflect.deleteProperty(rec, aliasKey);
    }
  }
}

/** Normalize `condition`/`filter`/`where`/`whereClause`/`conditions` polymorphism. */
export function normalizeWherePolymorphism(obj: Record<string, unknown>): void {
  for (const condAlias of ["condition", "filter"] as const) {
    if (!(condAlias in obj)) continue;
    const aliasVal = obj[condAlias];
    if (aliasVal === null || aliasVal === undefined) {
      Reflect.deleteProperty(obj, condAlias);
    } else if (obj["conditions"] === undefined || obj["conditions"] === null) {
      obj["conditions"] = aliasVal;
      Reflect.deleteProperty(obj, condAlias);
    }
  }

  if ("where" in obj) {
    const whereVal = obj["where"];
    if (whereVal === null || whereVal === undefined) {
      Reflect.deleteProperty(obj, "where");
    } else if (
      typeof whereVal === "string" &&
      (obj["whereClause"] === undefined || obj["whereClause"] === null)
    ) {
      obj["whereClause"] = whereVal;
      Reflect.deleteProperty(obj, "where");
    } else if (obj["conditions"] === undefined || obj["conditions"] === null) {
      obj["conditions"] = whereVal;
      Reflect.deleteProperty(obj, "where");
    }
  }

  const rawWhereObj =
    typeof obj["whereClause"] === "object" && obj["whereClause"] !== null
      ? obj["whereClause"]
      : undefined;
  if (rawWhereObj !== undefined) {
    Reflect.deleteProperty(obj, "whereClause");
  }
  if (
    typeof obj["conditions"] === "string" &&
    (obj["whereClause"] === undefined || obj["whereClause"] === null)
  ) {
    try {
      const parsed: unknown = JSON.parse(obj["conditions"]);
      if (typeof parsed !== "object" || parsed === null) {
        obj["whereClause"] = obj["conditions"];
        Reflect.deleteProperty(obj, "conditions");
      }
    } catch {
      obj["whereClause"] = obj["conditions"];
      Reflect.deleteProperty(obj, "conditions");
    }
  }
  if (
    rawWhereObj !== undefined &&
    (obj["conditions"] === undefined || obj["conditions"] === null)
  ) {
    obj["conditions"] = rawWhereObj;
  }
}

/**
 * Normalize clean Direct MCP stats inputs (dirty-input guards, null deletion,
 * blank-alias stripping, alias mapping, and WHERE polymorphism) without
 * prematurely splitting dotted `column` strings at the last dot.
 */
export function preprocessStatsDirectBase(
  raw: unknown,
  allowDistinct = true,
): unknown {
  if (
    !isPlainZeroArgObject(raw) ||
    !isRecord(raw) ||
    hasDeepDirtyStatsValue(raw, false)
  ) {
    return INVALID_STATS_INPUT;
  }

  const obj = copySafeOwnStatsProps(raw);
  for (const field of DIRECT_STATS_BASE_NULLABLE_FIELDS) {
    if (obj[field] === null || obj[field] === undefined) {
      Reflect.deleteProperty(obj, field);
    }
  }
  if (
    allowDistinct &&
    (obj["distinct"] === null || obj["distinct"] === undefined)
  ) {
    Reflect.deleteProperty(obj, "distinct");
  }
  stripBlankStatsAliases(obj);
  resolveDirectAliasesNoBlankOverride(obj, DIRECT_STATS_ALIAS_MAP);
  stripBlankStatsAliases(obj);
  normalizeWherePolymorphism(obj);
  return obj;
}

function preprocessStatsDirect(raw: unknown, allowDistinct: boolean): unknown {
  const obj = preprocessStatsDirectBase(raw, allowDistinct);
  if (!isRecord(obj)) {
    return obj;
  }

  // Derive table from qualified `table.column` only when `table` was genuinely omitted
  if (obj["table"] === undefined && typeof obj["column"] === "string") {
    const split =
      splitDottedRef(obj["column"]) ??
      splitDottedRef(unquoteIdentifier(obj["column"]));
    if (split !== null) {
      obj["table"] = split.table;
      obj["column"] = split.column;
    }
  }

  return obj;
}

/** Direct MCP preprocessor for `sqlite_stats_basic`. */
export function preprocessBasicStatsDirectParams(raw: unknown): unknown {
  return preprocessStatsDirect(raw, false);
}

/** Direct MCP preprocessor for `sqlite_stats_count`. */
export function preprocessStatsCountDirectParams(raw: unknown): unknown {
  return preprocessStatsDirect(raw, true);
}
