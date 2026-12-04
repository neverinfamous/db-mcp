/**
 * Preprocessing & Alias Normalization for `sqlite_fts_match_info` (Code Mode).
 *
 * Cycle-free Code Mode preprocessor (no imports from `tools/` or `codemode/`).
 * Unwraps tuple/Map/Set Code Mode payloads, normalizes snake_case and alias keys
 * with canonical-first precedence, derives qualified tables from columns when
 * omitted, strips consumed keys for `.strict()` validation, and rejects
 * non-plain JavaScript objects (while permitting numeric/BigInt TypedArrays
 * for `bm25Weights`).
 */

import {
  hasExtraContainerProperties,
  isRecord,
} from "../../../../utils/type-guards.js";
import { FORBIDDEN_CORE_OWN_KEYS } from "../core/queries-direct-preprocess.js";
import { isNonPlainObject } from "../schema/tables-preprocess.js";
import { isMapInstance, isSetInstance } from "../text/regex-codemode-helpers.js";
import { hasOwnProtoOrSymbols } from "../text/search-advanced-hybrid-codemode-helpers.js";
import { pickAliasValue } from "../text/search-helpers.js";
import {
  isBigIntTypedArray,
  isNumericTypedArray,
  unwrapSingleScalar,
} from "./helpers-and-outputs.js";
import {
  FTS_MATCH_INFO_CONSUMED_KEYS,
  FTS_MATCH_INFO_SNAKE_TO_CAMEL,
  INVALID_FTS_MATCH_INFO_INPUT,
} from "./match-info-direct-preprocess.js";
import { unwrapFtsMatchInfoCodeModeContainer } from "./match-info-unwrap.js";
import {
  normalizeFtsRecordKeys,
  omitFtsKeys,
} from "./rebuild-preprocess.js";
import {
  deriveTableFromQualifiedFtsColumns,
  normalizeFtsColumnsInput,
  omitNullValue,
} from "./search-preprocess.js";

export { INVALID_FTS_MATCH_INFO_INPUT };

const BM25_WEIGHT_KEYS = new Set([
  "bm25Weights",
  "bm25_weights",
  "weights",
  "columnWeights",
  "column_weights",
]);

function isAllowedWeightsTypedArray(val: unknown): boolean {
  return isNumericTypedArray(val) || isBigIntTypedArray(val);
}

function isDirtyWeightsTypedArray(val: unknown): boolean {
  return (
    typeof val === "object" &&
    val !== null &&
    (hasOwnProtoOrSymbols(val) || hasExtraContainerProperties(val, true))
  );
}

function isDirtyMatchInfoMap(
  val: object & Iterable<[unknown, unknown]>,
  seen: WeakSet<object>,
): boolean {
  if (hasExtraContainerProperties(val, false)) return true;
  seen.add(val);
  try {
    for (const [k, v] of val) {
      if (
        typeof k === "symbol" ||
        typeof k === "function" ||
        (typeof k === "object" && k !== null) ||
        FORBIDDEN_CORE_OWN_KEYS.has(String(k))
      ) {
        return true;
      }
      if (
        typeof k === "string" &&
        BM25_WEIGHT_KEYS.has(k) &&
        isAllowedWeightsTypedArray(v)
      ) {
        if (isDirtyWeightsTypedArray(v)) return true;
        continue;
      }
      if (hasInvalidFtsMatchInfoValue(v, seen)) return true;
    }
    return false;
  } finally {
    seen.delete(val);
  }
}

function isDirtyMatchInfoSet(
  val: object & Iterable<unknown>,
  seen: WeakSet<object>,
): boolean {
  if (hasExtraContainerProperties(val, false)) return true;
  seen.add(val);
  try {
    for (const item of val) {
      if (hasInvalidFtsMatchInfoValue(item, seen)) return true;
    }
    return false;
  } finally {
    seen.delete(val);
  }
}

function isDirtyMatchInfoArray(val: unknown[], seen: WeakSet<object>): boolean {
  if (hasExtraContainerProperties(val, true)) return true;
  seen.add(val);
  try {
    for (let i = 0; i < val.length; i++) {
      if (
        !Object.hasOwn(val, String(i)) ||
        hasInvalidFtsMatchInfoValue(val[i], seen)
      ) {
        return true;
      }
    }
    return false;
  } finally {
    seen.delete(val);
  }
}

function isDirtyMatchInfoRecord(
  val: Record<string, unknown>,
  seen: WeakSet<object>,
): boolean {
  seen.add(val);
  try {
    for (const [k, v] of Object.entries(val)) {
      if (BM25_WEIGHT_KEYS.has(k) && isAllowedWeightsTypedArray(v)) {
        if (isDirtyWeightsTypedArray(v)) return true;
        continue;
      }
      if (hasInvalidFtsMatchInfoValue(v, seen)) return true;
    }
    return false;
  } finally {
    seen.delete(val);
  }
}

function hasInvalidFtsMatchInfoValue(
  val: unknown,
  seen = new WeakSet(),
): boolean {
  if (val === null || val === undefined) return false;
  if (typeof val === "symbol" || typeof val === "function") return true;
  if (typeof val !== "object") return false;
  if (seen.has(val) || hasOwnProtoOrSymbols(val)) return true;

  if (isMapInstance(val)) return isDirtyMatchInfoMap(val, seen);
  if (isSetInstance(val)) return isDirtyMatchInfoSet(val, seen);
  if (Array.isArray(val)) return isDirtyMatchInfoArray(val, seen);
  if (isNonPlainObject(val)) return true;
  if (isRecord(val)) return isDirtyMatchInfoRecord(val, seen);
  return false;
}

function assignMatchInfoCoreFields(
  normalized: Record<string, unknown>,
  rest: Record<string, unknown>,
): void {
  const rawTable = pickAliasValue(
    unwrapSingleScalar(normalized["table"]),
    unwrapSingleScalar(normalized["tableName"]),
    unwrapSingleScalar(normalized["ftsTable"]),
    unwrapSingleScalar(normalized["name"]),
    unwrapSingleScalar(normalized["tbl"]),
  );
  const schemaVal = omitNullValue(
    pickAliasValue(
      unwrapSingleScalar(normalized["schema"]),
      unwrapSingleScalar(normalized["database"]),
      unwrapSingleScalar(normalized["db"]),
      unwrapSingleScalar(normalized["alias"]),
    ),
  );
  const queryVal = omitNullValue(
    pickAliasValue(
      unwrapSingleScalar(normalized["query"]),
      unwrapSingleScalar(normalized["search"]),
      unwrapSingleScalar(normalized["searchTerm"]),
      unwrapSingleScalar(normalized["term"]),
      unwrapSingleScalar(normalized["q"]),
      unwrapSingleScalar(normalized["text"]),
      unwrapSingleScalar(normalized["match"]),
    ),
  );
  const rawColumns = omitNullValue(
    pickAliasValue(
      normalized["columns"],
      normalized["cols"],
      normalized["columnNames"],
      normalized["column"],
      normalized["col"],
      normalized["field"],
      normalized["fields"],
    ),
  );
  const normalizedCols =
    rawColumns !== undefined ? normalizeFtsColumnsInput(rawColumns) : undefined;
  const derived = deriveTableFromQualifiedFtsColumns(rawTable, normalizedCols);
  const tableVal = omitNullValue(derived.table);
  const columnsVal = omitNullValue(derived.columns);

  if (tableVal !== undefined) rest["table"] = tableVal;
  if (schemaVal !== undefined) rest["schema"] = schemaVal;
  if (queryVal !== undefined) rest["query"] = queryVal;
  if (columnsVal !== undefined) rest["columns"] = columnsVal;
}

function assignMatchInfoOptionFields(
  normalized: Record<string, unknown>,
  rest: Record<string, unknown>,
): void {
  const formatVal = omitNullValue(
    pickAliasValue(
      unwrapSingleScalar(normalized["format"]),
      unwrapSingleScalar(normalized["scoring"]),
      unwrapSingleScalar(normalized["mode"]),
      unwrapSingleScalar(normalized["rankFormat"]),
    ),
  );
  const bm25WeightsVal = omitNullValue(
    pickAliasValue(
      normalized["bm25Weights"],
      normalized["weights"],
      normalized["columnWeights"],
    ),
  );
  const includeRowDataVal = omitNullValue(
    pickAliasValue(
      unwrapSingleScalar(normalized["includeRowData"]),
      unwrapSingleScalar(normalized["includeRow"]),
      unwrapSingleScalar(normalized["returnRowData"]),
      unwrapSingleScalar(normalized["fullRow"]),
    ),
  );
  const limitVal = omitNullValue(
    pickAliasValue(
      unwrapSingleScalar(normalized["limit"]),
      unwrapSingleScalar(normalized["maxResults"]),
      unwrapSingleScalar(normalized["maxRows"]),
      unwrapSingleScalar(normalized["topK"]),
    ),
  );
  const offsetVal = omitNullValue(
    pickAliasValue(
      unwrapSingleScalar(normalized["offset"]),
      unwrapSingleScalar(normalized["skip"]),
    ),
  );

  if (formatVal !== undefined) rest["format"] = formatVal;
  if (bm25WeightsVal !== undefined) rest["bm25Weights"] = bm25WeightsVal;
  if (includeRowDataVal !== undefined) {
    rest["includeRowData"] = includeRowDataVal;
  }
  if (limitVal !== undefined) rest["limit"] = limitVal;
  if (offsetVal !== undefined) rest["offset"] = offsetVal;
}

/** Preprocess `sqlite_fts_match_info` Code Mode input before strict post-preprocess validation. */
export function preprocessFtsMatchInfoInput(rawVal: unknown): unknown {
  if (hasInvalidFtsMatchInfoValue(rawVal)) {
    return INVALID_FTS_MATCH_INFO_INPUT;
  }
  if (rawVal === undefined || rawVal === null) {
    return {};
  }

  const unwrapped = unwrapFtsMatchInfoCodeModeContainer(rawVal);
  if (hasInvalidFtsMatchInfoValue(unwrapped)) {
    return INVALID_FTS_MATCH_INFO_INPUT;
  }
  if (!isRecord(unwrapped)) {
    return unwrapped;
  }

  const normalized = normalizeFtsRecordKeys(
    unwrapped,
    FTS_MATCH_INFO_SNAKE_TO_CAMEL,
  );
  const rest = omitFtsKeys(normalized, FTS_MATCH_INFO_CONSUMED_KEYS);
  assignMatchInfoCoreFields(normalized, rest);
  assignMatchInfoOptionFields(normalized, rest);

  return hasInvalidFtsMatchInfoValue(rest)
    ? INVALID_FTS_MATCH_INFO_INPUT
    : rest;
}
