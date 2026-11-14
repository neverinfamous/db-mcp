/**
 * Fuzzy & Phonetic Match Input Preprocessing
 *
 * Dual-schema preprocessors normalizing alias keys, snake_case variants,
 * qualified column references, and polymorphic WHERE inputs before strict
 * post-preprocess validation.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { hasNonPlainObjectValue } from "./regex-preprocess.js";
import {
  deriveTableFromQualifiedColumn,
  normalizeWherePolymorphism,
  pickAliasValue,
  qualifyWithSchema,
  unwrapSingleColumnValue,
} from "./search-helpers.js";

/** Sentinel value emitted when input contains non-plain JS objects (Date, RegExp, TypedArray, ArrayBuffer). */
export const INVALID_FUZZY_PHONETIC_INPUT = Symbol(
  "INVALID_FUZZY_PHONETIC_INPUT",
);

const COMMON_CONSUMED_ALIASES = [
  "tableName",
  "name",
  "tbl",
  "columnName",
  "col",
  "field",
  "columns",
  "columnNames",
  "cols",
  "fields",
  "database",
  "db",
  "alias",
  "query",
  "searchTerm",
  "term",
  "pattern",
  "text",
  "value",
  "maxResults",
  "maxRows",
  "topK",
  "skip",
  "condition",
  "filter",
  "where",
] as const;

const FUZZY_CONSUMED_ALIASES = [
  "distance",
  "maxDist",
  "editDistance",
  "threshold",
  "tokenized",
  "splitWords",
] as const;

const PHONETIC_CONSUMED_ALIASES = [
  "algo",
  "phoneticAlgorithm",
  "method",
  "type",
  "mode",
  "includeRow",
  "returnRowData",
  "fullRow",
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

function normalizeCamelCaseKeys(
  val: Record<string, unknown>,
): Record<string, unknown> {
  const res: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val)) {
    const camel = k.replace(/_([a-z])/g, (_, l: string) => l.toUpperCase());
    if (k === camel || !(camel in res)) {
      res[camel] = v;
    }
  }
  return res;
}

function preprocessCommonSearchAliases(val: unknown): unknown {
  if (hasNonPlainObjectValue(val)) {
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

  if (rawSchema !== undefined) {
    res["schema"] = rawSchema;
  } else {
    delete res["schema"];
  }
  if (table !== undefined) {
    res["table"] = table;
  } else {
    delete res["table"];
  }
  if (column !== undefined) {
    res["column"] = column;
  } else {
    delete res["column"];
  }
  if (search !== undefined) {
    res["search"] = search;
  } else {
    delete res["search"];
  }
  if (limit !== undefined) {
    res["limit"] = limit;
  } else {
    delete res["limit"];
  }
  if (offset !== undefined) {
    res["offset"] = offset;
  } else {
    delete res["offset"];
  }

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
