/**
 * FTS5 Create Input Preprocessing
 *
 * Dual-schema preprocessor normalizing alias keys, snake_case variants,
 * single-item collections, CSV/JSON-array `columns`, and `prefix` forms
 * before strict post-preprocess validation.
 */

import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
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
  mapToCleanRecord,
} from "../text/regex-codemode-helpers.js";
import { copySafeOwnRegexProps } from "../text/regex-direct-preprocess.js";
import { isTrailingOptionsObject } from "../text/replace-trim-codemode-helpers.js";
import {
  FTS_CREATE_OPTIONAL_NULLABLE_KEYS,
  INVALID_FTS_CREATE_INPUT,
} from "./create-direct-preprocess.js";
import {
  isBigIntTypedArray,
  isNumericTypedArray,
  pickFtsAlias,
  splitTopLevelCommaList,
  unwrapSingleScalar,
} from "./helpers-and-outputs.js";

export { FTS_CREATE_OPTIONAL_NULLABLE_KEYS, INVALID_FTS_CREATE_INPUT };

const FTS_CREATE_OPTION_KEYS = new Set<string>(
  FTS_CREATE_OPTIONAL_NULLABLE_KEYS,
);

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

const FTS_KNOWN_TOKENIZERS = new Set([
  "unicode61",
  "ascii",
  "porter",
  "trigram",
]);

function isAllowedPrefixTypedArray(val: unknown): boolean {
  return isNumericTypedArray(val) || isBigIntTypedArray(val);
}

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

function mapPositionalFtsCreateTuple(args: unknown[]): Record<string, unknown> {
  const last = args[args.length - 1];
  const hasTrailingOpts =
    args.length >= 2 && isTrailingOptionsObject(last, FTS_CREATE_OPTION_KEYS);
  const posArgs = hasTrailingOpts ? args.slice(0, -1) : args;
  const out: Record<string, unknown> = hasTrailingOpts
    ? copySafeOwnRegexProps(last)
    : {};

  if (posArgs[0] !== undefined && out["tableName"] === undefined) {
    out["tableName"] = posArgs[0];
  }

  let idx = 1;
  if (idx < posArgs.length) {
    const arg1 = posArgs[idx];
    const arg2 = posArgs[idx + 1];
    const arg2IsColContainer =
      Array.isArray(arg2) || isSetInstance(arg2);
    const arg2IsNonOptionString =
      typeof arg2 === "string" &&
      !FTS_KNOWN_TOKENIZERS.has(arg2.toLowerCase()) &&
      !["full", "column", "none"].includes(arg2.toLowerCase());

    if (
      typeof arg1 === "string" &&
      out["sourceTable"] === undefined &&
      out["contentTable"] === undefined &&
      (out["columns"] !== undefined ||
        arg2IsColContainer ||
        (idx + 1 < posArgs.length && arg2IsNonOptionString))
    ) {
      out["sourceTable"] = arg1;
      idx++;
    }
  }

  if (idx < posArgs.length && out["columns"] === undefined) {
    out["columns"] = posArgs[idx];
    idx++;
  }

  for (let i = idx; i < posArgs.length; i++) {
    const arg = posArgs[i];
    if (arg === undefined || arg === null) continue;
    if (typeof arg === "boolean" && out["createTriggers"] === undefined) {
      out["createTriggers"] = arg;
    } else if (typeof arg === "string") {
      const lower = arg.trim().toLowerCase();
      if (FTS_KNOWN_TOKENIZERS.has(lower) && out["tokenizer"] === undefined) {
        out["tokenizer"] = arg;
      } else if (
        ["full", "column", "none"].includes(lower) &&
        out["detail"] === undefined
      ) {
        out["detail"] = arg;
      } else if (out["prefix"] === undefined) {
        out["prefix"] = arg;
      }
    } else if (
      (typeof arg === "number" ||
        typeof arg === "bigint" ||
        Array.isArray(arg) ||
        isSetInstance(arg) ||
        isAllowedPrefixTypedArray(arg)) &&
      out["prefix"] === undefined
    ) {
      out["prefix"] = arg;
    }
  }

  return out;
}

function unwrapFtsCreateCodeModeContainer(rawVal: unknown): unknown {
  if (isMapInstance(rawVal)) {
    return mapToCleanRecord(rawVal);
  }
  let tupleArr: unknown[] | undefined;
  let extraProps: Record<string, unknown> | undefined;

  if (Array.isArray(rawVal)) {
    tupleArr = rawVal;
  } else if (isSetInstance(rawVal)) {
    tupleArr = Array.from(rawVal);
  } else if (isPlainZeroArgObject(rawVal) && isRecord(rawVal)) {
    const tblKey = [
      "tableName",
      "ftsTable",
      "table",
      "table_name",
      "fts_table",
      "tbl",
    ].find((k) => k in rawVal);
    if (tblKey !== undefined) {
      const tblVal = rawVal[tblKey];
      const rest = Object.fromEntries(
        Object.entries(rawVal).filter(([k]) => k !== tblKey),
      );
      const hasRest = Object.keys(rest).length > 0;
      const arr = Array.isArray(tblVal)
        ? tblVal
        : isSetInstance(tblVal)
          ? Array.from(tblVal)
          : undefined;
      if (arr !== undefined && (arr.length > 1 || !hasRest)) {
        tupleArr = arr;
        if (hasRest) extraProps = rest;
      } else if (isMapInstance(tblVal)) {
        const mapObj = mapToCleanRecord(tblVal);
        return hasRest ? { ...mapObj, ...rest } : mapObj;
      }
    }
  }

  if (tupleArr === undefined) return rawVal;
  const mergeExtra = (res: unknown): unknown =>
    extraProps !== undefined && isRecord(res) ? { ...res, ...extraProps } : res;
  if (tupleArr.length === 0) return mergeExtra({});
  if (tupleArr.length === 1) {
    const single = tupleArr[0];
    if (isMapInstance(single)) return mergeExtra(mapToCleanRecord(single));
    if (Array.isArray(single) || isSetInstance(single)) {
      return mergeExtra(unwrapFtsCreateCodeModeContainer(single));
    }
    if (isRecord(single)) return mergeExtra(copySafeOwnRegexProps(single));
    return mergeExtra({ tableName: single });
  }
  const combinedArgs =
    extraProps !== undefined && !isRecord(tupleArr[tupleArr.length - 1])
      ? [...tupleArr, extraProps]
      : tupleArr;
  return mergeExtra(mapPositionalFtsCreateTuple(combinedArgs));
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

  const safeVal = copySafeOwnRegexProps(val);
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
