/**
 * Direct MCP Input Preprocessing & Dirty-Input Guards for sqlite_stats_summary
 *
 * Cycle-free Direct MCP preprocessor (no imports from `codemode/` or `tools/`).
 * Accepts clean plain objects only, strips `null`/`undefined` optional fields,
 * rejects non-plain objects, containers (`Array` top-level/`Set`/`Map`), Symbols,
 * own `__proto__`, undocumented `snake_case` aliases, and scalar/CSV/JSON `columns`
 * coercions, and resolves documented registration aliases literally.
 */

import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  INVALID_STATS_INPUT,
  copySafeOwnStatsProps,
  hasDeepDirtyStatsValue,
  normalizeWherePolymorphism,
  resolveDirectAliasesNoBlankOverride,
  splitDottedRef,
  stripBlankGroup,
} from "./basic-count-direct-preprocess.js";

const SUMMARY_DIRECT_NULLABLE_FIELDS = [
  "table",
  "tableName",
  "tbl",
  "name",
  "schema",
  "database",
  "db",
  "alias",
  "columns",
  "column",
  "columnName",
  "col",
  "cols",
  "columnNames",
  "fields",
  "field",
  "selectColumns",
  "selectColumn",
  "returnColumns",
  "select",
  "includeColumns",
  "conditions",
  "condition",
  "filter",
  "whereClause",
  "where",
] as const;

const SUMMARY_DIRECT_ALIAS_MAP: Readonly<Record<string, string>> = {
  tableName: "table",
  tbl: "table",
  name: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
  column: "columns",
  columnName: "columns",
  col: "columns",
  cols: "columns",
  columnNames: "columns",
  fields: "columns",
  field: "columns",
  selectColumns: "columns",
  selectColumn: "columns",
  returnColumns: "columns",
  select: "columns",
  includeColumns: "columns",
};

const DIRECT_TABLE_KEYS = ["table", "tableName", "tbl", "name"] as const;
const DIRECT_SCHEMA_KEYS = ["schema", "database", "db", "alias"] as const;
const DIRECT_COLS_KEYS = [
  "columns",
  "column",
  "columnName",
  "col",
  "cols",
  "columnNames",
  "fields",
  "field",
  "selectColumns",
  "selectColumn",
  "returnColumns",
  "select",
  "includeColumns",
] as const;

function stripBlankSummaryTableSchemaAliases(rec: Record<string, unknown>): void {
  stripBlankGroup(rec, "table", ["tableName", "tbl", "name"]);
  stripBlankGroup(rec, "schema", ["database", "db", "alias"]);
}

/** Extract raw omitted-table dotted column hint for Direct MCP `sqlite_stats_summary`. */
export function extractDirectSummaryDottedContext(raw: unknown): {
  hasTable: boolean;
  schemaHint: string | undefined;
  firstDottedCol: string | undefined;
} {
  if (!isPlainZeroArgObject(raw) || !isRecord(raw)) {
    return {
      hasTable: false,
      schemaHint: undefined,
      firstDottedCol: undefined,
    };
  }
  const hasTable = DIRECT_TABLE_KEYS.some(
    (k) => raw[k] !== undefined && raw[k] !== null,
  );
  let schemaHint: string | undefined;
  if (raw["schema"] !== undefined && raw["schema"] !== null) {
    const v = raw["schema"];
    schemaHint = typeof v === "string" && v.trim() !== "" ? v : undefined;
  } else {
    for (const k of DIRECT_SCHEMA_KEYS) {
      const v = raw[k];
      if (typeof v === "string" && v.trim() !== "") {
        schemaHint = v;
        break;
      }
    }
  }
  const extractFirstDotted = (v: unknown): string | undefined => {
    if (
      Array.isArray(v) &&
      v.length > 0 &&
      v.every((item) => typeof item === "string")
    ) {
      const first = v[0];
      return typeof first === "string" && first.includes(".")
        ? first
        : undefined;
    }
    return undefined;
  };
  let firstDottedCol: string | undefined;
  if (raw["columns"] !== undefined && raw["columns"] !== null) {
    firstDottedCol = extractFirstDotted(raw["columns"]);
  } else {
    for (const k of DIRECT_COLS_KEYS) {
      const v = raw[k];
      if (
        Array.isArray(v) &&
        v.length > 0 &&
        v.every((item) => typeof item === "string")
      ) {
        firstDottedCol = extractFirstDotted(v);
        break;
      }
    }
  }
  return { hasTable, schemaHint, firstDottedCol };
}

/** Direct MCP preprocessor for `sqlite_stats_summary`. */
export function preprocessSummaryDirectParams(raw: unknown): unknown {
  if (
    !isPlainZeroArgObject(raw) ||
    !isRecord(raw) ||
    hasDeepDirtyStatsValue(raw, false)
  ) {
    return INVALID_STATS_INPUT;
  }

  const obj = copySafeOwnStatsProps(raw);
  for (const field of SUMMARY_DIRECT_NULLABLE_FIELDS) {
    if (obj[field] === null || obj[field] === undefined) {
      Reflect.deleteProperty(obj, field);
    }
  }
  stripBlankSummaryTableSchemaAliases(obj);
  resolveDirectAliasesNoBlankOverride(obj, SUMMARY_DIRECT_ALIAS_MAP);
  stripBlankSummaryTableSchemaAliases(obj);
  normalizeWherePolymorphism(obj);

  // Derive table from qualified `table.column` only when `table` was genuinely omitted
  if (
    obj["table"] === undefined &&
    Array.isArray(obj["columns"]) &&
    obj["columns"].length > 0 &&
    obj["columns"].every((c) => typeof c === "string")
  ) {
    const firstCol = obj["columns"][0];
    if (typeof firstCol === "string" && firstCol.includes(".")) {
      const split =
        splitDottedRef(firstCol) ??
        splitDottedRef(unquoteIdentifier(firstCol));
      if (split !== null) {
        obj["table"] = split.table;
        obj["columns"] = [split.column, ...obj["columns"].slice(1)];
      }
    }
  }

  return obj;
}
