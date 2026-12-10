import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  hasDeepDirtySchemaValue,
  hasDirtyCreateTableNode,
  hasDirtyDefaultValue,
  hasForbiddenSchemaOwnKeys,
} from "./tables-dirty-guards.js";

export {
  hasDeepDirtySchemaValue,
  hasDirtyCreateTableNode,
  hasDirtyDefaultValue,
  hasForbiddenSchemaOwnKeys,
};

export const INVALID_CREATE_TABLE_INPUT = Symbol.for(
  "db-mcp.invalid-create-table-input",
);
export const INVALID_LIST_TABLES_INPUT = Symbol.for(
  "db-mcp.invalid-list-tables-input",
);

const FORBIDDEN_SCHEMA_OWN_KEYS = new Set<string>([
  "__proto__",
  "constructor",
  "prototype",
]);

export function defineSafeProp(
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

export function stripNullFields(
  rec: Record<string, unknown>,
  keys: readonly string[],
): void {
  for (const k of keys) {
    if (rec[k] === null) {
      Reflect.deleteProperty(rec, k);
    }
  }
}

function stripBlankAliasesFor(
  rec: Record<string, unknown>,
  canonicalKey: string,
  aliasKeys: readonly string[],
): void {
  const canonicalVal = rec[canonicalKey];
  if (typeof canonicalVal === "string" && canonicalVal.trim() !== "") {
    for (const k of aliasKeys) {
      const aliasVal = rec[k];
      if (typeof aliasVal === "string" && aliasVal.trim() === "") {
        Reflect.deleteProperty(rec, k);
      }
    }
  }
}

const TABLE_ALIAS_KEYS = ["tableName", "name", "tbl"] as const;
const SCHEMA_ALIAS_KEYS = ["database", "db", "alias"] as const;
const SEARCH_ALIAS_KEYS = [
  "pattern",
  "filter",
  "like",
  "query",
  "name",
  "table",
  "tableName",
  "tbl",
] as const;

export function stripBlankTableAliases(rec: Record<string, unknown>): void {
  stripBlankAliasesFor(rec, "table", TABLE_ALIAS_KEYS);
}

export function stripBlankSchemaAliases(rec: Record<string, unknown>): void {
  stripBlankAliasesFor(rec, "schema", SCHEMA_ALIAS_KEYS);
}

function stripBlankSearchAliases(rec: Record<string, unknown>): void {
  stripBlankAliasesFor(rec, "search", SEARCH_ALIAS_KEYS);
}

export function resolveDirectAliasesMoved(
  source: Record<string, unknown>,
  aliasMap: Record<string, string>,
): Record<string, unknown> {
  const rec: Record<string, unknown> = {};
  for (const k in source) {
    if (Object.hasOwn(source, k) && !FORBIDDEN_SCHEMA_OWN_KEYS.has(k)) {
      defineSafeProp(rec, k, source[k]);
    }
  }
  for (const alias in aliasMap) {
    if (!Object.hasOwn(aliasMap, alias)) continue;
    const canonical = aliasMap[alias];
    if (canonical === undefined || !(alias in rec) || rec[alias] === undefined) {
      continue;
    }
    if (rec[canonical] === undefined) {
      defineSafeProp(rec, canonical, rec[alias]);
      Reflect.deleteProperty(rec, alias);
    } else if (Object.is(rec[alias], rec[canonical])) {
      Reflect.deleteProperty(rec, alias);
    }
  }
  return rec;
}

const CREATE_TABLE_DIRECT_ALIAS_MAP: Record<string, string> = {
  tableName: "table",
  name: "table",
  tbl: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
  temp: "temporary",
};

const CREATE_TABLE_DIRECT_NULLABLE_FIELDS = [
  "table",
  "tableName",
  "name",
  "tbl",
  "schema",
  "database",
  "db",
  "alias",
  "temporary",
  "temp",
  "foreignKeys",
  "checkConstraints",
  "primaryKey",
  "ifNotExists",
  "strict",
  "withoutRowid",
] as const;

/**
 * Direct MCP preprocessor for `sqlite_create_table`:
 * Accepts clean plain objects only, rejects dirty/non-plain/container/cyclic inputs
 * and blank canonical overrides, resolves documented registration aliases literally,
 * and preserves strict column/FK shapes.
 */
export function preprocessCreateTableDirectParams(val: unknown): unknown {
  if (
    !isPlainZeroArgObject(val) ||
    !isRecord(val) ||
    hasForbiddenSchemaOwnKeys(val) ||
    hasDirtyCreateTableNode(val, false)
  ) {
    return INVALID_CREATE_TABLE_INPUT;
  }
  const rec: Record<string, unknown> = {};
  for (const k in val) {
    if (Object.hasOwn(val, k)) {
      defineSafeProp(rec, k, val[k]);
    }
  }
  stripNullFields(rec, CREATE_TABLE_DIRECT_NULLABLE_FIELDS);
  stripBlankTableAliases(rec);
  stripBlankSchemaAliases(rec);
  for (const alias in CREATE_TABLE_DIRECT_ALIAS_MAP) {
    if (!Object.hasOwn(CREATE_TABLE_DIRECT_ALIAS_MAP, alias)) continue;
    const canonical = CREATE_TABLE_DIRECT_ALIAS_MAP[alias];
    if (canonical === undefined || !(alias in rec) || rec[alias] === undefined) {
      continue;
    }
    if (rec[canonical] === undefined) {
      defineSafeProp(rec, canonical, rec[alias]);
      Reflect.deleteProperty(rec, alias);
    } else if (Object.is(rec[alias], rec[canonical])) {
      Reflect.deleteProperty(rec, alias);
    }
  }
  stripBlankTableAliases(rec);
  stripBlankSchemaAliases(rec);
  return rec;
}

const LIST_TABLES_DIRECT_ALIAS_MAP: Record<string, string> = {
  pattern: "search",
  filter: "search",
  like: "search",
  query: "search",
  name: "search",
  table: "search",
  tableName: "search",
  tbl: "search",
  excludeSystem: "excludeSystemTables",
  database: "schema",
  db: "schema",
  alias: "schema",
};

const LIST_TABLES_DIRECT_NULLABLE_FIELDS = [
  "excludeSystemTables",
  "excludeSystem",
  "includeSystemTables",
  "includeSystem",
  "limit",
  "offset",
  "search",
  "pattern",
  "filter",
  "like",
  "query",
  "name",
  "table",
  "tableName",
  "tbl",
  "schema",
  "database",
  "db",
  "alias",
] as const;

/**
 * Direct MCP preprocessor for `sqlite_list_tables`:
 * Accepts `undefined` (as `{}`) or clean plain objects only, rejects `null`,
 * containers, non-plain prototypes, Symbols, cycles, own `__proto__`/`constructor`/`prototype`,
 * and blank canonical overrides, and resolves documented registration aliases literally.
 */
export function preprocessListTablesDirectParams(val: unknown): unknown {
  if (val === undefined) {
    return {};
  }
  if (
    !isPlainZeroArgObject(val) ||
    !isRecord(val) ||
    hasForbiddenSchemaOwnKeys(val) ||
    hasDeepDirtySchemaValue(val, false)
  ) {
    return INVALID_LIST_TABLES_INPUT;
  }
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val)) {
    defineSafeProp(clean, k, v);
  }
  stripNullFields(clean, LIST_TABLES_DIRECT_NULLABLE_FIELDS);
  stripBlankSearchAliases(clean);
  stripBlankSchemaAliases(clean);
  const rec = resolveDirectAliasesMoved(clean, LIST_TABLES_DIRECT_ALIAS_MAP);
  stripBlankSearchAliases(rec);
  stripBlankSchemaAliases(rec);

  const incTables = rec["includeSystemTables"];
  const incAlias = rec["includeSystem"];
  const inc = incTables !== undefined ? incTables : incAlias;
  if (rec["excludeSystemTables"] === undefined && inc !== undefined) {
    if (typeof inc === "boolean") {
      defineSafeProp(rec, "excludeSystemTables", !inc);
    } else {
      defineSafeProp(rec, "excludeSystemTables", inc);
    }
  }
  if (typeof incTables === "boolean") {
    Reflect.deleteProperty(rec, "includeSystemTables");
  }
  if (typeof incAlias === "boolean") {
    Reflect.deleteProperty(rec, "includeSystem");
  }

  for (const numKey of ["limit", "offset"] as const) {
    const numVal = rec[numKey];
    if (typeof numVal === "number" && Object.is(numVal, -0)) {
      defineSafeProp(rec, numKey, 0);
    }
  }

  return rec;
}
