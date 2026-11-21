/**
 * Advanced Search Input Schema
 *
 * Implements the Dual-Schema pattern:
 * - `AdvancedSearchSchema`: pure top-level `.strict()` ZodObject with optional
 *   fields, no `.default(...)`, no domain bounds, and no Code Mode coercions so
 *   `tools/list` emits complete JSON Schema and Direct MCP rejects mismatched
 *   JSON types cleanly.
 * - `AdvancedSearchValidationSchema` (`buildValidatedPreprocessSchema(preprocessAdvancedDirectParams, ...)`):
 *   Direct MCP handler validation without Code Mode coercions or heuristics.
 * - `AdvancedSearchCodeModeValidationSchema` (`buildValidatedPreprocessSchema(preprocessAdvancedToolInput, ...)`):
 *   Code Mode handler validation after alias/container normalization.
 */

import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import {
  DirectRegBooleanOptional,
  DirectRegNumberOptional,
  DirectRegStringOptional,
  DirectRegStringOrArrayOptional,
  regexDirectNullToUndefined,
} from "./regex.js";
import {
  INVALID_ADVANCED_HYBRID_INPUT,
  extractDirectAdvancedDottedContext,
  preprocessAdvancedDirectParams,
} from "./search-advanced-hybrid-direct-preprocess.js";
import {
  coerceBoolean,
  coerceNumber,
  coerceTechniques,
} from "./search-helpers.js";
import { preprocessAdvancedToolInput } from "./search-advanced-hybrid-preprocess.js";
import {
  DirectSearchConditionsPostOptional,
  DirectSearchWhereClausePostField,
  SearchConditionsOptional,
  SearchOffsetOptional,
  SearchStringOptional,
  SearchWhereClausePostField,
  SharedDirectSearchRegistrationFields,
} from "./search-common-fields.js";

export {
  INVALID_ADVANCED_HYBRID_INPUT,
  extractDirectAdvancedDottedContext,
  preprocessAdvancedDirectParams,
};

/** Backward-compatible Code Mode alias preprocessor export. */
export const resolveAdvancedSearchAliases = preprocessAdvancedToolInput;

const DirectRegStringArrayOptional = z.preprocess(
  regexDirectNullToUndefined,
  z.array(z.string()).optional(),
);

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_advanced_search`.
 */
export const AdvancedSearchSchema = z
  .object({
    ...SharedDirectSearchRegistrationFields,
    column: DirectRegStringOptional.describe("Column to search"),
    columnName: DirectRegStringOptional.describe("Alias for column"),
    column_name: DirectRegStringOptional.describe("Alias for column"),
    col: DirectRegStringOptional.describe("Alias for column"),
    field: DirectRegStringOptional.describe("Alias for column"),
    columns: DirectRegStringOrArrayOptional.describe("Alias for column"),
    columnNames: DirectRegStringOrArrayOptional.describe("Alias for column"),
    column_names: DirectRegStringOrArrayOptional.describe("Alias for column"),
    cols: DirectRegStringOrArrayOptional.describe("Alias for column"),
    fields: DirectRegStringOrArrayOptional.describe("Alias for column"),
    searchTerm: DirectRegStringOptional.describe(
      "Search term (max 1000 characters)",
    ),
    search_term: DirectRegStringOptional.describe("Alias for searchTerm"),
    query: DirectRegStringOptional.describe("Alias for searchTerm"),
    search: DirectRegStringOptional.describe("Alias for searchTerm"),
    term: DirectRegStringOptional.describe("Alias for searchTerm"),
    q: DirectRegStringOptional.describe("Alias for searchTerm"),
    text: DirectRegStringOptional.describe("Alias for searchTerm"),
    value: DirectRegStringOptional.describe("Alias for searchTerm"),
    techniques: DirectRegStringArrayOptional.describe(
      "Search techniques to use (exact, fuzzy, phonetic)",
    ),
    technique: DirectRegStringOrArrayOptional.describe("Alias for techniques"),
    methods: DirectRegStringArrayOptional.describe("Alias for techniques"),
    method: DirectRegStringOrArrayOptional.describe("Alias for techniques"),
    fuzzyThreshold: DirectRegNumberOptional.describe(
      "Fuzzy match similarity threshold (0-1). Lower values are more lenient: 0.3-0.4 for loose matching (e.g., 'laptob' matches 'laptop'), 0.6-0.8 for strict matching.",
    ),
    fuzzy_threshold: DirectRegNumberOptional.describe(
      "Alias for fuzzyThreshold",
    ),
    threshold: DirectRegNumberOptional.describe("Alias for fuzzyThreshold"),
    minSimilarity: DirectRegNumberOptional.describe(
      "Alias for fuzzyThreshold",
    ),
    min_similarity: DirectRegNumberOptional.describe(
      "Alias for fuzzyThreshold",
    ),
    similarityThreshold: DirectRegNumberOptional.describe(
      "Alias for fuzzyThreshold",
    ),
    similarity_threshold: DirectRegNumberOptional.describe(
      "Alias for fuzzyThreshold",
    ),
    includeFacets: DirectRegBooleanOptional.describe(
      "Return match counts per type",
    ),
    include_facets: DirectRegBooleanOptional.describe(
      "Alias for includeFacets",
    ),
    facets: DirectRegBooleanOptional.describe("Alias for includeFacets"),
    returnFacets: DirectRegBooleanOptional.describe("Alias for includeFacets"),
    return_facets: DirectRegBooleanOptional.describe("Alias for includeFacets"),
  })
  .strict();

/** Direct MCP post-preprocess strict schema for `sqlite_advanced_search`. */
export const AdvancedSearchDirectPostPreprocessSchema = z
  .object({
    table: z
      .string()
      .min(1, "Table name is required")
      .refine((t) => t.trim().length > 0, {
        message: "Table name cannot be empty",
      })
      .describe("Table name"),
    schema: DirectRegStringOptional.describe("Optional database schema alias"),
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
        regexDirectNullToUndefined,
        z
          .array(z.string())
          .min(1, "techniques cannot be empty")
          .optional()
          .default(["exact", "fuzzy", "phonetic"]),
      )
      .describe("Search techniques to use"),
    fuzzyThreshold: z
      .preprocess(
        regexDirectNullToUndefined,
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
    conditions: DirectSearchConditionsPostOptional.describe(
      "Optional WHERE conditions",
    ),
    whereClause: DirectSearchWhereClausePostField,
    limit: z
      .preprocess(
        regexDirectNullToUndefined,
        z.number().int().min(1).max(1000).optional().default(100),
      )
      .describe("Maximum number of results to return"),
    offset: z
      .preprocess(regexDirectNullToUndefined, z.number().int().min(0).optional())
      .describe("Offset for pagination"),
    includeFacets: z
      .preprocess(
        regexDirectNullToUndefined,
        z
          .boolean()
          .optional()
          .default(false)
          .describe("Return match counts per type"),
      ),
  })
  .strict();

/** Code Mode post-preprocess strict schema for `sqlite_advanced_search`. */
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
      .preprocess(
        coerceNumber,
        z.number().int().min(1).max(1000).optional().default(100),
      )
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

/** Direct MCP handler validation schema for `sqlite_advanced_search`. */
export const AdvancedSearchValidationSchema = buildValidatedPreprocessSchema(
  preprocessAdvancedDirectParams,
  INVALID_ADVANCED_HYBRID_INPUT,
  AdvancedSearchDirectPostPreprocessSchema,
);

/** Code Mode handler validation schema for `sqlite_advanced_search`. */
export const AdvancedSearchCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessAdvancedToolInput,
    INVALID_ADVANCED_HYBRID_INPUT,
    AdvancedSearchPostPreprocessSchema,
  );

export type AdvancedSearchInput = z.infer<
  typeof AdvancedSearchPostPreprocessSchema
>;
