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

export const INVALID_CREATE_VIEW_INPUT = Symbol.for(
  "db-mcp.invalid-create-view-input",
);
export const INVALID_LIST_VIEWS_INPUT = Symbol.for(
  "db-mcp.invalid-list-views-input",
);
export const INVALID_DROP_VIEW_INPUT = Symbol.for(
  "db-mcp.invalid-drop-view-input",
);
export const INVALID_GENERATE_SERIES_INPUT = Symbol.for(
  "db-mcp.invalid-generate-series-input",
);

function normalizeDirectPlainInput(
  val: unknown,
  invalidSymbol: symbol,
  nullableFields: readonly string[],
  aliasMap: Record<string, string>,
  stripBlanks?: (rec: Record<string, unknown>) => void,
): Record<string, unknown> | symbol {
  if (
    !isPlainZeroArgObject(val) ||
    !isRecord(val) ||
    hasForbiddenSchemaOwnKeys(val) ||
    hasDeepDirtySchemaValue(val, false)
  ) {
    return invalidSymbol;
  }
  const clean = copySafeOwnProps(val);
  stripNullFields(clean, nullableFields);
  stripBlanks?.(clean);
  return resolveDirectAliasesMoved(clean, aliasMap);
}

const CREATE_VIEW_DIRECT_ALIAS_MAP: Record<string, string> = {
  view: "viewName",
  name: "viewName",
  tableName: "viewName",
  table: "viewName",
  tbl: "viewName",
  query: "selectQuery",
  sql: "selectQuery",
  select: "selectQuery",
  orReplace: "replace",
  temp: "temporary",
  database: "schema",
  db: "schema",
  alias: "schema",
};

const CREATE_VIEW_DIRECT_NULLABLE_FIELDS = [
  "viewName",
  "view",
  "name",
  "tableName",
  "table",
  "tbl",
  "schema",
  "database",
  "db",
  "alias",
  "selectQuery",
  "query",
  "sql",
  "select",
  "replace",
  "orReplace",
  "ifNotExists",
  "temporary",
  "temp",
] as const;

const stripBlankCreateViewAliases = (rec: Record<string, unknown>): void => {
  stripBlankAliases(rec, "viewName", [
    "view",
    "name",
    "tableName",
    "table",
    "tbl",
  ]);
  stripBlankAliases(rec, "schema", ["database", "db", "alias"]);
  stripBlankAliases(rec, "selectQuery", ["query", "sql", "select"]);
};

/**
 * Direct MCP preprocessor for `sqlite_create_view`:
 * Accepts clean plain objects only, rejects containers, non-plain prototypes,
 * Symbols, own `__proto__`/`constructor`/`prototype` keys, cycles, sparse arrays,
 * non-finite/BigInt numbers, and undocumented snake_case aliases, and resolves
 * documented registration aliases literally without blank canonical overrides or boolean coercions.
 */
export function preprocessCreateViewDirectParams(val: unknown): unknown {
  return normalizeDirectPlainInput(
    val,
    INVALID_CREATE_VIEW_INPUT,
    CREATE_VIEW_DIRECT_NULLABLE_FIELDS,
    CREATE_VIEW_DIRECT_ALIAS_MAP,
    stripBlankCreateViewAliases,
  );
}

const LIST_VIEWS_DIRECT_ALIAS_MAP: Record<string, string> = {
  filter: "pattern",
  like: "pattern",
  query: "pattern",
  search: "pattern",
  name: "pattern",
  view: "pattern",
  viewName: "pattern",
  table: "pattern",
  tableName: "pattern",
  tbl: "pattern",
  excludeSystem: "excludeSystemViews",
  excludeSystemTables: "excludeSystemViews",
  database: "schema",
  db: "schema",
  alias: "schema",
};

const LIST_VIEWS_DIRECT_NULLABLE_FIELDS = [
  "pattern",
  "filter",
  "like",
  "query",
  "search",
  "name",
  "view",
  "viewName",
  "table",
  "tableName",
  "tbl",
  "schema",
  "database",
  "db",
  "alias",
  "excludeSystemViews",
  "excludeSystem",
  "excludeSystemTables",
  "includeSystemViews",
  "includeSystem",
  "includeSystemTables",
  "limit",
  "offset",
] as const;

const stripBlankListViewsAliases = (rec: Record<string, unknown>): void => {
  stripBlankAliases(rec, "pattern", [
    "filter",
    "like",
    "query",
    "search",
    "name",
    "view",
    "viewName",
    "table",
    "tableName",
    "tbl",
  ]);
  stripBlankAliases(rec, "schema", ["database", "db", "alias"]);
};

/**
 * Direct MCP preprocessor for `sqlite_list_views`:
 * Accepts `undefined` (as `{}`) or clean plain objects only, rejects `null`,
 * containers, non-plain prototypes, Symbols, own `__proto__`, and undocumented
 * aliases, and resolves documented registration aliases literally without coercions.
 */
export function preprocessListViewsDirectParams(val: unknown): unknown {
  if (val === undefined) {
    return {};
  }
  const normalized = normalizeDirectPlainInput(
    val,
    INVALID_LIST_VIEWS_INPUT,
    LIST_VIEWS_DIRECT_NULLABLE_FIELDS,
    LIST_VIEWS_DIRECT_ALIAS_MAP,
    stripBlankListViewsAliases,
  );
  if (!isRecord(normalized)) {
    return normalized;
  }

  const incViews = normalized["includeSystemViews"];
  const incAlias = normalized["includeSystem"];
  const incTables = normalized["includeSystemTables"];
  const inc =
    incViews !== undefined
      ? incViews
      : incAlias !== undefined
        ? incAlias
        : incTables;
  if (normalized["excludeSystemViews"] === undefined && inc !== undefined) {
    normalized["excludeSystemViews"] = typeof inc === "boolean" ? !inc : inc;
  }
  if (typeof incViews === "boolean") {
    Reflect.deleteProperty(normalized, "includeSystemViews");
  }
  if (typeof incAlias === "boolean") {
    Reflect.deleteProperty(normalized, "includeSystem");
  }
  if (typeof incTables === "boolean") {
    Reflect.deleteProperty(normalized, "includeSystemTables");
  }

  for (const numKey of ["limit", "offset"] as const) {
    const numVal = normalized[numKey];
    if (typeof numVal === "number" && Object.is(numVal, -0)) {
      normalized[numKey] = 0;
    }
  }
  return normalized;
}

const DROP_VIEW_DIRECT_ALIAS_MAP: Record<string, string> = {
  view: "viewName",
  name: "viewName",
  tableName: "viewName",
  table: "viewName",
  tbl: "viewName",
  database: "schema",
  db: "schema",
  alias: "schema",
  ignoreMissing: "ifExists",
};

const DROP_VIEW_DIRECT_NULLABLE_FIELDS = [
  "viewName",
  "view",
  "name",
  "tableName",
  "table",
  "tbl",
  "schema",
  "database",
  "db",
  "alias",
  "ifExists",
  "ignoreMissing",
] as const;

const stripBlankDropViewAliases = (rec: Record<string, unknown>): void => {
  stripBlankAliases(rec, "viewName", [
    "view",
    "name",
    "tableName",
    "table",
    "tbl",
  ]);
  stripBlankAliases(rec, "schema", ["database", "db", "alias"]);
};

/**
 * Direct MCP preprocessor for `sqlite_drop_view`:
 * Accepts clean plain objects only, rejects containers, non-plain prototypes,
 * Symbols, own `__proto__`, and undocumented snake_case aliases, and resolves
 * documented registration aliases literally without boolean coercions.
 */
export function preprocessDropViewDirectParams(val: unknown): unknown {
  return normalizeDirectPlainInput(
    val,
    INVALID_DROP_VIEW_INPUT,
    DROP_VIEW_DIRECT_NULLABLE_FIELDS,
    DROP_VIEW_DIRECT_ALIAS_MAP,
    stripBlankDropViewAliases,
  );
}

const GENERATE_SERIES_DIRECT_ALIAS_MAP: Record<string, string> = {
  from: "start",
  end: "stop",
  to: "stop",
  increment: "step",
  by: "step",
  stepSize: "step",
  maxResults: "limit",
  maxRows: "limit",
  max: "limit",
  count: "limit",
};

const GENERATE_SERIES_DIRECT_NULLABLE_FIELDS = [
  "start",
  "from",
  "stop",
  "end",
  "to",
  "step",
  "increment",
  "by",
  "stepSize",
  "limit",
  "maxResults",
  "maxRows",
  "max",
  "count",
] as const;

/**
 * Direct MCP preprocessor for `sqlite_generate_series`:
 * Accepts clean plain objects only, rejects containers, non-plain prototypes,
 * Symbols, own `__proto__`/`constructor`/`prototype` keys, cycles, sparse arrays,
 * non-finite/BigInt numbers, and undocumented snake_case aliases, normalizes
 * negative zero (`-0`), and resolves documented registration aliases literally
 * without string/BigInt coercions.
 */
export function preprocessGenerateSeriesDirectParams(val: unknown): unknown {
  if (
    !isPlainZeroArgObject(val) ||
    !isRecord(val) ||
    hasForbiddenSchemaOwnKeys(val) ||
    hasDeepDirtySchemaValue(val, false)
  ) {
    return INVALID_GENERATE_SERIES_INPUT;
  }
  const clean = copySafeOwnProps(val);
  stripNullFields(clean, GENERATE_SERIES_DIRECT_NULLABLE_FIELDS);
  for (const key of GENERATE_SERIES_DIRECT_NULLABLE_FIELDS) {
    const v = clean[key];
    if (typeof v === "number" && Object.is(v, -0)) {
      clean[key] = 0;
    }
  }
  return resolveDirectAliasesMoved(clean, GENERATE_SERIES_DIRECT_ALIAS_MAP);
}
