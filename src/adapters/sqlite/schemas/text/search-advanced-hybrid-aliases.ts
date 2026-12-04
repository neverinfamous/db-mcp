/**
 * Code Mode Alias Tables & Key-Normalization Helpers for Advanced & Hybrid Search
 */

import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import {
  normalizeWherePolymorphism,
  qualifyWithSchema,
} from "./search-helpers.js";

export const ADVANCED_CONSUMED_ALIASES = [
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

export const HYBRID_CONSUMED_ALIASES = [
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

const FORBIDDEN_CAMEL_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function defineSafeCamelProp(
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

export function normalizeCamelCaseKeys(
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
        defineSafeCamelProp(res, camel, v);
      }
    } else if ((existing === undefined || existing === null) && v !== undefined) {
      defineSafeCamelProp(res, camel, v);
    } else if (!Object.hasOwn(res, camel)) {
      defineSafeCamelProp(res, camel, v);
    }
  }
  return res;
}

export function omitKeys(
  obj: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> {
  const excluded = new Set(keys);
  return Object.fromEntries(
    Object.entries(obj).filter(([k, v]) => !excluded.has(k) && v !== undefined),
  );
}

export function assignOrDelete(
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

export function cleanWhereKeys(res: Record<string, unknown>): void {
  if (res["whereClause"] === undefined || res["whereClause"] === null) {
    Reflect.deleteProperty(res, "whereClause");
  }
  if (res["conditions"] === undefined || res["conditions"] === null) {
    Reflect.deleteProperty(res, "conditions");
  }
  normalizeWherePolymorphism(res);
  if (res["conditions"] === undefined || res["conditions"] === null) {
    Reflect.deleteProperty(res, "conditions");
  }
  if (res["whereClause"] === undefined || res["whereClause"] === null) {
    Reflect.deleteProperty(res, "whereClause");
  }
}

export function qualifyTableWithExplicitSchema(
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
