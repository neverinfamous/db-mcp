/**
 * Alias Maps, Date Unit Coercion & Column Splitting Helpers for Core Datetime Schemas
 *
 * Extracted from `datetime-preprocess.ts` to keep functions shallow and files <= 450 lines.
 */

import { coerceSetToArray } from "./upsert-and-batch-coercion.js";

/** Canonical unit alias map for `sqlite_date_add` and `sqlite_date_diff`. */
export const DATE_UNIT_ALIASES: ReadonlyMap<string, string> = new Map([
  ["day", "days"],
  ["days", "days"],
  ["d", "days"],
  ["month", "months"],
  ["months", "months"],
  ["year", "years"],
  ["years", "years"],
  ["y", "years"],
  ["hour", "hours"],
  ["hours", "hours"],
  ["h", "hours"],
  ["hr", "hours"],
  ["hrs", "hours"],
  ["minute", "minutes"],
  ["minutes", "minutes"],
  ["min", "minutes"],
  ["mins", "minutes"],
  ["second", "seconds"],
  ["seconds", "seconds"],
  ["sec", "seconds"],
  ["secs", "seconds"],
  ["s", "seconds"],
]);

/** Alias mapping passed to `resolveSwappedTableSchemaPair` for `sqlite_date_add`. */
export const DATE_ADD_ALIAS_MAP: Record<string, string> = {
  tableName: "table",
  table_name: "table",
  name: "table",
  tbl: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
  columnName: "column",
  column_name: "column",
  col: "column",
  field: "column",
  maxResults: "limit",
  max_results: "limit",
  maxRows: "limit",
  max_rows: "limit",
  condition: "conditions",
  filter: "conditions",
  where: "whereClause",
  where_clause: "whereClause",
  select_columns: "selectColumns",
  returnColumns: "selectColumns",
  return_columns: "selectColumns",
  select: "selectColumns",
  cols: "selectColumns",
  fields: "selectColumns",
  columnNames: "selectColumns",
  column_names: "selectColumns",
};

/** Normalize unit strings (case-insensitive, outer quotes trimmed, singular/short aliases). */
export const coerceDateUnit = (val: unknown): unknown => {
  if (typeof val === "string") {
    const lower = val
      .trim()
      .replace(/^([`"'])(.*)\1$/, "$2")
      .trim()
      .toLowerCase();
    return DATE_UNIT_ALIASES.get(lower) ?? lower;
  }
  return val;
};

const splitSelectCsvOutsideQuotes = (trimmed: string): string[] | undefined => {
  const parts: string[] = [];
  let current = "";
  let quoteChar: string | null = null;
  let bracketDepth = 0;
  let hasUnquotedComma = false;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i] ?? "";
    if (quoteChar !== null) {
      current += ch;
      if (ch === quoteChar && trimmed[i + 1] === quoteChar) {
        current += trimmed[i + 1] ?? "";
        i++;
      } else if (ch === quoteChar) {
        quoteChar = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quoteChar = ch;
      current += ch;
    } else if (ch === "[") {
      bracketDepth++;
      current += ch;
    } else if (ch === "]" && bracketDepth > 0) {
      bracketDepth--;
      current += ch;
    } else if (ch === "," && bracketDepth === 0) {
      hasUnquotedComma = true;
      parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }

  if (!hasUnquotedComma) {
    return undefined;
  }
  parts.push(current.trim());
  return parts;
};

/** Coerce `selectColumns` / `columns` Set, JSON array string, CSV string, or single column string. */
export const coerceSelectColumns = (val: unknown): unknown => {
  const unpacked = coerceSetToArray(val);
  if (typeof unpacked !== "string") {
    return unpacked;
  }
  const trimmed = unpacked.trim();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // fall through
    }
  }
  if (trimmed.includes(",")) {
    const csvParts = splitSelectCsvOutsideQuotes(trimmed);
    if (csvParts !== undefined) {
      return csvParts;
    }
  }
  return [unpacked];
};

/** Split an identifier path by dots outside SQL quotes/brackets. */
export const splitUnquotedDots = (ref: string): string[] => {
  const parts: string[] = [];
  let current = "";
  let inQuote: string | null = null;
  for (let i = 0; i < ref.length; i++) {
    const ch = ref[i] ?? "";
    if (inQuote !== null) {
      current += ch;
      if (inQuote === "[") {
        if (ch === "]") inQuote = null;
      } else if (ch === inQuote) {
        if (ref[i + 1] === inQuote) {
          current += ref[i + 1] ?? "";
          i++;
        } else {
          inQuote = null;
        }
      }
    } else if (ch === '"' || ch === "'" || ch === "`" || ch === "[") {
      inQuote = ch;
      current += ch;
    } else if (ch === ".") {
      parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  parts.push(current.trim());
  return parts;
};
