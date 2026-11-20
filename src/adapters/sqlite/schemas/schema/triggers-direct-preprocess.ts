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
import { stripBlankAliases } from "./indexes-direct-preprocess.js";

export const INVALID_LIST_TRIGGERS_INPUT = Symbol.for(
  "db-mcp.invalid-list-triggers-input",
);
export const INVALID_CREATE_TRIGGER_INPUT = Symbol.for(
  "db-mcp.invalid-create-trigger-input",
);
export const INVALID_DROP_TRIGGER_INPUT = Symbol.for(
  "db-mcp.invalid-drop-trigger-input",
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
 * containers, non-plain prototypes, Symbols, own `__proto__`/`constructor`/`prototype`
 * keys, cycles, sparse arrays, non-finite/BigInt numbers, and undocumented snake_case
 * aliases, and resolves documented registration aliases literally without blank overrides.
 */
export function preprocessListTriggersDirectParams(val: unknown): unknown {
  if (val === undefined) {
    return {};
  }
  if (
    !isPlainZeroArgObject(val) ||
    !isRecord(val) ||
    hasForbiddenSchemaOwnKeys(val) ||
    hasDeepDirtySchemaValue(val, false)
  ) {
    return INVALID_LIST_TRIGGERS_INPUT;
  }
  const clean = copySafeOwnProps(val);
  stripNullFields(clean, LIST_TRIGGERS_DIRECT_NULLABLE_FIELDS);
  stripBlankListTriggersAliases(clean);
  const rec = resolveDirectAliasesMoved(clean, LIST_TRIGGERS_DIRECT_ALIAS_MAP);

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

const CREATE_TRIGGER_DIRECT_ALIAS_MAP: Record<string, string> = {
  triggerName: "name",
  trigger: "name",
  tableName: "table",
  tbl: "table",
  updateColumns: "columns",
  cols: "columns",
  col: "columns",
  column: "columns",
  when: "whenClause",
  where: "whenClause",
  whereClause: "whenClause",
  condition: "whenClause",
  action: "body",
  sql: "body",
  statement: "body",
  statements: "body",
  database: "schema",
  db: "schema",
  alias: "schema",
  temp: "temporary",
};

const CREATE_TRIGGER_DIRECT_NULLABLE_FIELDS = [
  "name",
  "triggerName",
  "trigger",
  "table",
  "tableName",
  "tbl",
  "schema",
  "database",
  "db",
  "alias",
  "timing",
  "event",
  "body",
  "action",
  "sql",
  "statement",
  "statements",
  "columns",
  "updateColumns",
  "cols",
  "column",
  "col",
  "whenClause",
  "when",
  "where",
  "whereClause",
  "condition",
  "forEachRow",
  "ifNotExists",
  "temporary",
  "temp",
] as const;

const stripBlankCreateTriggerAliases = (
  rec: Record<string, unknown>,
): void => {
  stripBlankAliases(rec, "table", ["tableName", "tbl"]);
  stripBlankAliases(rec, "name", ["triggerName", "trigger"]);
  stripBlankAliases(rec, "schema", ["database", "db", "alias"]);
  stripBlankAliases(rec, "whenClause", [
    "when",
    "where",
    "whereClause",
    "condition",
  ]);
  stripBlankAliases(rec, "body", [
    "action",
    "sql",
    "statement",
    "statements",
  ]);
};

/**
 * Direct MCP preprocessor for `sqlite_create_trigger`:
 * Accepts clean plain objects only, rejects containers, non-plain prototypes,
 * Symbols, own `__proto__`, and undocumented snake_case aliases, and resolves
 * documented registration aliases literally without string/CSV/Set/boolean coercions.
 */
export function preprocessCreateTriggerDirectParams(val: unknown): unknown {
  if (
    !isPlainZeroArgObject(val) ||
    !isRecord(val) ||
    hasDeepDirtySchemaValue(val, false)
  ) {
    return INVALID_CREATE_TRIGGER_INPUT;
  }
  const clean = copySafeOwnProps(val);
  stripNullFields(clean, CREATE_TRIGGER_DIRECT_NULLABLE_FIELDS);
  stripBlankCreateTriggerAliases(clean);
  const resolved = resolveAliasesMoved(clean, CREATE_TRIGGER_DIRECT_ALIAS_MAP);
  if (!isRecord(resolved)) {
    return INVALID_CREATE_TRIGGER_INPUT;
  }
  const rec = copySafeOwnProps(resolved);
  stripBlankCreateTriggerAliases(rec);
  const rawCols = rec["columns"];
  if (Array.isArray(rawCols) && rawCols.length > 0) {
    for (const k of ["updateColumns", "cols", "column", "col"]) {
      const aliasVal = rec[k];
      if (Array.isArray(aliasVal) && aliasVal.length === 0) {
        Reflect.deleteProperty(rec, k);
      }
    }
  }
  return rec;
}

const DROP_TRIGGER_DIRECT_ALIAS_MAP: Record<string, string> = {
  triggerName: "name",
  trigger: "name",
  target: "name",
  ignoreMissing: "ifExists",
  database: "schema",
  db: "schema",
  alias: "schema",
};

const DROP_TRIGGER_DIRECT_NULLABLE_FIELDS = [
  "name",
  "triggerName",
  "trigger",
  "target",
  "schema",
  "database",
  "db",
  "alias",
  "ifExists",
  "ignoreMissing",
] as const;

const stripBlankDropTriggerAliases = (rec: Record<string, unknown>): void => {
  stripBlankAliases(rec, "name", ["triggerName", "trigger", "target"]);
  stripBlankAliases(rec, "schema", ["database", "db", "alias"]);
};

/**
 * Direct MCP preprocessor for `sqlite_drop_trigger`:
 * Accepts clean plain objects only, rejects containers, non-plain prototypes,
 * Symbols, own `__proto__`, and undocumented snake_case aliases, and resolves
 * documented registration aliases literally without boolean coercion.
 */
export function preprocessDropTriggerDirectParams(val: unknown): unknown {
  if (
    !isPlainZeroArgObject(val) ||
    !isRecord(val) ||
    hasDeepDirtySchemaValue(val, false)
  ) {
    return INVALID_DROP_TRIGGER_INPUT;
  }
  const clean = copySafeOwnProps(val);
  stripNullFields(clean, DROP_TRIGGER_DIRECT_NULLABLE_FIELDS);
  stripBlankDropTriggerAliases(clean);
  const resolved = resolveAliasesMoved(clean, DROP_TRIGGER_DIRECT_ALIAS_MAP);
  if (!isRecord(resolved)) {
    return INVALID_DROP_TRIGGER_INPUT;
  }
  const rec = copySafeOwnProps(resolved);
  stripBlankDropTriggerAliases(rec);
  return rec;
}
