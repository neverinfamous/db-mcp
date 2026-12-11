/**
 * Direct MCP Validation Schema for `sqlite_vector_search`
 *
 * Cycle-free (zero imports from `codemode/` or `tools/`), strictly validates
 * literal Direct MCP payloads without Code Mode container/wrapper heuristics.
 */

import { z } from "zod";
import { isPlainZeroArgObject } from "../../../../utils/type-guards.js";
import { setSafeOwnProp } from "../../../sqlite-helpers.js";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { resolveAliasesMoved } from "../../types.js";
import { normalizeConditions, WhereConditionSchema } from "../where.js";
import {
  cleanupStrictVectorRecord,
  INVALID_VECTOR_INPUT,
} from "./helpers-strict.js";
import {
  applyDirectLiteralTableScope,
  coerceDirectOptionalBoolean,
  coerceDirectOptionalInt,
  coerceDirectOptionalNumber,
  coerceDirectReturnColumns,
  coerceDirectVectorValues,
  hasInvalidDirectInputValue,
  normalizeDirectVectorMetric,
  validateDirectRootContainer,
} from "./direct-strict-guards.js";

export const VECTOR_SEARCH_ALIASES: Record<string, string> = {
  tableName: "table",
  table_name: "table",
  name: "table",
  tbl: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
  vectorCol: "vectorColumn",
  vector_column: "vectorColumn",
  vecCol: "vectorColumn",
  vec_col: "vectorColumn",
  embeddingColumn: "vectorColumn",
  embedding_column: "vectorColumn",
  embeddingCol: "vectorColumn",
  embedding_col: "vectorColumn",
  vecColumn: "vectorColumn",
  vec_column: "vectorColumn",
  column: "vectorColumn",
  col: "vectorColumn",
  vector: "queryVector",
  vec: "queryVector",
  embedding: "queryVector",
  query_vector: "queryVector",
  query: "queryVector",
  distanceMetric: "metric",
  similarityMetric: "metric",
  distance_metric: "metric",
  similarity_metric: "metric",
  topK: "limit",
  top_k: "limit",
  k: "limit",
  top: "limit",
  maxResults: "limit",
  max_results: "limit",
  maxRows: "limit",
  max_rows: "limit",
  selectColumns: "returnColumns",
  select_columns: "returnColumns",
  return_columns: "returnColumns",
  columns: "returnColumns",
  cols: "returnColumns",
  fields: "returnColumns",
  columnNames: "returnColumns",
  column_names: "returnColumns",
  select: "returnColumns",
  condition: "conditions",
  filter: "conditions",
  where: "whereClause",
  where_clause: "whereClause",
  min_similarity: "minSimilarity",
  similarityThreshold: "minSimilarity",
  similarity_threshold: "minSimilarity",
  threshold: "minSimilarity",
  max_distance: "maxDistance",
  distanceThreshold: "maxDistance",
  distance_threshold: "maxDistance",
  maxDist: "maxDistance",
  max_dist: "maxDistance",
  include_vector: "includeVector",
  returnVector: "includeVector",
  return_vector: "includeVector",
  withVector: "includeVector",
  with_vector: "includeVector",
};

const DIRECT_SEARCH_BINARY_KEYS: ReadonlySet<string> = new Set([
  "queryVector",
  "vector",
  "vec",
  "embedding",
  "query_vector",
  "query",
]);

const DIRECT_SEARCH_NULLABLE_OPTIONALS = [
  "vectorColumn",
  "metric",
  "limit",
  "conditions",
  "whereClause",
  "minSimilarity",
  "maxDistance",
  "returnColumns",
  "includeVector",
] as const;

function isBlankSearchConditionsValue(val: unknown): boolean {
  if (typeof val === "string") return val.trim() === "";
  if (Array.isArray(val)) return val.length === 0;
  if (isPlainZeroArgObject(val)) return Object.keys(val).length === 0;
  return false;
}

function normalizeDirectSearchConditionsField(
  out: Record<string, unknown>,
): boolean {
  if (typeof out["conditions"] !== "string") {
    return true;
  }
  const trimmed = out["conditions"].trim();
  const isJsonCond =
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"));
  if (isJsonCond) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        hasInvalidDirectInputValue(parsed, { allowedBinaryKeys: new Set() })
      ) {
        return false;
      }
    } catch {
      // Invalid JSON string fails OptionalDirectConditionsSchema
    }
    return true;
  }
  if (
    trimmed !== "" &&
    /(?:[=<>!]+|\s(?:is|not|in|like|glob|between|and|or)\s)/i.test(
      trimmed,
    ) &&
    out["whereClause"] === undefined
  ) {
    out["whereClause"] = out["conditions"];
    Reflect.deleteProperty(out, "conditions");
  }
  return true;
}

const DIRECT_SEARCH_EMPTY_CANONICAL_KEYS = [
  "table",
  "schema",
  "vectorColumn",
  "queryVector",
  "metric",
  "limit",
  "conditions",
  "whereClause",
  "minSimilarity",
  "maxDistance",
  "returnColumns",
  "includeVector",
] as const;

function preprocessDirectSearchParams(val: unknown): unknown {
  const checked = validateDirectRootContainer(
    val,
    VECTOR_SEARCH_ALIASES,
    DIRECT_SEARCH_EMPTY_CANONICAL_KEYS,
    DIRECT_SEARCH_BINARY_KEYS,
  );
  if (checked.kind === "passthrough") return checked.value;

  const rawCopy: Record<string, unknown> = {};
  for (const k in checked.record) {
    if (!Object.hasOwn(checked.record, k)) continue;
    setSafeOwnProp(rawCopy, k, checked.record[k]);
  }
  const rawWhere = rawCopy["where"];
  if (
    rawWhere !== undefined &&
    rawWhere !== null &&
    (Array.isArray(rawWhere) || isPlainZeroArgObject(rawWhere))
  ) {
    if (
      "conditions" in rawCopy &&
      isBlankSearchConditionsValue(rawCopy["conditions"])
    ) {
      return INVALID_VECTOR_INPUT;
    }
    if (
      rawCopy["conditions"] === undefined &&
      rawCopy["whereClause"] === undefined
    ) {
      rawCopy["conditions"] = rawWhere;
      Reflect.deleteProperty(rawCopy, "where");
    }
  }

  const moved = resolveAliasesMoved(rawCopy, VECTOR_SEARCH_ALIASES);
  if (!isPlainZeroArgObject(moved)) return moved;

  const scoped = applyDirectLiteralTableScope(moved, "table");
  const cleaned = cleanupStrictVectorRecord(scoped, VECTOR_SEARCH_ALIASES);
  if (!isPlainZeroArgObject(cleaned)) return cleaned;

  for (const optKey of DIRECT_SEARCH_NULLABLE_OPTIONALS) {
    if (cleaned[optKey] === null) {
      Reflect.deleteProperty(cleaned, optKey);
    }
  }

  if (!normalizeDirectSearchConditionsField(cleaned)) {
    return INVALID_VECTOR_INPUT;
  }

  return cleaned;
}

const OptionalDirectConditionsSchema = z.preprocess(
  (val: unknown) => (val === undefined ? undefined : normalizeConditions(val)),
  z
    .array(WhereConditionSchema)
    .min(1, "conditions cannot be empty")
    .optional(),
);

export const VectorSearchDirectPostPreprocessSchema = z
  .object({
    table: z.string().describe("Table name"),
    vectorColumn: z.preprocess(
      (val: unknown) => (val === null ? undefined : val),
      z
        .string()
        .optional()
        .default("vector")
        .describe("Vector column name (default: 'vector')"),
    ),
    queryVector: z.preprocess(
      coerceDirectVectorValues,
      z.array(z.number()).min(1).describe("Query vector"),
    ),
    metric: z
      .preprocess(
        normalizeDirectVectorMetric,
        z.enum(["cosine", "euclidean", "dot"]).optional().default("cosine"),
      )
      .describe("Distance metric"),
    limit: z.preprocess(
      coerceDirectOptionalInt,
      z
        .number()
        .int()
        .min(1)
        .max(100)
        .optional()
        .default(10)
        .describe("Max results"),
    ),
    conditions: OptionalDirectConditionsSchema.describe(
      "Optional WHERE conditions",
    ),
    whereClause: z.preprocess(
      (val: unknown) => (val === null ? undefined : val),
      z
        .string()
        .trim()
        .min(1, "whereClause cannot be empty")
        .optional()
        .describe("Deprecated: Use conditions instead"),
    ),
    minSimilarity: z.preprocess(
      coerceDirectOptionalNumber,
      z.number().optional().describe("Minimum similarity threshold"),
    ),
    maxDistance: z.preprocess(
      coerceDirectOptionalNumber,
      z.number().optional().describe("Maximum distance threshold"),
    ),
    returnColumns: z.preprocess(
      coerceDirectReturnColumns,
      z
        .array(z.string().trim().min(1))
        .min(1)
        .optional()
        .describe("Columns to return (default: all)"),
    ),
    includeVector: z.preprocess(
      coerceDirectOptionalBoolean,
      z
        .boolean()
        .optional()
        .default(false)
        .describe("Include vector in returned rows"),
    ),
  })
  .strict();

/** Strict Direct MCP validation schema for `sqlite_vector_search`. */
export const VectorSearchDirectValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessDirectSearchParams,
    INVALID_VECTOR_INPUT,
    VectorSearchDirectPostPreprocessSchema,
  );
