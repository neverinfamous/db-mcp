/**
 * Direct MCP Validation Schemas for Vector Part 4
 * (`sqlite_vector_count` and `sqlite_vector_stats`)
 *
 * Cycle-free (zero imports from `codemode/` or `tools/`), strictly validates
 * literal Direct MCP payloads without Code Mode container/wrapper heuristics.
 */

import { z } from "zod";
import { isPlainZeroArgObject } from "../../../../utils/type-guards.js";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { resolveAliasesMoved } from "../../types.js";
import { normalizeConditions, WhereConditionSchema } from "../where.js";
import {
  cleanupStrictVectorRecord,
  INVALID_VECTOR_INPUT,
} from "./helpers-strict.js";
import {
  applyDirectLiteralTableScope,
  coerceDirectOptionalInt,
  hasInvalidDirectInputValue,
  validateDirectRootContainer,
} from "./direct-strict-guards.js";

export const VECTOR_COUNT_ALIASES: Record<string, string> = {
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
  dims: "dimensions",
  dimension: "dimensions",
  dim: "dimensions",
  condition: "conditions",
  filter: "conditions",
  where: "whereClause",
  where_clause: "whereClause",
};

export const VECTOR_STATS_ALIASES: Record<string, string> = {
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
  sample: "sampleSize",
  sample_size: "sampleSize",
  limit: "sampleSize",
  maxRows: "sampleSize",
  max_rows: "sampleSize",
  condition: "conditions",
  filter: "conditions",
  where: "whereClause",
  where_clause: "whereClause",
};

// [INVARIANT] Count and Stats parameters have no vector/BLOB inputs in Direct MCP;
// reject TypedArrays/Buffers/DataViews/ArrayBuffers on every field.
const DIRECT_NO_BINARY_KEYS = new Set<string>();

const DIRECT_COUNT_EMPTY_CANONICAL_KEYS = [
  "table",
  "schema",
  "vectorColumn",
  "dimensions",
  "conditions",
  "whereClause",
] as const;

const DIRECT_COUNT_NULLABLE_OPTIONALS = [
  "vectorColumn",
  "dimensions",
  "conditions",
  "whereClause",
] as const;

const DIRECT_STATS_EMPTY_CANONICAL_KEYS = [
  "table",
  "schema",
  "vectorColumn",
  "sampleSize",
  "conditions",
  "whereClause",
] as const;

const DIRECT_STATS_NULLABLE_OPTIONALS = [
  "vectorColumn",
  "sampleSize",
  "conditions",
  "whereClause",
] as const;

function isBlankConditionsValue(val: unknown): boolean {
  if (typeof val === "string") return val.trim() === "";
  if (Array.isArray(val)) return val.length === 0;
  if (isPlainZeroArgObject(val)) return Object.keys(val).length === 0;
  return false;
}

function preprocessDirectCountOrStatsParams(
  val: unknown,
  aliasMap: Record<string, string>,
  emptyCanonicalKeys: readonly string[],
  nullableOptionals: readonly string[],
): unknown {
  const checked = validateDirectRootContainer(
    val,
    aliasMap,
    emptyCanonicalKeys,
    DIRECT_NO_BINARY_KEYS,
  );
  if (checked.kind === "passthrough") return checked.value;

  const rawCopy = Object.fromEntries(Object.entries(checked.record));
  const rawWhere = rawCopy["where"];
  if (
    rawWhere !== undefined &&
    rawWhere !== null &&
    (Array.isArray(rawWhere) || isPlainZeroArgObject(rawWhere))
  ) {
    if (
      "conditions" in rawCopy &&
      isBlankConditionsValue(rawCopy["conditions"])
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

  const moved = resolveAliasesMoved(rawCopy, aliasMap);
  if (!isPlainZeroArgObject(moved)) return moved;

  const scoped = applyDirectLiteralTableScope(moved, "table");
  const cleaned = cleanupStrictVectorRecord(scoped, aliasMap);
  if (!isPlainZeroArgObject(cleaned)) return cleaned;

  const out = Object.fromEntries(Object.entries(cleaned));
  for (const optKey of nullableOptionals) {
    if (out[optKey] === null) {
      Reflect.deleteProperty(out, optKey);
    }
  }

  if (typeof out["conditions"] === "string") {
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
          hasInvalidDirectInputValue(parsed, {
            allowedBinaryKeys: DIRECT_NO_BINARY_KEYS,
          })
        ) {
          return INVALID_VECTOR_INPUT;
        }
      } catch {
        // Invalid JSON string fails OptionalDirectConditionsSchema
      }
    } else if (
      trimmed !== "" &&
      /(?:[=<>!]+|\s+(?:is|not|in|like|glob|between|and|or)\s+)/i.test(
        trimmed,
      ) &&
      out["whereClause"] === undefined
    ) {
      out["whereClause"] = out["conditions"];
      Reflect.deleteProperty(out, "conditions");
    }
  }

  return out;
}

const OptionalDirectConditionsSchema = z.preprocess(
  (val: unknown) => (val === undefined ? undefined : normalizeConditions(val)),
  z
    .array(WhereConditionSchema)
    .min(1, "conditions cannot be empty")
    .optional(),
);

export const VectorCountDirectPostPreprocessSchema = z
  .object({
    table: z.string().describe("Table name"),
    vectorColumn: z
      .string()
      .optional()
      .describe(
        "Vector column name (required if filtering by dimensions and table lacks a dimensions column)",
      ),
    dimensions: z.preprocess(
      coerceDirectOptionalInt,
      z
        .number()
        .int()
        .min(1)
        .optional()
        .describe("Filter by dimension count"),
    ),
    conditions: OptionalDirectConditionsSchema.describe(
      "Optional WHERE conditions",
    ),
    whereClause: z
      .string()
      .trim()
      .min(1, "whereClause cannot be empty")
      .optional()
      .describe("Deprecated: Use conditions instead"),
  })
  .strict();

/** Strict Direct MCP validation schema for `sqlite_vector_count`. */
export const VectorCountDirectValidationSchema = buildValidatedPreprocessSchema(
  (val) =>
    preprocessDirectCountOrStatsParams(
      val,
      VECTOR_COUNT_ALIASES,
      DIRECT_COUNT_EMPTY_CANONICAL_KEYS,
      DIRECT_COUNT_NULLABLE_OPTIONALS,
    ),
  INVALID_VECTOR_INPUT,
  VectorCountDirectPostPreprocessSchema,
);

export const VectorStatsDirectPostPreprocessSchema = z
  .object({
    table: z.string().describe("Table name"),
    vectorColumn: z
      .string()
      .optional()
      .default("vector")
      .describe("Vector column name (default: 'vector')"),
    sampleSize: z
      .preprocess(
        coerceDirectOptionalInt,
        z.number().int().min(1).max(100000).optional().default(100),
      )
      .describe("Sample size for stats calculation"),
    conditions: OptionalDirectConditionsSchema.describe(
      "Optional WHERE conditions",
    ),
    whereClause: z
      .string()
      .trim()
      .min(1, "whereClause cannot be empty")
      .optional()
      .describe("Deprecated: Use conditions instead"),
  })
  .strict();

/** Strict Direct MCP validation schema for `sqlite_vector_stats`. */
export const VectorStatsDirectValidationSchema = buildValidatedPreprocessSchema(
  (val) =>
    preprocessDirectCountOrStatsParams(
      val,
      VECTOR_STATS_ALIASES,
      DIRECT_STATS_EMPTY_CANONICAL_KEYS,
      DIRECT_STATS_NULLABLE_OPTIONALS,
    ),
  INVALID_VECTOR_INPUT,
  VectorStatsDirectPostPreprocessSchema,
);
