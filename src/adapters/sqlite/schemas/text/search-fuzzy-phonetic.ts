/**
 * Fuzzy & Phonetic Match Input Schemas
 *
 * Implements the Dual-Schema pattern:
 * - `*Schema` (pure strict ZodObject, all fields optional, no defaults) for MCP SDK
 *   `tools/list` JSON Schema export and pre-handler validation.
 * - `*ValidationSchema` (`z.preprocess(..., *PostPreprocessSchema)`) for handler
 *   validation after alias normalization and defaults.
 */

import { z } from "zod";
import { WhereConditionSchema, normalizeConditions } from "../where.js";
import {
  coerceSearchConditionsReg,
  coerceSearchRegNumber,
  preprocessFuzzyToolInput,
  preprocessPhoneticToolInput,
} from "./fuzzy-phonetic-preprocess.js";
import {
  coerceBoolean,
  coerceNumber,
  nullToUndefined,
} from "./search-helpers.js";

/** Backward-compatible alias preprocessor export for fuzzy match callers. */
export const resolveFuzzyMatchAliases = preprocessFuzzyToolInput;

/** Backward-compatible alias preprocessor export for phonetic match callers. */
export const resolvePhoneticMatchAliases = preprocessPhoneticToolInput;

const SearchStringOptional = z.preprocess(nullToUndefined, z.string().optional());
const SearchColumnListOptional = z.preprocess(
  nullToUndefined,
  z.union([z.string(), z.array(z.string())]).optional(),
);
const SearchBooleanOptional = z.preprocess(
  coerceBoolean,
  z.boolean().optional(),
);
const SearchRegNumberOptional = z.preprocess(
  coerceSearchRegNumber,
  z.number().optional(),
);
const SearchConditionRegItemSchema = z.looseObject({
  column: z
    .string()
    .optional()
    .describe("Column name or expression to apply the condition against"),
  operator: z
    .string()
    .optional()
    .describe("SQL operator to use for the condition"),
  value: z
    .unknown()
    .optional()
    .describe("Value to compare against. Use arrays for IN/NOT IN operators"),
  isExpression: z
    .boolean()
    .optional()
    .describe(
      "If true, the column is treated as an expression (e.g., json_extract(...)) and is not quoted",
    ),
});
const SearchRegConditionsOptional = z.preprocess(
  coerceSearchConditionsReg,
  z
    .union([
      z.array(SearchConditionRegItemSchema),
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
  table: SearchStringOptional.describe("Table name"),
  tableName: SearchStringOptional.describe("Legacy alias for table"),
  table_name: SearchStringOptional.describe("Alias for table"),
  name: SearchStringOptional.describe("Alias for table"),
  tbl: SearchStringOptional.describe("Alias for table"),
  column: SearchStringOptional.describe("Column to search"),
  columnName: SearchStringOptional.describe("Legacy alias for column"),
  column_name: SearchStringOptional.describe("Alias for column"),
  col: SearchStringOptional.describe("Alias for column"),
  field: SearchStringOptional.describe("Alias for column"),
  columns: SearchColumnListOptional.describe("Alias for column"),
  columnNames: SearchColumnListOptional.describe("Alias for column"),
  column_names: SearchColumnListOptional.describe("Alias for column"),
  cols: SearchColumnListOptional.describe("Alias for column"),
  fields: SearchColumnListOptional.describe("Alias for column"),
  schema: SearchStringOptional.describe(
    "Optional database schema alias (e.g., 'main', 'temp', or attached database)",
  ),
  database: SearchStringOptional.describe("Alias for schema"),
  db: SearchStringOptional.describe("Alias for schema"),
  alias: SearchStringOptional.describe("Alias for schema"),
  search: SearchStringOptional.describe("Search string (max 1000 characters)"),
  query: SearchStringOptional.describe("Alias for search"),
  searchTerm: SearchStringOptional.describe("Alias for search"),
  search_term: SearchStringOptional.describe("Alias for search"),
  term: SearchStringOptional.describe("Alias for search"),
  pattern: SearchStringOptional.describe("Alias for search"),
  text: SearchStringOptional.describe("Alias for search"),
  value: SearchStringOptional.describe("Alias for search"),
  conditions: SearchRegConditionsOptional.describe("Optional WHERE conditions"),
  condition: z.unknown().optional().describe("Alias for conditions"),
  filter: z.unknown().optional().describe("Alias for conditions"),
  whereClause: SearchStringOptional.describe("Deprecated: Use conditions instead"),
  where_clause: SearchStringOptional.describe("Alias for whereClause"),
  where: z.unknown().optional().describe("Alias for whereClause or conditions"),
  maxResults: SearchRegNumberOptional.describe("Alias for limit"),
  max_results: SearchRegNumberOptional.describe("Alias for limit"),
  maxRows: SearchRegNumberOptional.describe("Alias for limit"),
  max_rows: SearchRegNumberOptional.describe("Alias for limit"),
  topK: SearchRegNumberOptional.describe("Alias for limit"),
  top_k: SearchRegNumberOptional.describe("Alias for limit"),
  offset: SearchRegNumberOptional.describe("Offset for pagination"),
  skip: SearchRegNumberOptional.describe("Alias for offset"),
};

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_fuzzy_match`.
 * Pure strict ZodObject without top-level `z.preprocess` or field defaults so
 * `tools/list` emits complete JSON Schema and aliases pass pre-parse unmasked.
 */
export const FuzzyMatchSchema = z
  .object({
    ...SearchToolRegistrationBaseFields,
    maxDistance: SearchRegNumberOptional.describe(
      "Maximum Levenshtein distance (default: 3, range: 0-100)",
    ),
    max_distance: SearchRegNumberOptional.describe("Alias for maxDistance"),
    distance: SearchRegNumberOptional.describe("Alias for maxDistance"),
    maxDist: SearchRegNumberOptional.describe("Alias for maxDistance"),
    max_dist: SearchRegNumberOptional.describe("Alias for maxDistance"),
    editDistance: SearchRegNumberOptional.describe("Alias for maxDistance"),
    edit_distance: SearchRegNumberOptional.describe("Alias for maxDistance"),
    threshold: SearchRegNumberOptional.describe("Alias for maxDistance"),
    tokenize: SearchBooleanOptional.describe(
      "Split column values into words and match against tokens (default: true). Set false to match entire column value.",
    ),
    tokenized: SearchBooleanOptional.describe("Alias for tokenize"),
    splitWords: SearchBooleanOptional.describe("Alias for tokenize"),
    split_words: SearchBooleanOptional.describe("Alias for tokenize"),
    limit: SearchRegNumberOptional.describe(
      "Maximum number of matches to return (default: 10, max: 1000)",
    ),
  })
  .strict();

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_phonetic_match`.
 * Pure strict ZodObject without top-level `z.preprocess` or field defaults so
 * `tools/list` emits complete JSON Schema and aliases pass pre-parse unmasked.
 */
export const PhoneticMatchSchema = z
  .object({
    ...SearchToolRegistrationBaseFields,
    algorithm: SearchStringOptional.describe(
      "Phonetic algorithm: 'soundex' (default) or 'metaphone'",
    ),
    algo: SearchStringOptional.describe("Alias for algorithm"),
    phoneticAlgorithm: SearchStringOptional.describe("Alias for algorithm"),
    phonetic_algorithm: SearchStringOptional.describe("Alias for algorithm"),
    method: SearchStringOptional.describe("Alias for algorithm"),
    type: SearchStringOptional.describe("Alias for algorithm"),
    mode: SearchStringOptional.describe("Alias for algorithm"),
    includeRowData: SearchBooleanOptional.describe(
      "Include full row data in results (default: false)",
    ),
    include_row_data: SearchBooleanOptional.describe(
      "Alias for includeRowData",
    ),
    includeRow: SearchBooleanOptional.describe("Alias for includeRowData"),
    include_row: SearchBooleanOptional.describe("Alias for includeRowData"),
    returnRowData: SearchBooleanOptional.describe("Alias for includeRowData"),
    return_row_data: SearchBooleanOptional.describe("Alias for includeRowData"),
    fullRow: SearchBooleanOptional.describe("Alias for includeRowData"),
    full_row: SearchBooleanOptional.describe("Alias for includeRowData"),
    limit: SearchRegNumberOptional.describe(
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
  schema: SearchStringOptional.describe("Optional database schema alias"),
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

/** Post-preprocess strict schema for `sqlite_fuzzy_match`. */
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

/** Post-preprocess strict schema for `sqlite_phonetic_match`. */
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

/** Full handler validation schema for `sqlite_fuzzy_match`. */
export const FuzzyMatchValidationSchema = z.preprocess(
  preprocessFuzzyToolInput,
  FuzzyMatchPostPreprocessSchema,
);

/** Full handler validation schema for `sqlite_phonetic_match`. */
export const PhoneticMatchValidationSchema = z.preprocess(
  preprocessPhoneticToolInput,
  PhoneticMatchPostPreprocessSchema,
);

export type FuzzyMatchInput = z.infer<typeof FuzzyMatchPostPreprocessSchema>;
export type PhoneticMatchInput = z.infer<
  typeof PhoneticMatchPostPreprocessSchema
>;
