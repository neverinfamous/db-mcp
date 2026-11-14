/**
 * Shared Zod Registration & Post-Preprocess Field Builders
 * for Advanced and Hybrid Search Schemas
 */

import { z } from "zod";
import { WhereConditionSchema, normalizeConditions } from "../where.js";
import {
  coerceNumber,
  nullToUndefined,
  stripSurroundingQuotes,
} from "./search-helpers.js";

/** Coerce `null` to `undefined` for optional string fields on strict schemas. */
export const SearchStringOptional = z.preprocess(
  nullToUndefined,
  z.string().optional(),
);

/** Optional column name or single-element column list alias field. */
export const SearchColumnListOptional = z.preprocess(
  nullToUndefined,
  z.union([z.string(), z.array(z.string())]).optional(),
);

/** Optional integer pagination limit (`1..1000`) without registration default. */
export const SearchLimitOptional = z.preprocess(
  coerceNumber,
  z.number().int().min(1).max(1000).optional(),
);

/** Optional non-negative pagination offset. */
export const SearchOffsetOptional = z.preprocess(
  coerceNumber,
  z.number().int().min(0).optional(),
);

/** Optional normalized `WHERE` conditions array. */
export const SearchConditionsOptional = z.preprocess(
  normalizeConditions,
  z
    .array(WhereConditionSchema)
    .min(1, "conditions cannot be empty when provided")
    .optional(),
);

/** Post-preprocess strict `WHERE` clause field rejecting empty strings. */
export const SearchWhereClausePostField = z
  .preprocess(
    nullToUndefined,
    z
      .string()
      .refine((w) => w.trim().length > 0, {
        message: "WHERE clause cannot be empty",
      })
      .optional(),
  )
  .describe("Deprecated: Use conditions instead");

/** Registration fields shared by `AdvancedSearchSchema` and `HybridSearchSchema`. */
export const SharedSearchRegistrationFields = {
  table: SearchStringOptional.describe("Table name"),
  tableName: SearchStringOptional.describe("Alias for table"),
  table_name: SearchStringOptional.describe("Alias for table"),
  name: SearchStringOptional.describe("Alias for table"),
  tbl: SearchStringOptional.describe("Alias for table"),
  schema: SearchStringOptional.describe(
    "Optional database schema alias (e.g., 'main', 'temp', or attached database)",
  ),
  database: SearchStringOptional.describe("Alias for schema"),
  db: SearchStringOptional.describe("Alias for schema"),
  alias: SearchStringOptional.describe("Alias for schema"),
  conditions: SearchConditionsOptional.describe("Optional WHERE conditions"),
  condition: z.unknown().optional().describe("Alias for conditions"),
  filter: z.unknown().optional().describe("Alias for conditions"),
  whereClause: SearchStringOptional.describe(
    "Deprecated: Use conditions instead",
  ),
  where_clause: SearchStringOptional.describe("Alias for whereClause"),
  where: z.unknown().optional().describe("Alias for whereClause or conditions"),
  limit: SearchLimitOptional.describe(
    "Maximum number of results to return (default: 100, max: 1000)",
  ),
  maxResults: SearchLimitOptional.describe("Alias for limit"),
  max_results: SearchLimitOptional.describe("Alias for limit"),
  maxRows: SearchLimitOptional.describe("Alias for limit"),
  max_rows: SearchLimitOptional.describe("Alias for limit"),
  topK: SearchLimitOptional.describe("Alias for limit"),
  top_k: SearchLimitOptional.describe("Alias for limit"),
  offset: SearchOffsetOptional.describe("Offset for pagination"),
  skip: SearchOffsetOptional.describe("Alias for offset"),
} as const;

/** Canonicalize metric aliases (`cos`, `l2`, `inner_product`, etc.) for hybrid search. */
export function normalizeHybridMetric(val: unknown): unknown {
  if (val === null) return undefined;
  if (typeof val === "string") {
    const lower = stripSurroundingQuotes(val).toLowerCase();
    if (lower === "") return undefined;
    if (
      lower === "cos" ||
      lower === "cosine_similarity" ||
      lower === "cosinesimilarity" ||
      lower === "cosine_distance" ||
      lower === "cosinedistance"
    ) {
      return "cosine";
    }
    if (
      lower === "l2" ||
      lower === "l2_distance" ||
      lower === "l2distance" ||
      lower === "euclidean_distance" ||
      lower === "euclideandistance"
    ) {
      return "euclidean";
    }
    if (
      lower === "inner_product" ||
      lower === "innerproduct" ||
      lower === "ip" ||
      lower === "dot_product" ||
      lower === "dotproduct"
    ) {
      return "dot";
    }
    return lower;
  }
  return val;
}
