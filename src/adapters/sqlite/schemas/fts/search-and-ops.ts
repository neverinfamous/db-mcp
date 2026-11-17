/**
 * FTS Match Info & Headline Schema Barrel
 *
 * Re-exports the separated Dual-Schema definitions for `sqlite_fts_match_info`
 * and `sqlite_fts_headline`.
 */

export {
  FtsMatchInfoSchema,
  FtsMatchInfoDirectPostPreprocessSchema,
  FtsMatchInfoPostPreprocessSchema,
  FtsMatchInfoValidationSchema,
  FtsMatchInfoCodeModeValidationSchema,
  INVALID_FTS_MATCH_INFO_INPUT,
  preprocessFtsMatchInfoDirectParams,
  type FtsMatchInfoInput,
} from "./match-info.js";

export {
  FtsHeadlineSchema,
  FtsHeadlineDirectPostPreprocessSchema,
  FtsHeadlinePostPreprocessSchema,
  FtsHeadlineValidationSchema,
  FtsHeadlineCodeModeValidationSchema,
  INVALID_FTS_HEADLINE_INPUT,
  preprocessFtsHeadlineDirectParams,
  type FtsHeadlineInput,
} from "../text/search-headline.js";
