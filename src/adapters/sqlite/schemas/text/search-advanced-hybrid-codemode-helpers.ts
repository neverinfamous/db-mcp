/**
 * Cycle-Free Code Mode Container, Positional Tuple, & Dirty-Value Helpers
 * for `sqlite_advanced_search` and `sqlite_hybrid_search`
 *
 * Replaces `tools/text/helpers.ts` imports in schema preprocessors to avoid
 * `schemas/text -> tools/text` static ESM circular dependencies.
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
} from "./regex-codemode-helpers.js";
import { copySafeOwnRegexProps } from "./regex-direct-preprocess.js";
import {
  isNumericLikeArg,
  isTrailingOptionsObject,
  isWhereStringLocal,
} from "./replace-trim-codemode-helpers.js";
import {
  isBigIntTypedArray,
  isBinaryBufferOrView,
  isNumericTypedArray,
} from "./search-helpers.js";

const VEC_ARRAY_RE = /^\s*\[[\d\s,eE.+-]*\]\s*$/;
const VEC_CSV_RE =
  /^\s*[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?(?:\s*,(?:\s*[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?)?)+\s*$/;

const HYBRID_VECTOR_KEYS = new Set<string>([
  "queryVector", "query_vector", "embedding", "vec", "vector",
]);

const ADVANCED_OPTION_KEYS = new Set<string>([
  "table", "tableName", "table_name", "name", "tbl",
  "schema", "database", "db", "alias",
  "column", "columnName", "column_name", "col", "field",
  "columns", "columnNames", "column_names", "cols", "fields",
  "searchTerm", "search_term", "query", "search", "term", "q", "text", "value",
  "techniques", "technique", "methods", "method",
  "fuzzyThreshold", "fuzzy_threshold", "threshold",
  "minSimilarity", "min_similarity", "similarityThreshold", "similarity_threshold",
  "includeFacets", "include_facets", "facets", "returnFacets", "return_facets",
  "conditions", "condition", "filter", "whereClause", "where_clause", "where",
  "limit", "maxResults", "max_results", "maxRows", "max_rows", "topK", "top_k",
  "offset", "skip",
]);

const HYBRID_OPTION_KEYS = new Set<string>([
  "table", "tableName", "table_name", "name", "tbl",
  "schema", "database", "db", "alias",
  "query", "searchTerm", "search_term", "search", "text", "term", "q",
  "vectorColumn", "vector_column", "vectorCol", "vector_col",
  "vecCol", "vec_col", "embeddingColumn", "embedding_column",
  "vecColumn", "vec_column", "column", "columnName", "column_name", "col", "field",
  "columns", "columnNames", "column_names", "cols", "fields",
  "queryVector", "query_vector", "embedding", "vec", "vector",
  "ftsTable", "fts_table", "fts", "ftsIndex", "fts_index",
  "metric", "distanceMetric", "distance_metric", "similarityMetric", "similarity_metric",
  "rrfK", "rrf_k", "k",
  "ftsWeight", "fts_weight", "textWeight", "text_weight",
  "vectorWeight", "vector_weight", "vecWeight", "vec_weight",
  "embeddingWeight", "embedding_weight",
  "conditions", "condition", "filter", "whereClause", "where_clause", "where",
  "limit", "maxResults", "max_results", "maxRows", "max_rows", "topK", "top_k",
  "offset", "skip",
]);

const isVectorDataValue = (val: unknown): boolean =>
  isNumericTypedArray(val) ||
  isBigIntTypedArray(val) ||
  isBinaryBufferOrView(val) ||
  (Array.isArray(val) &&
    (val.length === 0 || typeof val[0] !== "object" || val[0] === null)) ||
  isSetInstance(val) ||
  (typeof val === "string" &&
    (VEC_ARRAY_RE.test(val) || (val.includes(",") && VEC_CSV_RE.test(val))));

const isHybridMetricString = (val: unknown): boolean =>
  typeof val === "string" &&
  /^(cosine|cos|cosine_similarity|cosinesimilarity|cosine_distance|cosinedistance|l2|l2_distance|l2distance|euclidean|euclidean_distance|euclideandistance|dot|dot_product|dotproduct|inner_product|innerproduct|ip|manhattan)$/i.test(
    val.trim().replace(/^["'`]+|["'`]+$/g, ""),
  );

export function hasOwnProtoOrSymbols(obj: object): boolean {
  return hasForbiddenCoreOwnKeys(obj);
}

/**
 * Cycle-safe check for non-plain JS objects, Symbols, functions, sparse arrays,
 * cycles (`WeakSet`), extra container properties, and own `__proto__`/`constructor`/`prototype`.
 * When `allowVectorSlots` is true, permits numeric/BigInt TypedArrays and binary buffers
 * strictly inside hybrid vector slots.
 */
function hasCodeModeDirtySearchArrayOrSet(
  val: readonly unknown[] | Set<unknown>,
  allowVectorSlots: boolean,
  seen: WeakSet<object>,
): boolean {
  const isArr = Array.isArray(val);
  if (hasExtraContainerProperties(val, isArr)) return true;
  seen.add(val);
  try {
    if (isArr) {
      for (let i = 0; i < val.length; i++) {
        if (
          !Object.hasOwn(val, String(i)) ||
          hasCodeModeDirtySearchValue(val[i], allowVectorSlots, seen)
        ) {
          return true;
        }
      }
      return false;
    }
    for (const item of val) {
      if (hasCodeModeDirtySearchValue(item, allowVectorSlots, seen)) {
        return true;
      }
    }
    return false;
  } finally {
    seen.delete(val);
  }
}

function hasCodeModeDirtySearchMapOrRecord(
  val: Map<unknown, unknown> | Record<string, unknown>,
  allowVectorSlots: boolean,
  seen: WeakSet<object>,
): boolean {
  if (isMapInstance(val)) {
    if (hasExtraContainerProperties(val, false)) return true;
    seen.add(val);
    try {
      for (const [k, v] of val.entries()) {
        const allowVec = allowVectorSlots && HYBRID_VECTOR_KEYS.has(String(k));
        if (
          typeof k === "symbol" ||
          typeof k === "function" ||
          (typeof k === "object" && k !== null) ||
          FORBIDDEN_CORE_OWN_KEYS.has(String(k)) ||
          (allowVec
            ? !isAllowedVectorVal(v, seen)
            : hasCodeModeDirtySearchValue(v, allowVectorSlots, seen))
        ) {
          return true;
        }
      }
      return false;
    } finally {
      seen.delete(val);
    }
  }
  seen.add(val);
  try {
    for (const [k, v] of Object.entries(val)) {
      const allowVec = allowVectorSlots && HYBRID_VECTOR_KEYS.has(k);
      if (
        allowVec
          ? !isAllowedVectorVal(v, seen)
          : hasCodeModeDirtySearchValue(v, allowVectorSlots, seen)
      ) {
        return true;
      }
    }
    return false;
  } finally {
    seen.delete(val);
  }
}

export function hasCodeModeDirtySearchValue(
  val: unknown,
  allowVectorSlots: boolean,
  seen = new WeakSet(),
): boolean {
  if (val === null || val === undefined) return false;
  if (typeof val === "symbol" || typeof val === "function") return true;
  if (typeof val !== "object") return false;
  if (seen.has(val) || hasForbiddenCoreOwnKeys(val)) return true;
  if (isNonPlainObject(val)) return true;
  if (Array.isArray(val) || isSetInstance(val)) {
    return hasCodeModeDirtySearchArrayOrSet(val, allowVectorSlots, seen);
  }
  if (isMapInstance(val) || isRecord(val)) {
    return hasCodeModeDirtySearchMapOrRecord(val, allowVectorSlots, seen);
  }
  return false;
}

function isAllowedVectorVal(val: unknown, seen: WeakSet<object>): boolean {
  if (
    isNumericTypedArray(val) ||
    isBigIntTypedArray(val) ||
    isBinaryBufferOrView(val)
  ) {
    if (typeof val !== "object" || val === null) return false;
    return (
      !hasForbiddenCoreOwnKeys(val) && !hasExtraContainerProperties(val, true)
    );
  }
  return !hasCodeModeDirtySearchValue(val, false, seen);
}

function mapPositionalAdvancedTuple(args: unknown[]): Record<string, unknown> {
  const last = args[args.length - 1];
  const hasTrailingOpts =
    args.length >= 2 && isTrailingOptionsObject(last, ADVANCED_OPTION_KEYS);
  const posArgs = hasTrailingOpts ? args.slice(0, -1) : args;
  const out: Record<string, unknown> = hasTrailingOpts
    ? copySafeOwnRegexProps(last)
    : {};

  if (posArgs[0] !== undefined && out["table"] === undefined) {
    out["table"] = posArgs[0];
  }
  if (posArgs[1] !== undefined && out["column"] === undefined) {
    out["column"] = posArgs[1];
  }
  if (posArgs[2] !== undefined && out["searchTerm"] === undefined) {
    out["searchTerm"] = posArgs[2];
  }

  for (let i = 3; i < posArgs.length; i++) {
    const arg = posArgs[i];
    if (arg === undefined || arg === null) continue;
    if (Array.isArray(arg) || isSetInstance(arg)) {
      if (
        Array.isArray(arg) &&
        arg.length > 0 &&
        isRecord(arg[0]) &&
        out["conditions"] === undefined
      ) {
        out["conditions"] = arg;
      } else if (out["techniques"] === undefined) {
        out["techniques"] = arg;
      }
    } else if (typeof arg === "boolean" && out["includeFacets"] === undefined) {
      out["includeFacets"] = arg;
    } else if (isNumericLikeArg(arg)) {
      const n = Number(arg);
      if (out["fuzzyThreshold"] === undefined && (n < 1 || !Number.isInteger(n))) {
        out["fuzzyThreshold"] = arg;
      } else if (out["limit"] === undefined) {
        out["limit"] = arg;
      } else if (out["offset"] === undefined) {
        out["offset"] = arg;
      }
    } else if (typeof arg === "string") {
      if (isWhereStringLocal(arg) && out["conditions"] === undefined) {
        out["conditions"] = arg;
      } else if (out["techniques"] === undefined) {
        out["techniques"] = arg;
      } else if (out["conditions"] === undefined) {
        out["conditions"] = arg;
      }
    } else if (isRecord(arg) && out["conditions"] === undefined) {
      out["conditions"] = arg;
    }
  }
  return out;
}

function mapPositionalHybridTuple(args: unknown[]): Record<string, unknown> {
  const last = args[args.length - 1];
  const hasTrailingOpts =
    args.length >= 2 && isTrailingOptionsObject(last, HYBRID_OPTION_KEYS);
  const posArgs = hasTrailingOpts ? args.slice(0, -1) : args;
  const out: Record<string, unknown> = hasTrailingOpts
    ? copySafeOwnRegexProps(last)
    : {};

  if (posArgs[0] !== undefined && out["table"] === undefined) {
    out["table"] = posArgs[0];
  }
  for (let i = 1; i < posArgs.length; i++) {
    const arg = posArgs[i];
    if (arg === undefined || arg === null) continue;
    if (isVectorDataValue(arg) && out["queryVector"] === undefined) {
      out["queryVector"] = arg;
    } else if (
      Array.isArray(arg) &&
      arg.length > 0 &&
      isRecord(arg[0]) &&
      out["conditions"] === undefined
    ) {
      out["conditions"] = arg;
    } else if (typeof arg === "number" || typeof arg === "bigint") {
      const n = typeof arg === "bigint" ? Number(arg) : arg;
      if (
        out["ftsWeight"] === undefined &&
        !Number.isInteger(n) &&
        n >= 0 &&
        n <= 1
      ) {
        out["ftsWeight"] = arg;
      } else if (
        out["ftsWeight"] !== undefined &&
        out["vectorWeight"] === undefined &&
        n >= 0 &&
        n <= 1
      ) {
        out["vectorWeight"] = arg;
      } else if (out["limit"] === undefined) {
        out["limit"] = arg;
      } else if (out["offset"] === undefined && (n === 0 || out["rrfK"] !== undefined)) {
        out["offset"] = arg;
      } else if (out["rrfK"] === undefined) {
        out["rrfK"] = arg;
      }
    } else if (typeof arg === "string") {
      if (
        isHybridMetricString(arg) &&
        out["metric"] === undefined &&
        (out["query"] !== undefined || out["queryVector"] !== undefined)
      ) {
        out["metric"] = arg;
      } else if (isWhereStringLocal(arg) && out["conditions"] === undefined) {
        out["conditions"] = arg;
      } else if (out["vectorColumn"] === undefined) {
        out["vectorColumn"] = arg;
      } else if (out["query"] === undefined) {
        out["query"] = arg;
      } else if (out["ftsTable"] === undefined) {
        out["ftsTable"] = arg;
      }
    } else if ((isRecord(arg) || isMapInstance(arg)) && out["conditions"] === undefined) {
      out["conditions"] = arg;
    }
  }
  return out;
}

/**
 * Unwrap top-level or `table:`/`ftsTable:`-wrapped `Array`/`Set`/`Map` inputs
 * for Code Mode `sqlite_advanced_search` and `sqlite_hybrid_search`.
 */
export function unwrapAdvancedHybridContainer(
  params: unknown,
  kind: "advanced" | "hybrid",
): unknown {
  if (isMapInstance(params)) {
    return mapToCleanRecord(params);
  }
  const mapTuple =
    kind === "advanced" ? mapPositionalAdvancedTuple : mapPositionalHybridTuple;
  let tupleArr: unknown[] | undefined;
  let extraProps: Record<string, unknown> | undefined;

  if (Array.isArray(params)) {
    tupleArr = params;
  } else if (isSetInstance(params)) {
    tupleArr = Array.from(params);
  } else if (isPlainZeroArgObject(params) && isRecord(params)) {
    const tblKey = [
      "table",
      "tableName",
      "table_name",
      "ftsTable",
      "fts_table",
      "tbl",
    ].find((k) => k in params);
    if (tblKey !== undefined) {
      const tblVal = params[tblKey];
      const rest = Object.fromEntries(
        Object.entries(params).filter(([k]) => k !== tblKey),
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

  if (tupleArr === undefined) return params;
  const mergeExtra = (res: unknown): unknown =>
    extraProps !== undefined && isRecord(res) ? { ...res, ...extraProps } : res;
  if (tupleArr.length === 0) return mergeExtra({});
  if (tupleArr.length === 1) {
    const single = tupleArr[0];
    if (isMapInstance(single)) return mergeExtra(mapToCleanRecord(single));
    if (Array.isArray(single) || isSetInstance(single)) {
      return mergeExtra(unwrapAdvancedHybridContainer(single, kind));
    }
    if (isRecord(single)) return mergeExtra(copySafeOwnRegexProps(single));
    return mergeExtra({ table: single });
  }
  const combinedArgs =
    extraProps !== undefined && !isRecord(tupleArr[tupleArr.length - 1])
      ? [...tupleArr, extraProps]
      : tupleArr;
  return mergeExtra(mapTuple(combinedArgs));
}
