/**
 * FTS5 Create Input Preprocessing
 *
 * Dual-schema preprocessor normalizing alias keys, snake_case variants,
 * single-item collections, CSV/JSON-array `columns`, and `prefix` forms
 * before strict post-preprocess validation.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { unwrapTextTupleOrMapParams } from "../../tools/text/helpers-preprocess-core.js";
import { hasNonPlainObjectValue } from "../text/regex-preprocess.js";
import {
  isBigIntTypedArray,
  isNumericTypedArray,
  pickFtsAlias,
  splitTopLevelCommaList,
  unwrapSingleScalar,
} from "./helpers-and-outputs.js";

/** Sentinel value emitted when input contains non-plain JS objects (`Date`, `RegExp`, disallowed TypedArray, `ArrayBuffer`). */
export const INVALID_FTS_CREATE_INPUT = Symbol("INVALID_FTS_CREATE_INPUT");

export const FTS_CREATE_OPTIONAL_NULLABLE_KEYS = new Set([
  "tableName",
  "ftsTable",
  "table",
  "name",
  "tbl",
  "schema",
  "database",
  "db",
  "alias",
  "sourceTable",
  "contentTable",
  "source",
  "content",
  "columns",
  "cols",
  "columnNames",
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
  "createTriggers",
  "triggers",
]);

const FTS_CREATE_CONSUMED_ALIASES = [
  "ftsTable",
  "table",
  "name",
  "tbl",
  "database",
  "db",
  "alias",
  "source",
  "content",
  "cols",
  "columnNames",
  "column",
  "col",
  "field",
  "fields",
  "tokenize",
  "columnSize",
  "triggers",
] as const;

function isAllowedPrefixTypedArray(val: unknown): boolean {
  return isNumericTypedArray(val) || isBigIntTypedArray(val);
}

function hasInvalidFtsCreateValue(val: unknown): boolean {
  if (val instanceof Map) {
    for (const [k, v] of val.entries()) {
      if (hasNonPlainObjectValue(k)) return true;
      if (k === "prefix" && isAllowedPrefixTypedArray(v)) continue;
      if (hasNonPlainObjectValue(v)) return true;
    }
    return false;
  }
  if (!isRecord(val)) {
    return hasNonPlainObjectValue(val);
  }
  for (const [k, v] of Object.entries(val)) {
    if (k === "prefix" && isAllowedPrefixTypedArray(v)) continue;
    if (hasNonPlainObjectValue(v)) return true;
  }
  return false;
}

function omitKeys(
  target: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> {
  const excluded = new Set(keys);
  return Object.fromEntries(
    Object.entries(target).filter(
      ([key, value]) => !excluded.has(key) && value !== undefined,
    ),
  );
}

export function isIterableObject(val: unknown): val is Iterable<unknown> {
  return typeof val === "object" && val !== null && Symbol.iterator in val;
}

function normalizeColumnsInput(rawColumns: unknown): unknown {
  let columns: unknown = rawColumns;
  if (rawColumns instanceof Set) {
    columns = Array.from(rawColumns);
  } else if (
    Object.prototype.toString.call(rawColumns) === "[object Set]" &&
    isIterableObject(rawColumns)
  ) {
    columns = Array.from(rawColumns);
  }

  if (Array.isArray(columns)) {
    return columns.flatMap((item: unknown) => {
      if (typeof item === "string" && item.includes(",")) {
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

  return columns;
}

/**
 * Preprocess `sqlite_fts_create` input before strict post-preprocess validation.
 */
export function preprocessFtsCreateInput(rawVal: unknown): unknown {
  if (hasInvalidFtsCreateValue(rawVal)) {
    return INVALID_FTS_CREATE_INPUT;
  }

  const val = unwrapTextTupleOrMapParams(rawVal, "ftsCreate");
  if (hasInvalidFtsCreateValue(val)) {
    return INVALID_FTS_CREATE_INPUT;
  }

  if (!isRecord(val)) {
    return val;
  }

  const normalized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(val)) {
    const camelKey = key.replace(/_([a-z])/g, (_, letter: string) =>
      letter.toUpperCase(),
    );
    if (value === null && FTS_CREATE_OPTIONAL_NULLABLE_KEYS.has(camelKey)) {
      continue;
    }
    if (key === camelKey || !(camelKey in normalized)) {
      normalized[camelKey] = value;
    }
  }

  const tableName = unwrapSingleScalar(
    pickFtsAlias(
      normalized["tableName"],
      normalized["ftsTable"],
      normalized["table"],
      normalized["name"],
      normalized["tbl"],
    ),
  );
  const sourceTable = unwrapSingleScalar(
    pickFtsAlias(normalized["sourceTable"], normalized["source"]),
  );
  const contentTable = unwrapSingleScalar(
    pickFtsAlias(normalized["contentTable"], normalized["content"]),
  );
  const schema = unwrapSingleScalar(
    pickFtsAlias(
      normalized["schema"],
      normalized["database"],
      normalized["db"],
      normalized["alias"],
    ),
  );
  const rawColumns = pickFtsAlias(
    normalized["columns"],
    normalized["cols"],
    normalized["columnNames"],
    normalized["column"],
    normalized["col"],
    normalized["field"],
    normalized["fields"],
  );
  const columns = normalizeColumnsInput(rawColumns);
  const tokenizer = pickFtsAlias(
    normalized["tokenizer"],
    normalized["tokenize"],
  );
  const columnsize = pickFtsAlias(
    normalized["columnsize"],
    normalized["columnSize"],
  );
  const createTriggers =
    normalized["createTriggers"] ?? normalized["triggers"];

  const res: Record<string, unknown> = {
    ...normalized,
    tableName,
    sourceTable,
    contentTable,
    schema,
    columns,
    tokenizer,
    columnsize,
    createTriggers,
  };

  return omitKeys(res, FTS_CREATE_CONSUMED_ALIASES);
}
