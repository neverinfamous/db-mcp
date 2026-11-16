/**
 * Dual-Schema Preprocessing Helpers for Advanced & Hybrid Search
 *
 * Normalizes aliases, snake_case keys, explicit `schema` qualification, tuple/Map
 * inputs, and non-plain-object guards prior to strict post-preprocess Zod parsing.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { unwrapTextTupleOrMapParams } from "../../tools/text/helpers.js";
import {
  hasNonPlainObjectValue,
  promoteMissingStringAlias,
} from "./regex-preprocess.js";
import {
  deriveTableFromQualifiedColumn,
  isBigIntTypedArray,
  isBinaryBufferOrView,
  isNumericTypedArray,
  normalizeWherePolymorphism,
  pickAliasValue,
  qualifyWithSchema,
  unwrapSingleColumnValue,
} from "./search-helpers.js";

/** Sentinel value returned when input contains disallowed non-plain JS objects. */
export const INVALID_ADVANCED_HYBRID_INPUT = Symbol(
  "INVALID_ADVANCED_HYBRID_INPUT",
);

const ADVANCED_CONSUMED_ALIASES = [
  "database",
  "db",
  "alias",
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
  "query",
  "search",
  "term",
  "q",
  "text",
  "value",
  "technique",
  "methods",
  "method",
  "threshold",
  "minSimilarity",
  "similarityThreshold",
  "facets",
  "returnFacets",
  "maxResults",
  "maxRows",
  "topK",
  "skip",
  "condition",
  "filter",
  "where",
] as const;

const HYBRID_CONSUMED_ALIASES = [
  "database",
  "db",
  "alias",
  "tableName",
  "name",
  "tbl",
  "searchTerm",
  "search",
  "text",
  "term",
  "q",
  "vectorCol",
  "vecCol",
  "embeddingColumn",
  "vecColumn",
  "column",
  "columnName",
  "col",
  "field",
  "columns",
  "columnNames",
  "cols",
  "fields",
  "embedding",
  "vec",
  "vector",
  "fts",
  "ftsIndex",
  "k",
  "distanceMetric",
  "similarityMetric",
  "textWeight",
  "vecWeight",
  "embeddingWeight",
  "maxResults",
  "maxRows",
  "topK",
  "skip",
  "condition",
  "filter",
  "where",
] as const;

const HYBRID_VECTOR_KEYS = new Set<string>([
  "queryVector",
  "query_vector",
  "embedding",
  "vec",
  "vector",
]);

function normalizeCamelCaseKeys(
  val: Record<string, unknown>,
): Record<string, unknown> {
  const res: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val)) {
    res[k.replace(/_([a-z])/g, (_, l: string) => l.toUpperCase())] = v;
  }
  return res;
}

function omitKeys(
  obj: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> {
  const excluded = new Set(keys);
  return Object.fromEntries(
    Object.entries(obj).filter(([k, v]) => !excluded.has(k) && v !== undefined),
  );
}

function assignOrDelete(
  obj: Record<string, unknown>,
  key: string,
  val: unknown,
): void {
  if (val !== undefined) {
    obj[key] = val;
  } else {
    Reflect.deleteProperty(obj, key);
  }
}

function cleanWhereKeys(res: Record<string, unknown>): void {
  if (res["whereClause"] === undefined || res["whereClause"] === null) {
    delete res["whereClause"];
  }
  if (res["conditions"] === undefined || res["conditions"] === null) {
    delete res["conditions"];
  }
  normalizeWherePolymorphism(res);
  if (res["conditions"] === undefined || res["conditions"] === null) {
    delete res["conditions"];
  }
  if (res["whereClause"] === undefined || res["whereClause"] === null) {
    delete res["whereClause"];
  }
}

function qualifyTableWithExplicitSchema(
  rawSchema: unknown,
  rawTable: unknown,
): unknown {
  if (
    typeof rawSchema === "string" &&
    typeof rawTable === "string" &&
    rawTable.trim() !== ""
  ) {
    const rawSchemaTrimmed = rawSchema.trim();
    const rawSchemaUnquoted = unquoteIdentifier(rawSchemaTrimmed);
    if (rawSchemaTrimmed === "" || rawSchemaUnquoted.trim() === "") {
      return rawTable;
    }
    const rawTableTrimmed = rawTable.trim();
    const rawTableUnquoted = unquoteIdentifier(rawTableTrimmed);
    const parsed = parseTableReference(rawTableTrimmed);
    if (parsed.schema === undefined) {
      const isSimple =
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawSchemaUnquoted) &&
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTableUnquoted);
      return isSimple
        ? `${rawSchemaUnquoted}.${rawTableUnquoted}`
        : `"${rawSchemaUnquoted.replace(/"/g, '""')}"."${rawTableUnquoted.replace(/"/g, '""')}"`;
    }
    if (
      parsed.schema === "" ||
      parsed.schema.toLowerCase() !== rawSchemaUnquoted.toLowerCase()
    ) {
      return `"${rawSchemaUnquoted.replace(/"/g, '""')}"."${rawTableUnquoted.replace(/"/g, '""')}"`;
    }
    return rawTable;
  }
  return qualifyWithSchema(rawSchema, rawTable);
}

function isAllowedHybridVectorValue(val: unknown): boolean {
  if (
    isNumericTypedArray(val) ||
    isBigIntTypedArray(val) ||
    isBinaryBufferOrView(val)
  ) {
    return true;
  }
  return !hasNonPlainObjectValue(val);
}

function hasHybridNonPlainObjectValue(val: unknown): boolean {
  if (val === null || val === undefined || typeof val !== "object") {
    return false;
  }
  if (isRecord(val)) {
    for (const [k, v] of Object.entries(val)) {
      if (HYBRID_VECTOR_KEYS.has(k)) {
        if (!isAllowedHybridVectorValue(v)) {
          return true;
        }
      } else if (hasNonPlainObjectValue(v)) {
        return true;
      }
    }
    return false;
  }
  return hasNonPlainObjectValue(val);
}

/**
 * Preprocess `sqlite_advanced_search` input before strict post-preprocess validation.
 */
export function preprocessAdvancedToolInput(rawVal: unknown): unknown {
  const val = unwrapTextTupleOrMapParams(rawVal, "advancedSearch");
  if (hasNonPlainObjectValue(rawVal) || hasNonPlainObjectValue(val)) {
    return INVALID_ADVANCED_HYBRID_INPUT;
  }
  if (!isRecord(val)) {
    return val;
  }

  const res = normalizeCamelCaseKeys(val);
  promoteMissingStringAlias(res, "schema", ["database", "db", "alias"]);

  const rawSchema = unwrapSingleColumnValue(res["schema"]);
  const rawTable = unwrapSingleColumnValue(
    pickAliasValue(res["table"], res["tableName"], res["name"], res["tbl"]),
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
  const table = qualifyTableWithExplicitSchema(rawSchema, derived.table);
  const column = derived.column;

  const searchTerm = unwrapSingleColumnValue(
    pickAliasValue(
      res["searchTerm"],
      res["query"],
      res["search"],
      res["term"],
      res["q"],
      res["text"],
      res["value"],
    ),
  );
  const techniques = pickAliasValue(
    res["techniques"],
    res["technique"],
    res["methods"],
    res["method"],
  );
  const fuzzyThreshold = pickAliasValue(
    res["fuzzyThreshold"],
    res["threshold"],
    res["minSimilarity"],
    res["similarityThreshold"],
  );
  const includeFacets = pickAliasValue(
    res["includeFacets"],
    res["facets"],
    res["returnFacets"],
  );
  const limit = pickAliasValue(
    res["limit"],
    res["maxResults"],
    res["maxRows"],
    res["topK"],
  );
  const offset = pickAliasValue(res["offset"], res["skip"]);

  assignOrDelete(res, "schema", rawSchema);
  assignOrDelete(res, "table", table);
  assignOrDelete(res, "column", column);
  assignOrDelete(res, "searchTerm", searchTerm);
  assignOrDelete(res, "techniques", techniques);
  assignOrDelete(res, "fuzzyThreshold", fuzzyThreshold);
  assignOrDelete(res, "includeFacets", includeFacets);
  assignOrDelete(res, "limit", limit);
  assignOrDelete(res, "offset", offset);

  cleanWhereKeys(res);
  return omitKeys(res, ADVANCED_CONSUMED_ALIASES);
}

/**
 * Preprocess `sqlite_hybrid_search` input before strict post-preprocess validation.
 */
export function preprocessHybridToolInput(rawVal: unknown): unknown {
  const val = unwrapTextTupleOrMapParams(rawVal, "hybridSearch");
  if (hasHybridNonPlainObjectValue(val)) {
    return INVALID_ADVANCED_HYBRID_INPUT;
  }
  if (!isRecord(val)) {
    return val;
  }

  const res = normalizeCamelCaseKeys(val);
  promoteMissingStringAlias(res, "schema", ["database", "db", "alias"]);

  const rawSchema = unwrapSingleColumnValue(res["schema"]);
  const rawTable = unwrapSingleColumnValue(
    pickAliasValue(res["table"], res["tableName"], res["name"], res["tbl"]),
  );
  const query = unwrapSingleColumnValue(
    pickAliasValue(
      res["query"],
      res["searchTerm"],
      res["search"],
      res["text"],
      res["term"],
      res["q"],
    ),
  );
  let vectorColumn = unwrapSingleColumnValue(
    pickAliasValue(
      res["vectorColumn"],
      res["vectorCol"],
      res["vecCol"],
      res["embeddingColumn"],
      res["vecColumn"],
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
  let queryVector = pickAliasValue(
    res["queryVector"],
    res["embedding"],
    res["vec"],
  );
  if (res["vector"] !== undefined && res["vector"] !== null) {
    if (
      typeof res["vector"] === "string" &&
      !res["vector"].trim().startsWith("[") &&
      !res["vector"].includes(",") &&
      vectorColumn === undefined
    ) {
      vectorColumn = res["vector"];
    } else if (
      (Array.isArray(res["vector"]) ||
        res["vector"] instanceof Set ||
        Object.prototype.toString.call(res["vector"]) === "[object Set]" ||
        isNumericTypedArray(res["vector"]) ||
        isBigIntTypedArray(res["vector"]) ||
        isBinaryBufferOrView(res["vector"]) ||
        (typeof res["vector"] === "string" &&
          (res["vector"].trim().startsWith("[") ||
            res["vector"].includes(",")))) &&
      queryVector === undefined
    ) {
      queryVector = res["vector"];
    }
  }

  const derived = deriveTableFromQualifiedColumn(rawTable, vectorColumn);
  const table = qualifyTableWithExplicitSchema(rawSchema, derived.table);
  vectorColumn = derived.column;

  const rawFtsTable = unwrapSingleColumnValue(
    pickAliasValue(res["ftsTable"], res["fts"], res["ftsIndex"]),
  );
  // Only qualify ftsTable from explicit `schema`; dotted `table` names like "dot.test"
  // are disambiguated against real database schemas in resolveHybridFtsTable.
  const effectiveFtsSchema =
    typeof rawSchema === "string" && rawSchema.trim() !== ""
      ? rawSchema
      : undefined;
  const ftsTable = qualifyWithSchema(effectiveFtsSchema, rawFtsTable);

  const rrfK = pickAliasValue(res["rrfK"], res["k"]);
  const ftsWeight = pickAliasValue(res["ftsWeight"], res["textWeight"]);
  const vectorWeight = pickAliasValue(
    res["vectorWeight"],
    res["vecWeight"],
    res["embeddingWeight"],
  );
  const metric = unwrapSingleColumnValue(
    pickAliasValue(
      res["metric"],
      res["distanceMetric"],
      res["similarityMetric"],
    ),
  );
  const limit = pickAliasValue(
    res["limit"],
    res["maxResults"],
    res["maxRows"],
    res["topK"],
  );
  const offset = pickAliasValue(res["offset"], res["skip"]);

  assignOrDelete(res, "schema", rawSchema);
  assignOrDelete(res, "table", table);
  assignOrDelete(res, "query", query);
  assignOrDelete(res, "vectorColumn", vectorColumn);
  assignOrDelete(res, "queryVector", queryVector);
  assignOrDelete(res, "ftsTable", ftsTable);
  assignOrDelete(res, "rrfK", rrfK);
  assignOrDelete(res, "ftsWeight", ftsWeight);
  assignOrDelete(res, "vectorWeight", vectorWeight);
  assignOrDelete(res, "metric", metric);
  assignOrDelete(res, "limit", limit);
  assignOrDelete(res, "offset", offset);

  cleanWhereKeys(res);
  return omitKeys(res, HYBRID_CONSUMED_ALIASES);
}
