/**
 * Fuzzy & Phonetic Match Input Schemas
 *
 * Implements the Dual-Schema pattern:
 * - `*Schema` (pure strict ZodObject, all fields optional, no defaults) for MCP SDK
 *   `tools/list` JSON Schema export and pre-handler validation.
 * - `*ValidationSchema` (`buildValidatedPreprocessSchema(..., *DirectPostPreprocessSchema)`) for
 *   Direct MCP handler validation without Code Mode coercions or heuristics.
 * - `*CodeModeValidationSchema` (`buildValidatedPreprocessSchema(..., *PostPreprocessSchema)`) for
 *   Code Mode handler validation after alias normalization and defaults.
 */

import { z } from "zod";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { WhereConditionSchema, normalizeConditions } from "../where.js";
import {
  INVALID_FUZZY_PHONETIC_INPUT,
  coerceDirectSearchConditionsGuard,
  extractDirectSearchDottedContext,
  preprocessFuzzyDirectParams,
  preprocessPhoneticDirectParams,
} from "./fuzzy-phonetic-direct-preprocess.js";
import {
  preprocessFuzzyToolInput,
  preprocessPhoneticToolInput,
} from "./fuzzy-phonetic-preprocess.js";
import {
  DirectRegBooleanOptional,
  DirectRegNumberOptional,
  DirectRegStringOptional,
  DirectRegStringOrArrayOptional,
  RegexConditionRegItemSchema,
  regexDirectNullToUndefined,
} from "./regex.js";
import {
  coerceBoolean,
  coerceNumber,
  nullToUndefined,
} from "./search-helpers.js";

export {
  INVALID_FUZZY_PHONETIC_INPUT,
  extractDirectSearchDottedContext,
  preprocessFuzzyDirectParams,
  preprocessPhoneticDirectParams,
};

/** Backward-compatible alias preprocessor export for fuzzy match callers. */
export const resolveFuzzyMatchAliases = preprocessFuzzyToolInput;

/** Backward-compatible alias preprocessor export for phonetic match callers. */
export const resolvePhoneticMatchAliases = preprocessPhoneticToolInput;

const SearchDirectConditionsOptional = z.preprocess(
  coerceDirectSearchConditionsGuard,
  z
    .union([
      z.array(RegexConditionRegItemSchema),
      z.record(z.string(), z.unknown()),
      z.string(),
    ])
    .optional(),
);
const SearchConditionsPostOptional = z.preprocess(
  normalizeConditions,
  z
    .array(WhereConditionSchema)
    .min(1, "conditions cannot be empty when provided")
    .optional(),
);

const SearchToolRegistrationBaseFields = {
  table: DirectRegStringOptional.describe("Table name"),
  tableName: DirectRegStringOptional.describe("Legacy alias for table"),
  table_name: DirectRegStringOptional.describe("Alias for table"),
  name: DirectRegStringOptional.describe("Alias for table"),
  tbl: DirectRegStringOptional.describe("Alias for table"),
  column: DirectRegStringOptional.describe("Column to search"),
  columnName: DirectRegStringOptional.describe("Legacy alias for column"),
  column_name: DirectRegStringOptional.describe("Alias for column"),
  col: DirectRegStringOptional.describe("Alias for column"),
  field: DirectRegStringOptional.describe("Alias for column"),
  columns: DirectRegStringOrArrayOptional.describe("Alias for column"),
  columnNames: DirectRegStringOrArrayOptional.describe("Alias for column"),
  column_names: DirectRegStringOrArrayOptional.describe("Alias for column"),
  cols: DirectRegStringOrArrayOptional.describe("Alias for column"),
  fields: DirectRegStringOrArrayOptional.describe("Alias for column"),
  schema: DirectRegStringOptional.describe(
    "Optional database schema alias (e.g., 'main', 'temp', or attached database)",
  ),
  database: DirectRegStringOptional.describe("Alias for schema"),
  db: DirectRegStringOptional.describe("Alias for schema"),
  alias: DirectRegStringOptional.describe("Alias for schema"),
  search: DirectRegStringOptional.describe(
    "Search string (max 1000 characters)",
  ),
  query: DirectRegStringOptional.describe("Alias for search"),
  searchTerm: DirectRegStringOptional.describe("Alias for search"),
  search_term: DirectRegStringOptional.describe("Alias for search"),
  term: DirectRegStringOptional.describe("Alias for search"),
  pattern: DirectRegStringOptional.describe("Alias for search"),
  text: DirectRegStringOptional.describe("Alias for search"),
  value: DirectRegStringOptional.describe("Alias for search"),
  conditions: SearchDirectConditionsOptional.describe(
    "Optional WHERE conditions",
  ),
  condition: z.unknown().optional().describe("Alias for conditions"),
  filter: z.unknown().optional().describe("Alias for conditions"),
  whereClause: DirectRegStringOptional.describe(
    "Deprecated: Use conditions instead",
  ),
  where_clause: DirectRegStringOptional.describe("Alias for whereClause"),
  where: z
    .unknown()
    .optional()
    .describe("Alias for whereClause or conditions"),
  maxResults: DirectRegNumberOptional.describe("Alias for limit"),
  max_results: DirectRegNumberOptional.describe("Alias for limit"),
  maxRows: DirectRegNumberOptional.describe("Alias for limit"),
  max_rows: DirectRegNumberOptional.describe("Alias for limit"),
  topK: DirectRegNumberOptional.describe("Alias for limit"),
  top_k: DirectRegNumberOptional.describe("Alias for limit"),
  offset: DirectRegNumberOptional.describe("Offset for pagination"),
  skip: DirectRegNumberOptional.describe("Alias for offset"),
};

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_fuzzy_match`.
 * Pure strict ZodObject without top-level `z.preprocess`, field defaults,
 * or Code Mode coercions so `tools/list` emits complete JSON Schema and
 * Direct MCP rejects mismatched JSON types cleanly.
 */
export const FuzzyMatchSchema = z
  .object({
    ...SearchToolRegistrationBaseFields,
    maxDistance: DirectRegNumberOptional.describe(
      "Maximum Levenshtein distance (default: 3, range: 0-100)",
    ),
    max_distance: DirectRegNumberOptional.describe("Alias for maxDistance"),
    distance: DirectRegNumberOptional.describe("Alias for maxDistance"),
    maxDist: DirectRegNumberOptional.describe("Alias for maxDistance"),
    max_dist: DirectRegNumberOptional.describe("Alias for maxDistance"),
    editDistance: DirectRegNumberOptional.describe("Alias for maxDistance"),
    edit_distance: DirectRegNumberOptional.describe("Alias for maxDistance"),
    threshold: DirectRegNumberOptional.describe("Alias for maxDistance"),
    tokenize: DirectRegBooleanOptional.describe(
      "Split column values into words and match against tokens (default: true). Set false to match entire column value.",
    ),
    tokenized: DirectRegBooleanOptional.describe("Alias for tokenize"),
    splitWords: DirectRegBooleanOptional.describe("Alias for tokenize"),
    split_words: DirectRegBooleanOptional.describe("Alias for tokenize"),
    limit: DirectRegNumberOptional.describe(
      "Maximum number of matches to return (default: 10, max: 1000)",
    ),
  })
  .strict();

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_phonetic_match`.
 * Pure strict ZodObject without top-level `z.preprocess`, field defaults,
 * or Code Mode coercions so `tools/list` emits complete JSON Schema and
 * Direct MCP rejects mismatched JSON types cleanly.
 */
export const PhoneticMatchSchema = z
  .object({
    ...SearchToolRegistrationBaseFields,
    algorithm: DirectRegStringOptional.describe(
      "Phonetic algorithm: 'soundex' (default) or 'metaphone'",
    ),
    algo: DirectRegStringOptional.describe("Alias for algorithm"),
    phoneticAlgorithm: DirectRegStringOptional.describe("Alias for algorithm"),
    phonetic_algorithm: DirectRegStringOptional.describe("Alias for algorithm"),
    method: DirectRegStringOptional.describe("Alias for algorithm"),
    type: DirectRegStringOptional.describe("Alias for algorithm"),
    mode: DirectRegStringOptional.describe("Alias for algorithm"),
    includeRowData: DirectRegBooleanOptional.describe(
      "Include full row data in results (default: false)",
    ),
    include_row_data: DirectRegBooleanOptional.describe(
      "Alias for includeRowData",
    ),
    includeRow: DirectRegBooleanOptional.describe("Alias for includeRowData"),
    include_row: DirectRegBooleanOptional.describe("Alias for includeRowData"),
    returnRowData: DirectRegBooleanOptional.describe(
      "Alias for includeRowData",
    ),
    return_row_data: DirectRegBooleanOptional.describe(
      "Alias for includeRowData",
    ),
    fullRow: DirectRegBooleanOptional.describe("Alias for includeRowData"),
    full_row: DirectRegBooleanOptional.describe("Alias for includeRowData"),
    limit: DirectRegNumberOptional.describe(
      "Maximum number of matches to return (default: 100, max: 1000)",
    ),
  })
  .strict();

const SearchOffsetOptional = z.preprocess(
  coerceNumber,
  z.number().int().min(0).optional(),
);

const SearchPostPreprocessBaseFields = {
  table: z
    .string()
    .min(1, "Table name is required")
    .refine((t) => t.trim().length > 0, {
      message: "Table name cannot be empty",
    })
    .describe("Table name"),
  column: z
    .string()
    .min(1, "Column name is required")
    .refine((c) => c.trim().length > 0, {
      message: "Column name cannot be empty",
    })
    .describe("Column to search"),
  schema: DirectRegStringOptional.describe("Optional database schema alias"),
  search: z
    .string()
    .max(1000, "Search string is too long")
    .describe("Search string"),
  conditions: SearchConditionsPostOptional.describe("Optional WHERE conditions"),
  whereClause: z
    .preprocess(
      nullToUndefined,
      z
        .string()
        .refine((w) => w.trim().length > 0, {
          message: "WHERE clause cannot be empty",
        })
        .optional(),
    )
    .describe("Deprecated: Use conditions instead"),
  offset: SearchOffsetOptional.describe("Offset for pagination"),
};

/** Direct MCP post-preprocess strict schema for `sqlite_fuzzy_match`. */
export const FuzzyMatchDirectPostPreprocessSchema = z
  .object({
    ...SearchPostPreprocessBaseFields,
    offset: z
      .preprocess(
        regexDirectNullToUndefined,
        z.number().int().min(0).optional(),
      )
      .describe("Offset for pagination"),
    maxDistance: z
      .preprocess(
        regexDirectNullToUndefined,
        z.number().int().min(0).max(100).optional().default(3),
      )
      .describe("Maximum Levenshtein distance"),
    tokenize: z
      .preprocess(
        regexDirectNullToUndefined,
        z.boolean().optional().default(true),
      )
      .describe(
        "Split column values into words and match against tokens (default: true). Set false to match entire column value.",
      ),
    limit: z
      .preprocess(
        regexDirectNullToUndefined,
        z.number().int().min(1).max(1000).optional().default(10),
      )
      .describe("Maximum number of matches to return"),
  })
  .strict();

/** Direct MCP post-preprocess strict schema for `sqlite_phonetic_match`. */
export const PhoneticMatchDirectPostPreprocessSchema = z
  .object({
    ...SearchPostPreprocessBaseFields,
    offset: z
      .preprocess(
        regexDirectNullToUndefined,
        z.number().int().min(0).optional(),
      )
      .describe("Offset for pagination"),
    algorithm: z
      .preprocess(
        regexDirectNullToUndefined,
        z.string().optional().default("soundex"),
      )
      .describe("Phonetic algorithm: 'soundex' or 'metaphone'"),
    limit: z
      .preprocess(
        regexDirectNullToUndefined,
        z.number().int().min(1).max(1000).optional().default(100),
      )
      .describe("Maximum number of matches to return"),
    includeRowData: z
      .preprocess(
        regexDirectNullToUndefined,
        z.boolean().optional().default(false),
      )
      .describe("Include full row data in results (default: false)"),
  })
  .strict();

/** Code Mode post-preprocess strict schema for `sqlite_fuzzy_match`. */
export const FuzzyMatchPostPreprocessSchema = z
  .object({
    ...SearchPostPreprocessBaseFields,
    maxDistance: z
      .preprocess(
        coerceNumber,
        z.number().int().min(0).max(100).optional().default(3),
      )
      .describe("Maximum Levenshtein distance"),
    tokenize: z
      .preprocess(coerceBoolean, z.boolean().optional().default(true))
      .describe(
        "Split column values into words and match against tokens (default: true). Set false to match entire column value.",
      ),
    limit: z
      .preprocess(
        coerceNumber,
        z.number().int().min(1).max(1000).optional().default(10),
      )
      .describe("Maximum number of matches to return"),
  })
  .strict();

/** Code Mode post-preprocess strict schema for `sqlite_phonetic_match`. */
export const PhoneticMatchPostPreprocessSchema = z
  .object({
    ...SearchPostPreprocessBaseFields,
    algorithm: z
      .preprocess(nullToUndefined, z.string().optional().default("soundex"))
      .describe("Phonetic algorithm: 'soundex' or 'metaphone'"),
    limit: z
      .preprocess(
        coerceNumber,
        z.number().int().min(1).max(1000).optional().default(100),
      )
      .describe("Maximum number of matches to return"),
    includeRowData: z
      .preprocess(coerceBoolean, z.boolean().optional().default(false))
      .describe("Include full row data in results (default: false)"),
  })
  .strict();

/** Direct MCP handler validation schema for `sqlite_fuzzy_match`. */
export const FuzzyMatchValidationSchema = buildValidatedPreprocessSchema(
  preprocessFuzzyDirectParams,
  INVALID_FUZZY_PHONETIC_INPUT,
  FuzzyMatchDirectPostPreprocessSchema,
);

/** Direct MCP handler validation schema for `sqlite_phonetic_match`. */
export const PhoneticMatchValidationSchema = buildValidatedPreprocessSchema(
  preprocessPhoneticDirectParams,
  INVALID_FUZZY_PHONETIC_INPUT,
  PhoneticMatchDirectPostPreprocessSchema,
);

/** Code Mode handler validation schema for `sqlite_fuzzy_match`. */
export const FuzzyMatchCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessFuzzyToolInput,
    INVALID_FUZZY_PHONETIC_INPUT,
    FuzzyMatchPostPreprocessSchema,
  );

/** Code Mode handler validation schema for `sqlite_phonetic_match`. */
export const PhoneticMatchCodeModeValidationSchema =
  buildValidatedPreprocessSchema(
    preprocessPhoneticToolInput,
    INVALID_FUZZY_PHONETIC_INPUT,
    PhoneticMatchPostPreprocessSchema,
  );

export type FuzzyMatchInput = z.infer<typeof FuzzyMatchPostPreprocessSchema>;
export type PhoneticMatchInput = z.infer<
  typeof PhoneticMatchPostPreprocessSchema
>;
