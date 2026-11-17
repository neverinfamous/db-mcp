import { resolveAliasesMoved } from "../../types.js";
import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { hasDeepDirtySchemaValue } from "./tables-direct-preprocess.js";
import { copySafeOwnProps } from "./tables-manage-direct-preprocess.js";
import {
  INVALID_CREATE_INDEX_INPUT,
  INVALID_DROP_INDEX_INPUT,
  INVALID_GET_INDEXES_INPUT,
  stripBlankAliases,
} from "./indexes-direct-preprocess.js";
import {
  coerceBoolean,
  isMapLike,
  isNonPlainObject,
  isSetLike,
  mapToRecord,
  stripBlankTableAliases,
  stripNullFields,
} from "./tables-preprocess.js";
import {
  unwrapDropObjectParams,
  unwrapListByTableParams,
  unwrapManageTableFields,
  unwrapManageTargetFields,
} from "./tables-manage-preprocess.js";

const splitTopLevelCommaColumns = (str: string): string[] => {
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

export const coerceColumns = (val: unknown): unknown => {
  if (isSetLike(val)) {
    return Array.from(val);
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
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

export const coerceNullColumns = (val: unknown): unknown =>
  val === null ? undefined : coerceColumns(val);

const CREATE_INDEX_ALIAS_MAP: Record<string, string> = {
  tableName: "table",
  table_name: "table",
  tbl: "table",
  name: "indexName",
  index: "indexName",
  index_name: "indexName",
  cols: "columns",
  col: "columns",
  column: "columns",
  where: "condition",
  whereClause: "condition",
  where_clause: "condition",
  filter: "condition",
  conditions: "condition",
  if_not_exists: "ifNotExists",
  database: "schema",
  db: "schema",
  alias: "schema",
};

export const preprocessCreateIndexInput = (val: unknown): unknown => {
  if (isNonPlainObject(val) || hasDeepDirtySchemaValue(val, true)) {
    return INVALID_CREATE_INDEX_INPUT;
  }
  const unwrapped = isMapLike(val) ? mapToRecord(val) : val;
  if (
    isNonPlainObject(unwrapped) ||
    !isPlainZeroArgObject(unwrapped) ||
    !isRecord(unwrapped)
  ) {
    return INVALID_CREATE_INDEX_INPUT;
  }
  const safeInput = copySafeOwnProps(unwrapped);
  const resolved = resolveAliasesMoved(safeInput, CREATE_INDEX_ALIAS_MAP);
  if (isRecord(resolved)) {
    const rec = copySafeOwnProps(resolved);
    stripNullFields(rec, [
      "indexName",
      "table",
      "schema",
      "columns",
      "unique",
      "ifNotExists",
      "condition",
      ...Object.keys(CREATE_INDEX_ALIAS_MAP),
    ]);
    for (const snakeAlias of [
      "table_name",
      "index_name",
      "where_clause",
      "if_not_exists",
    ]) {
      if (snakeAlias in rec) {
        Reflect.deleteProperty(rec, snakeAlias);
      }
    }
    stripBlankAliases(rec, "table", ["tableName", "tbl"]);
    stripBlankAliases(rec, "indexName", ["name", "index"]);
    stripBlankAliases(rec, "schema", ["database", "db", "alias"]);
    stripBlankAliases(rec, "condition", [
      "where",
      "whereClause",
      "filter",
      "conditions",
    ]);
    const rawCols = rec["columns"];
    const hasNonEmptyCols =
      (Array.isArray(rawCols) && rawCols.length > 0) ||
      (typeof rawCols === "string" && rawCols.trim() !== "");
    if (hasNonEmptyCols) {
      for (const k of ["cols", "column", "col"]) {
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

const GET_INDEXES_ALIAS_MAP: Record<string, string> = {
  tableName: "table",
  table_name: "table",
  name: "table",
  tbl: "table",
  excludeSystem: "excludeSystemIndexes",
  exclude_system: "excludeSystemIndexes",
  exclude_system_indexes: "excludeSystemIndexes",
  include_system_indexes: "includeSystemIndexes",
  include_system: "includeSystem",
  database: "schema",
  db: "schema",
  alias: "schema",
};

export const preprocessGetIndexesInput = (val: unknown): unknown => {
  if (val === undefined || val === null) return {};
  if (isNonPlainObject(val) || hasDeepDirtySchemaValue(val, true)) {
    return INVALID_GET_INDEXES_INPUT;
  }
  const unwrapped = unwrapListByTableParams(val, "excludeSystemIndexes");
  if (
    isNonPlainObject(unwrapped) ||
    !isPlainZeroArgObject(unwrapped) ||
    !isRecord(unwrapped)
  ) {
    return INVALID_GET_INDEXES_INPUT;
  }
  const safeInput = copySafeOwnProps(unwrapped);
  const resolved = resolveAliasesMoved(safeInput, GET_INDEXES_ALIAS_MAP);
  if (isRecord(resolved)) {
    const rec = copySafeOwnProps(resolved);
    stripNullFields(rec, [
      "table",
      "schema",
      "excludeSystemIndexes",
      "includeSystemIndexes",
      "includeSystem",
      ...Object.keys(GET_INDEXES_ALIAS_MAP),
    ]);
    for (const snakeAlias of [
      "table_name",
      "exclude_system",
      "exclude_system_indexes",
      "include_system_indexes",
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
      "excludeSystemIndexes",
      "excludeSystem",
    ]);
    stripBlankTableAliases(rec);
    stripBlankAliases(rec, "schema", ["database", "db", "alias"]);
    if (rec["excludeSystemIndexes"] === undefined) {
      const inc = rec["includeSystemIndexes"] ?? rec["includeSystem"];
      if (inc !== undefined) {
        const coerced = coerceBoolean(inc);
        rec["excludeSystemIndexes"] =
          typeof coerced === "boolean" ? !coerced : coerced;
      }
    }
    return rec;
  }
  return resolved;
};

const DROP_INDEX_ALIAS_MAP: Record<string, string> = {
  name: "indexName",
  index: "indexName",
  index_name: "indexName",
  if_exists: "ifExists",
  ignoreMissing: "ifExists",
  ignore_missing: "ifExists",
  database: "schema",
  db: "schema",
  alias: "schema",
};

export const preprocessDropIndexInput = (val: unknown): unknown => {
  if (isNonPlainObject(val) || hasDeepDirtySchemaValue(val, true)) {
    return INVALID_DROP_INDEX_INPUT;
  }
  const unwrapped = unwrapDropObjectParams(val, "indexName", [
    "indexName",
    "index_name",
    "index",
    "name",
  ]);
  if (
    isNonPlainObject(unwrapped) ||
    !isPlainZeroArgObject(unwrapped) ||
    !isRecord(unwrapped)
  ) {
    return INVALID_DROP_INDEX_INPUT;
  }
  const safeInput = copySafeOwnProps(unwrapped);
  const resolved = resolveAliasesMoved(safeInput, DROP_INDEX_ALIAS_MAP);
  if (isRecord(resolved)) {
    const rec = copySafeOwnProps(resolved);
    stripNullFields(rec, [
      "indexName",
      "ifExists",
      "schema",
      ...Object.keys(DROP_INDEX_ALIAS_MAP),
    ]);
    for (const snakeAlias of ["index_name", "if_exists", "ignore_missing"]) {
      if (snakeAlias in rec) {
        Reflect.deleteProperty(rec, snakeAlias);
      }
    }
    unwrapManageTargetFields(rec, "indexName", [
      "indexName",
      "name",
      "index",
      "schema",
      "database",
      "db",
      "alias",
      "ifExists",
      "ignoreMissing",
    ]);
    stripBlankAliases(rec, "indexName", ["name", "index"]);
    stripBlankAliases(rec, "schema", ["database", "db", "alias"]);
    return rec;
  }
  return resolved;
};
