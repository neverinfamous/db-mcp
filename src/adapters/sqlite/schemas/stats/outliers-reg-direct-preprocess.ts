/**
 * Direct MCP Input Preprocessing & Dirty-Input Guards for sqlite_stats_outliers and sqlite_stats_regression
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

const OUTLIER_DIRECT_NULLABLE_FIELDS = [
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
  "method",
  "threshold",
  "multiplier",
  "zThreshold",
  "iqrMultiplier",
  "limit",
  "maxOutliers",
  "max",
  "maxResults",
  "maxRows",
  "n",
  "top",
  "count",
  "conditions",
  "condition",
  "filter",
  "whereClause",
  "where",
] as const;

const REGRESSION_DIRECT_NULLABLE_FIELDS = [
  "table",
  "tableName",
  "tbl",
  "name",
  "schema",
  "database",
  "db",
  "alias",
  "xColumn",
  "x",
  "col1",
  "column1",
  "independent",
  "xColumnName",
  "columnName1",
  "column1Name",
  "field1",
  "targetColumn1",
  "columnX",
  "colX",
  "yColumn",
  "y",
  "col2",
  "column2",
  "dependent",
  "yColumnName",
  "columnName2",
  "column2Name",
  "field2",
  "targetColumn2",
  "columnY",
  "colY",
  "columns",
  "cols",
  "degree",
  "order",
  "polyDegree",
  "polynomialDegree",
  "type",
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

const OUTLIER_DIRECT_ALIAS_MAP: Readonly<Record<string, string>> = {
  ...SHARED_DIRECT_TABLE_SCHEMA_ALIAS_MAP,
  columnName: "column",
  col: "column",
  field: "column",
  valueColumn: "column",
  targetColumn: "column",
  multiplier: "threshold",
  zThreshold: "threshold",
  iqrMultiplier: "threshold",
  max: "maxOutliers",
  maxResults: "maxOutliers",
  maxRows: "maxOutliers",
  n: "maxOutliers",
  top: "maxOutliers",
  count: "maxOutliers",
};

const REGRESSION_DIRECT_ALIAS_MAP: Readonly<Record<string, string>> = {
  ...SHARED_DIRECT_TABLE_SCHEMA_ALIAS_MAP,
  x: "xColumn",
  col1: "xColumn",
  column1: "xColumn",
  independent: "xColumn",
  xColumnName: "xColumn",
  columnName1: "xColumn",
  column1Name: "xColumn",
  field1: "xColumn",
  targetColumn1: "xColumn",
  columnX: "xColumn",
  colX: "xColumn",
  y: "yColumn",
  col2: "yColumn",
  column2: "yColumn",
  dependent: "yColumn",
  yColumnName: "yColumn",
  columnName2: "yColumn",
  column2Name: "yColumn",
  field2: "yColumn",
  targetColumn2: "yColumn",
  columnY: "yColumn",
  colY: "yColumn",
  cols: "columns",
  order: "degree",
  polyDegree: "degree",
  polynomialDegree: "degree",
  type: "degree",
};

const DIRECT_TABLE_KEYS = ["table", "tableName", "tbl", "name"] as const;
const DIRECT_SCHEMA_KEYS = ["schema", "database", "db", "alias"] as const;
const DIRECT_OUTLIER_COL_KEYS = [
  "column",
  "columnName",
  "col",
  "field",
  "valueColumn",
  "targetColumn",
] as const;
const DIRECT_REG_X_KEYS = [
  "xColumn",
  "x",
  "col1",
  "column1",
  "independent",
  "xColumnName",
  "columnName1",
  "column1Name",
  "field1",
  "targetColumn1",
  "columnX",
  "colX",
] as const;
const DIRECT_REG_Y_KEYS = [
  "yColumn",
  "y",
  "col2",
  "column2",
  "dependent",
  "yColumnName",
  "columnName2",
  "column2Name",
  "field2",
  "targetColumn2",
  "columnY",
  "colY",
] as const;

const isBlankDirectString = (v: unknown): boolean =>
  typeof v === "string" && unquoteIdentifier(v.trim()).trim() === "";

function stripBlankOutlierAliases(rec: Record<string, unknown>): void {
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

function stripBlankRegressionAliases(rec: Record<string, unknown>): void {
  stripBlankGroup(rec, "table", ["tableName", "tbl", "name"]);
  stripBlankGroup(rec, "schema", ["database", "db", "alias"]);
  stripBlankGroup(rec, "xColumn", [
    "x",
    "col1",
    "column1",
    "independent",
    "xColumnName",
    "columnName1",
    "column1Name",
    "field1",
    "targetColumn1",
    "columnX",
    "colX",
  ]);
  stripBlankGroup(rec, "yColumn", [
    "y",
    "col2",
    "column2",
    "dependent",
    "yColumnName",
    "columnName2",
    "column2Name",
    "field2",
    "targetColumn2",
    "columnY",
    "colY",
  ]);
}

/** Extract raw omitted-table dotted column hint for Direct MCP `sqlite_stats_outliers`. */
export function extractDirectOutlierDottedContext(raw: unknown): {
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
  const col = pickString(DIRECT_OUTLIER_COL_KEYS);
  return {
    hasTable,
    schemaHint: pickString(DIRECT_SCHEMA_KEYS),
    dottedCol: col?.includes(".") === true ? col : undefined,
  };
}

/** Extract raw omitted-table dotted column hints for Direct MCP `sqlite_stats_regression`. */
export function extractDirectRegressionDottedContext(raw: unknown): {
  hasTable: boolean;
  schemaHint: string | undefined;
  dottedXCol: string | undefined;
  dottedYCol: string | undefined;
} {
  if (!isPlainZeroArgObject(raw) || !isRecord(raw)) {
    return {
      hasTable: false,
      schemaHint: undefined,
      dottedXCol: undefined,
      dottedYCol: undefined,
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
  let xCol = pickString(DIRECT_REG_X_KEYS);
  let yCol = pickString(DIRECT_REG_Y_KEYS);
  const rawCols = raw["columns"] ?? raw["cols"];
  if (Array.isArray(rawCols) && rawCols.length === 2) {
    if (
      xCol === undefined &&
      typeof rawCols[0] === "string" &&
      rawCols[0].trim() !== ""
    ) {
      xCol = rawCols[0];
    }
    if (
      yCol === undefined &&
      typeof rawCols[1] === "string" &&
      rawCols[1].trim() !== ""
    ) {
      yCol = rawCols[1];
    }
  }
  return {
    hasTable,
    schemaHint: pickString(DIRECT_SCHEMA_KEYS),
    dottedXCol: xCol?.includes(".") === true ? xCol : undefined,
    dottedYCol: yCol?.includes(".") === true ? yCol : undefined,
  };
}

/**
 * Normalize clean Direct MCP `sqlite_stats_outliers` inputs (dirty-input
 * guards, null deletion, blank-alias stripping, alias mapping without blank
 * canonical overrides, and WHERE polymorphism) without prematurely splitting
 * dotted `column` strings at the last dot.
 */
export function preprocessOutlierDirectBase(raw: unknown): unknown {
  if (
    !isPlainZeroArgObject(raw) ||
    !isRecord(raw) ||
    hasDeepDirtyStatsValue(raw, false)
  ) {
    return INVALID_STATS_INPUT;
  }

  const obj = copySafeOwnStatsProps(raw);
  for (const field of OUTLIER_DIRECT_NULLABLE_FIELDS) {
    if (obj[field] === null || obj[field] === undefined) {
      Reflect.deleteProperty(obj, field);
    }
  }
  stripBlankOutlierAliases(obj);
  resolveDirectAliasesNoBlankOverride(obj, OUTLIER_DIRECT_ALIAS_MAP);
  stripBlankOutlierAliases(obj);
  normalizeWherePolymorphism(obj);
  return obj;
}

/** Direct MCP preprocessor for `sqlite_stats_outliers`. */
export function preprocessOutlierDirectParams(raw: unknown): unknown {
  const obj = preprocessOutlierDirectBase(raw);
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
 * Normalize clean Direct MCP `sqlite_stats_regression` inputs (dirty-input
 * guards, null deletion, blank-alias stripping, alias mapping without blank
 * canonical overrides, 2-column tuple unpacking, and WHERE polymorphism)
 * without prematurely splitting dotted `xColumn`/`yColumn` strings at the last dot.
 */
export function preprocessRegressionDirectBase(raw: unknown): unknown {
  if (
    !isPlainZeroArgObject(raw) ||
    !isRecord(raw) ||
    hasDeepDirtyStatsValue(raw, false)
  ) {
    return INVALID_STATS_INPUT;
  }

  const obj = copySafeOwnStatsProps(raw);
  for (const field of REGRESSION_DIRECT_NULLABLE_FIELDS) {
    if (obj[field] === null || obj[field] === undefined) {
      Reflect.deleteProperty(obj, field);
    }
  }
  stripBlankRegressionAliases(obj);
  resolveDirectAliasesNoBlankOverride(obj, REGRESSION_DIRECT_ALIAS_MAP);
  stripBlankRegressionAliases(obj);
  normalizeWherePolymorphism(obj);

  const rawCols = obj["columns"];
  if (
    Array.isArray(rawCols) &&
    rawCols.length === 2 &&
    rawCols.every((c) => typeof c === "string" && !isBlankDirectString(c))
  ) {
    if (obj["xColumn"] === undefined) {
      obj["xColumn"] = rawCols[0];
    }
    if (obj["yColumn"] === undefined) {
      obj["yColumn"] = rawCols[1];
    }
    Reflect.deleteProperty(obj, "columns");
  }

  return obj;
}

/** Direct MCP preprocessor for `sqlite_stats_regression`. */
export function preprocessRegressionDirectParams(raw: unknown): unknown {
  const obj = preprocessRegressionDirectBase(raw);
  if (!isRecord(obj)) {
    return obj;
  }

  // Derive table from qualified `table.column` only when `table` was genuinely omitted
  if (obj["table"] === undefined) {
    if (typeof obj["xColumn"] === "string") {
      const split =
        splitDottedRef(obj["xColumn"]) ??
        splitDottedRef(unquoteIdentifier(obj["xColumn"]));
      if (split !== null) {
        obj["table"] = split.table;
        obj["xColumn"] = split.column;
      }
    } else if (typeof obj["yColumn"] === "string") {
      const split =
        splitDottedRef(obj["yColumn"]) ??
        splitDottedRef(unquoteIdentifier(obj["yColumn"]));
      if (split !== null) {
        obj["table"] = split.table;
        obj["yColumn"] = split.column;
      }
    }
  }

  return obj;
}
