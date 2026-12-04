/**
 * Direct MCP Validation Schemas for Vector Part 5
 * (`sqlite_vector_dimensions` and `sqlite_vector_normalize`)
 *
 * Cycle-free (zero imports from `codemode/` or `tools/`), strictly validates
 * literal Direct MCP payloads without Code Mode container/wrapper heuristics.
 */

import { z } from "zod";
import { isPlainZeroArgObject } from "../../../../utils/type-guards.js";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  coerceNumberArray,
  isBinaryBufferOrView,
  isNumericTypedArray,
} from "./helpers-coercion.js";
import {
  cleanupStrictVectorRecord,
  INVALID_VECTOR_INPUT,
} from "./helpers-strict.js";
import {
  applyDirectLiteralTableScope,
  validateDirectRootContainer,
} from "./direct-strict-guards.js";

export const VECTOR_DIMENSIONS_ALIASES: Record<string, string> = {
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
};

export const VECTOR_NORMALIZE_ALIASES: Record<string, string> = {
  vec: "vector",
  v: "vector",
  embedding: "vector",
  values: "vector",
  data: "vector",
  input: "vector",
  normalized: "vector",
  original: "vector",
};

const DIRECT_DIMENSIONS_NO_BINARY_KEYS = new Set<string>();
const DIRECT_DIMENSIONS_EMPTY_CANONICAL_KEYS = [
  "table",
  "schema",
  "vectorColumn",
] as const;
const DIRECT_DIMENSIONS_TABLE_KEYS = [
  "table",
  "tableName",
  "table_name",
  "name",
  "tbl",
] as const;

const DIRECT_NORMALIZE_ALLOWED_BINARY_KEYS: ReadonlySet<string> = new Set([
  "vector",
  ...Object.keys(VECTOR_NORMALIZE_ALIASES),
]);
const DIRECT_NORMALIZE_ALL_VECTOR_KEYS = [
  "vector",
  ...Object.keys(VECTOR_NORMALIZE_ALIASES),
] as const;

function hasConflictingNullCanonicalOverride(
  record: Record<string, unknown>,
  aliasMap: Record<string, string>,
  nullableCanonicals: readonly string[],
): boolean {
  for (const canonical of nullableCanonicals) {
    if (record[canonical] !== null) continue;
    for (const [alias, target] of Object.entries(aliasMap)) {
      if (
        target === canonical &&
        alias in record &&
        record[alias] !== undefined &&
        record[alias] !== null
      ) {
        return true;
      }
    }
  }
  return false;
}

function preprocessDirectDimensionsParams(val: unknown): unknown {
  const checked = validateDirectRootContainer(
    val,
    VECTOR_DIMENSIONS_ALIASES,
    DIRECT_DIMENSIONS_EMPTY_CANONICAL_KEYS,
    DIRECT_DIMENSIONS_NO_BINARY_KEYS,
  );
  if (checked.kind === "passthrough") return checked.value;

  const rec = checked.record;
  if (
    DIRECT_DIMENSIONS_TABLE_KEYS.some((k) => rec[k] === null) ||
    hasConflictingNullCanonicalOverride(rec, VECTOR_DIMENSIONS_ALIASES, [
      "schema",
      "vectorColumn",
    ])
  ) {
    return INVALID_VECTOR_INPUT;
  }

  const moved = resolveAliasesMoved(rec, VECTOR_DIMENSIONS_ALIASES);
  if (!isPlainZeroArgObject(moved)) return moved;

  const scoped = applyDirectLiteralTableScope(moved, "table");
  const cleaned = cleanupStrictVectorRecord(scoped, VECTOR_DIMENSIONS_ALIASES);
  if (!isPlainZeroArgObject(cleaned)) return cleaned;

  const out = Object.fromEntries(Object.entries(cleaned));
  if (out["vectorColumn"] === null) {
    Reflect.deleteProperty(out, "vectorColumn");
  }
  return out;
}

export const VectorDimensionsDirectPostPreprocessSchema = z
  .object({
    table: z.string().describe("Table name"),
    vectorColumn: z
      .string()
      .optional()
      .default("vector")
      .describe("Vector column name (default: 'vector')"),
  })
  .strict();

/** Strict Direct MCP validation schema for `sqlite_vector_dimensions`. */
export const VectorDimensionsDirectValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessDirectDimensionsParams,
    INVALID_VECTOR_INPUT,
    VectorDimensionsDirectPostPreprocessSchema,
  );

const coerceDirectNormalizeVector = (val: unknown): unknown => {
  if (Array.isArray(val)) {
    const normalized: unknown[] = [];
    for (const raw of val) {
      const item: unknown = raw;
      normalized.push(
        typeof item === "number" && Object.is(item, -0) ? 0 : item,
      );
    }
    return normalized;
  }
  if (isNumericTypedArray(val) || isBinaryBufferOrView(val)) {
    return coerceNumberArray(val);
  }
  return val;
};

function preprocessDirectNormalizeParams(val: unknown): unknown {
  const checked = validateDirectRootContainer(
    val,
    VECTOR_NORMALIZE_ALIASES,
    ["vector"],
    DIRECT_NORMALIZE_ALLOWED_BINARY_KEYS,
  );
  if (checked.kind === "passthrough") return checked.value;

  const rec = checked.record;
  if (DIRECT_NORMALIZE_ALL_VECTOR_KEYS.some((k) => rec[k] === null)) {
    return INVALID_VECTOR_INPUT;
  }

  const moved = resolveAliasesMoved(rec, VECTOR_NORMALIZE_ALIASES);
  if (!isPlainZeroArgObject(moved)) return moved;

  const out = Object.fromEntries(Object.entries(moved));
  for (const [alias, canonical] of Object.entries(VECTOR_NORMALIZE_ALIASES)) {
    if (alias !== canonical && alias in out && out[alias] === undefined) {
      Reflect.deleteProperty(out, alias);
    }
  }
  return out;
}

export const VectorNormalizeDirectPostPreprocessSchema = z
  .object({
    vector: z.preprocess(
      coerceDirectNormalizeVector,
      z.array(z.number()).min(1).describe("Vector to normalize"),
    ),
  })
  .strict();

/** Strict Direct MCP validation schema for `sqlite_vector_normalize`. */
export const VectorNormalizeDirectValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessDirectNormalizeParams,
    INVALID_VECTOR_INPUT,
    VectorNormalizeDirectPostPreprocessSchema,
  );
