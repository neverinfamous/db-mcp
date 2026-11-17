import { resolveAliasesMoved } from "../../types.js";
import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { hasDeepDirtySchemaValue } from "./tables-direct-preprocess.js";
import { copySafeOwnProps } from "./tables-manage-direct-preprocess.js";
import {
  INVALID_CREATE_TRIGGER_INPUT,
  INVALID_DROP_TRIGGER_INPUT,
  INVALID_LIST_TRIGGERS_INPUT,
} from "./triggers-direct-preprocess.js";
import {
  coerceBoolean,
  isNonPlainObject,
  isSetLike,
  stripBlankTableAliases,
  stripNullFields,
} from "./tables-preprocess.js";
import {
  unwrapCreateTriggerParams,
  unwrapDropObjectParams,
  unwrapListByTableParams,
  unwrapManageTableFields,
  unwrapManageTargetFields,
} from "./tables-manage-preprocess.js";

const stripBlankAliases = (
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

const LIST_TRIGGERS_ALIAS_MAP: Record<string, string> = {
  tableName: "table",
  table_name: "table",
  name: "table",
  tbl: "table",
  excludeSystem: "excludeSystemTriggers",
  exclude_system: "excludeSystemTriggers",
  exclude_system_triggers: "excludeSystemTriggers",
  include_system_triggers: "includeSystemTriggers",
  include_system: "includeSystem",
  database: "schema",
  db: "schema",
  alias: "schema",
};

export const preprocessListTriggersInput = (val: unknown): unknown => {
  if (val === undefined || val === null) return {};
  if (isNonPlainObject(val) || hasDeepDirtySchemaValue(val, true)) {
    return INVALID_LIST_TRIGGERS_INPUT;
  }
  const unwrapped = unwrapListByTableParams(val, "excludeSystemTriggers");
  if (
    isNonPlainObject(unwrapped) ||
    !isPlainZeroArgObject(unwrapped) ||
    !isRecord(unwrapped)
  ) {
    return INVALID_LIST_TRIGGERS_INPUT;
  }
  const safeInput = copySafeOwnProps(unwrapped);
  const resolved = resolveAliasesMoved(safeInput, LIST_TRIGGERS_ALIAS_MAP);
  if (isRecord(resolved)) {
    const rec = copySafeOwnProps(resolved);
    stripNullFields(rec, [
      "table",
      "schema",
      "excludeSystemTriggers",
      "includeSystemTriggers",
      "includeSystem",
      ...Object.keys(LIST_TRIGGERS_ALIAS_MAP),
    ]);
    for (const snakeAlias of [
      "table_name",
      "exclude_system",
      "exclude_system_triggers",
      "include_system_triggers",
      "include_system",
    ]) {
      if (snakeAlias in rec) {
        Reflect.deleteProperty(rec, snakeAlias);
      }
    }
    unwrapManageTableFields(rec, [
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
    ]);
    stripBlankTableAliases(rec);
    stripBlankAliases(rec, "schema", ["database", "db", "alias"]);
    if (rec["excludeSystemTriggers"] === undefined) {
      const inc = rec["includeSystemTriggers"] ?? rec["includeSystem"];
      if (inc !== undefined) {
        const coerced = coerceBoolean(inc);
        rec["excludeSystemTriggers"] =
          typeof coerced === "boolean" ? !coerced : coerced;
      }
    }
    return rec;
  }
  return resolved;
};

export const splitTopLevelCommaColumns = (str: string): string[] => {
  const parts: string[] = [];
  let current = "";
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  let inBracket = false;

  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (inSingle) {
      current += ch;
      if (ch === "'" && str[i + 1] === "'") {
        current += "'";
        i++;
      } else if (ch === "'") {
        inSingle = false;
      }
    } else if (inDouble) {
      current += ch;
      if (ch === '"' && str[i + 1] === '"') {
        current += '"';
        i++;
      } else if (ch === '"') {
        inDouble = false;
      }
    } else if (inBacktick) {
      current += ch;
      if (ch === "`" && str[i + 1] === "`") {
        current += "`";
        i++;
      } else if (ch === "`") {
        inBacktick = false;
      }
    } else if (inBracket) {
      current += ch;
      if (ch === "]") {
        inBracket = false;
      }
    } else if (ch === "'") {
      inSingle = true;
      current += ch;
    } else if (ch === '"') {
      inDouble = true;
      current += ch;
    } else if (ch === "`") {
      inBacktick = true;
      current += ch;
    } else if (ch === "[") {
      inBracket = true;
      current += ch;
    } else if (ch === "(") {
      depth++;
      current += ch;
    } else if (ch === ")") {
      if (depth > 0) depth--;
      current += ch;
    } else if (ch === "," && depth === 0) {
      parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  parts.push(current.trim());
  return parts;
};

export const coerceTriggerColumns = (val: unknown): unknown => {
  if (isSetLike(val)) {
    return Array.from(val);
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") {
      return [];
    }
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return parsed;
        }
      } catch {
        // Fall through for SQLite bracket-quoted identifiers like [col]
      }
    }
    if (trimmed.includes(",")) {
      const split = splitTopLevelCommaColumns(trimmed);
      if (split.length > 1) {
        return split;
      }
    }
    return [val];
  }
  return val;
};

export const coerceNullTriggerColumns = (val: unknown): unknown =>
  val === null ? undefined : coerceTriggerColumns(val);

export const normalizeTriggerTiming = (val: unknown): unknown =>
  typeof val === "string"
    ? val
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toUpperCase()
        .replace(/[\s_-]+/g, " ")
    : val;

export const normalizeNullTriggerTiming = (val: unknown): unknown =>
  val === null ? undefined : normalizeTriggerTiming(val);

export const normalizeTriggerEvent = (val: unknown): unknown =>
  typeof val === "string"
    ? val
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toUpperCase()
    : val;

export const normalizeNullTriggerEvent = (val: unknown): unknown =>
  val === null ? undefined : normalizeTriggerEvent(val);

const CREATE_TRIGGER_ALIAS_MAP: Record<string, string> = {
  triggerName: "name",
  trigger_name: "name",
  trigger: "name",
  tableName: "table",
  table_name: "table",
  tbl: "table",
  updateColumns: "columns",
  update_columns: "columns",
  cols: "columns",
  col: "columns",
  column: "columns",
  when: "whenClause",
  when_clause: "whenClause",
  where: "whenClause",
  whereClause: "whenClause",
  where_clause: "whenClause",
  condition: "whenClause",
  action: "body",
  sql: "body",
  statement: "body",
  statements: "body",
  database: "schema",
  db: "schema",
  alias: "schema",
  for_each_row: "forEachRow",
  if_not_exists: "ifNotExists",
  temp: "temporary",
};

export const preprocessCreateTriggerInput = (val: unknown): unknown => {
  if (isNonPlainObject(val) || hasDeepDirtySchemaValue(val, true)) {
    return INVALID_CREATE_TRIGGER_INPUT;
  }
  const unwrapped = unwrapCreateTriggerParams(val);
  if (
    isNonPlainObject(unwrapped) ||
    !isPlainZeroArgObject(unwrapped) ||
    !isRecord(unwrapped)
  ) {
    return INVALID_CREATE_TRIGGER_INPUT;
  }
  const safeInput = copySafeOwnProps(unwrapped);
  const resolved = resolveAliasesMoved(safeInput, CREATE_TRIGGER_ALIAS_MAP);
  if (isRecord(resolved)) {
    const rec = copySafeOwnProps(resolved);
    stripNullFields(rec, [
      "name",
      "table",
      "schema",
      "timing",
      "event",
      "body",
      "columns",
      "whenClause",
      "forEachRow",
      "ifNotExists",
      "temporary",
      ...Object.keys(CREATE_TRIGGER_ALIAS_MAP),
    ]);
    for (const snakeAlias of [
      "trigger_name",
      "table_name",
      "update_columns",
      "when_clause",
      "where_clause",
      "for_each_row",
      "if_not_exists",
    ]) {
      if (snakeAlias in rec) {
        Reflect.deleteProperty(rec, snakeAlias);
      }
    }
    unwrapManageTargetFields(rec, "name", [
      "name",
      "triggerName",
      "trigger",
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
      "whenClause",
      "when",
      "where",
      "whereClause",
      "condition",
      "forEachRow",
      "ifNotExists",
      "temporary",
      "temp",
    ]);
    unwrapManageTableFields(rec, ["table", "tableName", "tbl"]);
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
    const rawCols = rec["columns"];
    const hasNonEmptyCols =
      (Array.isArray(rawCols) && rawCols.length > 0) ||
      (typeof rawCols === "string" && rawCols.trim() !== "");
    if (hasNonEmptyCols) {
      for (const k of ["updateColumns", "cols", "column", "col"]) {
        const aliasVal = rec[k];
        if (
          (Array.isArray(aliasVal) && aliasVal.length === 0) ||
          (typeof aliasVal === "string" && aliasVal.trim() === "")
        ) {
          Reflect.deleteProperty(rec, k);
        }
      }
    }
    return rec;
  }
  return resolved;
};

const DROP_TRIGGER_ALIAS_MAP: Record<string, string> = {
  triggerName: "name",
  trigger_name: "name",
  trigger: "name",
  target: "name",
  if_exists: "ifExists",
  ignoreMissing: "ifExists",
  ignore_missing: "ifExists",
  database: "schema",
  db: "schema",
  alias: "schema",
};

export const preprocessDropTriggerInput = (val: unknown): unknown => {
  if (isNonPlainObject(val) || hasDeepDirtySchemaValue(val, true)) {
    return INVALID_DROP_TRIGGER_INPUT;
  }
  const unwrapped = unwrapDropObjectParams(val, "name", [
    "name",
    "triggerName",
    "trigger_name",
    "trigger",
    "target",
  ]);
  if (
    isNonPlainObject(unwrapped) ||
    !isPlainZeroArgObject(unwrapped) ||
    !isRecord(unwrapped)
  ) {
    return INVALID_DROP_TRIGGER_INPUT;
  }
  const safeInput = copySafeOwnProps(unwrapped);
  const resolved = resolveAliasesMoved(safeInput, DROP_TRIGGER_ALIAS_MAP);
  if (isRecord(resolved)) {
    const rec = copySafeOwnProps(resolved);
    stripNullFields(rec, [
      "name",
      "schema",
      "ifExists",
      ...Object.keys(DROP_TRIGGER_ALIAS_MAP),
    ]);
    for (const snakeAlias of ["trigger_name", "if_exists", "ignore_missing"]) {
      if (snakeAlias in rec) {
        Reflect.deleteProperty(rec, snakeAlias);
      }
    }
    unwrapManageTargetFields(rec, "name", [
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
    ]);
    stripBlankAliases(rec, "name", ["triggerName", "trigger", "target"]);
    stripBlankAliases(rec, "schema", ["database", "db", "alias"]);
    return rec;
  }
  return resolved;
};
