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

export const INVALID_CREATE_VIEW_INPUT = Symbol.for(
  "db-mcp.invalid-create-view-input",
);
export const INVALID_GENERATE_SERIES_INPUT = Symbol.for(
  "db-mcp.invalid-generate-series-input",
);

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
 * Symbols, own `__proto__`, and undocumented snake_case aliases, and resolves
 * documented registration aliases literally without boolean coercions.
 */
export function preprocessCreateViewDirectParams(val: unknown): unknown {
  if (
    !isPlainZeroArgObject(val) ||
    !isRecord(val) ||
    hasDeepDirtySchemaValue(val, false)
  ) {
    return INVALID_CREATE_VIEW_INPUT;
  }
  const clean = copySafeOwnProps(val);
  stripNullFields(clean, CREATE_VIEW_DIRECT_NULLABLE_FIELDS);
  stripBlankCreateViewAliases(clean);
  const resolved = resolveAliasesMoved(clean, CREATE_VIEW_DIRECT_ALIAS_MAP);
  if (!isRecord(resolved)) {
    return INVALID_CREATE_VIEW_INPUT;
  }
  const rec = copySafeOwnProps(resolved);
  stripBlankCreateViewAliases(rec);
  return rec;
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
 * Symbols, own `__proto__`, and undocumented snake_case aliases, normalizes
 * negative zero (`-0`), and resolves documented registration aliases literally
 * without string/BigInt coercions.
 */
export function preprocessGenerateSeriesDirectParams(val: unknown): unknown {
  if (
    !isPlainZeroArgObject(val) ||
    !isRecord(val) ||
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
  const resolved = resolveAliasesMoved(clean, GENERATE_SERIES_DIRECT_ALIAS_MAP);
  if (!isRecord(resolved)) {
    return INVALID_GENERATE_SERIES_INPUT;
  }
  return copySafeOwnProps(resolved);
}
