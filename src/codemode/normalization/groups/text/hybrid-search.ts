/**
 * db-mcp - Text Hybrid Search Positional Normalization
 *
 * Normalizes positional arguments for text.hybridSearch / rrfSearch.
 */

import { isArrayBuffer, isRecord } from "../../../../utils/type-guards.js";
import type { PositionalNormalizationState } from "../../types.js";

const VEC_ARRAY_RE = /^\s*\[[\d\s,eE.+-]*\]\s*$/;
const VEC_CSV_RE =
  /^\s*[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?(?:\s*,(?:\s*[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?)?)+\s*$/;
const METRIC_RE =
  /^(cosine|cos|cosine_similarity|cosinesimilarity|cosine_distance|cosinedistance|l2|l2_distance|l2distance|euclidean|euclidean_distance|euclideandistance|dot|dot_product|dotproduct|inner_product|innerproduct|ip|manhattan)$/i;
const SQL_OP_RE =
  /(?:(?:^|[a-zA-Z0-9_"'\])])\s*(?:!=|<>|<=|>=|=|<|>)\s*[a-zA-Z0-9_"'\s(?+-])|\b(?:is\s+(?:not\s+)?(?:null|true|false)\b|(?:not\s+)?in\s*\(|(?:not\s+)?between\s+\S+\s+and\s+\S|(?:not\s+)?(?:like|glob)\s+['"`?])/i;

const HYBRID_REST_KEYS = [
  "vectorColumn", "query", "queryVector", "ftsTable", "metric",
  "limit", "offset", "rrfK", "ftsWeight", "vectorWeight", "conditions",
] as const;

const HYBRID_QUERY_OR_VEC_KEYS = [
  "query", "searchTerm", "search_term", "search", "text", "term",
  "q", "queryVector", "query_vector", "embedding", "vec",
] as const;

const HYBRID_VEC_COL_KEYS = [
  "vectorColumn", "vector_column", "vectorCol", "vecCol", "embeddingColumn",
  "vecColumn", "column", "columnName", "col",
] as const;

const HYBRID_COL_OR_FTS_KEYS = [
  ...HYBRID_VEC_COL_KEYS,
  "ftsTable", "fts_table", "fts", "ftsIndex",
] as const;

const HYBRID_TRAILING_VEC_COL_KEYS = [...HYBRID_VEC_COL_KEYS, "field"] as const;

interface HybridAssignState {
  mapping: string[];
  assignedVectorColumn: boolean;
  assignedQuery: boolean;
  assignedQueryVector: boolean;
  assignedFtsTable: boolean;
  assignedMetric: boolean;
  assignedLimit: boolean;
  assignedOffset: boolean;
  assignedRrfK: boolean;
  assignedFtsWeight: boolean;
  assignedVectorWeight: boolean;
  assignedConditions: boolean;
}

function isHybridSearchMethod(
  methodName: string,
  scopedKey: string | undefined,
): boolean {
  return (
    methodName === "hybridSearch" ||
    scopedKey === "text.hybridSearch" ||
    methodName === "hybrid" ||
    scopedKey === "text.hybrid" ||
    methodName === "rrfSearch" ||
    scopedKey === "text.rrfSearch" ||
    methodName === "rrf" ||
    scopedKey === "text.rrf"
  );
}

function isVectorLikeArg(v: unknown): boolean {
  if (
    Array.isArray(v) &&
    (v.length === 0 || typeof v[0] !== "object" || v[0] === null)
  ) {
    return true;
  }
  if (
    v instanceof Set ||
    Object.prototype.toString.call(v) === "[object Set]" ||
    ArrayBuffer.isView(v) ||
    isArrayBuffer(v)
  ) {
    return true;
  }
  return (
    typeof v === "string" &&
    (VEC_ARRAY_RE.test(v) || (v.includes(",") && VEC_CSV_RE.test(v)))
  );
}

function isMetricLikeArg(v: unknown): boolean {
  return (
    typeof v === "string" &&
    METRIC_RE.test(v.trim().replace(/^["'`]+|["'`]+$/g, ""))
  );
}

function isSqlConditionLikeArg(v: unknown): boolean {
  if (typeof v !== "string") return false;
  const trimmed = v.trim();
  if (
    (trimmed.startsWith("[") &&
      trimmed.endsWith("]") &&
      trimmed.includes("{")) ||
    (trimmed.startsWith("{") && trimmed.endsWith("}"))
  ) {
    return true;
  }
  return !/[;]|--|\/\*/.test(v) && SQL_OP_RE.test(v);
}

function isNumericStringArg(v: unknown): boolean {
  if (typeof v !== "string") return false;
  const trimmed = v.trim();
  return (
    trimmed !== "" && !/^0[xbo]/i.test(trimmed) && Number.isFinite(Number(trimmed))
  );
}

function hasHybridQueryOrVecOpt(v: unknown): boolean {
  return isRecord(v) && HYBRID_QUERY_OR_VEC_KEYS.some((k) => k in v);
}

function hasHybridColOrFtsOpt(v: unknown): boolean {
  return isRecord(v) && HYBRID_COL_OR_FTS_KEYS.some((k) => k in v);
}

function hasHybridTrailingVecColOpt(v: unknown): boolean {
  return isRecord(v) && HYBRID_TRAILING_VEC_COL_KEYS.some((k) => k in v);
}

function combineHybridIdent(schema: string, rawTbl: string): string {
  if (
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTbl) ||
    /^["'`[].*["'`\]]$/.test(rawTbl)
  ) {
    return `${schema}.${rawTbl}`;
  }
  return `"${schema}"."${rawTbl.replace(/"/g, '""')}"`;
}

function preprocessHybridSchemaArgs(args: unknown[]): unknown[] {
  if (
    args.length < 3 ||
    typeof args[0] !== "string" ||
    typeof args[1] !== "string" ||
    isVectorLikeArg(args[1]) ||
    isMetricLikeArg(args[1]) ||
    isSqlConditionLikeArg(args[1]) ||
    isNumericStringArg(args[1])
  ) {
    return args;
  }

  const cleanArg0 = args[0]
    .trim()
    .replace(/^["'`[]|["'`\]]$/g, "")
    .trim();
  const rawTbl = args[1].trim();
  const cleanArg1 = rawTbl.replace(/^["'`[]|["'`\]]$/g, "").trim();
  const isMainOrTemp = ["main", "temp"].includes(cleanArg0.toLowerCase());
  const isSecondMainOrTemp = ["main", "temp"].includes(cleanArg1.toLowerCase());
  const isSchemaId =
    cleanArg0 !== "" && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0);

  const hasTypedTail =
    isSchemaId &&
    ((args.length === 3 &&
      hasHybridColOrFtsOpt(args[2]) &&
      hasHybridQueryOrVecOpt(args[2])) ||
      (args.length === 4 &&
        typeof args[2] === "string" &&
        hasHybridQueryOrVecOpt(args[3])) ||
      (args.length >= 5 &&
        typeof args[2] === "string" &&
        typeof args[3] === "string" &&
        isVectorLikeArg(args[4])));

  if (cleanArg1 !== "" && !isSecondMainOrTemp && (isMainOrTemp || hasTypedTail)) {
    return [combineHybridIdent(cleanArg0, rawTbl), ...args.slice(2)];
  }
  if (
    !isMainOrTemp &&
    isSecondMainOrTemp &&
    cleanArg0 !== "" &&
    !cleanArg0.includes(".")
  ) {
    return [combineHybridIdent(cleanArg1, args[0].trim()), ...args.slice(2)];
  }
  return args;
}

function markHybridAssigned(s: HybridAssignState, slot: string): void {
  s.mapping.push(slot);
  if (slot === "vectorColumn") s.assignedVectorColumn = true;
  else if (slot === "query") s.assignedQuery = true;
  else if (slot === "queryVector") s.assignedQueryVector = true;
  else if (slot === "ftsTable") s.assignedFtsTable = true;
  else if (slot === "metric") s.assignedMetric = true;
  else if (slot === "limit") s.assignedLimit = true;
  else if (slot === "offset") s.assignedOffset = true;
  else if (slot === "rrfK") s.assignedRrfK = true;
  else if (slot === "ftsWeight") s.assignedFtsWeight = true;
  else if (slot === "vectorWeight") s.assignedVectorWeight = true;
  else if (slot === "conditions") s.assignedConditions = true;
}

function assignHybridNumericArg(
  s: HybridAssignState,
  arg: number | bigint | string,
): void {
  const numVal =
    typeof arg === "number"
      ? arg
      : typeof arg === "bigint"
        ? Number(arg)
        : Number(arg.trim());
  if (
    !s.assignedFtsWeight &&
    !Number.isInteger(numVal) &&
    numVal >= 0 &&
    numVal <= 1
  ) {
    markHybridAssigned(s, "ftsWeight");
  } else if (
    s.assignedFtsWeight &&
    !s.assignedVectorWeight &&
    numVal >= 0 &&
    numVal <= 1
  ) {
    markHybridAssigned(s, "vectorWeight");
  } else if (!s.assignedLimit) {
    markHybridAssigned(s, "limit");
  } else if (!s.assignedOffset && (numVal === 0 || s.assignedRrfK)) {
    markHybridAssigned(s, "offset");
  } else if (!s.assignedRrfK) {
    markHybridAssigned(s, "rrfK");
  } else if (!s.assignedFtsWeight) {
    markHybridAssigned(s, "ftsWeight");
  } else if (!s.assignedVectorWeight) {
    markHybridAssigned(s, "vectorWeight");
  } else {
    markHybridAssigned(s, "offset");
  }
}

function assignHybridStringArg(
  s: HybridAssignState,
  arg: string,
  hasAnyVectorArg: boolean,
  hasTrailingVecColOpt: boolean,
  hasTrailingQueryOrVecOpt: boolean,
  nonConditionStringCount: number,
  remainingHasVector: boolean,
): void {
  if (
    isMetricLikeArg(arg) &&
    !s.assignedMetric &&
    hasAnyVectorArg &&
    (s.assignedQuery || s.assignedQueryVector)
  ) {
    markHybridAssigned(s, "metric");
  } else if (
    isSqlConditionLikeArg(arg) &&
    !s.assignedConditions &&
    (s.assignedQuery || (s.assignedVectorColumn && !remainingHasVector))
  ) {
    markHybridAssigned(s, "conditions");
  } else if (
    !s.assignedVectorColumn &&
    !hasTrailingVecColOpt &&
    (hasAnyVectorArg || hasTrailingQueryOrVecOpt || nonConditionStringCount >= 2)
  ) {
    markHybridAssigned(s, "vectorColumn");
  } else if (!s.assignedQuery) {
    markHybridAssigned(s, "query");
  } else if (isMetricLikeArg(arg) && !s.assignedMetric) {
    markHybridAssigned(s, "metric");
  } else if (isSqlConditionLikeArg(arg) && !s.assignedConditions) {
    markHybridAssigned(s, "conditions");
  } else if (!s.assignedFtsTable) {
    markHybridAssigned(s, "ftsTable");
  } else if (!s.assignedMetric) {
    markHybridAssigned(s, "metric");
  } else {
    markHybridAssigned(s, "conditions");
  }
}

interface HybridTailContext {
  hasAnyVectorArg: boolean;
  hasTrailingVecColOpt: boolean;
  hasTrailingQueryOrVecOpt: boolean;
  nonConditionStringCount: number;
}

function assignHybridArg(
  s: HybridAssignState,
  arg: unknown,
  ctx: HybridTailContext,
  remainingHasVector: boolean,
): void {
  if (arg === undefined) {
    const nextSlot = HYBRID_REST_KEYS.find((k) => !s.mapping.includes(k));
    if (nextSlot !== undefined) markHybridAssigned(s, nextSlot);
    return;
  }
  if (isVectorLikeArg(arg) && !s.assignedQueryVector) {
    markHybridAssigned(s, "queryVector");
    return;
  }
  if (
    Array.isArray(arg) &&
    arg.length > 0 &&
    isRecord(arg[0]) &&
    !s.assignedConditions
  ) {
    markHybridAssigned(s, "conditions");
    return;
  }
  if (
    typeof arg === "number" ||
    typeof arg === "bigint" ||
    ((s.assignedQuery || s.assignedQueryVector) && isNumericStringArg(arg))
  ) {
    if (
      typeof arg === "number" ||
      typeof arg === "bigint" ||
      typeof arg === "string"
    ) {
      assignHybridNumericArg(s, arg);
    }
    return;
  }
  if (typeof arg === "string") {
    assignHybridStringArg(
      s,
      arg,
      ctx.hasAnyVectorArg,
      ctx.hasTrailingVecColOpt,
      ctx.hasTrailingQueryOrVecOpt,
      ctx.nonConditionStringCount,
      remainingHasVector,
    );
    return;
  }
  if (isRecord(arg)) {
    markHybridAssigned(s, "conditions");
    return;
  }
  markHybridAssigned(s, !s.assignedQueryVector ? "queryVector" : "conditions");
}

function resolveHybridMapping(
  args: unknown[],
  result: Record<string, unknown>,
): string[] {
  const lastArg = args[args.length - 1];
  const ctx: HybridTailContext = {
    hasTrailingVecColOpt: hasHybridTrailingVecColOpt(lastArg),
    hasTrailingQueryOrVecOpt: hasHybridQueryOrVecOpt(lastArg),
    hasAnyVectorArg: args.slice(1).some(isVectorLikeArg),
    nonConditionStringCount: args
      .slice(1)
      .filter(
        (v) =>
          typeof v === "string" &&
          !isVectorLikeArg(v) &&
          !isMetricLikeArg(v) &&
          !isSqlConditionLikeArg(v) &&
          !isNumericStringArg(v),
      ).length,
  };

  const s: HybridAssignState = {
    mapping: ["table"],
    assignedVectorColumn: false,
    assignedQuery: false,
    assignedQueryVector: false,
    assignedFtsTable: false,
    assignedMetric: false,
    assignedLimit: false,
    assignedOffset: false,
    assignedRrfK: false,
    assignedFtsWeight: false,
    assignedVectorWeight: false,
    assignedConditions: false,
  };

  for (let i = 1; i < args.length; i++) {
    assignHybridArg(
      s,
      args[i],
      ctx,
      args.slice(i + 1).some(isVectorLikeArg),
    );
  }

  if (s.assignedVectorColumn) {
    Object.defineProperty(result, "_positionalVectorColumn", {
      value: true,
      enumerable: false,
      configurable: true,
    });
  }
  return s.mapping;
}

export function normalizeTextHybridSearch(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  if (!isHybridSearchMethod(methodName, scopedKey) || state.args.length < 2) {
    return undefined;
  }

  const args = preprocessHybridSchemaArgs(state.args);
  state.args = args;
  state.effectiveParamMapping = resolveHybridMapping(args, state.result);
  return undefined;
}
