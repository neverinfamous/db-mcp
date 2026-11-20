import { resolveAliasesMoved } from "../../types.js";
import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  hasDeepDirtySchemaValue,
  hasForbiddenSchemaOwnKeys,
  resolveDirectAliasesMoved,
  stripNullFields,
} from "./tables-direct-preprocess.js";
import { copySafeOwnProps } from "./tables-manage-direct-preprocess.js";

export const INVALID_CREATE_INDEX_INPUT = Symbol.for(
  "db-mcp.invalid-create-index-input",
);
export const INVALID_GET_INDEXES_INPUT = Symbol.for(
  "db-mcp.invalid-get-indexes-input",
);
export const INVALID_DROP_INDEX_INPUT = Symbol.for(
  "db-mcp.invalid-drop-index-input",
);

export const stripBlankAliases = (
  rec: Record<string, unknown>,
  canonicalKey: string,
  aliasKeys: readonly string[],
): void => {
  const canonVal = rec[canonicalKey];
  if (typeof canonVal === "string" && canonVal.trim() !== "") {
    for (const k of aliasKeys) {
      if (typeof rec[k] === "string" && rec[k].trim() === "") {
        Reflect.deleteProperty(rec, k);
      }
    }
  }
};

const CREATE_INDEX_DIRECT_ALIAS_MAP: Record<string, string> = {
  tableName: "table",
  tbl: "table",
  name: "indexName",
  index: "indexName",
  cols: "columns",
  col: "columns",
  column: "columns",
  where: "condition",
  whereClause: "condition",
  filter: "condition",
  conditions: "condition",
  database: "schema",
  db: "schema",
  alias: "schema",
};

const CREATE_INDEX_DIRECT_NULLABLE_FIELDS = [
  "indexName",
  "name",
  "index",
  "table",
  "tableName",
  "tbl",
  "schema",
  "database",
  "db",
  "alias",
  "columns",
  "cols",
  "column",
  "col",
  "unique",
  "ifNotExists",
  "condition",
  "where",
  "whereClause",
  "filter",
  "conditions",
] as const;

const stripBlankCreateIndexAliases = (rec: Record<string, unknown>): void => {
  stripBlankAliases(rec, "table", ["tableName", "tbl"]);
  stripBlankAliases(rec, "indexName", ["name", "index"]);
  stripBlankAliases(rec, "schema", ["database", "db", "alias"]);
  stripBlankAliases(rec, "condition", [
    "where",
    "whereClause",
    "filter",
    "conditions",
  ]);
};

/**
 * Direct MCP preprocessor for `sqlite_create_index`:
 * Accepts clean plain objects only, rejects containers, non-plain prototypes,
 * Symbols, own `__proto__`/`constructor`/`prototype` keys, cycles, sparse arrays,
 * non-finite/BigInt numbers, and undocumented snake_case aliases, and resolves
 * documented registration aliases literally without blank overrides or coercions.
 */
export function preprocessCreateIndexDirectParams(val: unknown): unknown {
  if (
    !isPlainZeroArgObject(val) ||
    !isRecord(val) ||
    hasForbiddenSchemaOwnKeys(val) ||
    hasDeepDirtySchemaValue(val, false)
  ) {
    return INVALID_CREATE_INDEX_INPUT;
  }
  const clean = copySafeOwnProps(val);
  stripNullFields(clean, CREATE_INDEX_DIRECT_NULLABLE_FIELDS);
  stripBlankCreateIndexAliases(clean);
  const rawCols = clean["columns"];
  if (Array.isArray(rawCols) && rawCols.length > 0) {
    for (const k of ["cols", "column", "col"]) {
      const aliasVal = clean[k];
      if (Array.isArray(aliasVal) && aliasVal.length === 0) {
        Reflect.deleteProperty(clean, k);
      }
    }
  }
  return resolveDirectAliasesMoved(clean, CREATE_INDEX_DIRECT_ALIAS_MAP);
}

const GET_INDEXES_DIRECT_ALIAS_MAP: Record<string, string> = {
  tableName: "table",
  name: "table",
  tbl: "table",
  excludeSystem: "excludeSystemIndexes",
  database: "schema",
  db: "schema",
  alias: "schema",
};

const GET_INDEXES_DIRECT_NULLABLE_FIELDS = [
  "table",
  "tableName",
  "name",
  "tbl",
  "schema",
  "database",
  "db",
  "alias",
  "excludeSystemIndexes",
  "excludeSystem",
  "includeSystemIndexes",
  "includeSystem",
] as const;

const stripBlankGetIndexesAliases = (rec: Record<string, unknown>): void => {
  stripBlankAliases(rec, "table", ["tableName", "name", "tbl"]);
  stripBlankAliases(rec, "schema", ["database", "db", "alias"]);
};

/**
 * Direct MCP preprocessor for `sqlite_get_indexes`:
 * Accepts `undefined` (as `{}`) or clean plain objects only, rejects `null`,
 * containers, non-plain prototypes, Symbols, own `__proto__`/`constructor`/`prototype`
 * keys, cycles, sparse arrays, non-finite/BigInt numbers, and undocumented snake_case
 * aliases, and resolves documented registration aliases literally without blank overrides.
 */
export function preprocessGetIndexesDirectParams(val: unknown): unknown {
  if (val === undefined) {
    return {};
  }
  if (
    !isPlainZeroArgObject(val) ||
    !isRecord(val) ||
    hasForbiddenSchemaOwnKeys(val) ||
    hasDeepDirtySchemaValue(val, false)
  ) {
    return INVALID_GET_INDEXES_INPUT;
  }
  const clean = copySafeOwnProps(val);
  stripNullFields(clean, GET_INDEXES_DIRECT_NULLABLE_FIELDS);
  stripBlankGetIndexesAliases(clean);
  const rec = resolveDirectAliasesMoved(clean, GET_INDEXES_DIRECT_ALIAS_MAP);

  const incIndexes = rec["includeSystemIndexes"];
  const incAlias = rec["includeSystem"];
  const inc = incIndexes !== undefined ? incIndexes : incAlias;
  if (rec["excludeSystemIndexes"] === undefined && inc !== undefined) {
    rec["excludeSystemIndexes"] = typeof inc === "boolean" ? !inc : inc;
  }
  if (typeof incIndexes === "boolean") {
    Reflect.deleteProperty(rec, "includeSystemIndexes");
  }
  if (typeof incAlias === "boolean") {
    Reflect.deleteProperty(rec, "includeSystem");
  }
  return rec;
}

const DROP_INDEX_DIRECT_ALIAS_MAP: Record<string, string> = {
  name: "indexName",
  index: "indexName",
  ignoreMissing: "ifExists",
  database: "schema",
  db: "schema",
  alias: "schema",
};

const DROP_INDEX_DIRECT_NULLABLE_FIELDS = [
  "indexName",
  "name",
  "index",
  "ifExists",
  "ignoreMissing",
  "schema",
  "database",
  "db",
  "alias",
] as const;

const stripBlankDropIndexAliases = (rec: Record<string, unknown>): void => {
  stripBlankAliases(rec, "indexName", ["name", "index"]);
  stripBlankAliases(rec, "schema", ["database", "db", "alias"]);
};

/**
 * Direct MCP preprocessor for `sqlite_drop_index`:
 * Accepts clean plain objects only, rejects containers, non-plain prototypes,
 * Symbols, own `__proto__`, and undocumented snake_case aliases, and resolves
 * documented registration aliases literally without boolean coercion.
 */
export function preprocessDropIndexDirectParams(val: unknown): unknown {
  if (
    !isPlainZeroArgObject(val) ||
    !isRecord(val) ||
    hasDeepDirtySchemaValue(val, false)
  ) {
    return INVALID_DROP_INDEX_INPUT;
  }
  const clean = copySafeOwnProps(val);
  stripNullFields(clean, DROP_INDEX_DIRECT_NULLABLE_FIELDS);
  stripBlankDropIndexAliases(clean);
  const resolved = resolveAliasesMoved(clean, DROP_INDEX_DIRECT_ALIAS_MAP);
  if (!isRecord(resolved)) {
    return INVALID_DROP_INDEX_INPUT;
  }
  const rec = copySafeOwnProps(resolved);
  stripBlankDropIndexAliases(rec);
  return rec;
}
