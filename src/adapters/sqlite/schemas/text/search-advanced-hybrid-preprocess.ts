/**
 * Code Mode Preprocessing Helpers for Advanced & Hybrid Search
 *
 * Cycle-free Code Mode preprocessors (no imports from `tools/` or `codemode/`).
 * Normalizes aliases, snake_case keys, explicit `schema` qualification, tuple/Map
 * inputs, and non-plain-object guards prior to strict post-preprocess Zod parsing.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import {
  hasCodeModeDirtySearchValue,
  hasOwnProtoOrSymbols,
  unwrapAdvancedHybridContainer,
} from "./search-advanced-hybrid-codemode-helpers.js";
import { INVALID_ADVANCED_HYBRID_INPUT } from "./search-advanced-hybrid-direct-preprocess.js";
import { promoteMissingStringAlias } from "./regex-preprocess.js";
import {
  deriveTableFromQualifiedColumn,
  isBigIntTypedArray,
  isBinaryBufferOrView,
  isNumericTypedArray,
  pickAliasValue,
  qualifyWithSchema,
  unwrapSingleColumnValue,
} from "./search-helpers.js";
import {
  ADVANCED_CONSUMED_ALIASES,
  HYBRID_CONSUMED_ALIASES,
  assignOrDelete,
  cleanWhereKeys,
  normalizeCamelCaseKeys,
  omitKeys,
  qualifyTableWithExplicitSchema,
} from "./search-advanced-hybrid-aliases.js";

export { INVALID_ADVANCED_HYBRID_INPUT };

function resolveAdvancedSearchFields(
  res: Record<string, unknown>,
  rawSchema: unknown,
  table: unknown,
  column: unknown,
): void {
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
}

/**
 * Preprocess `sqlite_advanced_search` Code Mode input before strict post-preprocess validation.
 */
export function preprocessAdvancedToolInput(rawVal: unknown): unknown {
  if (
    typeof rawVal === "symbol" ||
    typeof rawVal === "function" ||
    (typeof rawVal === "object" && rawVal !== null && hasOwnProtoOrSymbols(rawVal)) ||
    hasCodeModeDirtySearchValue(rawVal, false)
  ) {
    return INVALID_ADVANCED_HYBRID_INPUT;
  }
  const val = unwrapAdvancedHybridContainer(rawVal, "advanced");
  if (hasCodeModeDirtySearchValue(val, false)) {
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

  resolveAdvancedSearchFields(res, rawSchema, table, derived.column);
  cleanWhereKeys(res);
  return omitKeys(res, ADVANCED_CONSUMED_ALIASES);
}

function resolveHybridVectorInputs(res: Record<string, unknown>): {
  vectorColumn: unknown;
  queryVector: unknown;
} {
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
  return { vectorColumn, queryVector };
}

function assignHybridScalarOptions(
  res: Record<string, unknown>,
  rawSchema: unknown,
  table: unknown,
  query: unknown,
  vectorColumn: unknown,
  queryVector: unknown,
): void {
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
}

/**
 * Preprocess `sqlite_hybrid_search` Code Mode input before strict post-preprocess validation.
 */
export function preprocessHybridToolInput(rawVal: unknown): unknown {
  if (
    typeof rawVal === "symbol" ||
    typeof rawVal === "function" ||
    (typeof rawVal === "object" && rawVal !== null && hasOwnProtoOrSymbols(rawVal))
  ) {
    return INVALID_ADVANCED_HYBRID_INPUT;
  }
  const val = unwrapAdvancedHybridContainer(rawVal, "hybrid");
  if (hasCodeModeDirtySearchValue(val, true)) {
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
  const vecInputs = resolveHybridVectorInputs(res);
  const derived = deriveTableFromQualifiedColumn(rawTable, vecInputs.vectorColumn);
  const table = qualifyTableWithExplicitSchema(rawSchema, derived.table);

  assignHybridScalarOptions(
    res,
    rawSchema,
    table,
    query,
    derived.column,
    vecInputs.queryVector,
  );
  cleanWhereKeys(res);
  return omitKeys(res, HYBRID_CONSUMED_ALIASES);
}
