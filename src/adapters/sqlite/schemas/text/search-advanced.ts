/**
 * Advanced Search Input Schema
 *
 * Uses a Dual-Schema pattern:
 * - `AdvancedSearchSchema`: pure top-level `.strict()` ZodObject with optional
 *   fields and no `.default(...)` so `tools/list` emits complete JSON Schema
 *   and documented aliases pass MCP SDK pre-parse without default clobbering.
 * - `AdvancedSearchPostPreprocessSchema` / `AdvancedSearchValidationSchema`:
 *   strict canonical handler validation after alias/type preprocessing.
 */

import { z } from "zod";
import {
  coerceBoolean,
  coerceNumber,
  coerceTechniques,
} from "./search-helpers.js";
import { preprocessAdvancedToolInput } from "./search-advanced-hybrid-preprocess.js";
import {
  SearchColumnListOptional,
  SearchConditionsOptional,
  SearchOffsetOptional,
  SearchStringOptional,
  SearchWhereClausePostField,
  SharedSearchRegistrationFields,
} from "./search-common-fields.js";

/** Backward-compatible alias preprocessor export. */
export const resolveAdvancedSearchAliases = preprocessAdvancedToolInput;

const AdvancedTechniquesOptional = z.preprocess(
  coerceTechniques,
  z.array(z.string()).min(1, "techniques cannot be empty").optional(),
);

const AdvancedThresholdOptional = z.preprocess(
  coerceNumber,
  z.number().min(0).max(1).optional(),
);

const AdvancedFacetsOptional = z.preprocess(
  coerceBoolean,
  z.boolean().optional(),
);

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_advanced_search`.
 */
export const AdvancedSearchSchema = z
  .object({
    ...SharedSearchRegistrationFields,
    column: SearchStringOptional.describe("Column to search"),
    columnName: SearchStringOptional.describe("Alias for column"),
    column_name: SearchStringOptional.describe("Alias for column"),
    col: SearchStringOptional.describe("Alias for column"),
    field: SearchStringOptional.describe("Alias for column"),
    columns: SearchColumnListOptional.describe("Alias for column"),
    columnNames: SearchColumnListOptional.describe("Alias for column"),
    column_names: SearchColumnListOptional.describe("Alias for column"),
    cols: SearchColumnListOptional.describe("Alias for column"),
    fields: SearchColumnListOptional.describe("Alias for column"),
    searchTerm: SearchStringOptional.describe(
      "Search term (max 1000 characters)",
    ),
    search_term: SearchStringOptional.describe("Alias for searchTerm"),
    query: SearchStringOptional.describe("Alias for searchTerm"),
    search: SearchStringOptional.describe("Alias for searchTerm"),
    term: SearchStringOptional.describe("Alias for searchTerm"),
    q: SearchStringOptional.describe("Alias for searchTerm"),
    text: SearchStringOptional.describe("Alias for searchTerm"),
    value: SearchStringOptional.describe("Alias for searchTerm"),
    techniques: AdvancedTechniquesOptional.describe(
      "Search techniques to use (exact, fuzzy, phonetic)",
    ),
    technique: AdvancedTechniquesOptional.describe("Alias for techniques"),
    methods: AdvancedTechniquesOptional.describe("Alias for techniques"),
    method: AdvancedTechniquesOptional.describe("Alias for techniques"),
    fuzzyThreshold: AdvancedThresholdOptional.describe(
      "Fuzzy match similarity threshold (0-1). Lower values are more lenient: 0.3-0.4 for loose matching (e.g., 'laptob' matches 'laptop'), 0.6-0.8 for strict matching.",
    ),
    fuzzy_threshold: AdvancedThresholdOptional.describe(
      "Alias for fuzzyThreshold",
    ),
    threshold: AdvancedThresholdOptional.describe("Alias for fuzzyThreshold"),
    minSimilarity: AdvancedThresholdOptional.describe(
      "Alias for fuzzyThreshold",
    ),
    min_similarity: AdvancedThresholdOptional.describe(
      "Alias for fuzzyThreshold",
    ),
    similarityThreshold: AdvancedThresholdOptional.describe(
      "Alias for fuzzyThreshold",
    ),
    similarity_threshold: AdvancedThresholdOptional.describe(
      "Alias for fuzzyThreshold",
    ),
    includeFacets: AdvancedFacetsOptional.describe(
      "Return match counts per type",
    ),
    include_facets: AdvancedFacetsOptional.describe("Alias for includeFacets"),
    facets: AdvancedFacetsOptional.describe("Alias for includeFacets"),
    returnFacets: AdvancedFacetsOptional.describe("Alias for includeFacets"),
    return_facets: AdvancedFacetsOptional.describe("Alias for includeFacets"),
  })
  .strict();

/** Post-preprocess strict schema for `sqlite_advanced_search`. */
export const AdvancedSearchPostPreprocessSchema = z
  .object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Table name"),
    schema: SearchStringOptional.describe("Optional database schema alias"),
    column: z
      .string()
      .min(1, "Column name is required")
      .refine((c) => c.trim().length > 0, {
        message: "Column name cannot be empty",
      })
      .describe("Column to search"),
    searchTerm: z
      .string()
      .max(1000, "Search term is too long")
      .describe("Search term"),
    techniques: z
      .preprocess(
        coerceTechniques,
        z
          .array(z.string())
          .min(1, "techniques cannot be empty")
          .optional()
          .default(["exact", "fuzzy", "phonetic"]),
      )
      .describe("Search techniques to use"),
    fuzzyThreshold: z.preprocess(
      coerceNumber,
      z
        .number()
        .min(0)
        .max(1)
        .optional()
        .default(0.6)
        .describe(
          "Fuzzy match similarity threshold (0-1). Lower values are more lenient: 0.3-0.4 for loose matching (e.g., 'laptob' matches 'laptop'), 0.6-0.8 for strict matching.",
        ),
    ),
    conditions: SearchConditionsOptional.describe("Optional WHERE conditions"),
    whereClause: SearchWhereClausePostField,
    limit: z
      .preprocess(coerceNumber, z.number().int().min(1).max(1000).optional().default(100))
      .describe("Maximum number of results to return"),
    offset: SearchOffsetOptional.describe("Offset for pagination"),
    includeFacets: z.preprocess(
      coerceBoolean,
      z
        .boolean()
        .optional()
        .default(false)
        .describe("Return match counts per type"),
    ),
  })
  .strict();

/** Full handler validation schema for `sqlite_advanced_search`. */
export const AdvancedSearchValidationSchema = z.preprocess(
  preprocessAdvancedToolInput,
  AdvancedSearchPostPreprocessSchema,
);

export type AdvancedSearchInput = z.infer<
  typeof AdvancedSearchPostPreprocessSchema
>;
