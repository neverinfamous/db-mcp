/**
 * FTS5 Create Input Preprocessing
 *
 * Dual-schema preprocessor normalizing alias keys, snake_case variants,
 * single-item collections, CSV/JSON-array `columns`, and `prefix` forms
 * before strict post-preprocess validation.
 */

import {
  hasExtraContainerProperties,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  FORBIDDEN_CORE_OWN_KEYS,
  hasForbiddenCoreOwnKeys,
} from "../core/queries-direct-preprocess.js";
import { isNonPlainObject } from "../schema/tables-preprocess.js";
import {
  isMapInstance,
  isSetInstance,
} from "../text/regex-codemode-helpers.js";
import { copySafeOwnRegexProps } from "../text/regex-direct-preprocess.js";
import {
  FTS_CREATE_OPTIONAL_NULLABLE_KEYS,
  INVALID_FTS_CREATE_INPUT,
} from "./create-direct-preprocess.js";
import {
  isAllowedPrefixTypedArray,
  unwrapFtsCreateCodeModeContainer,
} from "./create-unwrap.js";
import {
  pickFtsAlias,
  splitTopLevelCommaList,
  unwrapSingleScalar,
} from "./helpers-and-outputs.js";

export { FTS_CREATE_OPTIONAL_NULLABLE_KEYS, INVALID_FTS_CREATE_INPUT };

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

function hasInvalidFtsCreateValue(
  val: unknown,
  inPrefixSlot = false,
  seen = new WeakSet(),
): boolean {
  if (val === null || val === undefined) return false;
  if (typeof val === "symbol" || typeof val === "function") return true;
  if (typeof val !== "object") return false;
  if (seen.has(val) || hasForbiddenCoreOwnKeys(val)) return true;

  if (inPrefixSlot && isAllowedPrefixTypedArray(val)) {
    return hasExtraContainerProperties(val, true);
  }
  if (isMapInstance(val)) {
    if (hasExtraContainerProperties(val, false)) return true;
    seen.add(val);
    try {
      for (const [k, v] of val.entries()) {
        if (
          typeof k === "symbol" ||
          typeof k === "function" ||
          (typeof k === "object" && k !== null) ||
          FORBIDDEN_CORE_OWN_KEYS.has(String(k)) ||
          hasInvalidFtsCreateValue(v, String(k) === "prefix", seen)
        ) {
          return true;
        }
      }
      return false;
    } finally {
      seen.delete(val);
    }
  }
  if (isSetInstance(val)) {
    if (hasExtraContainerProperties(val, false)) return true;
    seen.add(val);
    try {
      for (const item of val) {
        if (hasInvalidFtsCreateValue(item, inPrefixSlot, seen)) return true;
      }
      return false;
    } finally {
      seen.delete(val);
    }
  }
  if (Array.isArray(val)) {
    if (hasExtraContainerProperties(val, true)) return true;
    seen.add(val);
    try {
      for (let i = 0; i < val.length; i++) {
        if (
          !Object.hasOwn(val, String(i)) ||
          hasInvalidFtsCreateValue(val[i], inPrefixSlot, seen)
        ) {
          return true;
        }
      }
      return false;
    } finally {
      seen.delete(val);
    }
  }
  if (isNonPlainObject(val)) {
    return true;
  }
  if (isRecord(val)) {
    seen.add(val);
    try {
      for (const [k, v] of Object.entries(val)) {
        if (hasInvalidFtsCreateValue(v, k === "prefix", seen)) return true;
      }
      return false;
    } finally {
      seen.delete(val);
    }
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

function normalizeCreateCamelKeys(
  safeVal: Record<string, unknown>,
): Record<string, unknown> {
  const normalized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(safeVal)) {
    if (key.includes("_")) continue;
    if (value === null && FTS_CREATE_OPTIONAL_NULLABLE_KEYS.has(key)) {
      continue;
    }
    normalized[key] = value;
  }
  for (const [key, value] of Object.entries(safeVal)) {
    if (!key.includes("_")) continue;
    const camelKey = key.replace(/_([a-z])/g, (_, letter: string) =>
      letter.toUpperCase(),
    );
    if (value === null && FTS_CREATE_OPTIONAL_NULLABLE_KEYS.has(camelKey)) {
      continue;
    }
    if (normalized[camelKey] === undefined) {
      normalized[camelKey] = value;
    }
  }
  return normalized;
}

/**
 * Preprocess `sqlite_fts_create` Code Mode input before strict post-preprocess validation.
 */
export function preprocessFtsCreateInput(rawVal: unknown): unknown {
  if (hasInvalidFtsCreateValue(rawVal)) {
    return INVALID_FTS_CREATE_INPUT;
  }

  const val = unwrapFtsCreateCodeModeContainer(rawVal);
  if (hasInvalidFtsCreateValue(val)) {
    return INVALID_FTS_CREATE_INPUT;
  }

  if (!isRecord(val)) {
    return val;
  }

  const normalized = normalizeCreateCamelKeys(copySafeOwnRegexProps(val));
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
