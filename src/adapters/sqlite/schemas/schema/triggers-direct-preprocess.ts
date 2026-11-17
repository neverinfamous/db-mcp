import { resolveAliasesMoved } from "../../types.js";
import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  hasDeepDirtySchemaValue,
  stripNullFields,
} from "./tables-direct-preprocess.js";
import { copySafeOwnProps } from "./tables-manage-direct-preprocess.js";
import { stripBlankAliases } from "./indexes-direct-preprocess.js";

export const INVALID_LIST_TRIGGERS_INPUT = Symbol.for(
  "db-mcp.invalid-list-triggers-input",
);

const LIST_TRIGGERS_DIRECT_ALIAS_MAP: Record<string, string> = {
  tableName: "table",
  name: "table",
  tbl: "table",
  excludeSystem: "excludeSystemTriggers",
  database: "schema",
  db: "schema",
  alias: "schema",
};

const LIST_TRIGGERS_DIRECT_NULLABLE_FIELDS = [
  "table",
  "tableName",
  "name",
  "tbl",
  "schema",
  "database",
  "db",
  "alias",
  "excludeSystemTriggers",
  "excludeSystem",
  "includeSystemTriggers",
  "includeSystem",
] as const;

const stripBlankListTriggersAliases = (rec: Record<string, unknown>): void => {
  stripBlankAliases(rec, "table", ["tableName", "name", "tbl"]);
  stripBlankAliases(rec, "schema", ["database", "db", "alias"]);
};

/**
 * Direct MCP preprocessor for `sqlite_list_triggers`:
 * Accepts `undefined` (as `{}`) or clean plain objects only, rejects `null`,
 * containers, non-plain prototypes, Symbols, own `__proto__`, and undocumented
 * snake_case aliases, and resolves documented registration aliases literally.
 */
export function preprocessListTriggersDirectParams(val: unknown): unknown {
  if (val === undefined) {
    return {};
  }
  if (
    !isPlainZeroArgObject(val) ||
    !isRecord(val) ||
    hasDeepDirtySchemaValue(val, false)
  ) {
    return INVALID_LIST_TRIGGERS_INPUT;
  }
  const clean = copySafeOwnProps(val);
  stripNullFields(clean, LIST_TRIGGERS_DIRECT_NULLABLE_FIELDS);
  stripBlankListTriggersAliases(clean);
  const resolved = resolveAliasesMoved(clean, LIST_TRIGGERS_DIRECT_ALIAS_MAP);
  if (!isRecord(resolved)) {
    return INVALID_LIST_TRIGGERS_INPUT;
  }
  const rec = copySafeOwnProps(resolved);
  stripBlankListTriggersAliases(rec);

  const incTriggers = rec["includeSystemTriggers"];
  const incAlias = rec["includeSystem"];
  const inc = incTriggers !== undefined ? incTriggers : incAlias;
  if (rec["excludeSystemTriggers"] === undefined && inc !== undefined) {
    rec["excludeSystemTriggers"] = typeof inc === "boolean" ? !inc : inc;
  }
  if (typeof incTriggers === "boolean") {
    Reflect.deleteProperty(rec, "includeSystemTriggers");
  }
  if (typeof incAlias === "boolean") {
    Reflect.deleteProperty(rec, "includeSystem");
  }
  return rec;
}
