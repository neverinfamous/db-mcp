import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  hasDeepDirtySchemaValue,
  hasDirtyDefaultValue,
  hasForbiddenSchemaOwnKeys,
  resolveDirectAliasesMoved,
  stripNullFields,
} from "./tables-direct-preprocess.js";
import { copySafeOwnProps } from "./tables-manage-direct-preprocess.js";
import { stripBlankAliases } from "./indexes-direct-preprocess.js";

export const INVALID_LIST_CONSTRAINTS_INPUT = Symbol.for(
  "db-mcp.invalid-list-constraints-input",
);
export const INVALID_ALTER_TABLE_INPUT = Symbol.for(
  "db-mcp.invalid-alter-table-input",
);

const FORBIDDEN_OWN_KEY_NAMES = new Set<string>([
  "__proto__",
  "constructor",
  "prototype",
]);

/**
 * Recursively inspect an unwrapped `sqlite_alter_table` object for symbols,
 * own `__proto__`/`constructor`/`prototype`, non-plain prototypes, or containers,
 * allowing rich `defaultValue`/`default` types (`Date`, `ArrayBuffer`, `TypedArray`, plain objects).
 */
export function hasDirtyAlterTableNode(
  val: Record<string, unknown>,
  allowContainers: boolean,
): boolean {
  if (hasForbiddenSchemaOwnKeys(val)) {
    return true;
  }
  for (const [k, v] of Object.entries(val)) {
    if (FORBIDDEN_OWN_KEY_NAMES.has(k)) {
      return true;
    }
    const isDefault =
      k === "defaultValue" ||
      k === "default" ||
      (allowContainers && k === "default_value");
    if (isDefault) {
      if (hasDirtyDefaultValue(v, allowContainers)) {
        return true;
      }
    } else if (hasDeepDirtySchemaValue(v, allowContainers)) {
      return true;
    }
  }
  return false;
}

const LIST_CONSTRAINTS_DIRECT_ALIAS_MAP: Record<string, string> = {
  tableName: "table",
  name: "table",
  tbl: "table",
  target: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
};

const LIST_CONSTRAINTS_DIRECT_NULLABLE_FIELDS = [
  "table",
  "tableName",
  "name",
  "tbl",
  "target",
  "schema",
  "database",
  "db",
  "alias",
] as const;

const stripBlankListConstraintsAliases = (
  rec: Record<string, unknown>,
): void => {
  stripBlankAliases(rec, "table", ["tableName", "name", "tbl", "target"]);
  stripBlankAliases(rec, "schema", ["database", "db", "alias"]);
};

/**
 * Direct MCP preprocessor for `sqlite_list_constraints`:
 * Accepts clean plain objects only, rejects containers, non-plain prototypes,
 * Symbols, own `__proto__`/`constructor`/`prototype` keys, cycles, sparse arrays,
 * non-finite/BigInt numbers, and undocumented snake_case aliases, and resolves
 * documented registration aliases literally without blank canonical overrides.
 */
export function preprocessListConstraintsDirectParams(val: unknown): unknown {
  if (
    !isPlainZeroArgObject(val) ||
    !isRecord(val) ||
    hasForbiddenSchemaOwnKeys(val) ||
    hasDeepDirtySchemaValue(val, false)
  ) {
    return INVALID_LIST_CONSTRAINTS_INPUT;
  }
  const clean = copySafeOwnProps(val);
  stripNullFields(clean, LIST_CONSTRAINTS_DIRECT_NULLABLE_FIELDS);
  stripBlankListConstraintsAliases(clean);
  return resolveDirectAliasesMoved(clean, LIST_CONSTRAINTS_DIRECT_ALIAS_MAP);
}

const ALTER_TABLE_DIRECT_ALIAS_MAP: Record<string, string> = {
  tableName: "table",
  name: "table",
  tbl: "table",
  target: "table",
  op: "operation",
  action: "operation",
  columnName: "column",
  col: "column",
  newColumn: "newName",
  newColumnName: "newName",
  newTable: "newName",
  newTableName: "newName",
  to: "newName",
  dataType: "type",
  columnType: "type",
  default: "defaultValue",
  database: "schema",
  db: "schema",
  alias: "schema",
};

const ALTER_TABLE_DIRECT_NULLABLE_FIELDS = [
  "table",
  "tableName",
  "name",
  "tbl",
  "target",
  "operation",
  "op",
  "action",
  "column",
  "columnName",
  "col",
  "newName",
  "newColumn",
  "newColumnName",
  "newTable",
  "newTableName",
  "to",
  "type",
  "dataType",
  "columnType",
  "nullable",
  "notNull",
  "schema",
  "database",
  "db",
  "alias",
] as const;

const stripBlankAlterTableAliases = (rec: Record<string, unknown>): void => {
  stripBlankAliases(rec, "table", ["tableName", "name", "tbl", "target"]);
  stripBlankAliases(rec, "operation", ["op", "action"]);
  stripBlankAliases(rec, "column", ["columnName", "col"]);
  stripBlankAliases(rec, "newName", [
    "newColumn",
    "newColumnName",
    "newTable",
    "newTableName",
    "to",
  ]);
  stripBlankAliases(rec, "type", ["dataType", "columnType"]);
  stripBlankAliases(rec, "schema", ["database", "db", "alias"]);
};

/**
 * Direct MCP preprocessor for `sqlite_alter_table`:
 * Accepts clean plain objects only, rejects containers, non-plain prototypes,
 * Symbols, own `__proto__`/`constructor`/`prototype` keys, cycles, sparse arrays,
 * non-finite/BigInt numbers, undocumented snake_case aliases, and dotted-column
 * derivation, and resolves documented registration aliases literally without
 * blank canonical overrides, string/number boolean coercion, or enum normalization.
 */
export function preprocessAlterTableDirectParams(val: unknown): unknown {
  if (
    !isPlainZeroArgObject(val) ||
    !isRecord(val) ||
    hasForbiddenSchemaOwnKeys(val) ||
    hasDirtyAlterTableNode(val, false)
  ) {
    return INVALID_ALTER_TABLE_INPUT;
  }
  const clean = copySafeOwnProps(val);
  const hadExplicitNullDefault = clean["defaultValue"] === null;
  stripNullFields(clean, ALTER_TABLE_DIRECT_NULLABLE_FIELDS);
  if (!hadExplicitNullDefault) {
    stripNullFields(clean, ["default"]);
  } else if (clean["default"] === null) {
    Reflect.deleteProperty(clean, "default");
  }
  stripBlankAlterTableAliases(clean);
  const rec = resolveDirectAliasesMoved(clean, ALTER_TABLE_DIRECT_ALIAS_MAP);

  // Invert literal boolean `notNull` only when `nullable` is omitted
  if (rec["nullable"] === undefined && typeof rec["notNull"] === "boolean") {
    rec["nullable"] = !rec["notNull"];
  }
  return rec;
}
