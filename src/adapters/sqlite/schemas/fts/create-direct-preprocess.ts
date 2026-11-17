/**
 * Direct MCP Input Preprocessing & Dirty-Input Guards for `sqlite_fts_create`
 *
 * Cycle-free Direct MCP preprocessor (no imports from `tools/` or `codemode/`).
 * Accepts clean plain objects only, strips `null`/`undefined` optional fields,
 * rejects non-plain objects (including `Date`, `RegExp`, TypedArrays, `Set`, `Map`),
 * Symbols, and own `__proto__`, resolves documented registration aliases literally
 * with canonical-over-alias precedence, and normalizes literal `columns`/`prefix`/
 * `columnsize` formats without Code Mode coercions or target-swapping heuristics.
 */

import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  copySafeOwnRegexProps,
  hasDeepDirtyRegexValue,
} from "../text/regex-direct-preprocess.js";
import { splitTopLevelCommaList } from "./helpers-and-outputs.js";

/** Sentinel emitted when input contains non-plain JS objects, dirty containers, or Symbols. */
export const INVALID_FTS_CREATE_INPUT = Symbol("INVALID_FTS_CREATE_INPUT");

/** All canonical and alias keys whose `null` values are normalized to `undefined`. */
export const FTS_CREATE_OPTIONAL_NULLABLE_KEYS = new Set<string>([
  "tableName",
  "ftsTable",
  "table",
  "table_name",
  "fts_table",
  "name",
  "tbl",
  "schema",
  "database",
  "db",
  "alias",
  "sourceTable",
  "source_table",
  "contentTable",
  "content_table",
  "source",
  "content",
  "columns",
  "cols",
  "columnNames",
  "column_names",
  "column",
  "col",
  "field",
  "fields",
  "tokenizer",
  "tokenize",
  "prefix",
  "detail",
  "columnsize",
  "columnSize",
  "column_size",
  "createTriggers",
  "create_triggers",
  "triggers",
]);

const FTS_DIRECT_ALIAS_ENTRIES: readonly (readonly [string, string])[] = [
  ["ftsTable", "tableName"],
  ["table", "tableName"],
  ["table_name", "tableName"],
  ["fts_table", "tableName"],
  ["name", "tableName"],
  ["tbl", "tableName"],
  ["database", "schema"],
  ["db", "schema"],
  ["alias", "schema"],
  ["source_table", "sourceTable"],
  ["source", "sourceTable"],
  ["content_table", "contentTable"],
  ["content", "contentTable"],
  ["cols", "columns"],
  ["columnNames", "columns"],
  ["column_names", "columns"],
  ["column", "columns"],
  ["col", "columns"],
  ["field", "columns"],
  ["fields", "columns"],
  ["tokenize", "tokenizer"],
  ["columnSize", "columnsize"],
  ["column_size", "columnsize"],
  ["create_triggers", "createTriggers"],
  ["triggers", "createTriggers"],
];

const FTS_EMPTY_FALLBACK_KEYS = new Set<string>([
  "tableName",
  "schema",
  "sourceTable",
  "contentTable",
  "tokenizer",
  "detail",
]);

function resolveFtsDirectAliases(obj: Record<string, unknown>): void {
  for (const [aliasKey, canonicalKey] of FTS_DIRECT_ALIAS_ENTRIES) {
    if (!(aliasKey in obj)) continue;
    const aliasVal = obj[aliasKey];
    const canonVal = obj[canonicalKey];
    const isCanonMissing =
      canonVal === undefined ||
      canonVal === null ||
      (FTS_EMPTY_FALLBACK_KEYS.has(canonicalKey) &&
        typeof canonVal === "string" &&
        canonVal.trim() === "" &&
        typeof aliasVal === "string" &&
        aliasVal.trim() !== "") ||
      (canonicalKey === "columns" &&
        typeof canonVal === "string" &&
        canonVal.trim() === "" &&
        aliasVal !== undefined &&
        aliasVal !== null &&
        !(typeof aliasVal === "string" && aliasVal.trim() === ""));
    if (isCanonMissing && aliasVal !== undefined && aliasVal !== null) {
      obj[canonicalKey] = aliasVal;
    }
    Reflect.deleteProperty(obj, aliasKey);
  }
}

function normalizeDirectColumnsInput(rawColumns: unknown): unknown {
  if (Array.isArray(rawColumns)) {
    if (!rawColumns.every((item) => typeof item === "string")) {
      return rawColumns;
    }
    return rawColumns.flatMap((item) => {
      if (item.includes(",")) {
        const parts = splitTopLevelCommaList(item).filter((s) => s.length > 0);
        if (parts.length > 1) return parts;
      }
      return [item];
    });
  }

  if (typeof rawColumns === "string") {
    const trimmed = rawColumns.trim();
    if (trimmed === "") {
      return [];
    }
    if (
      trimmed.startsWith("[") &&
      trimmed.endsWith("]") &&
      (trimmed.includes('"') || trimmed.includes(",") || trimmed === "[]")
    ) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        return Array.isArray(parsed) ? parsed : [rawColumns];
      } catch {
        return [rawColumns];
      }
    }
    if (trimmed.includes(",")) {
      const splitParts = splitTopLevelCommaList(trimmed);
      if (splitParts.length > 1) {
        return splitParts.filter((s) => s.length > 0);
      }
    }
    return [rawColumns];
  }

  return rawColumns;
}

function normalizeDirectPrefixInput(rawPrefix: unknown): unknown {
  if (typeof rawPrefix === "number") {
    const normalized = Object.is(rawPrefix, -0) ? 0 : rawPrefix;
    return String(normalized);
  }
  if (Array.isArray(rawPrefix)) {
    if (!rawPrefix.every((item) => typeof item === "number")) {
      return rawPrefix;
    }
    return rawPrefix
      .map((item) => String(Object.is(item, -0) ? 0 : item))
      .join(" ");
  }
  if (typeof rawPrefix === "string") {
    const trimmed = rawPrefix.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (
          Array.isArray(parsed) &&
          parsed.every((item) => typeof item === "number")
        ) {
          return parsed
            .map((item: number) => String(Object.is(item, -0) ? 0 : item))
            .join(" ")
            .trim();
        }
      } catch {
        return rawPrefix;
      }
    }
    if (trimmed.includes(",")) {
      return trimmed.replace(/,/g, " ").trim();
    }
    return trimmed;
  }
  return rawPrefix;
}

function normalizeDirectColumnSizeInput(rawVal: unknown): unknown {
  if (typeof rawVal === "boolean") {
    return rawVal ? 1 : 0;
  }
  if (typeof rawVal === "number" && Object.is(rawVal, -0)) {
    return 0;
  }
  return rawVal;
}

/**
 * Direct MCP preprocessor for `sqlite_fts_create`.
 */
export function preprocessFtsCreateDirectParams(raw: unknown): unknown {
  if (
    !isPlainZeroArgObject(raw) ||
    !isRecord(raw) ||
    hasDeepDirtyRegexValue(raw, false)
  ) {
    return INVALID_FTS_CREATE_INPUT;
  }

  const obj = copySafeOwnRegexProps(raw);
  resolveFtsDirectAliases(obj);

  for (const [k, v] of Object.entries(obj)) {
    if (v === null || v === undefined) {
      Reflect.deleteProperty(obj, k);
    }
  }

  if ("columns" in obj) {
    obj["columns"] = normalizeDirectColumnsInput(obj["columns"]);
  }
  if ("prefix" in obj) {
    obj["prefix"] = normalizeDirectPrefixInput(obj["prefix"]);
  }
  if ("columnsize" in obj) {
    obj["columnsize"] = normalizeDirectColumnSizeInput(obj["columnsize"]);
  }

  return obj;
}
