/**
 * Fuzzy & Phonetic Match Input Preprocessing
 *
 * Dual-schema preprocessors normalizing alias keys, snake_case variants,
 * qualified column references, and polymorphic WHERE inputs before strict
 * post-preprocess validation.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { INVALID_FUZZY_PHONETIC_INPUT } from "./fuzzy-phonetic-direct-preprocess.js";
import { hasNonPlainObjectValue } from "./regex-preprocess.js";
import {
  deriveTableFromQualifiedColumn,
  normalizeWherePolymorphism,
  pickAliasValue,
  qualifyWithSchema,
  unwrapSingleColumnValue,
} from "./search-helpers.js";

export { INVALID_FUZZY_PHONETIC_INPUT };

const isSetLike = (val: unknown): val is Iterable<unknown> =>
  val instanceof Set || Object.prototype.toString.call(val) === "[object Set]";

const isMapLike = (val: unknown): val is Iterable<[unknown, unknown]> =>
  val instanceof Map || Object.prototype.toString.call(val) === "[object Map]";

/**
 * Registration-layer number coercer for `sqlite_fuzzy_match` and `sqlite_phonetic_match`.
 * Unwraps single-item arrays/Sets, converts `null`/blank strings to `undefined`,
 * `-0` to `0`, and finite numeric strings/BigInts to `number` while preserving floats
 * and out-of-range numbers so handler validation returns structured `VALIDATION_ERROR`.
 */
export function coerceSearchRegNumber(rawVal: unknown): unknown {
  let val = rawVal;
  if (isSetLike(val)) {
    const arr = Array.from(val);
    val = arr.length === 1 ? arr[0] : val;
  } else if (Array.isArray(val) && val.length === 1) {
    val = (val as unknown[])[0];
  }
  if (val === null || val === undefined) {
    return undefined;
  }
  if (typeof val === "number") {
    if (!Number.isFinite(val)) {
      return String(val);
    }
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "bigint") {
    const num = Number(val);
    return Number.isFinite(num) ? (Object.is(num, -0) ? 0 : num) : String(val);
  }
  if (typeof val === "string") {
    const trimmed = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim();
    if (trimmed === "") {
      return undefined;
    }
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(trimmed)) {
      return val;
    }
    const num = Number(trimmed);
    if (!Number.isFinite(num)) {
      return val;
    }
    return Object.is(num, -0) ? 0 : num;
  }
  return val;
}

/**
 * Registration-layer `conditions` preprocessor for `sqlite_fuzzy_match` and
 * `sqlite_phonetic_match`. Converts `null` to `undefined`, rejects non-plain objects,
 * unwraps `Set`/`Map`, and preserves arrays (including `[]`), object maps, and
 * SQL/JSON strings so handler validation emits structured `VALIDATION_ERROR`.
 */
export function coerceSearchConditionsReg(val: unknown): unknown {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (hasNonPlainObjectValue(val)) {
    return INVALID_FUZZY_PHONETIC_INPUT;
  }
  if (isSetLike(val)) {
    return Array.from(val);
  }
  if (isMapLike(val)) {
    return Object.fromEntries(val);
  }
  return val;
}

const COMMON_CONSUMED_ALIASES = [
  "tableName",
  "table_name",
  "name",
  "tbl",
  "columnName",
  "column_name",
  "col",
  "field",
  "columns",
  "columnNames",
  "column_names",
  "cols",
  "fields",
  "database",
  "db",
  "alias",
  "query",
  "searchTerm",
  "search_term",
  "term",
  "pattern",
  "text",
  "value",
  "maxResults",
  "max_results",
  "maxRows",
  "max_rows",
  "topK",
  "top_k",
  "skip",
  "condition",
  "filter",
  "where",
  "where_clause",
] as const;

const FUZZY_CONSUMED_ALIASES = [
  "distance",
  "max_distance",
  "maxDist",
  "max_dist",
  "editDistance",
  "edit_distance",
  "threshold",
  "tokenized",
  "splitWords",
  "split_words",
] as const;

const PHONETIC_CONSUMED_ALIASES = [
  "algo",
  "phoneticAlgorithm",
  "phonetic_algorithm",
  "method",
  "type",
  "mode",
  "include_row_data",
  "includeRow",
  "include_row",
  "returnRowData",
  "return_row_data",
  "fullRow",
  "full_row",
] as const;

function omitKeys(
  target: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> {
  const excluded = new Set(keys);
  return Object.fromEntries(
    Object.entries(target).filter(([key]) => !excluded.has(key)),
  );
}

const FORBIDDEN_CAMEL_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function defineSafeProp(
  target: Record<string, unknown>,
  key: string,
  val: unknown,
): void {
  Object.defineProperty(target, key, {
    value: val,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function normalizeCamelCaseKeys(
  val: Record<string, unknown>,
): Record<string, unknown> {
  const res: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val)) {
    const camel = k.replace(/_([a-z])/g, (_, l: string) => l.toUpperCase());
    if (FORBIDDEN_CAMEL_KEYS.has(k) || FORBIDDEN_CAMEL_KEYS.has(camel)) {
      continue;
    }
    const existing: unknown = Object.hasOwn(res, camel) ? res[camel] : undefined;
    if (k === camel) {
      if (v !== undefined || !Object.hasOwn(res, camel)) {
        defineSafeProp(res, camel, v);
      }
    } else if ((existing === undefined || existing === null) && v !== undefined) {
      defineSafeProp(res, camel, v);
    } else if (!Object.hasOwn(res, camel)) {
      defineSafeProp(res, camel, v);
    }
  }
  return res;
}

function assignOptionalSearchField(
  res: Record<string, unknown>,
  key: string,
  val: unknown,
): void {
  if (val !== undefined) {
    res[key] = val;
  } else {
    Reflect.deleteProperty(res, key);
  }
}

function hasOwnUnsafeProto(obj: object): boolean {
  return (
    Object.hasOwn(obj, "__proto__") ||
    Object.hasOwn(obj, "constructor") ||
    Object.hasOwn(obj, "prototype")
  );
}

function preprocessCommonSearchAliases(val: unknown): unknown {
  if (
    hasNonPlainObjectValue(val) ||
    (typeof val === "object" && val !== null && hasOwnUnsafeProto(val))
  ) {
    return INVALID_FUZZY_PHONETIC_INPUT;
  }
  if (!isRecord(val)) {
    return val;
  }

  const res = normalizeCamelCaseKeys(val);
  const rawSchema = pickAliasValue(
    res["schema"],
    res["database"],
    res["db"],
    res["alias"],
  );
  const rawTable = pickAliasValue(
    res["table"],
    res["tableName"],
    res["name"],
    res["tbl"],
  );
  const rawColumn = unwrapSingleColumnValue(
    pickAliasValue(
      res["column"],
      res["columnName"],
      res["col"],
      res["field"],
      res["columns"],
      res["columnNames"],
      res["cols"],
      res["fields"],
    ),
  );
  const derived = deriveTableFromQualifiedColumn(rawTable, rawColumn);
  const table =
    typeof rawSchema === "string" && rawSchema.trim() !== ""
      ? qualifyWithSchema(rawSchema, derived.table)
      : derived.table;
  const column = derived.column;
  const search = pickAliasValue(
    res["search"],
    res["query"],
    res["searchTerm"],
    res["term"],
    res["pattern"],
    res["text"],
    res["value"],
  );
  const limit = pickAliasValue(
    res["limit"],
    res["maxResults"],
    res["maxRows"],
    res["topK"],
  );
  const offset = pickAliasValue(res["offset"], res["skip"]);

  assignOptionalSearchField(res, "schema", rawSchema);
  assignOptionalSearchField(res, "table", table);
  assignOptionalSearchField(res, "column", column);
  assignOptionalSearchField(res, "search", search);
  assignOptionalSearchField(res, "limit", limit);
  assignOptionalSearchField(res, "offset", offset);

  if (res["whereClause"] === undefined || res["whereClause"] === null) {
    delete res["whereClause"];
  }
  if (res["conditions"] === undefined || res["conditions"] === null) {
    delete res["conditions"];
  }

  normalizeWherePolymorphism(res);

  if (res["conditions"] === undefined) {
    delete res["conditions"];
  }
  if (res["whereClause"] === undefined || res["whereClause"] === null) {
    delete res["whereClause"];
  }

  return omitKeys(res, COMMON_CONSUMED_ALIASES);
}

/**
 * Preprocess `sqlite_fuzzy_match` input before strict post-preprocess validation.
 */
export function preprocessFuzzyToolInput(val: unknown): unknown {
  const res = preprocessCommonSearchAliases(val);
  if (!isRecord(res)) {
    return res;
  }

  const maxDistance = pickAliasValue(
    res["maxDistance"],
    res["distance"],
    res["maxDist"],
    res["editDistance"],
    res["threshold"],
  );
  const tokenize = pickAliasValue(
    res["tokenize"],
    res["tokenized"],
    res["splitWords"],
  );

  if (maxDistance !== undefined) {
    res["maxDistance"] = maxDistance;
  } else {
    delete res["maxDistance"];
  }
  if (tokenize !== undefined) {
    res["tokenize"] = tokenize;
  } else {
    delete res["tokenize"];
  }

  return omitKeys(res, FUZZY_CONSUMED_ALIASES);
}

/**
 * Preprocess `sqlite_phonetic_match` input before strict post-preprocess validation.
 */
export function preprocessPhoneticToolInput(val: unknown): unknown {
  const res = preprocessCommonSearchAliases(val);
  if (!isRecord(res)) {
    return res;
  }

  const algorithm = pickAliasValue(
    res["algorithm"],
    res["algo"],
    res["phoneticAlgorithm"],
    res["method"],
    res["type"],
    res["mode"],
  );
  const includeRowData = pickAliasValue(
    res["includeRowData"],
    res["includeRow"],
    res["returnRowData"],
    res["fullRow"],
  );

  if (algorithm !== undefined) {
    res["algorithm"] = algorithm;
  } else {
    delete res["algorithm"];
  }
  if (includeRowData !== undefined) {
    res["includeRowData"] = includeRowData;
  } else {
    delete res["includeRowData"];
  }

  return omitKeys(res, PHONETIC_CONSUMED_ALIASES);
}
