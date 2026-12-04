/**
 * Text Tool Helpers
 *
 * Shared schemas and validation functions for text tools.
 */

export {
  VALID_TEXT_CASE_MODES,
  VALID_NORMALIZE_MODES,
  VALID_VALIDATE_PATTERNS,
  VALID_PHONETIC_ALGORITHMS,
  VALID_TRIM_MODES,
  VALID_SEARCH_TECHNIQUES,
  VALID_HYBRID_METRICS,
  isOneOf,
  unwrapTextTupleOrMapParams,
} from "./helpers-preprocess-core.js";

export {
  preprocessRegexParams,
  preprocessSplitParams,
  preprocessConcatParams,
  preprocessReplaceParams,
  preprocessTrimParams,
  preprocessCaseParams,
  preprocessSubstringParams,
} from "./helpers-preprocess-formatting.js";

export {
  preprocessFuzzyParams,
  preprocessPhoneticParams,
  preprocessNormalizeParams,
  preprocessValidateParams,
  preprocessSentimentParams,
} from "./helpers-preprocess-search.js";

export {
  validateTableExists,
  getTableColumnSet,
  formatRegexTable,
  resolveBareColumnName,
  validateColumnExists,
  validateColumnsExist,
  extractRowId,
} from "./helpers-columns.js";

export {
  buildTextTransformValueExpr,
  formatTextColumnValueExpr,
  buildRegexSelectSql,
  buildRegexWhereClause,
  truncateSurrogateSafe,
  sanitizeCleanRow,
  extractCellStringValues,
} from "./helpers-sql.js";

export { sanitizeFtsQuery } from "./helpers-fts.js";

export {
  buildAttachedCandidateTable,
  type ShiftedSearchFallback,
  extractShiftedSearchFallback,
  parseSearchInputWithFallback,
  resolveSearchTableExists,
} from "./helpers-table-resolution.js";

export {
  resolvePhoneticAlgorithm,
  resolveTextValidateTableExists,
} from "./helpers-validate-resolution.js";

export {
  resolveTextSchemaTarget,
  resolveTextTableTarget,
} from "./helpers-schema-target.js";
