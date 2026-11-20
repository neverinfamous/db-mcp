import {
  hasExtraContainerProperties,
  isArrayBuffer,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";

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

export function stripBlankTableAliases(rec: Record<string, unknown>): void {
  stripBlankAliasesFor(rec, "table", ["tableName", "name", "tbl"]);
}

export function stripBlankSchemaAliases(rec: Record<string, unknown>): void {
  stripBlankAliasesFor(rec, "schema", ["database", "db", "alias"]);
}

function stripBlankSearchAliases(rec: Record<string, unknown>): void {
  stripBlankAliasesFor(rec, "search", [
    "pattern",
    "filter",
    "like",
    "query",
    "name",
    "table",
    "tableName",
    "tbl",
  ]);
}

export function hasForbiddenSchemaOwnKeys(val: object): boolean {
  return (
    Object.getOwnPropertySymbols(val).length > 0 ||
    Object.getOwnPropertyNames(val).some((key) =>
      FORBIDDEN_SCHEMA_OWN_KEYS.has(key),
    )
  );
}

const isSetLikeLocal = (v: unknown): v is object & Iterable<unknown> => {
  if (v instanceof Set) {
    return true;
  }
  if (typeof v !== "object" || v === null) {
    return false;
  }
  try {
    Set.prototype.values.call(v);
    return true;
  } catch {
    return false;
  }
};

const isMapLikeLocal = (v: unknown): v is Map<unknown, unknown> => {
  if (v instanceof Map) {
    return true;
  }
  if (typeof v !== "object" || v === null) {
    return false;
  }
  try {
    Map.prototype.entries.call(v);
    return true;
  } catch {
    return false;
  }
};

function isInvalidMapKey(key: unknown): boolean {
  return (
    typeof key !== "string" || FORBIDDEN_SCHEMA_OWN_KEYS.has(key)
  );
}

function isCreateDefaultKey(key: unknown, allowContainers: boolean): boolean {
  return (
    key === "defaultValue" ||
    (allowContainers && (key === "default" || key === "default_value"))
  );
}

type DirtyMode = "schema" | "createTable" | "default";

function hasDirtyNodeInternal(
  val: unknown,
  allowContainers: boolean,
  mode: DirtyMode,
  seen: WeakSet<object>,
  defaultDepth: number,
): boolean {
  if (val === null || val === undefined) {
    return false;
  }
  if (typeof val !== "object") {
    if (typeof val === "symbol" || typeof val === "function") {
      return true;
    }
    if (typeof val === "number") {
      return !Number.isFinite(val);
    }
    if (typeof val === "bigint") {
      return mode === "default"
        ? !allowContainers && defaultDepth > 0
        : !allowContainers;
    }
    return false;
  }
  if (seen.has(val) || hasForbiddenSchemaOwnKeys(val)) {
    return true;
  }
  if (mode === "default") {
    if (
      val instanceof Date ||
      Object.prototype.toString.call(val) === "[object Date]"
    ) {
      return hasExtraContainerProperties(val, false);
    }
    if (ArrayBuffer.isView(val) || isArrayBuffer(val)) {
      return hasExtraContainerProperties(val, true);
    }
  }
  const nextDepth = mode === "default" ? defaultDepth + 1 : 0;
  if (Array.isArray(val)) {
    if (hasExtraContainerProperties(val, true)) {
      return true;
    }
    seen.add(val);
    try {
      for (let i = 0; i < val.length; i++) {
        if (
          !Object.hasOwn(val, String(i)) ||
          hasDirtyNodeInternal(val[i], allowContainers, mode, seen, nextDepth)
        ) {
          return true;
        }
      }
      return false;
    } finally {
      seen.delete(val);
    }
  }
  if (isSetLikeLocal(val)) {
    if (!allowContainers || hasExtraContainerProperties(val, false)) {
      return true;
    }
    seen.add(val);
    try {
      for (const item of val) {
        if (hasDirtyNodeInternal(item, allowContainers, mode, seen, nextDepth)) {
          return true;
        }
      }
      return false;
    } finally {
      seen.delete(val);
    }
  }
  if (isMapLikeLocal(val)) {
    if (!allowContainers || hasExtraContainerProperties(val, false)) {
      return true;
    }
    seen.add(val);
    try {
      for (const entry of val) {
        if (!Array.isArray(entry) || entry.length !== 2) {
          return true;
        }
        const key: unknown = entry[0];
        if (isInvalidMapKey(key)) {
          return true;
        }
        const childMode: DirtyMode =
          mode === "createTable" && isCreateDefaultKey(key, allowContainers)
            ? "default"
            : mode;
        const childDepth =
          childMode === "default" && mode !== "default" ? 0 : nextDepth;
        if (
          hasDirtyNodeInternal(
            entry[1],
            allowContainers,
            childMode,
            seen,
            childDepth,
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
      for (const [k, v] of Object.entries(val)) {
        if (FORBIDDEN_SCHEMA_OWN_KEYS.has(k)) {
          return true;
        }
        const childMode: DirtyMode =
          mode === "createTable" && isCreateDefaultKey(k, allowContainers)
            ? "default"
            : mode;
        const childDepth =
          childMode === "default" && mode !== "default" ? 0 : nextDepth;
        if (
          hasDirtyNodeInternal(v, allowContainers, childMode, seen, childDepth)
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

export function hasDirtyDefaultValue(
  val: unknown,
  allowContainers: boolean,
  seen = new WeakSet(),
  depth = 0,
): boolean {
  return hasDirtyNodeInternal(val, allowContainers, "default", seen, depth);
}

export function hasDeepDirtySchemaValue(
  val: unknown,
  allowContainers: boolean,
  seen = new WeakSet(),
): boolean {
  return hasDirtyNodeInternal(val, allowContainers, "schema", seen, 0);
}

export function hasDirtyCreateTableNode(
  val: unknown,
  allowContainers: boolean,
  isDefaultValue = false,
  seen = new WeakSet(),
): boolean {
  return hasDirtyNodeInternal(
    val,
    allowContainers,
    isDefaultValue ? "default" : "createTable",
    seen,
    0,
  );
}

export function resolveDirectAliasesMoved(
  source: Record<string, unknown>,
  aliasMap: Record<string, string>,
): Record<string, unknown> {
  const rec: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(source)) {
    if (!FORBIDDEN_SCHEMA_OWN_KEYS.has(k)) {
      defineSafeProp(rec, k, v);
    }
  }
  for (const [alias, canonical] of Object.entries(aliasMap)) {
    if (!(alias in rec) || rec[alias] === undefined) {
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
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val)) {
    defineSafeProp(clean, k, v);
  }
  stripNullFields(clean, CREATE_TABLE_DIRECT_NULLABLE_FIELDS);
  stripBlankTableAliases(clean);
  stripBlankSchemaAliases(clean);
  const rec = resolveDirectAliasesMoved(clean, CREATE_TABLE_DIRECT_ALIAS_MAP);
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
