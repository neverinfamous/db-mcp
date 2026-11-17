import { resolveAliasesMoved } from "../../types.js";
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

export function stripBlankTableAliases(rec: Record<string, unknown>): void {
  if (typeof rec["table"] === "string" && rec["table"].trim() !== "") {
    for (const k of ["tableName", "name", "tbl"]) {
      if (typeof rec[k] === "string" && rec[k].trim() === "") {
        Reflect.deleteProperty(rec, k);
      }
    }
  }
}

const isSetLikeLocal = (v: unknown): v is Iterable<unknown> =>
  v instanceof Set || Object.prototype.toString.call(v) === "[object Set]";

const isMapLikeLocal = (v: unknown): v is Map<unknown, unknown> =>
  v instanceof Map || Object.prototype.toString.call(v) === "[object Map]";

const hasOwnProto = (val: object): boolean =>
  Object.hasOwn(val, "__proto__") ||
  Object.getOwnPropertyNames(val).includes("__proto__");

function isInvalidMapKey(key: unknown): boolean {
  return (
    typeof key === "symbol" ||
    typeof key === "function" ||
    (typeof key === "object" && key !== null) ||
    key === "__proto__"
  );
}

export function hasDirtyDefaultValue(
  val: unknown,
  allowContainers: boolean,
  seen = new Set<unknown>(),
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
  if (seen.has(val)) {
    return false;
  }
  seen.add(val);
  if (Object.getOwnPropertySymbols(val).length > 0 || hasOwnProto(val)) {
    return true;
  }
  if (
    val instanceof Date ||
    Object.prototype.toString.call(val) === "[object Date]"
  ) {
    return hasExtraContainerProperties(val, false);
  }
  if (ArrayBuffer.isView(val) || isArrayBuffer(val)) {
    return hasExtraContainerProperties(val, true);
  }
  if (Array.isArray(val)) {
    return (
      hasExtraContainerProperties(val, true) ||
      val.some((item) => hasDirtyDefaultValue(item, allowContainers, seen))
    );
  }
  if (isSetLikeLocal(val)) {
    if (!allowContainers || hasExtraContainerProperties(val, false)) {
      return true;
    }
    for (const item of val) {
      if (hasDirtyDefaultValue(item, allowContainers, seen)) {
        return true;
      }
    }
    return false;
  }
  if (isMapLikeLocal(val)) {
    if (!allowContainers || hasExtraContainerProperties(val, false)) {
      return true;
    }
    for (const entry of val) {
      if (!Array.isArray(entry) || entry.length !== 2) {
        return true;
      }
      if (
        isInvalidMapKey(entry[0]) ||
        hasDirtyDefaultValue(entry[1], allowContainers, seen)
      ) {
        return true;
      }
    }
    return false;
  }
  if (isPlainZeroArgObject(val) && isRecord(val)) {
    return Object.values(val).some((child) =>
      hasDirtyDefaultValue(child, allowContainers, seen),
    );
  }
  return true;
}

export function hasDeepDirtySchemaValue(
  val: unknown,
  allowContainers: boolean,
  seen = new Set<unknown>(),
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
  if (seen.has(val)) {
    return false;
  }
  seen.add(val);
  if (Object.getOwnPropertySymbols(val).length > 0 || hasOwnProto(val)) {
    return true;
  }
  if (Array.isArray(val)) {
    return (
      hasExtraContainerProperties(val, true) ||
      val.some((item) => hasDeepDirtySchemaValue(item, allowContainers, seen))
    );
  }
  if (isSetLikeLocal(val)) {
    if (!allowContainers || hasExtraContainerProperties(val, false)) {
      return true;
    }
    for (const item of val) {
      if (hasDeepDirtySchemaValue(item, allowContainers, seen)) {
        return true;
      }
    }
    return false;
  }
  if (isMapLikeLocal(val)) {
    if (!allowContainers || hasExtraContainerProperties(val, false)) {
      return true;
    }
    for (const entry of val) {
      if (!Array.isArray(entry) || entry.length !== 2) {
        return true;
      }
      if (
        isInvalidMapKey(entry[0]) ||
        hasDeepDirtySchemaValue(entry[1], allowContainers, seen)
      ) {
        return true;
      }
    }
    return false;
  }
  if (isPlainZeroArgObject(val) && isRecord(val)) {
    return Object.values(val).some((child) =>
      hasDeepDirtySchemaValue(child, allowContainers, seen),
    );
  }
  return true;
}

export function hasDirtyCreateTableNode(
  val: unknown,
  allowContainers: boolean,
  isDefaultValue = false,
  seen = new Set<unknown>(),
): boolean {
  if (isDefaultValue) {
    return hasDirtyDefaultValue(val, allowContainers, seen);
  }
  if (val === null || val === undefined) {
    return false;
  }
  if (typeof val === "symbol" || typeof val === "function") {
    return true;
  }
  if (typeof val !== "object") {
    return false;
  }
  if (seen.has(val)) {
    return false;
  }
  seen.add(val);
  if (Object.getOwnPropertySymbols(val).length > 0 || hasOwnProto(val)) {
    return true;
  }
  if (Array.isArray(val)) {
    return (
      hasExtraContainerProperties(val, true) ||
      val.some((item) =>
        hasDirtyCreateTableNode(item, allowContainers, false, seen),
      )
    );
  }
  if (isSetLikeLocal(val)) {
    if (!allowContainers || hasExtraContainerProperties(val, false)) {
      return true;
    }
    for (const item of val) {
      if (hasDirtyCreateTableNode(item, allowContainers, false, seen)) {
        return true;
      }
    }
    return false;
  }
  if (isMapLikeLocal(val)) {
    if (!allowContainers || hasExtraContainerProperties(val, false)) {
      return true;
    }
    for (const entry of val) {
      if (!Array.isArray(entry) || entry.length !== 2) {
        return true;
      }
      const key = entry[0];
      if (isInvalidMapKey(key)) {
        return true;
      }
      const keyStr = typeof key === "string" ? key : String(key);
      const nextIsDefault =
        keyStr === "defaultValue" ||
        (allowContainers &&
          (keyStr === "default" || keyStr === "default_value"));
      if (
        hasDirtyCreateTableNode(entry[1], allowContainers, nextIsDefault, seen)
      ) {
        return true;
      }
    }
    return false;
  }
  if (isPlainZeroArgObject(val) && isRecord(val)) {
    for (const [k, v] of Object.entries(val)) {
      const nextIsDefault =
        k === "defaultValue" ||
        (allowContainers && (k === "default" || k === "default_value"));
      if (hasDirtyCreateTableNode(v, allowContainers, nextIsDefault, seen)) {
        return true;
      }
    }
    return false;
  }
  return true;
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
 * Accepts clean plain objects only, rejects dirty/non-plain/container inputs,
 * resolves documented registration aliases, and preserves strict column/FK shapes.
 */
export function preprocessCreateTableDirectParams(val: unknown): unknown {
  if (
    !isPlainZeroArgObject(val) ||
    !isRecord(val) ||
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
  const resolved = resolveAliasesMoved(clean, CREATE_TABLE_DIRECT_ALIAS_MAP);
  if (!isRecord(resolved)) {
    return INVALID_CREATE_TABLE_INPUT;
  }
  const rec: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(resolved)) {
    defineSafeProp(rec, k, v);
  }
  stripBlankTableAliases(rec);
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
 * containers, non-plain prototypes, Symbols, and own `__proto__`, and resolves
 * documented registration aliases literally.
 */
export function preprocessListTablesDirectParams(val: unknown): unknown {
  if (val === undefined) {
    return {};
  }
  if (
    !isPlainZeroArgObject(val) ||
    !isRecord(val) ||
    hasDeepDirtySchemaValue(val, false)
  ) {
    return INVALID_LIST_TABLES_INPUT;
  }
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val)) {
    defineSafeProp(clean, k, v);
  }
  stripNullFields(clean, LIST_TABLES_DIRECT_NULLABLE_FIELDS);
  const resolved = resolveAliasesMoved(clean, LIST_TABLES_DIRECT_ALIAS_MAP);
  if (!isRecord(resolved)) {
    return INVALID_LIST_TABLES_INPUT;
  }
  const rec: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(resolved)) {
    defineSafeProp(rec, k, v);
  }

  const incTables = rec["includeSystemTables"];
  const incAlias = rec["includeSystem"];
  const inc = incTables !== undefined ? incTables : incAlias;
  if (rec["excludeSystemTables"] === undefined && inc !== undefined) {
    if (typeof inc === "boolean") {
      rec["excludeSystemTables"] = !inc;
    } else {
      rec["excludeSystemTables"] = inc;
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
      rec[numKey] = 0;
    }
  }

  return rec;
}
