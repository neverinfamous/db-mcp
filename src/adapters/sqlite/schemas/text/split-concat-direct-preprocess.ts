/**
 * Direct MCP Input Preprocessing & Dirty-Input Guards for Split & Concat Tools
 *
 * Cycle-free Direct MCP preprocessor (no imports from `tools/` or `codemode/`).
 * Accepts clean plain objects only, strips `null`/`undefined` optional fields,
 * rejects non-plain objects, containers (`Set`/`Map`/unexpected arrays), Symbols,
 * own `__proto__`, undocumented `snake_case` aliases, CSV/JSON column coercions,
 * and Code Mode positional/swapped-schema heuristics, while resolving documented
 * camelCase registration aliases literally.
 */

import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  copySafeOwnRegexProps,
  extractDirectRegexDottedContext,
  foldNonBlankSchemaIntoTable,
  hasDeepDirtyRegexValue,
  normalizeDirectWherePolymorphism,
  resolveDirectAliasGroup,
  splitRegexDottedRef,
} from "./regex-direct-preprocess.js";

/** [INVARIANT] Sentinel returned when non-plain JS objects or dirty inputs appear. */
export const INVALID_SPLIT_CONCAT_INPUT = Symbol("INVALID_SPLIT_CONCAT_INPUT");

const DIRECT_TABLE_KEYS = ["table", "tableName", "name", "tbl"] as const;
const DIRECT_SCHEMA_KEYS = ["schema", "database", "db", "alias"] as const;
const DIRECT_CONCAT_COL_KEYS = [
  "columns",
  "columnNames",
  "cols",
  "fields",
  "column",
  "columnName",
  "col",
  "field",
] as const;

const SPLIT_DIRECT_ALIAS_MAP: Readonly<Record<string, string>> = {
  tableName: "table",
  name: "table",
  tbl: "table",
  columnName: "column",
  col: "column",
  field: "column",
  columns: "column",
  columnNames: "column",
  cols: "column",
  fields: "column",
  database: "schema",
  db: "schema",
  alias: "schema",
  delim: "delimiter",
  sep: "delimiter",
  separator: "delimiter",
  splitBy: "delimiter",
  maxParts: "maxSplits",
  trimParts: "trim",
  maxResults: "limit",
  maxRows: "limit",
  topK: "limit",
  skip: "offset",
};

const CONCAT_DIRECT_ALIAS_MAP: Readonly<Record<string, string>> = {
  tableName: "table",
  name: "table",
  tbl: "table",
  columnNames: "columns",
  cols: "columns",
  fields: "columns",
  column: "columns",
  columnName: "columns",
  col: "columns",
  field: "columns",
  database: "schema",
  db: "schema",
  alias: "schema",
  sep: "separator",
  delim: "separator",
  delimiter: "separator",
  maxResults: "limit",
  maxRows: "limit",
  topK: "limit",
  skip: "offset",
};

const SPLIT_DIRECT_OPTIONAL_NULLABLE_KEYS = [
  "schema",
  "conditions",
  "whereClause",
  "limit",
  "offset",
  "maxSplits",
  "trim",
] as const;

const CONCAT_DIRECT_OPTIONAL_NULLABLE_KEYS = [
  "schema",
  "separator",
  "conditions",
  "whereClause",
  "limit",
  "offset",
] as const;

/** Extract raw omitted-table dotted column context for Direct MCP `sqlite_text_split`. */
export const extractDirectSplitDottedContext = extractDirectRegexDottedContext;

/** Extract raw omitted-table dotted column context for Direct MCP `sqlite_text_concat`. */
export function extractDirectConcatDottedContext(raw: unknown): {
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
  for (const k of DIRECT_SCHEMA_KEYS) {
    const v = raw[k];
    if (typeof v === "string" && v.trim() !== "") {
      schemaHint = v;
      break;
    }
  }
  let firstDottedCol: string | undefined;
  for (const k of DIRECT_CONCAT_COL_KEYS) {
    const v = raw[k];
    if (v === undefined || v === null) {
      continue;
    }
    if (typeof v === "string" && v.trim() !== "") {
      firstDottedCol = v.includes(".") ? v : undefined;
      break;
    }
    if (
      Array.isArray(v) &&
      v.length > 0 &&
      v.every((item) => typeof item === "string")
    ) {
      const first = v[0];
      firstDottedCol =
        typeof first === "string" && first.includes(".") ? first : undefined;
      break;
    }
  }
  return { hasTable, schemaHint, firstDottedCol };
}

/**
 * Direct MCP preprocessor for `sqlite_text_split`.
 */
export function preprocessSplitDirectParams(raw: unknown): unknown {
  if (
    !isPlainZeroArgObject(raw) ||
    !isRecord(raw) ||
    hasDeepDirtyRegexValue(raw, false)
  ) {
    return INVALID_SPLIT_CONCAT_INPUT;
  }

  const obj = copySafeOwnRegexProps(raw);
  resolveDirectAliasGroup(obj, SPLIT_DIRECT_ALIAS_MAP);
  normalizeDirectWherePolymorphism(obj);

  if (obj["table"] === undefined && typeof obj["column"] === "string") {
    const split =
      splitRegexDottedRef(obj["column"]) ??
      splitRegexDottedRef(unquoteIdentifier(obj["column"]));
    if (split !== null) {
      obj["table"] = split.table;
      obj["column"] = split.column;
    }
  }

  foldNonBlankSchemaIntoTable(obj);

  for (const key of SPLIT_DIRECT_OPTIONAL_NULLABLE_KEYS) {
    if (obj[key] === null || obj[key] === undefined) {
      Reflect.deleteProperty(obj, key);
    }
  }
  for (const reqKey of ["table", "column", "delimiter"] as const) {
    if (obj[reqKey] === null) {
      Reflect.deleteProperty(obj, reqKey);
    }
  }

  return obj;
}

/**
 * Direct MCP preprocessor for `sqlite_text_concat`.
 */
export function preprocessConcatDirectParams(raw: unknown): unknown {
  if (
    !isPlainZeroArgObject(raw) ||
    !isRecord(raw) ||
    hasDeepDirtyRegexValue(raw, false)
  ) {
    return INVALID_SPLIT_CONCAT_INPUT;
  }

  const obj = copySafeOwnRegexProps(raw);
  resolveDirectAliasGroup(obj, CONCAT_DIRECT_ALIAS_MAP);
  normalizeDirectWherePolymorphism(obj);

  if (obj["table"] === undefined) {
    const rawCols = obj["columns"];
    const firstCol =
      typeof rawCols === "string"
        ? rawCols
        : Array.isArray(rawCols) &&
            rawCols.length > 0 &&
            typeof rawCols[0] === "string"
          ? rawCols[0]
          : undefined;
    if (firstCol?.includes(".") === true) {
      const split =
        splitRegexDottedRef(firstCol) ??
        splitRegexDottedRef(unquoteIdentifier(firstCol));
      if (split !== null) {
        obj["table"] = split.table;
        if (typeof rawCols === "string") {
          obj["columns"] = [split.column];
        } else if (Array.isArray(rawCols)) {
          obj["columns"] = [split.column, ...(rawCols as unknown[]).slice(1)];
        }
      }
    }
  }

  foldNonBlankSchemaIntoTable(obj);

  for (const key of CONCAT_DIRECT_OPTIONAL_NULLABLE_KEYS) {
    if (obj[key] === null || obj[key] === undefined) {
      Reflect.deleteProperty(obj, key);
    }
  }
  for (const reqKey of ["table", "columns"] as const) {
    if (obj[reqKey] === null) {
      Reflect.deleteProperty(obj, reqKey);
    }
  }

  return obj;
}
