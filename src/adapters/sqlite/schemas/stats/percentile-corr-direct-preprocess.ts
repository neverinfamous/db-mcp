/**
 * Direct MCP Input Preprocessing & Dirty-Input Guards for sqlite_stats_percentile and sqlite_stats_correlation
 *
 * Cycle-free Direct MCP preprocessor (no imports from `codemode/` or `tools/`).
 * Accepts clean plain objects only, strips `null`/`undefined` optional fields,
 * rejects non-plain objects, containers (`Array` top-level/`Set`/`Map`), Symbols,
 * own `__proto__`, undocumented `snake_case` aliases, and scalar/string coercions,
 * and resolves documented registration aliases literally.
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

const PERCENTILE_DIRECT_NULLABLE_FIELDS = [
  "table",
  "tableName",
  "tbl",
  "name",
  "schema",
  "database",
  "db",
  "alias",
  "column",
  "columnName",
  "col",
  "field",
  "valueColumn",
  "targetColumn",
  "percentiles",
  "percentile",
  "p",
  "pct",
  "pcts",
  "pts",
  "q",
  "quantile",
  "quantiles",
  "conditions",
  "condition",
  "filter",
  "whereClause",
  "where",
] as const;

const CORRELATION_DIRECT_NULLABLE_FIELDS = [
  "table",
  "tableName",
  "tbl",
  "name",
  "schema",
  "database",
  "db",
  "alias",
  "column1",
  "col1",
  "columnName1",
  "column1Name",
  "field1",
  "targetColumn1",
  "xColumn",
  "xColumnName",
  "columnX",
  "colX",
  "x",
  "column2",
  "col2",
  "columnName2",
  "column2Name",
  "field2",
  "targetColumn2",
  "yColumn",
  "yColumnName",
  "columnY",
  "colY",
  "y",
  "columns",
  "cols",
  "conditions",
  "condition",
  "filter",
  "whereClause",
  "where",
] as const;

const SHARED_DIRECT_TABLE_SCHEMA_ALIAS_MAP: Readonly<Record<string, string>> = {
  tableName: "table",
  tbl: "table",
  name: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
};

const PERCENTILE_DIRECT_ALIAS_MAP: Readonly<Record<string, string>> = {
  ...SHARED_DIRECT_TABLE_SCHEMA_ALIAS_MAP,
  columnName: "column",
  col: "column",
  field: "column",
  valueColumn: "column",
  targetColumn: "column",
  percentile: "percentiles",
  p: "percentiles",
  pct: "percentiles",
  pcts: "percentiles",
  pts: "percentiles",
  q: "percentiles",
  quantile: "percentiles",
  quantiles: "percentiles",
};

const CORRELATION_DIRECT_ALIAS_MAP: Readonly<Record<string, string>> = {
  ...SHARED_DIRECT_TABLE_SCHEMA_ALIAS_MAP,
  col1: "column1",
  columnName1: "column1",
  column1Name: "column1",
  field1: "column1",
  targetColumn1: "column1",
  xColumn: "column1",
  xColumnName: "column1",
  columnX: "column1",
  colX: "column1",
  x: "column1",
  col2: "column2",
  columnName2: "column2",
  column2Name: "column2",
  field2: "column2",
  targetColumn2: "column2",
  yColumn: "column2",
  yColumnName: "column2",
  columnY: "column2",
  colY: "column2",
  y: "column2",
  cols: "columns",
};

const DIRECT_TABLE_KEYS = ["table", "tableName", "tbl", "name"] as const;
const DIRECT_SCHEMA_KEYS = ["schema", "database", "db", "alias"] as const;
const DIRECT_PERCENTILE_COL_KEYS = [
  "column",
  "columnName",
  "col",
  "field",
  "valueColumn",
  "targetColumn",
] as const;
const DIRECT_CORR_COL1_KEYS = [
  "column1",
  "col1",
  "columnName1",
  "column1Name",
  "field1",
  "targetColumn1",
  "xColumn",
  "xColumnName",
  "columnX",
  "colX",
  "x",
] as const;
const DIRECT_CORR_COL2_KEYS = [
  "column2",
  "col2",
  "columnName2",
  "column2Name",
  "field2",
  "targetColumn2",
  "yColumn",
  "yColumnName",
  "columnY",
  "colY",
  "y",
] as const;

const isBlankDirectString = (v: unknown): boolean =>
  typeof v === "string" && unquoteIdentifier(v.trim()).trim() === "";

function stripBlankPercentileAliases(rec: Record<string, unknown>): void {
  stripBlankGroup(rec, "table", ["tableName", "tbl", "name"]);
  stripBlankGroup(rec, "schema", ["database", "db", "alias"]);
  stripBlankGroup(rec, "column", [
    "columnName",
    "col",
    "field",
    "valueColumn",
    "targetColumn",
  ]);
}

function stripBlankCorrelationAliases(rec: Record<string, unknown>): void {
  stripBlankGroup(rec, "table", ["tableName", "tbl", "name"]);
  stripBlankGroup(rec, "schema", ["database", "db", "alias"]);
  stripBlankGroup(rec, "column1", [
    "col1",
    "columnName1",
    "column1Name",
    "field1",
    "targetColumn1",
    "xColumn",
    "xColumnName",
    "columnX",
    "colX",
    "x",
  ]);
  stripBlankGroup(rec, "column2", [
    "col2",
    "columnName2",
    "column2Name",
    "field2",
    "targetColumn2",
    "yColumn",
    "yColumnName",
    "columnY",
    "colY",
    "y",
  ]);
}

/** Extract raw omitted-table dotted column hint for Direct MCP `sqlite_stats_percentile`. */
export function extractDirectPercentileDottedContext(raw: unknown): {
  hasTable: boolean;
  schemaHint: string | undefined;
  dottedCol: string | undefined;
} {
  if (!isPlainZeroArgObject(raw) || !isRecord(raw)) {
    return {
      hasTable: false,
      schemaHint: undefined,
      dottedCol: undefined,
    };
  }
  const hasTable = DIRECT_TABLE_KEYS.some(
    (k) => raw[k] !== undefined && raw[k] !== null,
  );
  const pickString = (keys: readonly string[]): string | undefined => {
    for (const k of keys) {
      const v = raw[k];
      if (typeof v === "string" && v.trim() !== "") return v;
    }
    return undefined;
  };
  const col = pickString(DIRECT_PERCENTILE_COL_KEYS);
  return {
    hasTable,
    schemaHint: pickString(DIRECT_SCHEMA_KEYS),
    dottedCol: col?.includes(".") === true ? col : undefined,
  };
}

/** Extract raw omitted-table dotted column hints for Direct MCP `sqlite_stats_correlation`. */
export function extractDirectCorrelationDottedContext(raw: unknown): {
  hasTable: boolean;
  schemaHint: string | undefined;
  dottedCol1: string | undefined;
  dottedCol2: string | undefined;
} {
  if (!isPlainZeroArgObject(raw) || !isRecord(raw)) {
    return {
      hasTable: false,
      schemaHint: undefined,
      dottedCol1: undefined,
      dottedCol2: undefined,
    };
  }
  const hasTable = DIRECT_TABLE_KEYS.some(
    (k) => raw[k] !== undefined && raw[k] !== null,
  );
  const pickString = (keys: readonly string[]): string | undefined => {
    for (const k of keys) {
      const v = raw[k];
      if (typeof v === "string" && v.trim() !== "") return v;
    }
    return undefined;
  };
  let col1 = pickString(DIRECT_CORR_COL1_KEYS);
  let col2 = pickString(DIRECT_CORR_COL2_KEYS);
  const rawCols = raw["columns"] ?? raw["cols"];
  if (Array.isArray(rawCols) && rawCols.length === 2) {
    if (col1 === undefined && typeof rawCols[0] === "string" && rawCols[0].trim() !== "") {
      col1 = rawCols[0];
    }
    if (col2 === undefined && typeof rawCols[1] === "string" && rawCols[1].trim() !== "") {
      col2 = rawCols[1];
    }
  }
  return {
    hasTable,
    schemaHint: pickString(DIRECT_SCHEMA_KEYS),
    dottedCol1: col1?.includes(".") === true ? col1 : undefined,
    dottedCol2: col2?.includes(".") === true ? col2 : undefined,
  };
}

/**
 * Normalize clean Direct MCP `sqlite_stats_percentile` inputs (dirty-input
 * guards, null deletion, blank-alias stripping, alias mapping without blank
 * canonical overrides, and WHERE polymorphism) without prematurely splitting
 * dotted `column` strings at the last dot.
 */
export function preprocessPercentileDirectBase(raw: unknown): unknown {
  if (
    !isPlainZeroArgObject(raw) ||
    !isRecord(raw) ||
    hasDeepDirtyStatsValue(raw, false)
  ) {
    return INVALID_STATS_INPUT;
  }

  const obj = copySafeOwnStatsProps(raw);
  for (const field of PERCENTILE_DIRECT_NULLABLE_FIELDS) {
    if (obj[field] === null || obj[field] === undefined) {
      Reflect.deleteProperty(obj, field);
    }
  }
  stripBlankPercentileAliases(obj);
  resolveDirectAliasesNoBlankOverride(obj, PERCENTILE_DIRECT_ALIAS_MAP);
  stripBlankPercentileAliases(obj);
  normalizeWherePolymorphism(obj);
  return obj;
}

/** Direct MCP preprocessor for `sqlite_stats_percentile`. */
export function preprocessPercentileDirectParams(raw: unknown): unknown {
  const obj = preprocessPercentileDirectBase(raw);
  if (!isRecord(obj)) {
    return obj;
  }

  // Derive table from qualified `table.column` only when `table` was genuinely omitted
  if (obj["table"] === undefined && typeof obj["column"] === "string") {
    const split =
      splitDottedRef(obj["column"]) ??
      splitDottedRef(unquoteIdentifier(obj["column"]));
    if (split !== null) {
      obj["table"] = split.table;
      obj["column"] = split.column;
    }
  }

  return obj;
}

/**
 * Normalize clean Direct MCP `sqlite_stats_correlation` inputs (dirty-input
 * guards, null deletion, blank-alias stripping, alias mapping without blank
 * canonical overrides, 2-column tuple unpacking, and WHERE polymorphism)
 * without prematurely splitting dotted `column1`/`column2` strings at the last dot.
 */
export function preprocessCorrelationDirectBase(raw: unknown): unknown {
  if (
    !isPlainZeroArgObject(raw) ||
    !isRecord(raw) ||
    hasDeepDirtyStatsValue(raw, false)
  ) {
    return INVALID_STATS_INPUT;
  }

  const obj = copySafeOwnStatsProps(raw);
  for (const field of CORRELATION_DIRECT_NULLABLE_FIELDS) {
    if (obj[field] === null || obj[field] === undefined) {
      Reflect.deleteProperty(obj, field);
    }
  }
  stripBlankCorrelationAliases(obj);
  resolveDirectAliasesNoBlankOverride(obj, CORRELATION_DIRECT_ALIAS_MAP);
  stripBlankCorrelationAliases(obj);
  normalizeWherePolymorphism(obj);

  const rawCols = obj["columns"];
  if (
    Array.isArray(rawCols) &&
    rawCols.length === 2 &&
    rawCols.every((c) => typeof c === "string" && !isBlankDirectString(c))
  ) {
    if (obj["column1"] === undefined) {
      obj["column1"] = rawCols[0];
    }
    if (obj["column2"] === undefined) {
      obj["column2"] = rawCols[1];
    }
    Reflect.deleteProperty(obj, "columns");
  }

  return obj;
}

/** Direct MCP preprocessor for `sqlite_stats_correlation`. */
export function preprocessCorrelationDirectParams(raw: unknown): unknown {
  const obj = preprocessCorrelationDirectBase(raw);
  if (!isRecord(obj)) {
    return obj;
  }

  // Derive table from qualified `table.column` only when `table` was genuinely omitted
  if (obj["table"] === undefined) {
    if (typeof obj["column1"] === "string") {
      const split =
        splitDottedRef(obj["column1"]) ??
        splitDottedRef(unquoteIdentifier(obj["column1"]));
      if (split !== null) {
        obj["table"] = split.table;
        obj["column1"] = split.column;
      }
    }
    if (obj["table"] === undefined && typeof obj["column2"] === "string") {
      const split =
        splitDottedRef(obj["column2"]) ??
        splitDottedRef(unquoteIdentifier(obj["column2"]));
      if (split !== null) {
        obj["table"] = split.table;
        obj["column2"] = split.column;
      }
    }
  }

  return obj;
}
